"""Loopback-only fixtures for the v7 browser rehearsal. No provider or cloud access."""

import hashlib
import json
import os
import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

ACTOR = "ipc-test"
MEMBERS = {"member1": "A", "member2": "B", "member3": "B", "member4": "A"}


def configure():
    run = os.environ.get("W08_RUN_ID", "")
    if not re.fullmatch(r"[a-f0-9]{12}", run):
        raise RuntimeError("A fresh Playwright W08_RUN_ID is required")
    root = Path(os.environ["W08_RUN_DIR"])
    if root.name != f"cowrite-v7-{run}":
        raise RuntimeError("A private rehearsal directory is required")
    os.environ.update(
        APP_ENV="local",
        DDB_ENDPOINT_URL="http://127.0.0.1:8001",
        DDB_TABLE=f"cowrite-v7-{run}",
        DATA_LOCAL_DIR=str(root / "blobs"),
        BUTTONS_LOCAL_DIR=str(Path(__file__).resolve().parents[3] / "editor/variants"),
        DATA_BUCKET="",
        CONFIG_BUCKET="",
        BEDROCK_MODEL_ID="",
        BEDROCK_MODEL_CHOICES="",
        TOKENS_LOCAL_JSON="",
        TOKENS_PARAM_NAME="",
        AWS_EC2_METADATA_DISABLED="true",
        JUDGE_DISCLOSURE_ENABLED="true",
        JUDGE_ENQUEUE_ENABLED="true",
        JUDGE_DEADLINE_SEC="300",
        CORS_ALLOW_ORIGINS=json.dumps(
            [f"http://localhost:{int(os.environ.get('W08_WEB_PORT', 3012))}"]
        ),
    )


def run_command(command, args):
    from app.judge_disclosure import AB_DISCLOSURE_VERSION
    from app.judge_job import (
        call_finish_items,
        call_start_items,
        claim_request,
        get_job,
        heartbeat_request,
        publish_transaction,
        settle_job,
        validated_units,
    )
    from app.store import (
        create_table_if_missing,
        get_client,
        get_item,
        key,
        meta_sk,
        now_iso,
        s,
        table,
    )

    db = get_client()
    if command == "serve":
        import uvicorn

        create_table_if_missing()
        for member, arm in MEMBERS.items():
            assignment = f"JUDGE-ASSIGNMENT#{AB_DISCLOSURE_VERSION}#local#main"
            db.put_item(
                TableName=table(),
                Item={**key(member, assignment), "arm": s(arm), "at": s(now_iso())},
            )
        try:
            uvicorn.run(
                "app.main:app",
                host="127.0.0.1",
                port=int(os.environ.get("W08_API_PORT", 8012)),
                access_log=False,
            )
        finally:
            db.delete_table(TableName=table())
        return

    member, sid, *options = args
    if member not in MEMBERS or str(UUID(sid)) != sid:
        raise ValueError("Invalid synthetic session")
    job = get_job(member, sid)
    if command == "audit":
        from scripts.export import export

        out = Path(os.environ["W08_RUN_DIR"]) / f"export-{sid}"
        export(out)
        print(out)
        return
    if command == "job":
        print(json.dumps({"present": job is not None}))
        return
    if job is None:
        raise ValueError("No frozen v7 JOB")
    if command == "deadline":
        deadline = datetime.fromisoformat(job["deadline_at"]["S"])
        settle_job(member, sid, now=deadline + timedelta(milliseconds=1))
        return

    if command == "runner":
        # The real worker entry point (shell draft section 9 item 9): python -m judge_worker
        # --once with the local fake transport and the Node bundle in mock mode. It claims the
        # queued JOB, runs one lease and publishes through validate_entry, build_result_item and
        # publish_transaction. No provider or cloud access.
        import subprocess
        import time

        from app.judge_job import list_calls

        if job["state"]["S"] != "queued":
            raise ValueError("The runner rehearsal needs a queued v7 JOB")
        env = {
            **os.environ,
            "JUDGE_TRANSPORT": "fake",
            "JUDGE_WORKER_ID": ACTOR,
            "JUDGE_WORK_ROOT": str(Path(os.environ["W08_RUN_DIR"]) / "judge-work"),
        }
        begun = time.perf_counter()
        worker = subprocess.run(
            [sys.executable, "-m", "judge_worker", "--once"],
            cwd=Path(__file__).resolve().parents[1],
            env=env,
            capture_output=True,
            text=True,
            timeout=150,
        )
        if worker.returncode != 0:
            raise RuntimeError(f"judge_worker exited {worker.returncode}: {worker.stderr[-400:]}")
        job = get_job(member, sid)
        if job is None or job["state"]["S"] != "published":
            raise RuntimeError("The worker did not publish this session")
        calls = list_calls(member, sid)
        events = [json.loads(line)["event"] for line in worker.stdout.splitlines() if line]
        print(
            json.dumps(
                {
                    "worker": "python -m judge_worker --once",
                    "invokes": len(calls),
                    "records": sum("call_record" in call for call in calls),
                    "end_reason": job["end_reason"]["S"],
                    "claimed": events.count("claimed"),
                    "worker_ms": round((time.perf_counter() - begun) * 1000),
                }
            )
        )
        return

    from app.hashing import json_sha256
    from app.routes.chapters import chapter_state
    from scripts.publish_judge import approved_hashes, build_result_item

    now = datetime.now(UTC)
    if job["state"]["S"] == "queued":
        job = db.update_item(
            **claim_request(
                member, sid, "first", me=ACTOR, now=now, authorization_id="synthetic", lease_sec=120
            )
        )["Attributes"]
    else:
        db.update_item(**heartbeat_request(member, sid, me=ACTOR, epoch=1, now=now, lease_sec=120))
    meta = get_item(member, meta_sk(sid))
    state = chapter_state(member, sid, meta)
    prompt_hash, rubric_hash = approved_hashes()
    projection = {
        "schema": "chapter-judge-projection-v1",
        "mode": "mock",
        "run_id": job["run_id"]["S"],
        "prompt_sha256": prompt_hash,
        "rubric_sha256": rubric_hash,
        "manifest_sha256": state["manifest_sha256"],
        "evidence_sha256": state["evidence_sha256"],
        "final_doc_sha256": state["manifest"]["final_doc_sha256"],
        "chapters": [
            {
                "chapter_id": chapter["chapter_id"],
                "calls": [
                    {
                        "model_key": model,
                        "repeat_index": repeat,
                        "status": "missing",
                        "judgment": None,
                    }
                    for model in ("nova", "deepseek")
                    for repeat in (1, 2)
                ],
            }
            for chapter in state["manifest"]["chapters"]
        ],
    }
    judgments = []
    for chapter in projection["chapters"]:
        unit = f"synthetic:{chapter['chapter_id']}"
        for call in chapter["calls"]:
            model, repeat = call["model_key"], call["repeat_index"]
            model_id, region = (
                ("global.amazon.nova-2-lite-v1:0", "ap-northeast-2")
                if model == "nova"
                else ("deepseek.v3.2", "us-east-1")
            )
            attempt_id = f"{unit}:{model}:{repeat}:1"
            digest = hashlib.sha256(unit.encode()).hexdigest()
            sealed = {
                "unit_id": unit,
                "packet_sha256": digest,
                "repeat_index": repeat,
                "ratings": {
                    "content": "3",
                    "structure": "uncertain",
                    "expression": "2",
                    "word": "1",
                },
                "rationale": dict.fromkeys(
                    ("content", "structure", "expression", "word"),
                    {
                        "evidence_id": None,
                        "quote": None,
                        "explanation": "Synthetic browser fixture",
                    },
                ),
            }
            candidate = {
                **call,
                "status": "succeeded",
                "judgment": {**sealed, "response_sha256": json_sha256(sealed)},
                "model_id": model_id,
                "region": region,
                "packet_sha256": digest,
                "attempt_id": attempt_id,
                "independent_call_id": attempt_id[:-2],
            }
            judgments.append((unit, call, candidate))

    if command == "advance":
        boundaries = list(map(int, options))
        selected = [
            row
            for start, end in zip(boundaries[::2], boundaries[1::2], strict=True)
            for row in judgments[start:end]
        ]
        for unit, call, candidate in selected:
            model, repeat = call["model_key"], call["repeat_index"]
            db.transact_write_items(
                TransactItems=call_start_items(
                    member,
                    sid,
                    unit,
                    model,
                    repeat,
                    1,
                    "initial",
                    me=ACTOR,
                    epoch=1,
                    now=now,
                    attempt_id=candidate["attempt_id"],
                    independent_call_id=candidate["independent_call_id"],
                    packet_sha256=candidate["packet_sha256"],
                    reserved_usd="0",
                )
            )
            db.transact_write_items(
                TransactItems=call_finish_items(
                    member,
                    sid,
                    unit,
                    model,
                    repeat,
                    1,
                    me=ACTOR,
                    epoch=1,
                    now=now,
                    status="succeeded",
                    fields={"judgment": s(json.dumps(candidate["judgment"]))},
                )
            )
        print(json.dumps({"coverage": len(validated_units(member, sid))}))
        return
    if command == "publish":
        count = int(options[0])
        for _unit, call, candidate in judgments[:count]:
            call.update(candidate)
        # The same RESULT builder the worker uses (scripts.publish_judge.build_result_item);
        # this synthetic projection is not a validated Runner import.
        result, result_sha = build_result_item(
            {"member": member, "session": sid, "projection": projection},
            "a" * 64,
            run_id=job["run_id"]["S"],
            now=now,
        )
        db.transact_write_items(
            TransactItems=publish_transaction(
                job,
                me=ACTOR,
                epoch=1,
                now=now,
                result_item=result,
                result_sha256=result_sha,
                end_reason="complete" if count == len(judgments) else "partial",
            )
        )
        return
    raise ValueError("Unexpected rehearsal fixture operation")


if __name__ == "__main__":
    if sys.argv[1:] == ["plan"]:
        print(
            json.dumps(
                {
                    "mode": "dry-run",
                    "sessions": [
                        {"arm": arm, "chapters": 5, "initial": {"nova": 10, "deepseek": 10}}
                        for arm in ("A", "B")
                    ],
                    "slot_max_tries": 2,
                    "deadline_seconds": 300,
                    "last_start_before_deadline_seconds": 80,
                    "last_publish_before_deadline_seconds": 15,
                    "provisional_caps_usd": {"session": "0.60", "day": "15", "monthly_alert": "50"},
                    "requires": [
                        "team approval and approval ID",
                        "verified price card and region",
                        "W07 fencing, CONTROL, budget and atomic publication",
                        "synthetic accounts and withdrawal/retention plan",
                    ],
                },
                indent=2,
            )
        )
    else:
        configure()
        run_command(sys.argv[1], sys.argv[2:])
