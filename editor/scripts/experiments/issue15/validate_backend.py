#!/usr/bin/env python3
"""Direct parity check against the pinned GitHub backend's real select_targets."""
import json
import sys
from pathlib import Path
REPO_ROOT=Path(__file__).resolve().parents[4]
sys.path.insert(0,str(REPO_ROOT/"server"/"backend"))
from app.adoption import select_targets

def main(path):
    rows=[json.loads(s) for s in Path(path).read_text(encoding="utf-8").splitlines() if s.strip()]
    passed=0
    for session in rows:
        final=session["events"][-1]["seq"]
        actual=select_targets(session["events"],[{"base_seq":r["base_seq"]} for r in session["requests"]],final)
        if actual!=session["a_targets"]:
            raise AssertionError("server mismatch "+session["session_id"]+"\n"+str(actual))
        passed+=1
    if passed!=60: raise AssertionError("Expected 60 synthetic sessions")
    print(json.dumps({"status":"PASS","server_target_parity_sessions":passed},ensure_ascii=False))
if __name__=="__main__":
    if len(sys.argv)!=2: raise SystemExit("usage: python validate_backend.py <sessions.jsonl>")
    main(sys.argv[1])
