import json
import uuid

from app import blobs
from app.hashing import event_content_sha256
from app.routes.events import chunk_groups
from app.store import ai_req_sk, event_sk, get_client, get_item, key, meta_sk, table
from tests.helpers import make_event


def flags(sid: str) -> list[str]:
    meta = get_item("member1", meta_sk(sid))
    return sorted(meta.get("integrity_flags", {}).get("SS", []))


def test_contiguous_batches_are_stored(sess):
    sid = sess.sid
    assert sess.post_events(0, [make_event(sid, s) for s in (1, 2, 3)]).json() == {"last_seq": 3}
    assert sess.post_events(3, [make_event(sid, s) for s in (4, 5)]).json() == {"last_seq": 5}


def test_resending_the_same_batch_succeeds(sess):
    batch = [make_event(sess.sid, s) for s in (1, 2)]
    assert sess.post_events(0, batch).json() == {"last_seq": 2}
    resp = sess.post_events(0, batch)
    assert resp.status_code == 200
    assert resp.json() == {"last_seq": 2}
    assert flags(sess.sid) == []


def test_resend_of_a_stored_batch_extends_the_lease_too(sess):
    """The SDK counts every accepted batch as a lease extension (editor SPEC 5.5)."""
    from app.store import now_iso

    batch = [make_event(sess.sid, s) for s in (1, 2)]
    assert sess.post_events(0, batch).status_code == 200
    soon = now_iso(2)
    get_client().update_item(
        TableName=table(),
        Key=key("member1", meta_sk(sess.sid)),
        UpdateExpression="SET lease_until = :u",
        ExpressionAttributeValues={":u": {"S": soon}},
    )
    assert sess.post_events(0, batch).json() == {"last_seq": 2}  # re-send after a lost answer
    until = get_item("member1", meta_sk(sess.sid))["lease_until"]["S"]
    assert until > now_iso(50)


def test_partially_stored_batch_writes_only_the_rest(sess):
    events = [make_event(sess.sid, s) for s in (1, 2, 3, 4)]
    assert sess.post_events(0, events[:2]).json() == {"last_seq": 2}
    assert sess.post_events(0, events).json() == {"last_seq": 4}


def test_different_event_at_stored_seq_is_a_conflict(sess):
    assert sess.post_events(0, [make_event(sess.sid, 1)]).status_code == 200
    resp = sess.post_events(0, [make_event(sess.sid, 1)])  # new event_id
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "seq_conflict"
    assert flags(sess.sid) == ["seq_conflict"]


def test_missing_events_before_batch_is_a_gap(sess):
    assert sess.post_events(0, [make_event(sess.sid, 1)]).status_code == 200
    resp = sess.post_events(3, [make_event(sess.sid, 4)])
    assert resp.status_code == 409
    body = resp.json()["error"]
    assert body["code"] == "seq_gap"
    assert body["details"] == {"expected_base_seq": 1}


def test_non_contiguous_seq_in_batch_is_rejected(sess):
    resp = sess.post_events(0, [make_event(sess.sid, 1), make_event(sess.sid, 3)])
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_request"


def test_more_than_90_events_is_rejected(sess):
    events = [make_event(sess.sid, s) for s in range(1, 92)]
    assert sess.post_events(0, events).status_code == 400


def test_unknown_type_and_float_payload_are_rejected(sess):
    sid = sess.sid
    assert sess.post_events(0, [make_event(sid, 1, "typing")]).status_code == 400
    bad = make_event(sid, 1, payload={"steps": [], "x": 1})
    bad["payload"]["x"] = 1.5
    assert sess.post_events(0, [bad]).status_code == 400
    custom = make_event(sid, 1, "x_my_event", payload={"a": 1})
    assert sess.post_events(0, [custom]).status_code == 200


def test_content_hash_mismatch_is_rejected(sess):
    event = make_event(sess.sid, 1)
    event["payload"] = {"steps": [{"stepType": "replace", "changed": True}]}
    resp = sess.post_events(0, [event])
    assert resp.status_code == 400
    assert "content_sha256" in resp.json()["error"]["message"]


def test_stored_event_keeps_content_hash(sess):
    event = make_event(sess.sid, 1)
    sess.post_events(0, [event])
    doc = sess.client.get(f"{sess.url}/doc").json()
    assert doc["events"] == [event]
    assert doc["snapshot_seq"] == 0


def test_large_payload_goes_to_blob_store(sess):
    event = make_event(sess.sid, 1, payload={"steps": [], "pad": "가나다라" * 9000})  # ~100 KB
    small = make_event(sess.sid, 2)
    assert sess.post_events(0, [event, small]).status_code == 200
    item = get_item("member1", event_sk(sess.sid, 1))
    assert "payload" not in json.loads(item["event"]["S"])
    blob_key = item["payload_s3_key"]["S"]
    assert blob_key.startswith(f"blobs/events/member1/{sess.sid}/1-")
    assert blobs.exists(blob_key)
    assert "payload_s3_key" not in get_item("member1", event_sk(sess.sid, 2))

    stored = sess.client.get(f"{sess.url}/doc?from_start=true").json()["events"]
    assert stored == [event, small]
    assert event_content_sha256(stored[0]) == event["content_sha256"]
    # A re-send (lost response) is idempotent: same blob key, 200.
    assert sess.post_events(0, [event, small]).json() == {"last_seq": 2}


def test_large_custom_payload_is_rejected(sess):
    event = make_event(sess.sid, 1, "x_note", payload={"pad": "a" * (9 * 1024)})
    assert sess.post_events(0, [event]).status_code == 400


def test_chunk_groups_splits_by_ops_and_size():
    groups = [
        [{"Put": {"i": i}}] + [{"Update": {"i": i}}] * (1 if i % 6 == 0 else 0) for i in range(90)
    ]
    chunks = chunk_groups(groups)
    assert sum(len(g) for g in groups) + 1 > 100
    assert len(chunks) == 2
    assert [g for c in chunks for g in c] == groups  # seq order kept, groups never split
    assert all(sum(len(g) for g in c) <= 99 for c in chunks)
    by_size = chunk_groups([[{"x": "a" * 100}]] * 10, max_bytes=350)
    assert [len(c) for c in by_size] == [3, 3, 3, 1]


def test_batch_needing_over_100_writes_is_split(sess):
    # 15 pending suggestions written directly (the API allows only one at a time).
    sug_ids = [str(uuid.uuid4()) for _ in range(15)]
    for sug_id in sug_ids:
        get_client().put_item(
            TableName=table(),
            Item={
                **key("member1", ai_req_sk(sess.sid, sug_id)),
                "status": {"S": "pending"},
                "base_seq": {"N": "0"},
                "proposed_sha256": {"S": "0" * 64},
            },
        )
    events = []
    for seq in range(1, 91):
        if seq % 6 == 0:
            payload = {"suggestion_id": sug_ids[seq // 6 - 1], "base_seq": 0}
            payload["proposed_sha256"] = "0" * 64
            events.append(make_event(sess.sid, seq, "ai_reject", payload))
        else:
            events.append(make_event(sess.sid, seq))
    assert sess.post_events(0, events).json() == {"last_seq": 90}
    stored = sess.client.get(f"{sess.url}/doc?from_start=true").json()["events"]
    assert stored == events
    for sug_id in sug_ids:
        assert get_item("member1", ai_req_sk(sess.sid, sug_id))["status"]["S"] == "rejected"
    assert flags(sess.sid) == []


def test_event_for_another_session_is_rejected(sess):
    assert sess.post_events(0, [make_event(str(uuid.uuid4()), 1)]).status_code == 400


def test_unknown_session_is_not_found(client):
    sid = str(uuid.uuid4())
    resp = client.post(
        f"/api/v1/sessions/{sid}/events",
        json={"client_id": str(uuid.uuid4()), "base_seq": 0, "events": [make_event(sid, 1)]},
    )
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_events_need_the_lease(sess):
    other = str(uuid.uuid4())
    resp = sess.post_events(0, [make_event(sess.sid, 1)], client_id=other)
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "lease_held"


def test_stale_tab_without_lease_gets_lease_held_not_a_conflict(sess):
    """A tab back from offline, after another tab took the lease and wrote the same seqs."""
    stale = sess.client_id
    other = str(uuid.uuid4())
    get_client().update_item(  # the stale tab's lease ran out; another tab takes it
        TableName=table(),
        Key=key("member1", meta_sk(sess.sid)),
        UpdateExpression="SET lease_until = :past",
        ExpressionAttributeValues={":past": {"S": "2020-01-01T00:00:00.000Z"}},
    )
    assert sess.lease(other).status_code == 200
    assert sess.post_events(0, [make_event(sess.sid, 1)], client_id=other).status_code == 200
    resp = sess.post_events(0, [make_event(sess.sid, 1)], client_id=stale)
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "lease_held"
    assert flags(sess.sid) == []


def test_client_recovery_sets_flag(sess):
    sess.send("client_recovery", {"reason": "queue_lost", "detail": "x"})
    assert flags(sess.sid) == ["client_recovery"]


def test_doc_from_start_returns_every_event(sess):
    batch = [make_event(sess.sid, s) for s in (1, 2)]
    assert sess.post_events(0, batch).status_code == 200
    full = sess.client.get(f"{sess.url}/doc?from_start=true").json()
    assert full["snapshot_seq"] == 0
    assert [e["seq"] for e in full["events"]] == [1, 2]
