"""export: AI texts over 64 KB come back from the blob store into ai.jsonl (SPEC 5.11, 6.2)."""

import json
import uuid

import pytest

from app import blobs
from app.store import ai_res_sk, get_client, key, n, s, table
from scripts.export import export

BIG = "가" * 30_000  # 90 KB in UTF-8, over blobs.AI_TEXT_LIMIT


def _put_big_res(sid: str) -> str:
    rid = str(uuid.uuid4())
    get_client().put_item(
        TableName=table(),
        Item={
            **key("member1", ai_res_sk(sid, rid, 1)),
            **blobs.text_attr("member1", sid, rid, "res-1", "raw", BIG),
            "model_id": s("mock"),
            "latency_ms": n(0),
            "created_at": s("2026-11-15T00:00:00.000Z"),
        },
    )
    return rid


@pytest.fixture
def broken_res(sess):
    """A big RES whose blob the test breaks; removed afterwards, because every later export
    in this test run scans the same table."""
    rid = _put_big_res(sess.sid)
    yield rid
    get_client().delete_item(TableName=table(), Key=key("member1", ai_res_sk(sess.sid, rid, 1)))


def _ai_lines(out, sid):
    return [
        json.loads(line) for line in (out / "member1" / sid / "ai.jsonl").read_text().splitlines()
    ]


def test_large_ai_text_is_restored_in_the_export(sess, tmp_path):
    rid = _put_big_res(sess.sid)
    export(tmp_path)
    res = next(r for r in _ai_lines(tmp_path, sess.sid) if r["SK"].endswith(f"{rid}#RES#1"))
    assert res["raw"] == BIG
    assert res["raw_s3_key"] and res["raw_sha256"]  # references stay


def test_a_changed_ai_blob_stops_the_export(sess, broken_res, tmp_path):
    rid = broken_res
    blob_key = blobs.ai_text_key("member1", sess.sid, rid, "res-1")
    blobs.put_json(blob_key, {"raw": BIG + "!"})
    with pytest.raises(RuntimeError, match="does not match its hash"):
        export(tmp_path / "out")


def test_a_missing_ai_blob_stops_the_export(sess, broken_res, tmp_path):
    rid = broken_res
    (blobs.root() / blobs.ai_text_key("member1", sess.sid, rid, "res-1")).unlink()
    with pytest.raises(FileNotFoundError):
        export(tmp_path / "out")
