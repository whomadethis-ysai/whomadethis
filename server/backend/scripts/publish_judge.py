"""Import only private projections produced by the verified offline Judge runner."""

import argparse
import json
from pathlib import Path

from app.config import REPO_ROOT, get_settings
from app.hashing import json_sha256, str_sha256
from app.judge_disclosure import result_sk
from app.routes.chapters import chapter_state
from app.store import get_client, get_item, key, meta_sk, opt_s, s, table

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


def publish(entry: dict):
    member, sid, projection = entry["member"], entry["session"], entry["projection"]
    digest = json_sha256(projection)
    if (
        digest != entry["projection_sha256"]
        or projection["schema"] != "chapter-judge-projection-v1"
    ):
        raise ValueError("invalid Judge projection digest or schema")
    if (projection["prompt_sha256"], projection["rubric_sha256"]) != approved_hashes():
        raise ValueError("Judge instructions or rubric hash mismatch")
    if projection["mode"] not in ("mock", "bedrock"):
        raise ValueError("invalid Judge execution mode")
    if projection["mode"] == "mock" and not get_settings().is_local:
        raise ValueError("mock projections are local only")
    meta = get_item(member, meta_sk(sid))
    if not meta or not opt_s(meta, "judge_arm"):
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
    encoded = json.dumps(projection, ensure_ascii=False)
    if len(encoded.encode()) > 350_000:
        raise ValueError("Judge projection exceeds storage limit")
    db = get_client()
    sk = result_sk(sid)
    try:
        db.put_item(
            TableName=table(),
            Item={**key(member, sk), "projection": s(encoded), "projection_sha256": s(digest)},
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
    content = args.source.read_text(encoding="utf-8")
    if str_sha256(content) != args.sha256:
        raise SystemExit("import file digest mismatch")
    entries = json.loads(content)
    for entry in entries:
        publish(entry)
    print(f"published {len(entries)} immutable Judge projections")


if __name__ == "__main__":
    main()
