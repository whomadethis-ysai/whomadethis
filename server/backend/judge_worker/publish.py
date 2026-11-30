"""The end of a lease that got the Runner's result (draft section 6, finish_session):

  1. import_sha256 == json_sha256(participant_import)
  2. calls still out end unknown_billing (before the publish, so a finished JOB keeps no CALL
     of this lease `started`; new starts are closed first and a start still waiting for its
     answer is decided from the CALL item), then the ledger check: the succeeded slots of
     result.slots, list_calls and this shell's ledger are one set, and this epoch has no
     `started` CALL
  2b. the projection and the persisted CALLs agree (#99 review P1): every `succeeded` entry of
     participant_import is a `succeeded` CALL of the same slot whose call_record carries the same
     attempt_id, independent_call_id, packet_sha256, model and sealed judgment (response_sha256),
     and every `succeeded` CALL is in the projection. An empty import is allowed only when no
     CALL succeeded. A mismatch closes job_failed with projection_call_mismatch
  3. participant_import == [] -> close_job_items(no_success) (free; the wait ends at once)
  4. one entry -> its run_id is the JOB's -> validate_entry -> build_result_item
  5. end_reason complete (all 4N slots succeeded) or partial
  6. publish_transaction, conflict retries until D-5; a failed condition is classify_loss
     (published_by_me = the same result_sha256 is a success: an ambiguous publish that landed)

A validation failure or a projection over 350 KB closes job_failed with an alarm (only hashes
are logged); a ledger mismatch closes job_failed with result_ledger_mismatch. Publishing starts
only before D-15.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING

from app.hashing import json_sha256
from app.judge_job import VALIDATED_STATUS, list_calls, publish_transaction
from judge_worker import ddb, obs

if TYPE_CHECKING:
    from judge_worker.session import Session


def _succeeded_slots(session: Session, result: dict) -> tuple[set, set, set, int, list]:
    lease = session.lease
    from_result = {
        (row.get("unit_id"), row.get("model_key"), row.get("repeat_index"))
        for row in result["slots"]
        if isinstance(row, dict) and row.get("status") == VALIDATED_STATUS
    }
    calls = list_calls(lease.member, lease.sid)
    from_calls: set = set()
    started_now = 0
    for item in calls:
        _, unit, model, repeat, _try = item["SK"]["S"].split("#")
        status = item["status"]["S"]
        if status == VALIDATED_STATUS:
            from_calls.add((unit, model, int(repeat)))
        if status == "started" and int(item["attempt_epoch"]["N"]) == lease.epoch:
            started_now += 1
    from_ledger = {key[:3] for key, status in session.ledger.items() if status == VALIDATED_STATUS}
    return from_result, from_calls, from_ledger, started_now, calls


def projection_mismatch(entries: list, calls: list[dict]) -> str | None:
    """Why the Runner's publication projection does not match the persisted CALLs, or None.
    Only the CALL items are trusted: a projection success with no such CALL, or a CALL success
    the projection leaves out, refuses the publish."""
    succeeded: dict[tuple, dict] = {}
    for item in calls:
        if item["status"]["S"] == VALIDATED_STATUS:
            _, unit, model, repeat, _try = item["SK"]["S"].split("#")
            succeeded[(unit, model, int(repeat))] = item
    if not entries:
        return "empty_import_with_success" if succeeded else None
    seen: set[tuple] = set()
    for entry in entries:
        projection = entry.get("projection") if isinstance(entry, dict) else None
        chapters = projection.get("chapters") if isinstance(projection, dict) else None
        if not isinstance(chapters, list):
            return "projection_shape"
        for chapter in chapters:
            rows = chapter.get("calls") if isinstance(chapter, dict) else None
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                return "projection_shape"
            for row in rows:
                if row.get("status") != VALIDATED_STATUS:
                    continue
                judgment = row.get("judgment")
                if not isinstance(judgment, dict) or not isinstance(judgment.get("unit_id"), str):
                    return "projection_shape"
                slot = (judgment["unit_id"], row.get("model_key"), row.get("repeat_index"))
                item = succeeded.get(slot)
                if item is None or slot in seen:
                    return "success_without_call"
                if not judgment["unit_id"].endswith(":" + str(chapter.get("chapter_id"))):
                    return "success_without_call"
                seen.add(slot)
                try:
                    record = json.loads(item["call_record"]["S"])
                except KeyError, ValueError:
                    return "call_without_record"
                sealed = record.get("judgment") if isinstance(record, dict) else None
                if not isinstance(sealed, dict):
                    return "call_without_record"
                attempt_id = item["attempt_id"]["S"]
                packet = item["packet_sha256"]["S"]
                if (
                    row.get("attempt_id") != attempt_id
                    or record.get("attempt_id") != attempt_id
                    or row.get("independent_call_id") != item["independent_call_id"]["S"]
                    or record.get("independent_call_id") != item["independent_call_id"]["S"]
                    or row.get("packet_sha256") != packet
                    or record.get("packet_sha256") != packet
                    or judgment.get("packet_sha256") != packet
                    or (row.get("model_id"), row.get("region"))
                    != (record.get("model_id"), record.get("region"))
                    or judgment.get("response_sha256") != sealed.get("response_sha256")
                    or json_sha256(judgment) != json_sha256(sealed)
                ):
                    return "success_differs_from_call"
    if seen != set(succeeded):
        return "call_success_not_in_projection"
    return None


def finish_session(session: Session, result: dict) -> None:
    lease = session.lease
    from judge_worker.session import PUBLISH_CUTOFF_SEC, PUBLISH_RETRY_END_SEC

    if session.at(PUBLISH_CUTOFF_SEC):
        session.log("publish_too_late")
        session._abandon("publish_cutoff")
        session._set_end("deadline")
        return
    entries = result["participant_import"]
    if json_sha256(entries) != result["import_sha256"]:
        session._violation("import_sha256")
        return
    session._abandon("before_publish")
    if session.loss is not None:
        return
    from_result, from_calls, from_ledger, started_now, calls = _succeeded_slots(session, result)
    if not (from_result == from_calls == from_ledger) or started_now:
        obs.alarm(
            "result_ledger_mismatch",
            sid=lease.sid,
            result=len(from_result),
            calls=len(from_calls),
            ledger=len(from_ledger),
            started=started_now,
        )
        session._close_job("job_failed")
        return
    mismatch = projection_mismatch(entries, calls)
    if mismatch is not None:
        obs.alarm(
            "projection_call_mismatch",
            sid=lease.sid,
            reason=mismatch,
            import_sha256=result["import_sha256"],
            calls=len(from_calls),
        )
        session._close_job("job_failed")
        return
    if not entries:
        session._close_job("no_success")
        return
    import_sha = result["import_sha256"]
    try:
        if len(entries) != 1:
            raise ValueError("one participant-import entry per session")
        entry = entries[0]
        if (entry.get("member"), entry.get("session")) != (lease.member, lease.sid):
            raise ValueError("participant-import entry of another session")
        if entry["projection"].get("run_id") != lease.run_id:
            raise ValueError("Judge run ID differs from the JOB")
        validate, build = _publisher(session)
        # The projection must name this JOB's method (V1 names none) and its prompt pair.
        validate(entry, import_sha, method=lease.method)
        item, result_sha = build(entry, import_sha, run_id=lease.run_id, now=session.clock.wall())
    except (ValueError, KeyError, TypeError) as exc:
        obs.alarm(
            "publish_validation",
            sid=lease.sid,
            import_sha256=import_sha,
            error=str(exc)[:120],
        )
        session._close_job("job_failed")
        return
    end_reason = "complete" if len(from_calls) == 4 * lease.chapters else "partial"
    while True:
        out = session.transact(
            publish_transaction(
                lease.job,
                me=lease.me,
                epoch=lease.epoch,
                now=session.clock.wall(),
                result_item=item,
                result_sha256=result_sha,
                end_reason=end_reason,
            )
        )
        if isinstance(out, ddb.Ok):
            break
        if isinstance(out, ddb.CondFailed | ddb.Ambiguous):
            loss = session._classify(result_sha)
            if loss == "published_by_me":
                break
            if loss != "held":
                session._lose(loss)
                return
            if isinstance(out, ddb.CondFailed):
                # Ours and open, yet the publish failed: past the deadline or a RESULT exists.
                obs.alarm("publish_condition", sid=lease.sid, index=out.index)
                session._close_job("job_failed")
                return
        if session.at(PUBLISH_RETRY_END_SEC):
            session.log("publish_gave_up")
            session._set_end("deadline")
            return
    session.terminal = True
    session.log("published", end_reason=end_reason, result_sha256=result_sha)
    session._set_end("published")


def _publisher(session: Session):
    validate, build = session.deps.validate, session.deps.build
    if validate is None or build is None:
        from scripts.publish_judge import build_result_item, validate_entry

        validate, build = validate or validate_entry, build or build_result_item
    return validate, build
