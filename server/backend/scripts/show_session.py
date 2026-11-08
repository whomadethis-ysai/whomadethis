"""Print what the server stored for a session, and check the event sequence.

Usage:
  uv run python -m scripts.show_session                      # latest session of member1
  uv run python -m scripts.show_session <sid>
  uv run python -m scripts.show_session <sid> --steps        # also print ProseMirror steps
  uv run python -m scripts.show_session --member member2     # another member
"""

import json
import sys

from app.store import load_event, query_prefix


def latest_session_id(member_id: str) -> str | None:
    metas = [i for i in query_prefix(member_id, "S#") if i["SK"]["S"].endswith("#META")]
    if not metas:
        return None
    latest = max(metas, key=lambda i: i["created_at"]["S"])
    return latest["SK"]["S"].split("#")[1]


def main(argv: list[str]) -> int:
    member_id = "member1"
    if "--member" in argv:
        i = argv.index("--member")
        member_id = argv[i + 1]
        argv = argv[:i] + argv[i + 2 :]
    show_steps = "--steps" in argv
    args = [a for a in argv if not a.startswith("--")]
    sid = args[0] if args else latest_session_id(member_id)
    if sid is None:
        print("no sessions found")
        return 1

    items = query_prefix(member_id, f"S#{sid}#")
    meta = next((i for i in items if i["SK"]["S"].endswith("#META")), None)
    if meta is None:
        print(f"session {sid} not found")
        return 1

    events = sorted((i for i in items if "#EV#" in i["SK"]["S"]), key=lambda i: int(i["seq"]["N"]))
    ai_reqs = [i for i in items if i["SK"]["S"].endswith("#REQ")]
    ai_res = [i for i in items if "#RES#" in i["SK"]["S"]]
    flags = meta.get("integrity_flags", {}).get("SS", [])

    print(f"session   {sid}")
    print(f"member    {member_id}  variant={meta.get('variant', {}).get('S')}")
    print(f"status    {meta['status']['S']}  last_seq={meta['last_seq']['N']}  flags={flags}")
    print(f"created   {meta['created_at']['S']}")
    print()
    print(f"events ({len(events)})")
    counts: dict[str, int] = {}
    for item in events:
        ev = load_event(item)
        counts[ev["type"]] = counts.get(ev["type"], 0) + 1
        steps = ev["payload"].get("steps", [])
        extra = ""
        if "suggestion_id" in ev["payload"]:
            extra = f"  suggestion={ev['payload']['suggestion_id'][:8]}"
        print(f"  seq {ev['seq']:>4}  {ev['type']:<12} steps={len(steps)}{extra}")
        if show_steps:
            for step in steps:
                print(f"      {json.dumps(step, ensure_ascii=False)}")

    seqs = [int(i["seq"]["N"]) for i in events]
    contiguous = seqs == list(range(1, len(seqs) + 1))
    matches_meta = len(seqs) == int(meta["last_seq"]["N"])
    print()
    print(f"by type   {counts}")
    print(f"seq check 1..{len(seqs)} contiguous={contiguous}  matches last_seq={matches_meta}")
    print()
    print(f"AI requests ({len(ai_reqs)}), responses ({len(ai_res)})")
    for item in ai_reqs:
        status = item["status"]["S"]
        if "response" not in item:
            print(f"  {item['SK']['S'].split('#')[3][:8]}  {status}")
            continue
        resp = json.loads(item["response"]["S"])
        print(
            f"  {resp['suggestion_id'][:8]}  {resp['button_id']}  {status:<12} "
            f"{resp['original']!r} -> {resp['proposed']!r}"
        )
    return 0 if contiguous and matches_meta else 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
