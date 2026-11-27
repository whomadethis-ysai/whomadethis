"""scripts.verify_apply: export -> verify -> apply in a temporary folder that is always
deleted. The Node replay is replaced by a stub that writes results the way verify-sessions
does (status + provenance from meta.json); the real chain is run by hand (server/AGENTS.md)."""

import hashlib
import json
import shutil
from pathlib import Path

import pytest

from app.store import event_sk, get_client, get_item, key, meta_sk, table
from tests.helpers import Session, doc_of


def _fake_verify(
    seen: list[Path],
    failing: set[str],
    ai_failing: frozenset[str] = frozenset(),
    fast_input: frozenset[str] = frozenset(),
):
    def verify(export_dir: Path, results_dir: Path) -> int:
        seen.append(export_dir.parent)
        results_dir.mkdir()
        anchor = hashlib.sha256((export_dir / "manifest.json").read_bytes()).hexdigest()
        for meta_path in export_dir.glob("*/*/meta.json"):
            meta = json.loads(meta_path.read_text())
            if not meta.get("final_doc_sha256"):
                continue
            sid = meta["session_id"]
            status = "failed" if sid in failing else "verified"
            result = {
                "session_id": sid,
                "member_id": meta["member_id"],
                "status": status,
                "first_mismatch_seq": None,
                "checked_snapshots": [],
                "reason": None,
                "protocol_audit": None,
                "ai_audit": {
                    "version": 1,
                    "status": "failed" if sid in ai_failing else "verified",
                    "reason": "pairing: x" if sid in ai_failing else None,
                },
                "input_audit": {
                    "version": 1,
                    "is_test": sid in fast_input,
                    "automatic_suspect": sid in fast_input,
                },
                "provenance": {
                    "export_manifest_sha256": anchor,
                    "session": {
                        f: meta.get(f)
                        for f in ("status", "final_seq", "last_seq", "final_doc_sha256")
                    },
                    "verifier": {
                        "tool": "verify-sessions",
                        "version": 2,
                        "sdk_version": "0.1.0",
                        "git_sha": "0" * 40,
                        "git_dirty": False,
                    },
                },
            }
            (results_dir / f"{sid}.json").write_text(json.dumps(result))
        return 1 if failing or ai_failing else 0

    return verify


def _submit(client) -> Session:
    sess = Session.create(client)
    sess.send()
    assert sess.submit(doc_of([("글", None)])).status_code == 200
    return sess


def test_verify_apply_dry_run_then_yes_and_deletes_the_folder(client, monkeypatch, capsys):
    from scripts import verify_apply

    good, bad = _submit(client), _submit(client)
    Session.create(client)  # writing: exported, not checked
    seen: list[Path] = []
    monkeypatch.setattr(verify_apply, "verify", _fake_verify(seen, {bad.sid}))

    assert verify_apply.main(["--env", "local"]) == 0
    out = capsys.readouterr().out
    assert f"member1 {good.sid}: would write unverified -> verified" in out
    assert f"member1 {bad.sid}: would write unverified -> failed" in out
    assert "Temporary folder deleted." in out
    assert get_item("member1", meta_sk(good.sid))["replay_status"]["S"] == "unverified"
    assert not seen[0].exists()

    assert verify_apply.main(["--env", "local", "--yes"]) == 0
    assert get_item("member1", meta_sk(good.sid))["replay_status"]["S"] == "verified"
    assert get_item("member1", meta_sk(bad.sid))["replay_status"]["S"] == "failed"
    assert not seen[1].exists()

    assert verify_apply.main(["--env", "local"]) == 0
    out = capsys.readouterr().out
    # Other tests' sessions share the table, so check this run's lines, not totals.
    assert f"member1 {good.sid}: already verified" in out
    assert f"member1 {bad.sid}: already failed" in out


def test_verify_apply_reports_ai_audit_failures_and_still_records_the_replay(
    client, monkeypatch, capsys
):
    """An AI audit failure (check S9) is counted in the summary; the replay status is
    recorded as usual and ai_audit stays out of replay_checked."""
    from scripts import verify_apply

    sess = _submit(client)
    monkeypatch.setattr(verify_apply, "verify", _fake_verify([], set(), frozenset({sess.sid})))
    assert verify_apply.main(["--env", "local", "--yes"]) == 0
    out = capsys.readouterr().out
    assert "AI audit failed 1;" in out
    meta = get_item("member1", meta_sk(sess.sid))
    assert meta["replay_status"]["S"] == "verified"
    assert "ai_audit" not in json.loads(meta["replay_checked"]["S"])


def test_verify_apply_counts_input_marks_without_failing(client, monkeypatch, capsys):
    """Fast input and test sessions (check S11) are marks: counted in the summary, the exit
    code and the recorded replay status stay as they are, input_audit is not recorded."""
    from scripts import verify_apply

    sess = _submit(client)
    monkeypatch.setattr(
        verify_apply, "verify", _fake_verify([], set(), fast_input=frozenset({sess.sid}))
    )
    assert verify_apply.main(["--env", "local", "--yes"]) == 0
    out = capsys.readouterr().out
    assert "marked fast input 1, test session 1)" in out
    meta = get_item("member1", meta_sk(sess.sid))
    assert meta["replay_status"]["S"] == "verified"
    assert "input_audit" not in json.loads(meta["replay_checked"]["S"])


def test_verify_apply_deletes_the_folder_when_verify_stops(client, monkeypatch):
    from scripts import verify_apply

    _submit(client)
    seen: list[Path] = []

    def broken(export_dir: Path, results_dir: Path) -> int:
        seen.append(export_dir.parent)
        raise SystemExit("verify-sessions stopped (exit 2); nothing applied")

    monkeypatch.setattr(verify_apply, "verify", broken)
    with pytest.raises(SystemExit):
        verify_apply.main(["--env", "local"])
    assert seen and not seen[0].exists()


def test_verify_apply_deployed_env_needs_the_bucket(monkeypatch):
    from scripts import verify_apply

    monkeypatch.delenv("DATA_BUCKET", raising=False)
    with pytest.raises(SystemExit, match="needs --data-bucket"):
        verify_apply.configure("pilot", None)


def test_verify_apply_local_refuses_a_deployed_table_or_no_endpoint(monkeypatch):
    """A shell left set up for AWS cannot write a deployed table under --env local."""
    from app.config import get_settings
    from scripts import verify_apply

    try:
        monkeypatch.setenv("DDB_ENDPOINT_URL", "")
        with pytest.raises(SystemExit, match="--env local needs a local endpoint"):
            verify_apply.configure("local", None)
        monkeypatch.setenv("DDB_ENDPOINT_URL", "http://localhost:8001")
        monkeypatch.setenv("DDB_TABLE", "cowrite-pilot")
        with pytest.raises(SystemExit, match="--env local needs a local endpoint"):
            verify_apply.configure("local", None)
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()


def test_verify_apply_applies_nothing_when_results_are_missing(client, monkeypatch):
    """Fewer results than submitted sessions (a stop that still exited 0 or 1) applies
    nothing."""
    from scripts import verify_apply

    sess = _submit(client)
    seen: list[Path] = []

    def partial(export_dir: Path, results_dir: Path) -> int:
        seen.append(export_dir.parent)
        results_dir.mkdir()
        return 1

    monkeypatch.setattr(verify_apply, "verify", partial)
    with pytest.raises(SystemExit, match="nothing applied"):
        verify_apply.main(["--env", "local", "--yes"])
    assert get_item("member1", meta_sk(sess.sid))["replay_status"]["S"] == "unverified"
    assert not seen[0].exists()


def test_verify_apply_exit_code_is_1_when_a_result_is_not_recorded(client, monkeypatch):
    from scripts import reconcile, verify_apply

    good, moved = _submit(client), _submit(client)
    monkeypatch.setattr(verify_apply, "verify", _fake_verify([], set()))
    real_get = reconcile.get_item

    def reopened(member, sk):  # `moved` changes after the export: stale
        item = real_get(member, sk)
        if sk == meta_sk(moved.sid):
            item = {**item, "last_seq": {"N": "99"}}
        return item

    monkeypatch.setattr(reconcile, "get_item", reopened)
    assert verify_apply.main(["--env", "local"]) == 0  # dry run reports only
    assert verify_apply.main(["--env", "local", "--yes"]) == 1
    assert get_item("member1", meta_sk(good.sid))["replay_status"]["S"] == "verified"
    assert get_item("member1", meta_sk(moved.sid))["replay_status"]["S"] == "unverified"


EDITOR_MODULES = Path(__file__).resolve().parents[3] / "editor" / "node_modules"


@pytest.mark.skipif(
    shutil.which("pnpm") is None or not EDITOR_MODULES.exists(),
    reason="needs pnpm and editor/node_modules",
)
def test_verify_apply_stops_on_a_real_manifest_mismatch(client, monkeypatch):
    """The real verify-sessions exits 3 on a manifest mismatch; nothing is applied."""
    from scripts import verify_apply

    sess = _submit(client)
    real_verify = verify_apply.verify

    def tamper_then_verify(export_dir: Path, results_dir: Path) -> int:
        meta = export_dir / "member1" / sess.sid / "meta.json"
        meta.write_text(meta.read_text().replace("{", '{"x": 1, ', 1))
        return real_verify(export_dir, results_dir)

    monkeypatch.setattr(verify_apply, "verify", tamper_then_verify)
    with pytest.raises(SystemExit, match="exit 3"):
        verify_apply.main(["--env", "local", "--yes"])
    assert get_item("member1", meta_sk(sess.sid))["replay_status"]["S"] == "unverified"


@pytest.mark.skipif(
    shutil.which("pnpm") is None or not EDITOR_MODULES.exists(),
    reason="needs pnpm and editor/node_modules",
)
def test_verify_apply_real_chain_accepts_the_export_manifest(client, capfd):
    """The real verify-sessions accepts what export writes (check S8: nothing outside the
    manifest, per-session event counts) and replays this run's session. The helper session's
    events carry no real steps, so its replay may fail; it is checked, not stopped (exit 3)."""
    from scripts import verify_apply

    sess = _submit(client)
    assert verify_apply.main(["--env", "local"]) == 0
    out = capfd.readouterr().out  # includes the verify-sessions subprocess
    assert f"member1 {sess.sid}: would write unverified -> " in out
    assert "export test-" in out  # verify-sessions prints the manifest's env and time


def _export_with_scan(tmp_path, monkeypatch, scan_filter):
    from scripts import export as export_mod

    real_scan = export_mod.scan_all
    monkeypatch.setattr(export_mod, "scan_all", lambda: [i for i in real_scan() if scan_filter(i)])
    out = tmp_path / "export"
    out.mkdir()
    skipped: list[str] = []
    export_mod.export(out, skipped)
    return out, skipped


def _events(out: Path, sid: str) -> list[int]:
    lines = (out / "member1" / sid / "events.jsonl").read_text().splitlines()
    return [json.loads(line)["seq"] for line in lines]


def test_export_reads_a_session_again_when_the_scan_missed_events(client, tmp_path, monkeypatch):
    """The paged scan can see a session's events before new ones were written and its META
    after the submit; export reads such a session again so the replay sees all of it."""
    sess = _submit(client)
    last = int(get_item("member1", meta_sk(sess.sid))["last_seq"]["N"])
    assert last >= 1
    missed = {event_sk(sess.sid, seq) for seq in range(1, last + 1)}
    out, skipped = _export_with_scan(tmp_path, monkeypatch, lambda i: i["SK"]["S"] not in missed)
    assert _events(out, sess.sid) == list(range(1, last + 1))
    assert skipped == []


def test_export_keeps_a_real_gap_and_leaves_out_a_session_that_keeps_moving(
    client, tmp_path, monkeypatch
):
    from scripts import export as export_mod

    gap, moving = _submit(client), _submit(client)
    # A real gap: the event is gone from the table and META does not move. Exported as it is
    # (the replay then fails it).
    get_client().delete_item(TableName=table(), Key=key("member1", event_sk(gap.sid, 1)))
    # `moving`: the scan and every read again show a newer last_seq than the events.
    moved_meta = meta_sk(moving.sid)
    bumps = iter(range(100, 200))

    def bump(items):
        return [
            {**i, "last_seq": {"N": str(next(bumps))}} if i["SK"]["S"] == moved_meta else i
            for i in items
        ]

    real_scan, real_query = export_mod.scan_all, export_mod.query_prefix
    monkeypatch.setattr(export_mod, "scan_all", lambda: bump(real_scan()))
    monkeypatch.setattr(export_mod, "query_prefix", lambda m, p: bump(real_query(m, p)))
    out = tmp_path / "export"
    out.mkdir()
    skipped: list[str] = []
    export_mod.export(out, skipped)
    assert (out / "member1" / gap.sid / "meta.json").exists()
    assert _events(out, gap.sid) == list(range(2, _last(gap) + 1))
    assert skipped == [f"member1/{moving.sid}"]
    assert not (out / "member1" / moving.sid).exists()


def _last(sess) -> int:
    return int(get_item("member1", meta_sk(sess.sid))["last_seq"]["N"])
