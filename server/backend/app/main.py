from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import CONTRACT_VERSION, get_settings
from app.errors import ApiError, api_error_handler, error_body, validation_error_handler
from app.routes import ai, chapters, events, review, sessions, surveys

MAX_BODY = 1024 * 1024

app = FastAPI(title="whomadethis server")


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


# Added last so it wraps everything, including error responses.
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_allow_origins,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Contract-Version"],
    expose_headers=["X-Contract-Version"],
)
app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(RequestValidationError, validation_error_handler)


@app.get("/api/v1/health")
def health():
    s = get_settings()
    return {"status": "ok", "git_sha": s.git_sha, "contract_version": CONTRACT_VERSION}


for module in (sessions, events, ai, surveys, review, chapters):
    app.include_router(module.router, prefix="/api/v1")
