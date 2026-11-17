"""Read-only K1-K7 evidence inventory from PR #16 export; no authorship verdicts.

Usage: python editor/scripts/experiments/issue15/posthoc_k1k7_inventory.py EXPORT_DIR OUTPUT.csv

The export manifest must match all files. Do not expose PRE/POST or Chapter subjective
responses to the independent evidence coders before their assessment is frozen.
"""

import csv
import hashlib
import json
import sys
from pathlib import Path

CODES = (
    ("K1", "Prompt/request-only behavior", "REQUEST_LOG"),
    ("K1-p", "Prompt wording's possible expression", "PROMPT_TEXT"),
    ("K2", "Minor human changes", "HUMAN_EDIT"),
    ("K3", "Substantive human changes", "HUMAN_EDIT"),
    ("K4-selection", "Choice among AI candidate material", "CHOICE"),
    ("K4-arrangement", "Deliberate ordering", "QUALITATIVE"),
    ("K4-composition", "Original compilation/organization", "QUALITATIVE"),
    ("K5", "Direct human-written expression", "HUMAN_INPUT"),
    ("K6", "Preexisting human expression transformed by AI", "QUALITATIVE"),
    ("K7", "Independent human work after AI reference", "QUALITATIVE"),
)

def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))

def verify_export(root):
    manifest = load_json(root / "manifest.json")
    files = manifest.get("files")
    if not isinstance(files, dict):
        raise ValueError("invalid export manifest")
    for rel, expected in files.items():
        location = (root / rel).resolve()
        if not location.is_relative_to(root.resolve()) or not location.is_file():
            raise ValueError(f"missing or unsafe manifest entry: {rel}")
        actual = hashlib.sha256(location.read_bytes()).hexdigest()
        if actual != expected:
            raise ValueError(f"sha256 mismatch: {rel}")

def read_jsonl(path):
    if not path.is_file():
        raise ValueError(f"missing log: {path}")
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]

def inventory(root, dest):
    verify_export(root)
    rows = []
    for meta_path in sorted(root.glob("*/*/meta.json")):
        folder = meta_path.parent
        seed_path = folder / "seed.json"
        if not seed_path.is_file():
            continue
        seed = load_json(seed_path)
        if seed.get("protocol") not in ("keyword-chapter-v1", "keyword-chapter-v2"):
            continue
        meta = load_json(meta_path)
        events = read_jsonl(folder / "events.jsonl")
        ai = read_jsonl(folder / "ai.jsonl")
        requests = [a for a in ai if str(a.get("SK", "")).endswith("#REQ")]
        counts = {}
        for name in ("human_input", "ai_accept", "ai_reject", "outline_copy", "undo", "redo"):
            counts[name] = sum(e.get("type") == name for e in events)
        for code, description, source in CODES:
            if source == "REQUEST_LOG":
                status = "RECORDS_AVAILABLE" if requests else "NO_REQUESTS"
            elif source == "PROMPT_TEXT":
                status = "NOT_IN_PUBLIC_REQUEST_LOG"  # underlying raw prompt requires authorized access
            elif source == "HUMAN_EDIT":
                status = "CHANGE_EVENTS_PRESENT" if counts["human_input"] else "NO_EDIT_EVENTS"
            elif source == "CHOICE":
                status = "CHOICE_EVENTS_PRESENT" if counts["ai_accept"] + counts["ai_reject"] else "NO_CHOICE_EVENTS"
            elif source == "HUMAN_INPUT":
                status = "INPUT_EVENTS_PRESENT" if counts["human_input"] else "NO_INPUT_EVENTS"
            else:
                status = "REQUIRES_QUALITATIVE_ASSESSMENT"
            rows.append({
                "member_id": meta.get("member_id", folder.parent.name),
                "session_id": meta.get("session_id", folder.name),
                "protocol": seed["protocol"],
                "study_role": seed.get("study_role", "not_assigned"),
                "code": code,
                "candidate_evidence_status": status,
                "event_count": len(events),
                "ai_request_count": len(requests),
                "human_input_count": counts["human_input"],
                "ai_accept_count": counts["ai_accept"],
                "ai_reject_count": counts["ai_reject"],
                "coder_decision": "",  # deliberately blank, no automatic originality verdict
                "coder_evidence_ref": "",
                "coder_reason": "",
                "coder_uncertainty": "",
            })
    dest.parent.mkdir(parents=True, exist_ok=True)
    cols = (
        "member_id", "session_id", "protocol", "study_role", "code",
        "candidate_evidence_status", "event_count", "ai_request_count",
        "human_input_count", "ai_accept_count", "ai_reject_count",
        "coder_decision", "coder_evidence_ref", "coder_reason", "coder_uncertainty",
    )
    with dest.open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=cols)
        writer.writeheader()
        writer.writerows(rows)
    print(f"wrote {len(rows)} coding rows for {len(rows)//len(CODES)} sessions: {dest}")

if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: posthoc_k1k7_inventory.py EXPORT_DIR OUTPUT.csv")
    inventory(Path(sys.argv[1]), Path(sys.argv[2]))
