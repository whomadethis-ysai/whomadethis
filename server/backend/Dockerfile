# API container (server SPEC 3.1, 3.2): python:3.14-slim, port 8000, non-root.
# Build from server/backend:  docker build --platform linux/amd64 -t cowrite-api .
# Settings come from environment variables (SPEC 4.7); nothing secret is baked in.
# Deploy: a change under server/backend/ merged to main runs backend-deploy.yml (image :<sha>).
FROM python:3.14-slim

COPY --from=ghcr.io/astral-sh/uv:0.12.0 /uv /usr/local/bin/uv

# Same depth as in the repository: app/config.py finds the repo root three folders up.
WORKDIR /srv/server/backend

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

# Dependencies first, so code changes reuse this layer.
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev --no-install-project

COPY app ./app

RUN useradd --system --uid 10001 --no-create-home app
USER app

EXPOSE 8000
CMD ["/srv/server/backend/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
