"""Shared research dashboard snapshot (contract 2.23.0, app/routes/research.py): who may read
it, what a missing, oversized or unreadable snapshot answers, and that the stored bytes come
back untouched. The S3 paths use boto3's Stubber; nothing here reaches AWS."""

import io
import json
import logging
import subprocess
import sys
from pathlib import Path

import boto3
import pytest
from botocore.response import StreamingBody
from botocore.stub import Stubber

from app import aws, blobs, store
from app.config import Settings, get_settings
from app.routes import research
from tests.test_aws import RENDER_OUTPUTS

URL = "/api/v1/research/dashboard"
KEY = "research/dashboard/snapshot.json"
# Not canonical JSON on purpose: key order, spacing, a non-ASCII escape next to raw UTF-8 and
# a trailing newline all have to survive.
RAW = (
    '{ "schema": "research-dashboard-share-v1",\n'
    '  "tier": "aggregate", "labels": {"b": "\\uc9d1\\uacc4", "a": "집계"},\n'
    '  "strata": [ ] }\n'
).encode()


def test_names_are_the_agreed_ones():
    assert research.SNAPSHOT_KEY == KEY
    assert research.MAX_SNAPSHOT_BYTES == 8 * 1024 * 1024
    assert {r.path: r.methods for r in research.router.routes} == {"/research/dashboard": {"GET"}}


@pytest.fixture
def viewers(monkeypatch):
    """RESEARCH_VIEWERS for this test."""

    def allow(*members: str) -> None:
        monkeypatch.setattr(get_settings(), "research_viewers", list(members))

    return allow


@pytest.fixture
def local_store(tmp_path, monkeypatch):
    """An empty DATA_LOCAL_DIR; call it with bytes to store the snapshot there."""
    monkeypatch.setattr(blobs, "root", lambda: tmp_path)

    def put(data: bytes) -> Path:
        path = tmp_path / KEY
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    return put


def _error(resp) -> tuple[int, str]:
    return resp.status_code, resp.json()["error"]["code"]


# --- who may read ----------------------------------------------------------------------


def test_needs_a_token(anon, viewers, local_store):
    viewers("member1")
    local_store(RAW)
    assert _error(anon.get(URL)) == (401, "unauthorized")
    assert _error(anon.get(URL, headers={"Authorization": "Bearer nope"})) == (401, "unauthorized")


@pytest.mark.parametrize("member", ["member1", "member2", "member3", "member4", "lead"])
def test_nobody_may_read_by_default(anon, local_store, member):
    local_store(RAW)
    assert get_settings().research_viewers == []
    resp = anon.get(URL, headers={"Authorization": f"Bearer dev-{member}"})
    assert _error(resp) == (403, "research_forbidden")
    assert resp.headers["X-Contract-Version"] == "2.25.0"


def test_a_member_outside_the_list_is_refused_before_the_store_is_read(
    client, anon, viewers, monkeypatch
):
    viewers("member4", "lead")

    def no_read(*_):
        raise AssertionError("the store was read for a member who may not view")

    monkeypatch.setattr(blobs, "read_bytes", no_read)
    assert _error(client.get(URL)) == (403, "research_forbidden")  # member1
    # Ids match exactly: no prefix, case or whitespace leniency.
    viewers("member", "Member1", "member10")
    assert _error(client.get(URL)) == (403, "research_forbidden")


def test_a_listed_member_gets_the_stored_bytes_as_they_are(client, anon, viewers, local_store):
    viewers("member1", "lead")
    local_store(RAW)
    for headers in ({}, {"Authorization": "Bearer dev-lead"}):
        resp = (client if not headers else anon).get(URL, headers=headers)
        assert resp.status_code == 200, resp.text
        assert resp.content == RAW
        assert resp.headers["content-type"] == "application/json"
        assert resp.headers["content-length"] == str(len(RAW))
        assert resp.headers["cache-control"] == "no-store"
        assert resp.headers["X-Contract-Version"] == "2.25.0"
    assert _error(anon.get(URL, headers={"Authorization": "Bearer dev-member2"})) == (
        403,
        "research_forbidden",
    )


def test_bytes_are_not_parsed(client, viewers, local_store):
    # Whatever the lead uploaded is what the page checks; the server never re-serialises it.
    viewers("member1")
    raw = b'\xef\xbb\xbf{"a":1,"a":2}  \r\n'
    local_store(raw)
    resp = client.get(URL)
    assert resp.status_code == 200 and resp.content == raw


# --- missing, too large, unreadable (local folder) ---------------------------------------


def test_no_snapshot_yet_is_404(client, viewers, local_store, caplog):
    viewers("member1")
    with caplog.at_level(logging.WARNING, logger="app.routes.research"):
        assert _error(client.get(URL)) == (404, "not_found")
    assert "not found" in caplog.text
    (local_store(RAW)).unlink()
    (blobs.root() / KEY).mkdir()  # a folder in its place is not a snapshot either
    assert _error(client.get(URL)) == (404, "not_found")


def test_snapshot_at_the_cap_is_served_and_one_byte_more_is_not(
    client, viewers, local_store, monkeypatch, caplog
):
    viewers("member1")
    monkeypatch.setattr(research, "MAX_SNAPSHOT_BYTES", 64)
    local_store(b"x" * 64)
    resp = client.get(URL)
    assert resp.status_code == 200 and resp.content == b"x" * 64
    local_store(b"x" * 65)
    with caplog.at_level(logging.ERROR, logger="app.routes.research"):
        resp = client.get(URL)
    assert _error(resp) == (503, "retry_later")
    assert "over the 64 byte cap (size: 65)" in caplog.text
    assert b"xxxx" not in resp.content


def test_an_oversized_local_file_is_never_read(tmp_path, monkeypatch):
    monkeypatch.setattr(blobs, "root", lambda: tmp_path)
    (tmp_path / "big.json").write_bytes(b"x" * 100)
    reads: list[int] = []
    real_open = Path.open

    class Spy(io.BufferedReader):
        def read(self, size=-1):
            reads.append(size)
            return super().read(size)

    monkeypatch.setattr(Path, "open", lambda self, mode="r": Spy(real_open(self, mode).detach()))
    with pytest.raises(blobs.BlobTooLarge) as e:
        blobs.read_bytes("big.json", 99)
    assert e.value.size == 100 and reads == []
    assert blobs.read_bytes("big.json", 100) == b"x" * 100
    assert reads == [101]  # bounded read, even when the size check passed


def test_a_local_read_error_is_503(client, viewers, local_store, monkeypatch):
    viewers("member1")
    local_store(RAW)

    def denied(self, mode="r"):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(Path, "open", denied)
    assert _error(client.get(URL)) == (503, "retry_later")


# --- the data bucket ---------------------------------------------------------------------


@pytest.fixture
def s3(monkeypatch):
    """DATA_BUCKET set, with a stubbed S3 client: any call other than the stubbed ones fails."""
    c = boto3.client(
        "s3", region_name="ap-northeast-2", aws_access_key_id="t", aws_secret_access_key="t"
    )
    stub = Stubber(c)
    stub.activate()
    monkeypatch.setattr(get_settings(), "data_bucket", "data-b")
    monkeypatch.setattr(aws, "client", lambda service: {"s3": c}[service])
    yield stub
    stub.assert_no_pending_responses()


class _Raw(io.BytesIO):
    """A response stream that records how much was asked of it."""

    def __init__(self, data: bytes, fail: Exception | None = None):
        super().__init__(data)
        self.asked: list[int | None] = []
        self.fail = fail

    def read(self, size=-1):
        self.asked.append(size)
        if self.fail:
            raise self.fail
        return super().read(size)


def _object(raw: _Raw, length: int | None) -> dict:
    out = {"Body": StreamingBody(raw, len(raw.getvalue()))}
    if length is not None:
        out["ContentLength"] = length
    return out


WHERE = {"Bucket": "data-b", "Key": KEY}


def test_snapshot_comes_from_the_data_bucket(client, viewers, s3):
    viewers("member1")
    raw = _Raw(RAW)
    s3.add_response("get_object", _object(raw, len(RAW)), WHERE)
    resp = client.get(URL)
    assert resp.status_code == 200, resp.text
    assert resp.content == RAW and resp.headers["content-type"] == "application/json"
    assert raw.closed


@pytest.mark.parametrize(
    ("code", "http"), [("NoSuchKey", 404), ("AccessDenied", 403), ("404", 404), ("403", 403)]
)
def test_missing_object_is_404_also_when_s3_says_access_denied(client, viewers, s3, code, http):
    # The task role has no s3:ListBucket, so a missing key reads as AccessDenied.
    viewers("member1")
    s3.add_client_error("get_object", service_error_code=code, http_status_code=http)
    assert _error(client.get(URL)) == (404, "not_found")


@pytest.mark.parametrize("code", ["InternalError", "SlowDown", "ServiceUnavailable"])
def test_bucket_outage_is_503(client, viewers, s3, code):
    viewers("member1")
    s3.add_client_error("get_object", service_error_code=code, http_status_code=500)
    assert _error(client.get(URL)) == (503, "retry_later")


def test_a_failed_body_read_is_503(client, viewers, s3):
    viewers("member1")
    raw = _Raw(RAW, fail=ConnectionResetError("reset"))
    s3.add_response("get_object", _object(raw, len(RAW)), WHERE)
    assert _error(client.get(URL)) == (503, "retry_later")
    assert raw.closed


def test_an_oversized_object_is_never_loaded(client, viewers, s3, caplog):
    viewers("member1")
    size = research.MAX_SNAPSHOT_BYTES + 1
    raw = _Raw(b"{}")
    s3.add_response("get_object", _object(raw, size), WHERE)
    with caplog.at_level(logging.ERROR, logger="app.routes.research"):
        assert _error(client.get(URL)) == (503, "retry_later")
    assert raw.asked == [] and raw.closed  # refused on the reported size alone
    assert f"over the {research.MAX_SNAPSHOT_BYTES} byte cap (size: {size})" in caplog.text
    # Exactly at the cap is fine.
    s3.add_response("get_object", _object(_Raw(b"{}"), research.MAX_SNAPSHOT_BYTES), WHERE)
    assert client.get(URL).status_code == 200


def test_the_read_is_bounded_without_a_reported_size(client, viewers, s3, monkeypatch):
    viewers("member1")
    monkeypatch.setattr(research, "MAX_SNAPSHOT_BYTES", 16)
    raw = _Raw(b"y" * 1000)
    s3.add_response("get_object", _object(raw, None), WHERE)
    assert _error(client.get(URL)) == (503, "retry_later")
    assert raw.asked == [17]


# --- read only -----------------------------------------------------------------------------


def _tree(folder: Path) -> dict:
    return {
        p.relative_to(folder).as_posix(): (p.stat().st_mtime_ns, p.stat().st_size)
        for p in sorted(folder.rglob("*"))
    }


@pytest.mark.parametrize("state", ["allowed", "forbidden", "missing", "too_large"])
def test_the_route_never_writes(client, viewers, local_store, monkeypatch, state):
    viewers(*(() if state == "forbidden" else ("member1",)))
    if state != "missing":
        local_store(RAW)
    if state == "too_large":
        monkeypatch.setattr(research, "MAX_SNAPSHOT_BYTES", 8)

    def no_write(*_, **__):
        raise AssertionError("the research dashboard route must not write or use the table")

    monkeypatch.setattr(blobs, "put_json", no_write)
    monkeypatch.setattr(store, "get_client", no_write)
    before = _tree(blobs.root())
    expected = {"allowed": 200, "forbidden": 403, "missing": 404, "too_large": 503}
    assert client.get(URL).status_code == expected[state]
    assert _tree(blobs.root()) == before


def test_the_bucket_only_sees_one_get(client, viewers, s3):
    # The stub answers get_object once; a put, head or list would fail the request.
    viewers("member1")
    s3.add_response("get_object", _object(_Raw(RAW), len(RAW)), WHERE)
    assert client.get(URL).status_code == 200


@pytest.mark.parametrize("method", ["post", "put", "delete", "patch"])
def test_only_get_is_routed(client, viewers, method):
    viewers("member1")
    assert getattr(client, method)(URL).status_code == 405


# --- RESEARCH_VIEWERS (config) -----------------------------------------------------------


def _settings(monkeypatch, value: str | None) -> Settings:
    if value is None:
        monkeypatch.delenv("RESEARCH_VIEWERS", raising=False)
    else:
        monkeypatch.setenv("RESEARCH_VIEWERS", value)
    return Settings(_env_file=None)


def test_research_viewers_default_to_nobody(monkeypatch):
    assert _settings(monkeypatch, None).research_viewers == []
    assert _settings(monkeypatch, "[]").research_viewers == []


def test_research_viewers_are_a_json_list_of_member_ids(monkeypatch):
    assert _settings(monkeypatch, '["member2", "lead"]').research_viewers == ["member2", "lead"]


@pytest.mark.parametrize(
    "value",
    [
        "",
        "member1",
        "member1,member2",
        '"member1"',
        '{"member1": true}',
        "[1]",
        '["member1", null]',
        '[""]',
        '["  "]',
        '[" member1"]',
        '[["member1"]]',
    ],
)
def test_bad_research_viewers_stop_the_server_at_startup(monkeypatch, value):
    with pytest.raises(ValueError):
        _settings(monkeypatch, value)


# --- deploy files ------------------------------------------------------------------------------

BACKEND = Path(__file__).resolve().parents[1]
IMAGE = RENDER_OUTPUTS["task_settings"]["ecr_repository_url"] + ":abc123"


def _env_of(taskdef: dict) -> dict:
    return {e["name"]: e["value"] for e in taskdef["containerDefinitions"][0]["environment"]}


def test_taskdef_renders_research_viewers(monkeypatch):
    from scripts import render_taskdef

    values = render_taskdef.values_from("pilot", RENDER_OUTPUTS, IMAGE, "abc123", "")
    assert _env_of(render_taskdef.render(values))["RESEARCH_VIEWERS"] == "[]"  # nobody
    for env, model in (("pilot", ""), ("study", "deepseek.v3.2")):
        viewers = '[ "member2",\n"member4" ]'
        values = render_taskdef.values_from(
            env, RENDER_OUTPUTS, IMAGE, "abc123", model, research_viewers=viewers
        )
        rendered = _env_of(render_taskdef.render(values))["RESEARCH_VIEWERS"]
        assert rendered == '["member2","member4"]'
        # What the task definition carries is what the server accepts at startup.
        assert _settings(monkeypatch, rendered).research_viewers == ["member2", "member4"]


@pytest.mark.parametrize(
    "value", ["", "member1", '"member1"', '{"member1": 1}', "[1]", '[""]', '["member1 "]']
)
def test_render_refuses_bad_research_viewers(value):
    from scripts import render_taskdef

    with pytest.raises(SystemExit, match="--research-viewers: RESEARCH_VIEWERS"):
        render_taskdef.values_from(
            "pilot", RENDER_OUTPUTS, IMAGE, "abc123", "", research_viewers=value
        )


def _render_cli(tmp_path, *extra: str) -> subprocess.CompletedProcess:
    """The deploy job's call: plain python3 without the project's packages (-S)."""
    outputs = tmp_path / "outputs.json"
    outputs.write_text(json.dumps(RENDER_OUTPUTS))
    script = BACKEND / "scripts" / "render_taskdef.py"
    args = ["--env", "pilot", "--outputs", str(outputs), "--image", IMAGE, "--git-sha", "abc123"]
    return subprocess.run(
        [sys.executable, "-S", str(script), *args, *extra], capture_output=True, text=True
    )


def test_render_cli_takes_research_viewers(tmp_path):
    done = _render_cli(tmp_path)
    assert done.returncode == 0, done.stderr
    assert _env_of(json.loads(done.stdout))["RESEARCH_VIEWERS"] == "[]"
    done = _render_cli(tmp_path, "--research-viewers", '["member4"]')
    assert done.returncode == 0, done.stderr
    assert _env_of(json.loads(done.stdout))["RESEARCH_VIEWERS"] == '["member4"]'
    done = _render_cli(tmp_path, "--research-viewers", "member4")
    assert done.returncode != 0 and "--research-viewers" in done.stderr and done.stdout == ""


def test_deploy_workflow_passes_research_viewers_on_every_render():
    text = (BACKEND.parents[1] / ".github/workflows/backend-deploy.yml").read_text()
    renders = text.count("scripts/render_taskdef.py --env pilot")
    assert renders == 2
    assert text.count('--research-viewers "$RESEARCH_VIEWERS"') == renders
    # Unset or empty repository variable -> [] (nobody), never an empty string.
    assert text.count("RESEARCH_VIEWERS: ${{ vars.PILOT_RESEARCH_VIEWERS || '[]' }}") == 4
