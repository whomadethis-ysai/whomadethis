"""Import only private projections produced by the verified offline Judge runner."""

import argparse
import hashlib
import json
import re
from datetime import datetime
from pathlib import Path

from app.config import REPO_ROOT, get_settings
from app.hashing import json_sha256, str_sha256
from app.judge_disclosure import active_disclosure, result_sk
from app.judge_job import METHOD as V1_METHOD
from app.judge_job import METHOD_B6 as B6_METHOD
from app.judge_job import get_job
from app.routes.chapters import chapter_state
from app.store import get_client, get_item, iso, key, meta_sk, now_dt, opt_s, s, table

DIMS = {"content", "structure", "expression", "word"}
RATINGS = {"1", "2", "3", "4", "5", "uncertain", "not_applicable"}
# DynamoDB items are at most 400 KB; the RESULT keeps room for its other attributes.
RESULT_MAX_BYTES = 350_000
# The frozen B6 system prompt: its one copy in the repo, under the vendored handoff.
B6_PROMPT = (
    REPO_ROOT / "server/backend/judge_worker/bottom_up/handoff/prompts" / ("P-noexample.system.txt")
)
B6_PROMPT_SHA256 = "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7"
RUBRIC_SHA256 = "1bda0dd248ed6e7cd5449140e459b4eb1fbab465784e4aa5cfe73e56664aae0e"
MODELS = {
    "nova": ("global.amazon.nova-2-lite-v1:0", "ap-northeast-2"),
    "deepseek": ("deepseek.v3.2", "us-east-1"),
}


def approved_hashes():
    source = (REPO_ROOT / "editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md").read_text(
        encoding="utf-8"
    )
    if str_sha256(source) != "4d5061285a8a3b03046e0f7bb6bd1827427f50f6655fe795f1b338a07fc5287d":
        raise ValueError("approved Judge instructions changed")
    system = source[source.index("You are evaluating") : source.index("## Repeated-call capture")]
    rubric = system[system.index("Judge four") : system.index("## User payload")]
    return str_sha256(system), str_sha256(rubric)


def approved_pair(method: str = V1_METHOD) -> tuple[str, str]:
    """(prompt_sha256, rubric_sha256) a projection of this Judge method must carry. V1 is
    approved_hashes(); B6 sends the whole frozen P-noexample file (one copy in the repo, under
    the vendored handoff) with the same rubric text as V1 (#106 decision 11/29)."""
    if method == V1_METHOD:
        return approved_hashes()
    if method != B6_METHOD:
        raise ValueError("unknown Judge method")
    system = B6_PROMPT.read_text(encoding="utf-8")
    if str_sha256(system) != B6_PROMPT_SHA256:
        raise ValueError("approved Judge instructions changed")
    rubric = system[system.index("Judge four") : system.index("## User payload")]
    if str_sha256(rubric) != RUBRIC_SHA256:
        raise ValueError("approved Judge rubric changed")
    return str_sha256(system), str_sha256(rubric)


def validate_entry(entry: dict, source_sha256: str, method: str = V1_METHOD) -> None:
    """Every check of one participant-import entry against the approved instructions, the
    environment and the frozen session (ValueError on the first failure). It does not look at
    the Judge JOB: the CLI refuses a worker-managed session after this, and the worker (which
    owns that JOB) calls it before build_result_item with the JOB's method (contract 2.30.0).
    A V1 projection names no method; any other method is named in the projection."""
    if not re.fullmatch("[0-9a-f]{64}", source_sha256):
        raise ValueError("trusted source file digest is required")
    member, sid, projection = entry["member"], entry["session"], entry["projection"]
    digest = json_sha256(projection)
    if (
        digest != entry["projection_sha256"]
        or projection["schema"] != "chapter-judge-projection-v1"
    ):
        raise ValueError("invalid Judge projection digest or schema")
    if projection.get("method", V1_METHOD) != method:
        raise ValueError("Judge method differs from the projection")
    if (projection["prompt_sha256"], projection["rubric_sha256"]) != approved_pair(method):
        raise ValueError("Judge instructions or rubric hash mismatch")
    run_id = projection.get("run_id")
    if not isinstance(run_id, str) or not run_id.strip() or len(run_id) > 128:
        raise ValueError("invalid Judge run ID")
    settings = get_settings()
    # The study publishes for its Chapter v6 A/B consenters too (contract 2.25.0).
    if settings.app_env not in ("local", "pilot", "study") or not settings.judge_disclosure_enabled:
        raise ValueError("Judge publication is disabled in this environment")
    if projection["mode"] not in ("mock", "bedrock"):
        raise ValueError("invalid Judge execution mode")
    if projection["mode"] == "mock" and not get_settings().is_local:
        raise ValueError("mock projections are local only")
    meta = get_item(member, meta_sk(sid))
    if not meta or not active_disclosure(meta) or opt_s(meta, "judge_arm") not in ("A", "B"):
        raise ValueError("no matching opted-in session")
    state = chapter_state(member, sid, meta)
    if not state["manifest"] or (
        projection["manifest_sha256"],
        projection["evidence_sha256"],
        projection["final_doc_sha256"],
    ) != (state["manifest_sha256"], state["evidence_sha256"], opt_s(meta, "final_doc_sha256")):
        raise ValueError("frozen session binding mismatch")
    ids = [chapter["chapter_id"] for chapter in state["manifest"]["chapters"]]
    if ids != [chapter["chapter_id"] for chapter in projection["chapters"]]:
        raise ValueError("projection Chapter set differs from Manifest")
    successful = 0
    attempts = set()
    calls_seen = set()
    for chapter in projection["chapters"]:
        calls = chapter["calls"]
        slots = {(slot["model_key"], slot["repeat_index"]) for slot in calls}
        if len(calls) != 4 or slots != {(model, repeat) for model in MODELS for repeat in (1, 2)}:
            raise ValueError("invalid independent call slots")
        for slot in calls:
            status, judgment = slot["status"], slot["judgment"]
            if status == "missing" and judgment is None:
                continue
            if (slot["model_id"], slot["region"]) != MODELS[slot["model_key"]]:
                raise ValueError("unapproved Judge model or region")
            attempt, call = slot.get("attempt_id"), slot.get("independent_call_id")
            if not attempt or not call or attempt in attempts or call in calls_seen:
                raise ValueError("missing or duplicate Judge call identifiers")
            attempts.add(attempt)
            calls_seen.add(call)
            if status in ("failed", "timeout", "invalid_response") and judgment is None:
                continue
            if status != "succeeded" or not judgment:
                raise ValueError("invalid Judge result status")
            sealed = dict(judgment)
            seal = sealed.pop("response_sha256")
            if (
                json_sha256(sealed) != seal
                or judgment["packet_sha256"] != slot["packet_sha256"]
                or judgment["repeat_index"] != slot["repeat_index"]
                or not judgment["unit_id"].endswith(":" + chapter["chapter_id"])
                or set(judgment["ratings"]) != DIMS
                or set(judgment["rationale"]) != DIMS
                or not set(judgment["ratings"].values()) <= RATINGS
            ):
                raise ValueError("invalid Judge response binding")
            successful += 1
    if not successful:
        raise ValueError("at least one successful Judge slot is required")


def build_result_item(
    entry: dict, source_sha256: str, *, run_id: str, now: datetime
) -> tuple[dict, str]:
    """(the S#<sid>#JUDGE#RESULT item, result_sha256) of an entry validate_entry accepted.
    `run_id` must be the projection's own run ID (the worker passes JOB.run_id after checking
    them equal). The stored projection is at most RESULT_MAX_BYTES of UTF-8 JSON, else
    ValueError. result_sha256 is the SHA-256 of those stored bytes: the same entry gives the
    same value on a retry, so the worker can recognise its own earlier publish."""
    member, sid, projection = entry["member"], entry["session"], entry["projection"]
    if run_id != projection.get("run_id"):
        raise ValueError("Judge run ID differs from the projection")
    data = json.dumps(projection, ensure_ascii=False).encode()
    if len(data) > RESULT_MAX_BYTES:
        raise ValueError("Judge projection exceeds storage limit")
    item = {
        **key(member, result_sk(sid)),
        "projection": s(data.decode()),
        "projection_sha256": s(json_sha256(projection)),
        "run_id": s(run_id),
        "published_at": s(iso(now)),
        "source_sha256": s(source_sha256),
    }
    return item, hashlib.sha256(data).hexdigest()


def publish(entry: dict, source_sha256: str):
    """The manual (v6 and earlier) publish: validate, refuse a worker-managed session, put the
    RESULT once (the same projection again is a no-op)."""
    validate_entry(entry, source_sha256)
    member, sid = entry["member"], entry["session"]
    # -judge-ab-v7 sessions (contract 2.28.0) are published only by the worker, in the same
    # transaction that ends their JOB (app/judge_job.py publish_transaction).
    if get_job(member, sid) is not None:
        raise ValueError("worker-managed session")
    item, _result_sha256 = build_result_item(
        entry, source_sha256, run_id=entry["projection"]["run_id"], now=now_dt()
    )
    digest = item["projection_sha256"]["S"]
    db = get_client()
    try:
        db.put_item(TableName=table(), Item=item, ConditionExpression="attribute_not_exists(SK)")
    except db.exceptions.ConditionalCheckFailedException:
        old = get_item(member, result_sk(sid))
        if not old or opt_s(old, "projection_sha256") != digest:
            raise ValueError("a different Judge projection is already frozen") from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("sha256", help="trusted SHA-256 of the runner's participant-import.json")
    args = parser.parse_args()
    content = args.source.read_bytes()
    if hashlib.sha256(content).hexdigest() != args.sha256:
        raise SystemExit("import file digest mismatch")
    entries = json.loads(content)
    for entry in entries:
        publish(entry, args.sha256)
    print(f"published {len(entries)} immutable Judge projections")


if __name__ == "__main__":
    main()
