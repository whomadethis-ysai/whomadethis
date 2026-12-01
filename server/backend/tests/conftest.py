"""Tests run against DynamoDB Local (docker compose up -d in server/).

Each test run uses its own table, buttons dir and blob dir, so it never touches dev data.
"""

import os
import shutil
import tempfile
import uuid
from pathlib import Path

import pytest

# Judge worker tests (the worker process, its B6 adapter and the Node Runner bundle) are not run by
# default: the study does not use the Judge worker (lead decision 2026-12-01), and they need the
# editor's node_modules and worker bundle next to the server venv. JUDGE_WORKER_TESTS=1 runs them.
if os.environ.get("JUDGE_WORKER_TESTS") != "1":
    collect_ignore_glob = ["test_judge_worker_*.py", "test_judge_b6_*.py"]

TMP = Path(tempfile.mkdtemp(prefix="whomadethis-test-"))
BUTTONS_DIR = TMP / "variants"
(BUTTONS_DIR / "_template").mkdir(parents=True)
shutil.copy(Path(__file__).parent / "fixtures" / "buttons.yaml", BUTTONS_DIR / "_template")

os.environ["DDB_TABLE"] = f"cowrite-test-{uuid.uuid4().hex[:8]}"
os.environ.setdefault("DDB_ENDPOINT_URL", "http://localhost:8001")
os.environ["BUTTONS_LOCAL_DIR"] = str(BUTTONS_DIR)
os.environ["DATA_LOCAL_DIR"] = str(TMP / "blobs")
os.environ["AI_RATE_PER_MIN"] = "100000"
os.environ["AI_RATE_PER_DAY"] = "100000"
os.environ.pop("TOKENS_LOCAL_JSON", None)
os.environ.pop("BEDROCK_MODEL_ID", None)
os.environ["RESEARCH_VIEWERS"] = "[]"
os.environ["APP_ENV"] = "local"

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.store import create_table_if_missing, get_client, table  # noqa: E402
from tests.helpers import Session  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def dynamodb_table():
    try:
        get_client().list_tables()
    except Exception as e:  # pragma: no cover - environment problem
        pytest.exit(
            f"DynamoDB Local is not reachable at {os.environ['DDB_ENDPOINT_URL']}. "
            f"Run `docker compose up -d` in server/. ({e})",
            returncode=1,
        )
    create_table_if_missing()
    yield
    get_client().delete_table(TableName=table())
    shutil.rmtree(TMP, ignore_errors=True)


@pytest.fixture
def buttons_dir() -> Path:
    return BUTTONS_DIR


@pytest.fixture
def anon() -> TestClient:
    return TestClient(app)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, headers={"Authorization": "Bearer dev-member1"})


@pytest.fixture
def sess(client: TestClient) -> Session:
    """A writing session of member1 with the lease taken."""
    return Session.create(client)


@pytest.fixture
def session_id(sess: Session) -> str:
    return sess.sid


@pytest.fixture(autouse=True)
def short_docs_can_submit(request, monkeypatch):
    """Most tests submit tiny documents. The 120-200 rule is tested with `real_submit_length`."""
    if "real_submit_length" not in request.keywords:
        monkeypatch.setattr("app.protocols.SUBMIT_CHARS", (1, 2000))


def pytest_collection_modifyitems(config, items):
    """`real_size` (M6 real-size B6 packets) runs only when asked for: `pytest -m real_size`."""
    if "real_size" in (config.getoption("markexpr") or ""):
        return
    skip = pytest.mark.skip(reason="opt-in: pytest -m real_size")
    for item in items:
        if "real_size" in item.keywords:
            item.add_marker(skip)
