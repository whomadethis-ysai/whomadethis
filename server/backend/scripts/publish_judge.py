"""Import only private projections produced by the verified offline Judge runner."""

import argparse
import hashlib
import json
import re
from pathlib import Path

from app.config import REPO_ROOT, get_settings
from app.hashing import json_sha256, str_sha256
from app.judge_disclosure import active_disclosure, result_sk
from app.judge_job import get_job
from app.routes.chapters import chapter_state
from app.store import get_client, get_item, key, meta_sk, now_iso, opt_s, s, table

DIMS = {"content", "structure", "expression", "word"}
RATINGS = {"1", "2", "3", "4", "5", "uncertain", "not_applicable"}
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


def publish(entry: dict, source_sha256: str):
    if not re.fullmatch("[0-9a-f]{64}", source_sha256):
        raise ValueError("trusted source file digest is required")
    member, sid, projection = entry["member"], entry["session"], entry["projection"]
    digest = json_sha256(projection)
    if (
        digest != entry["projection_sha256"]
        or projection["schema"] != "chapter-judge-projection-v1"
    ):
        raise ValueError("invalid Judge projection digest or schema")
    if (projection["prompt_sha256"], projection["rubric_sha256"]) != approved_hashes():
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
    # -judge-ab-v7 sessions (contract 2.28.0) are published only by the worker, in the same
    # transaction that ends their JOB (app/judge_job.py publish_transaction).
    if get_job(member, sid) is not None:
        raise ValueError("worker-managed session")
    encoded = json.dumps(projection, ensure_ascii=False)
    if len(encoded.encode()) > 350_000:
        raise ValueError("Judge projection exceeds storage limit")
    db = get_client()
    sk = result_sk(sid)
    try:
        db.put_item(
            TableName=table(),
            Item={
                **key(member, sk),
                "projection": s(encoded),
                "projection_sha256": s(digest),
                "run_id": s(run_id),
                "published_at": s(now_iso()),
                "source_sha256": s(source_sha256),
            },
            ConditionExpression="attribute_not_exists(SK)",
        )
    except db.exceptions.ConditionalCheckFailedException:
        old = get_item(member, sk)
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
