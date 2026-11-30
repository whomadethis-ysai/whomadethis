# Server images (server SPEC 3.1, 3.2): one Dockerfile, two targets, built from the REPOSITORY ROOT
# (the worker needs editor/ too; the root .dockerignore lets in only what the stages copy).
#   api:    python:3.14-slim, port 8000, non-root. ECR tag <sha>.
#   worker: the study's Judge worker (python -m judge_worker + the Node Runner bundle), no port,
#           non-root. Same ECR repository, tag worker-<sha>.
#   docker build --platform linux/amd64 -f server/backend/Dockerfile --target api -t cowrite-api .
#   docker build --platform linux/amd64 -f server/backend/Dockerfile --target worker -t cowrite-judge-worker .
# Settings come from environment variables (SPEC 4.7); nothing secret is baked in.
# Deploy: the lead's local deploy scripts build, push and render the task definitions
# (scripts/render_taskdef.py); GitHub Actions is no longer used.

# Node 24 (editor engines >=24), the same Debian release (trixie) as python:3.14-slim so its node
# binary runs there. Both bases are pinned by digest (multi-arch index); bump them together.
ARG PYTHON_IMAGE=python:3.14-slim@sha256:22eafb370920ad8b429e0aec3fff433e0669968519f5d60469d83729c138b28b
ARG NODE_IMAGE=node:24-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4

FROM ${PYTHON_IMAGE} AS backend

COPY --from=ghcr.io/astral-sh/uv:0.12.0 /uv /usr/local/bin/uv

# Same depth as in the repository: app/config.py finds the repo root three folders up.
WORKDIR /srv/server/backend

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

# Dependencies first, so code changes reuse this layer.
COPY server/backend/pyproject.toml server/backend/uv.lock server/backend/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project

COPY server/backend/app ./app

# --- Judge Runner bundle (editor/dist/judge-worker-entry.mjs; both prompts are built in) -------
FROM ${NODE_IMAGE} AS judge-bundle
WORKDIR /src/editor
RUN corepack enable
COPY editor/package.json editor/pnpm-lock.yaml editor/pnpm-workspace.yaml ./
COPY editor/packages/editor-sdk/package.json ./packages/editor-sdk/
RUN pnpm install --frozen-lockfile --filter @whomade/editor-sdk
COPY editor/packages/editor-sdk ./packages/editor-sdk
COPY editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md ./scripts/experiments/issue15/
# The frozen B6 system prompt (P-noexample): its one repository copy sits in the vendored handoff,
# and build-judge-worker.mjs reads it from the same relative path as in the repository.
COPY server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt /src/server/backend/judge_worker/bottom_up/handoff/prompts/
RUN pnpm --filter @whomade/editor-sdk build:judge-worker && test -s dist/judge-worker-entry.mjs

# --- worker: python -m judge_worker (study only; APP_ENV=local for the fake transport) ----------
FROM backend AS worker

COPY --from=judge-bundle /usr/local/bin/node /usr/local/bin/node
COPY server/backend/scripts ./scripts
# The verified price cards (JUDGE_PRICES_FILE, judge_worker/prices.verified.json) come in with this
# folder once they exist (M6 precondition). Without them the billable worker refuses to start even
# when paused: the deploy script runs `python -m judge_worker --check` in this image first.
# This folder also brings the vendored B0/B6 handoff (judge_worker/bottom_up/handoff, byte-identical
# to the teammate's package, pinned by judge_worker/bottom_up/VENDOR.json) and its adapter, which the
# Node Runner spawns as `python -I -B judge_worker/bottom_up/adapter.py` for B6 JOBs.
COPY server/backend/judge_worker ./judge_worker
# Build-time check: the vendored files match their pins and phase1 case 1 regenerates the golden B6
# (b6_sha256 36fc87dd...) under this image's Python and PyYAML. -B: no __pycache__ in the image.
RUN .venv/bin/python -I -B judge_worker/bottom_up/adapter.py selftest </dev/null
COPY --from=judge-bundle /src/editor/dist/judge-worker-entry.mjs /srv/editor/dist/judge-worker-entry.mjs
# scripts.publish_judge.approved_hashes() checks the approved Judge instructions at this path.
COPY editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md /srv/editor/scripts/experiments/issue15/

RUN useradd --system --uid 10001 --no-create-home app
USER app
# `python -m scripts.judge_control ...` through a local `docker exec` uses the project's venv.
# ECS Exec is not enabled on the study service (no enable_execute_command, no ssmmessages:*):
# on study the lead runs judge_control (--show/--pause/--resume) from the lead's PC.
ENV PATH=/srv/server/backend/.venv/bin:$PATH

# No port: the worker only calls out (DynamoDB, S3, Bedrock). SIGTERM -> graceful stop (the task
# definition gives stopTimeout 120 and initProcessEnabled so the signal reaches python).
CMD ["/srv/server/backend/.venv/bin/python", "-m", "judge_worker"]

# --- api (last, so a build without --target is the API) ---------------------------------------
FROM backend AS api

RUN useradd --system --uid 10001 --no-create-home app
USER app

EXPOSE 8000
CMD ["/srv/server/backend/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
