import hmac

from botocore.exceptions import ClientError
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app import channel
from app.config import CONTRACT_VERSION, get_settings
from app.errors import ApiError, api_error_handler, error_body, validation_error_handler
from app.routes import (
    ai,
    chapters,
    display,
    events,
    models,
    participant,
    research,
    review,
    sessions,
    surveys,
)
from app.store import is_conflict

MAX_BODY = 1024 * 1024

app = FastAPI(title="whomadethis server")


@app.middleware("http")
async def page_channel(request: Request, call_next):
    """Which site the calling page belongs to (main or a preview build), for the routes that
    create or open a session (app/channel.py)."""
    token = channel.set_request_channel(channel.from_referer(request.headers.get("referer")))
    try:
        return await call_next(request)
    finally:
        channel.reset_request_channel(token)


@app.middleware("http")
async def contract_and_size(request: Request, call_next):
    """Contract major check, 1 MB body limit, contract header on every response (SPEC 5.2)."""
    response = None
    sent = request.headers.get("x-contract-version")
    if request.method != "OPTIONS" and sent:
        if sent.split(".")[0] != CONTRACT_VERSION.split(".")[0]:
            response = JSONResponse(
                error_body(
                    "contract_mismatch",
                    "contract major version differs",
                    {"server": CONTRACT_VERSION, "client": sent},
                ),
                status_code=400,
            )
    if response is None:
        length = request.headers.get("content-length")
        too_big = length is not None and length.isdigit() and int(length) > MAX_BODY
        if not too_big and request.method == "POST" and length is None:
            too_big = len(await request.body()) > MAX_BODY
        if too_big:
            response = JSONResponse(
                error_body("payload_too_large", "request body is larger than 1 MB"),
                status_code=413,
            )
    if response is None:
        response = await call_next(request)
    response.headers["X-Contract-Version"] = CONTRACT_VERSION
    return response


@app.middleware("http")
async def origin_verify(request: Request, call_next):
    """Deployed environments: only CloudFront's requests, which carry the secret header,
    reach the API (SPEC 4.5, 5.2). Health stays open for the ALB health check. With no
    secret configured outside local, every request is refused (fail closed)."""
    s = get_settings()
    if s.is_local or request.url.path == "/api/v1/health":
        return await call_next(request)
    expected = s.origin_verify_header or ""
    sent = request.headers.get("x-origin-verify", "")
    if not expected or not hmac.compare_digest(sent.encode(), expected.encode()):
        response = JSONResponse(
            error_body("forbidden", "request did not come through the site"), status_code=403
        )
        response.headers["X-Contract-Version"] = CONTRACT_VERSION
        return response
    return await call_next(request)


# Added last so it wraps everything, including error responses.
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_allow_origins,
    allow_methods=["GET", "POST", "PUT", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Contract-Version"],
    expose_headers=["X-Contract-Version"],
)
app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(RequestValidationError, validation_error_handler)


async def conflict_handler(_: Request, exc: ClientError) -> JSONResponse:
    """A write that met a running transaction on the same item was rejected whole: tell the
    client to send it again (503 retry_later, like the routes' own conflict answers) instead
    of an unexplained 500. Any other AWS error stays a 500."""
    if is_conflict(exc):
        return JSONResponse(
            error_body("retry_later", "concurrent update, retry the same request"),
            status_code=503,
        )
    raise exc


app.add_exception_handler(ClientError, conflict_handler)


@app.get("/api/v1/health")
def health():
    s = get_settings()
    return {"status": "ok", "git_sha": s.git_sha, "contract_version": CONTRACT_VERSION}


from app import judge_disclosure  # noqa: E402

for module in (
    sessions,
    events,
    ai,
    surveys,
    display,
    review,
    chapters,
    models,
    judge_disclosure,
    research,
    participant,
):
    app.include_router(module.router, prefix="/api/v1")
