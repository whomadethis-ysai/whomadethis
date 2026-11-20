import uuid

from app import blobs
from app.store import ai_req_sk, get_client, get_item, key, table
from scripts.reconcile import report
from tests.test_ai import _crash


def test_report_only_by_default_then_apply(sess, capsys):
    rid = str(uuid.uuid4())
    sess.ai(request_id=rid)
    _crash(sess, rid)

    assert report() == 0
    assert f"{rid} (would become failed)" in capsys.readouterr().out
    assert get_item("member1", ai_req_sk(sess.sid, rid))["status"]["S"] == "processing"

    assert report(apply=True) == 0
    assert f"{rid} -> failed" in capsys.readouterr().out
    assert get_item("member1", ai_req_sk(sess.sid, rid))["status"]["S"] == "failed"


def test_large_ai_text_blob_is_not_an_orphan(sess, capsys):
    rid = str(uuid.uuid4())
    sess.ai(request_id=rid)
    attrs = blobs.text_attr("member1", sess.sid, rid, "req", "rendered_prompt", "가" * 30_000)
    blob_key = attrs["rendered_prompt_s3_key"]["S"]
    get_client().update_item(
        TableName=table(),
        Key=key("member1", ai_req_sk(sess.sid, rid)),
        # As a real offloaded REQ: blob reference and its hash, no inline text.
        UpdateExpression="SET rendered_prompt_s3_key = :k, rendered_prompt_sha256 = :h "
        "REMOVE rendered_prompt",
        ExpressionAttributeValues={
            ":k": attrs["rendered_prompt_s3_key"],
            ":h": attrs["rendered_prompt_sha256"],
        },
    )
    stray = blobs.ai_text_key("member1", sess.sid, str(uuid.uuid4()), "req")
    blobs.put_json(stray, {"rendered_prompt": "nobody points here"})

    report()
    out = capsys.readouterr().out
    assert blob_key not in out
    assert stray in out


def _result(sid: str, status: str = "verified") -> dict:
    return {
        "session_id": sid,
        "member_id": "member1",
        "status": status,
        "first_mismatch_seq": None if status == "verified" else 3,
        "checked_snapshots": [0, 2],
        "reason": None if status == "verified" else "final document hash differs",
    }


def _apply(tmp_path, result: dict) -> dict:
    import json

    from app.store import meta_sk
    from scripts.reconcile import apply_verification

    folder = tmp_path / "results"
    folder.mkdir(exist_ok=True)
    (folder / f"{result['session_id']}.json").write_text(json.dumps(result, indent=2))
    assert apply_verification(folder) == 0
    return get_item("member1", meta_sk(result["session_id"]))


def test_apply_verification_stores_the_result_as_replay_checked(sess, tmp_path):
    import json

    for status in ("verified", "failed"):
        result = _result(sess.sid, status)
        meta = _apply(tmp_path, result)
        assert meta["replay_status"]["S"] == status
        assert meta["replay_checked"]["S"] == json.dumps(result, ensure_ascii=False)
    assert meta["integrity_flags"]["SS"] == ["replay_failed"]


def test_apply_verification_keeps_protocol_audit_out_of_replay_checked(sess, tmp_path):
    """verify-sessions adds protocol_audit (item 6b); replay_checked keeps its old shape and
    nothing new is stored until reconcile records audits on purpose (item 6c)."""
    import json

    audit = {
        "protocol": "keyword-chapter-v1",
        "status": "failed",
        "reason": "duplicate ratings",
        "evidence_schema": "chapter-evidence-v2",
        "checks": {
            "manifest": True,
            "evidence_sha256": True,
            "coverage": True,
            "ratings": False,
            "blob": None,
        },
    }
    result = _result(sess.sid)
    meta = _apply(tmp_path, {**result, "protocol_audit": audit})
    assert meta["replay_checked"]["S"] == json.dumps(result, ensure_ascii=False)
    assert "integrity_flags" not in meta
    assert not any(k.startswith("protocol_audit") for k in meta)
