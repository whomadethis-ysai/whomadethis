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
