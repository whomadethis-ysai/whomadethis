from app.store import ai_req_sk, aiactive_sk, get_item, meta_sk
from tests.helpers import make_event, resolution


def req_status(sess, sug_id):
    return get_item("member1", ai_req_sk(sess.sid, sug_id))["status"]["S"]


def flags(sess):
    return sorted(get_item("member1", meta_sk(sess.sid)).get("integrity_flags", {}).get("SS", []))


def test_accept_resolves_suggestion(sess):
    sess.send()
    sug = sess.ai().json()
    sess.send("ai_accept", resolution("ai_accept", sug))
    assert req_status(sess, sug["suggestion_id"]) == "accepted"
    assert get_item("member1", aiactive_sk(sess.sid)) is None
    assert flags(sess) == []
    assert sess.ai().status_code == 200  # slot is free again


def test_reject_and_stale(sess):
    sug = sess.ai().json()
    sess.send("ai_reject", resolution("ai_reject", sug))
    assert req_status(sess, sug["suggestion_id"]) == "rejected"
    sug2 = sess.ai().json()
    sess.send()  # doc changed; stale is still a valid resolution
    sess.send("ai_stale", resolution("ai_stale", sug2))
    assert req_status(sess, sug2["suggestion_id"]) == "stale"
    assert flags(sess) == []


def test_double_accept_in_one_batch_is_a_conflict(sess):
    sug = sess.ai().json()
    events = [
        make_event(sess.sid, 1, "ai_accept", resolution("ai_accept", sug)),
        make_event(sess.sid, 2, "ai_accept", resolution("ai_accept", sug)),
    ]
    assert sess.post_events(0, events).status_code == 200
    assert req_status(sess, sug["suggestion_id"]) == "accepted"
    assert flags(sess) == ["ai_conflict"]


def test_second_accept_later_is_a_conflict(sess):
    sug = sess.ai().json()
    sess.send("ai_accept", resolution("ai_accept", sug))
    sess.send("ai_accept", resolution("ai_accept", sug))
    assert req_status(sess, sug["suggestion_id"]) == "accepted"
    assert flags(sess) == ["ai_conflict"]


def test_human_input_before_accept_is_a_conflict(sess):
    sug = sess.ai().json()
    sess.send()  # committed doc change after base_seq
    sess.send("ai_accept", resolution("ai_accept", sug))
    assert req_status(sess, sug["suggestion_id"]) == "pending"
    assert flags(sess) == ["ai_conflict"]


def test_human_input_in_same_batch_before_accept_is_a_conflict(sess):
    sug = sess.ai().json()
    events = [
        make_event(sess.sid, 1),
        make_event(sess.sid, 2, "ai_accept", resolution("ai_accept", sug)),
    ]
    assert sess.post_events(0, events).status_code == 200
    assert req_status(sess, sug["suggestion_id"]) == "pending"
    assert flags(sess) == ["ai_conflict"]


def test_wrong_hash_is_a_conflict(sess):
    sug = sess.ai().json()
    sess.send("ai_accept", resolution("ai_accept", sug, proposed_sha256="0" * 64))
    assert req_status(sess, sug["suggestion_id"]) == "pending"
    assert flags(sess) == ["ai_conflict"]


def test_ai_error_marks_client_error(sess):
    sug = sess.ai().json()
    sess.send("ai_error", {"request_id": sug["suggestion_id"], "http_status": 0, "code": "network"})
    assert req_status(sess, sug["suggestion_id"]) == "client_error"
    assert get_item("member1", aiactive_sk(sess.sid)) is None
    assert flags(sess) == []
