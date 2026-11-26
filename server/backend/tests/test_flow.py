import hashlib
import json
import subprocess
import sys
from pathlib import Path

from app.metrics import compute_metrics
from app.store import get_item, survey_sk
from tests.helpers import doc_of, prov, resolution

AI_REV = prov("ai", "s1", "revision")
AI_SENT_EDITED = prov("ai", "s2", "sentence", edited=True)
HUMAN_AFTER = prov(after_ai=True)

FINAL_DOC = doc_of(
    [("가나 다라 ", prov()), ("새로운", AI_REV)],
    [("바", AI_SENT_EDITED), ("꿨", HUMAN_AFTER), ("다", AI_SENT_EDITED)],
)


def test_metrics_pure_function():
    events = [
        {"type": "human_input", "payload": {"chars": {"inserted": 6, "deleted": 1}}},
        {"type": "undo", "payload": {"chars": {"inserted": 2, "deleted": 1}}},
        {"type": "redo", "payload": {}},
        {"type": "paste_internal", "payload": {"chars": {"inserted": 3, "deleted": 0}}},
        {"type": "outline_copy", "payload": {"chars": {"inserted": 4, "deleted": 0}}},
    ]
    m = compute_metrics(FINAL_DOC, events, ["accepted", "rejected", "panel", "pending", "failed"])
    assert m["formula_version"] == "temp-2"
    assert m["text_source"]["human_pct"] == 62.5
    assert m["text_source"]["words"] == [
        {"text": "가나", "origin": "human"},
        {"text": "다라", "origin": "human"},
        {"text": "새로운", "origin": "ai", "stage": "revision"},
        {"text": "바꿨다", "origin": "ai_edited", "stage": "sentence"},
    ]
    assert m["residual"] == {"human_chars": 5, "ai_chars": 5}
    assert m["post_ai_edit"] == {"ai_chars_edited": 2, "human_chars_after_ai": 1}
    assert m["direct_edit"] == {"inserted_chars": 6, "deleted_chars": 1}
    assert m["history"] == {"undo_chars": 3, "redo_chars": 0}
    assert m["paste"] == {"internal_chars": 3}
    assert m["ai_suggestions"] == {
        "requested": 5, "accepted": 1, "rejected": 1, "dismissed": 0, "empty": 0, "stale": 0,
        "failed": 1, "abandoned": 1, "panel": 1, "accept_rate": 0.5,
    }  # fmt: skip
    assert m["by_stage"] == {
        "ai_chars": {"idea": 0, "structure": 0, "sentence": 2, "revision": 3},
        "panel_responses": 1,
        "outline_copies": 1,
    }


def test_metrics_empty_doc():
    m = compute_metrics({"type": "doc", "content": [{"type": "paragraph"}]}, [], [])
    assert m["text_source"]["human_pct"] is None
    assert m["ai_suggestions"]["accept_rate"] is None


def test_pre_metrics_post_flow(sess, tmp_path):
    c = sess.client
    sess.send("human_input", {"steps": [], "chars": {"inserted": 6, "deleted": 1}})
    sug = sess.ai().json()
    sess.send("ai_accept", resolution("ai_accept", sug))
    assert sess.ai("outline", selection=None, selection_sha256=None).status_code == 200
    rej = sess.ai().json()
    sess.send("ai_reject", resolution("ai_reject", rej))
    assert sess.submit(FINAL_DOC, text="가나 다라 새로운\n바꿨다").status_code == 200

    pre = {"self_pct": 70, "reason": "대부분 내가"}
    assert c.post(f"{sess.url}/survey/pre", json=pre).json() == {"status": "pre_done"}
    m = c.get(f"{sess.url}/metrics").json()
    assert m["verification"] == "unverified"
    assert m["text_source"]["human_pct"] == 62.5
    assert m["direct_edit"]["inserted_chars"] == 6
    assert m["ai_suggestions"]["requested"] == 3
    assert m["ai_suggestions"]["accept_rate"] == 0.5
    assert m["by_stage"]["panel_responses"] == 1
    state = c.get(sess.url).json()
    assert state["status"] == "revealed"
    assert state["metrics_first_served_at"] and state["pre_submitted_at"]
    assert c.get(f"{sess.url}/metrics").json() == m  # stored value

    post = {
        "changed": False, "new_pct": 60, "reason": "다시 보니", "liked": "좋음", "disliked": "",
        "results_shown_at": "2026-11-08T10:00:00.000+09:00",
    }  # fmt: skip
    assert c.post(f"{sess.url}/survey/post", json=post).json() == {"status": "post_done"}
    pre = json.loads(get_item("member1", survey_sk(sess.sid, "PRE"))["survey"]["S"])
    assert "author_claim" not in pre
    assert "author_claim_changed_computed" not in pre
    stored = json.loads(get_item("member1", survey_sk(sess.sid, "POST"))["survey"]["S"])
    assert "author_claim" not in stored
    assert "author_claim_changed_computed" not in stored
    assert stored["changed_computed"] is True and stored["changed"] is False
    assert c.get(sess.url).json()["post_submitted_at"]
    assert c.get(f"{sess.url}/metrics").status_code == 200

    # Export the whole table and check the session folder and manifest.
    out = tmp_path / "export"
    backend = Path(__file__).resolve().parents[1]
    subprocess.run(
        [sys.executable, "-m", "scripts.export", "--out", str(out)], check=True, cwd=backend
    )
    folder = out / "member1" / sess.sid
    meta = json.loads((folder / "meta.json").read_text())
    assert meta["final_seq"] == 3 and len(meta["final_doc_sha256"]) == 64
    assert len((folder / "events.jsonl").read_text().splitlines()) == 3
    assert (folder / "snapshots" / "0.json").exists() and (folder / "snapshots" / "3.json").exists()
    assert len((folder / "ai.jsonl").read_text().splitlines()) == 6  # 3 REQ + 3 RES
    assert json.loads((folder / "surveys.json").read_text())["pre"]["self_pct"] == 70
    assert json.loads((folder / "metrics.json").read_text())["text_source"]["human_pct"] == 62.5
    manifest = json.loads((out / "manifest.json").read_text())
    assert f"member1/{sess.sid}/meta.json" in manifest["files"]

    # Apply a verification result: dry run first, then --yes against the export's anchor.
    results = tmp_path / "results"
    results.mkdir()
    (results / "a.json").write_text(
        json.dumps(
            {
                "session_id": sess.sid,
                "member_id": "member1",
                "status": "failed",
                "first_mismatch_seq": 2,
                "checked_snapshots": 2,
                "provenance": {
                    "export_manifest_sha256": hashlib.sha256(
                        (out / "manifest.json").read_bytes()
                    ).hexdigest(),
                    "session": {
                        f: meta[f] for f in ("status", "final_seq", "last_seq", "final_doc_sha256")
                    },
                    "verifier": {
                        "tool": "verify-sessions",
                        "version": 2,
                        "sdk_version": "0.1.0",
                        "git_sha": None,
                        "git_dirty": None,
                    },
                },
            }
        )  # fmt: skip
    )
    apply = [sys.executable, "-m", "scripts.reconcile", "--apply-verification", str(results)]
    dry = subprocess.run(apply, check=True, cwd=backend, capture_output=True, text=True)
    assert "would write unverified -> failed" in dry.stdout
    assert c.get(sess.url).json()["replay_status"] == "unverified"
    subprocess.run(apply + ["--yes", "--export", str(out)], check=True, cwd=backend)
    state = c.get(sess.url).json()
    assert state["replay_status"] == "failed"
    assert "replay_failed" in state["integrity_flags"]
    assert c.get(f"{sess.url}/metrics").json()["verification"] == "failed"
