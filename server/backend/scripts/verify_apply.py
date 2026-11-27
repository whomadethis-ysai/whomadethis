"""Export -> replay verification -> apply (dry run) in one command (SPEC 5.9, 5.11).

Usage (from server/backend):
  uv run python -m scripts.verify_apply --env local
  uv run python -m scripts.verify_apply --env pilot --data-bucket <bucket>   # lead, AWS creds
  ... [--yes] [--overwrite]                                                  # write for real

Runs scripts.export into a new temporary folder, `pnpm verify-sessions` (editor/) on it, then
scripts.reconcile.apply_verification on the results with the export as anchor, and deletes the
folder at the end (also on errors or Ctrl+C): the export holds participants' writing, so it is
never left behind. Without --yes nothing is written; with --yes a result is written only while
the session still matches the verified state (reconcile.apply_verification).

It lives here, not in editor/scripts, because two of the three steps (export, apply) are this
package's functions and read the environment the same way (DDB_TABLE, DDB_ENDPOINT_URL,
DATA_BUCKET, AWS credentials); only the replay needs Node and runs as a subprocess.

--env local uses the environment as it is (DynamoDB Local by default) but refuses an empty
DDB_ENDPOINT_URL or a deployed table name (cowrite-pilot, cowrite-study), so a shell left set up
for AWS cannot write there under "local". --env pilot|study sets DDB_TABLE=cowrite-<env> and an
empty DDB_ENDPOINT_URL and needs the data bucket (--data-bucket or DATA_BUCKET).

Nothing is applied when verify-sessions stops (any exit but 0 or 1, e.g. 3 for a manifest
mismatch or a crash) or wrote a different number of results than the export has submitted
sessions. Exit code: 0 when every check ran and, with --yes, every result was recorded or
already set; 1 when a session was left out of the export or (with --yes) a result was stale,
not found or invalid (reconcile.unrecorded). A replay failure that was recorded is reported in
the summary, not in the exit code.
"""

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

EDITOR_DIR = Path(__file__).resolve().parents[3] / "editor"


DEPLOYED_TABLES = ("cowrite-pilot", "cowrite-study")


def configure(env: str, data_bucket: str | None) -> None:
    from app.config import get_settings

    get_settings.cache_clear()  # read the environment as configured here
    if env == "local":
        if data_bucket:
            os.environ["DATA_BUCKET"] = data_bucket
        settings = get_settings()
        if not settings.ddb_endpoint_url or settings.ddb_table in DEPLOYED_TABLES:
            raise SystemExit(
                f"--env local needs a local endpoint and table (DDB_ENDPOINT_URL="
                f"{settings.ddb_endpoint_url!r}, DDB_TABLE={settings.ddb_table!r}); "
                "use --env pilot|study for a deployed table"
            )
        return
    bucket = data_bucket or os.environ.get("DATA_BUCKET")
    if not bucket:
        raise SystemExit(f"--env {env} needs --data-bucket (or DATA_BUCKET)")
    os.environ.update(DDB_TABLE=f"cowrite-{env}", DDB_ENDPOINT_URL="", DATA_BUCKET=bucket)
    os.environ.setdefault("AWS_REGION", "ap-northeast-2")
    get_settings.cache_clear()


def _exit_on_signal(signum, _frame) -> None:
    # SIGTERM / SIGHUP (closed terminal, kill) unwind like Ctrl+C, so TemporaryDirectory
    # deletes the export (participants' writing) on the way out.
    raise SystemExit(128 + signum)


def submitted_sessions(export_dir: Path) -> int:
    """Exported sessions verify-sessions checks (meta.json with final_doc_sha256)."""
    return sum(
        1
        for meta in export_dir.glob("*/*/meta.json")
        if json.loads(meta.read_text()).get("final_doc_sha256")
    )


def verify(export_dir: Path, results_dir: Path) -> int:
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise SystemExit("pnpm not found (needed for editor verify-sessions)")
    sys.stdout.flush()  # keep our lines before the subprocess output
    proc = subprocess.run(
        [pnpm, "--silent", "verify-sessions", "--input", str(export_dir)]
        + ["--output", str(results_dir)],
        cwd=EDITOR_DIR,
        check=False,
    )
    # 0: all verified; 1: a replay, protocol audit or AI audit failed (every result is still
    # written).
    # Anything else (3: manifest mismatch or crash) means results may be missing or partial.
    if proc.returncode not in (0, 1):
        raise SystemExit(f"verify-sessions stopped (exit {proc.returncode}); nothing applied")
    return proc.returncode


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env", required=True, choices=("local", "pilot", "study"))
    parser.add_argument("--data-bucket")
    parser.add_argument("--yes", action="store_true", help="write (default: dry run)")
    parser.add_argument("--overwrite", action="store_true", help="see reconcile --overwrite")
    args = parser.parse_args(argv)
    configure(args.env, args.data_bucket)
    previous = {sig: signal.signal(sig, _exit_on_signal) for sig in (signal.SIGTERM, signal.SIGHUP)}
    try:
        return run(args)
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def run(args: argparse.Namespace) -> int:
    from app.store import get_client, table
    from scripts.export import export
    from scripts.reconcile import apply_verification, unrecorded

    get_client.cache_clear()
    print(f"env {args.env}: table {table()}")
    with tempfile.TemporaryDirectory(prefix="cowrite-verify-apply-") as tmp:
        export_dir, results_dir = Path(tmp) / "export", Path(tmp) / "results"
        export_dir.mkdir()
        skipped: list[str] = []
        files = export(export_dir, skipped)
        sessions = sum(1 for f in files if f.endswith("/meta.json"))
        expected = submitted_sessions(export_dir)
        print(f"exported {sessions} session(s) ({expected} submitted), {len(files)} files")
        verify(export_dir, results_dir)
        got = len(list(results_dir.glob("*.json")))
        if got != expected:
            raise SystemExit(
                f"verify-sessions wrote {got} result(s) for {expected} submitted session(s); "
                "nothing applied"
            )
        replay = {"verified": 0, "failed": 0}
        audit_failed = 0
        ai_failed = 0
        fast_input = 0
        test_sessions = 0
        for path in results_dir.glob("*.json"):
            result = json.loads(path.read_text())
            replay[result["status"]] += 1
            audit = result.get("protocol_audit")
            audit_failed += bool(audit and audit.get("status") == "failed")
            ai = result.get("ai_audit")
            ai_failed += bool(ai and ai.get("status") == "failed")
            # Marks only (check S11): counted, never a failure.
            typing = result.get("input_audit") or {}
            fast_input += bool(typing.get("automatic_suspect"))
            test_sessions += bool(typing.get("is_test"))
        print()
        counts = apply_verification(
            results_dir, yes=args.yes, overwrite=args.overwrite, export_dir=export_dir
        )
    mode = "written" if args.yes else "dry run, would write"
    print(
        f"\nsummary ({args.env}): sessions {sessions}, submitted and checked "
        f"{replay['verified'] + replay['failed']} (replay verified {replay['verified']}, "
        f"failed {replay['failed']}; protocol audit failed {audit_failed}; "
        f"AI audit failed {ai_failed}; marked fast input {fast_input}, "
        f"test session {test_sessions}); "
        f"{mode} {counts['write'] + counts['overwrite']}, already set {counts['already_set']}, "
        f"stale {counts['stale']}, conflicting {counts['conflict']}, "
        f"not found {counts['not_found']}, invalid {counts['invalid']}; "
        f"left out of the export {len(skipped)}. Temporary folder deleted."
    )
    if skipped or (args.yes and unrecorded(counts)):
        print("exit 1: not every submitted session was recorded (see the lines above)")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
