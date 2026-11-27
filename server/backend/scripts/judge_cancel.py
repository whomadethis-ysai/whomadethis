"""Cancel one automatic Judge JOB (contract 2.29.0), e.g. before a withdrawal (SPEC 6.4).

Usage:
  uv run python -m scripts.judge_cancel --member <id> --session <sid>           # report only
  uv run python -m scripts.judge_cancel --member <id> --session <sid> --apply   # cancel

--apply closes an open JOB (queued or running) as closed(cancelled) and deletes its queue pointer
in one conditional transaction (app/judge_job.py cancel_job_items). The worker's next fenced
write fails; it stops the Runner, publishes nothing and leaves its CALLs as they are. The
participant's wait ends as closed(cancelled). A JOB that already ended, or is gone, is reported
and left alone. Then: `scripts.judge_control --show --member <id> --session <sid>` until it says
ready for withdrawal, then `scripts.withdraw_member --judge-stopped`.
"""

import argparse
import sys

from app.judge_job import OPEN_STATES, cancel_job_items, get_job
from app.store import cancel_codes, get_client, is_cancelled, now_dt, opt_s
from scripts.judge_control import print_session


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--member", required=True)
    parser.add_argument("--session", required=True)
    parser.add_argument("--apply", action="store_true", help="cancel (default: report only)")
    args = parser.parse_args(argv)
    member, sid = args.member, args.session
    job = get_job(member, sid)
    if job is None:
        print(f"JOB 없음: {sid} (v7 세션이 아니거나 이미 지움). 아무것도 바꾸지 않았습니다.")
        return 1
    state = job["state"]["S"]
    if state not in OPEN_STATES:
        print(f"이미 끝난 JOB입니다(state={state}, end_reason={opt_s(job, 'end_reason')}).")
        print_session(member, sid, now_dt())
        return 0
    if not args.apply:
        print(f"열린 JOB입니다(state={state}). 취소하려면 --apply를 붙이세요.")
        print_session(member, sid, now_dt())
        return 0
    try:
        get_client().transact_write_items(TransactItems=cancel_job_items(job, now=now_dt()))
    except Exception as exc:
        if not is_cancelled(exc):
            raise
        codes = cancel_codes(exc)
        if codes and codes[0] == "ConditionalCheckFailed":
            after = get_job(member, sid)
            print(
                "취소하지 못했습니다: 그 사이에 JOB이 끝났거나 지워졌습니다"
                f"(state={after and after['state']['S']})."
            )
            return 1
        print(f"겹친 쓰기로 취소하지 못했습니다({codes}). 같은 명령을 다시 실행하세요.")
        return 1
    print("취소했습니다(closed, cancelled). 큐 포인터도 지웠습니다.")
    print_session(member, sid, now_dt())
    print(
        "탈퇴 전: 위 '탈퇴 준비'가 '됨'이 될 때까지 judge_control --show로 확인한 뒤 "
        "withdraw_member --judge-stopped를 실행하세요."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
