"""Make one invented narrative fixture and its invented V1 receipt on local disk."""

import argparse
import json
import os
from pathlib import Path

from handoff_cli import core
from b8_formats import NORMALIZED_RULE
from packet_replay import document_text, utf16

UNIT = "SYNTHETIC-C01"


def replace(at, text):
    return {"stepType": "replace", "from": at, "to": at,
            "slice": {"content": [{"type": "text", "text": text}]}}


def fixture():
    before = "가상의 물시계는 보랏빛 기어로 작동했다. 관측자는 매일 아침 북쪽 받침대를 살폈다."
    chosen = " 톱니 소리가 잠깐 멎었다."
    later = " 관측자는 유리병을 바꿔 높이를 다시 쟀다."
    end = " 그 뒤 기어가 다시 돌았다."
    fragments = {1: before, 3: chosen, 4: later, 6: end}
    kinds = ["human_input", "blur", "ai_accept", "human_input", "ai_reject", "human_input", "focus"]
    events, draft = [], ""
    for seq, kind in enumerate(kinds, 1):
        payload = {}
        if seq in fragments:
            payload["steps"] = [replace(len(utf16(draft)) + 1, fragments[seq])]
            draft += fragments[seq]
        events.append({"seq": seq, "type": kind, "payload": payload})
    trace = core.replay(events)
    final = document_text(trace.event_tokens[-1])
    requests = {}
    spec = [
        ("A1", 1, "accepted", [chosen, " 바닷바람이 유리병을 흔들었다."]),
        ("A2", 4, "dismissed", [" 기어가 종이 위에 흰 가루를 남겼다.", " 벽에 파란 그림자가 일었다."]),
    ]
    for alias, seq, status, candidates in spec:
        requests[alias] = {"after_event": seq, "button_id": "continue", "stage": "sentence",
                           "status": status, "output": "continue",
                           "context": {"before_cursor": document_text(trace.event_tokens[seq]), "after_cursor": ""},
                           "response": {"original": "", "proposed_candidate": 1, "candidates": candidates},
                           "raw_responses": [core.pack_raw_response(1, core.encode(
                               [item.strip() for item in candidates]).decode(), candidates)]}
    timeline = []
    for event, deltas in zip(events, trace.deltas, strict=True):
        seq, kind = event["seq"], event["type"]
        group = {"first_event": seq, "type": kind, "edits": [core.encode_steps(deltas)]}
        if kind == "human_input":
            group["net_edit"] = core.splice(document_text(trace.event_tokens[seq-1]),
                                            document_text(trace.event_tokens[seq]))
        if seq == 3:
            group["ai_action"] = {"request": "A1", "candidate_index": 0}
        if seq == 5:
            group["ai_action"] = {"request": "A2", "reason": "synthetic-dismissal"}
        timeline.append(group)
    evidence = {f"E{seq}": [1, [], None] for seq in range(1, len(events)+1)}
    evidence.update({"E1": [2, ["C01"], True, "가상의 물시계는 보랏빛 기어로 작동했다."],
                     "E3": [3, ["C01"], True, chosen.strip()],
                     "E4": [2, ["C01"], True, later.strip()],
                     "E5": [0, [], False],
                     "A1": [3, ["C01"], None, "response"], "A2": [0, [], None],
                     "D": [4, [], None, "chapters"]})
    base = {"schema": core.SCHEMA, "unit": UNIT, "target_chapter": "C01", "chapters": {"C01": final},
            "final_text": final, "ai_requests": requests, "timeline": timeline, "final_provenance": [],
            "evidence": evidence, "evidence_levels": list(core.LEVELS), "citation_rule": NORMALIZED_RULE,
            "evidence_columns": ["level_index", "chapters", "inserted_text_survives", "quote_or_source"]}
    evidence_ids, original_text, sources = {}, {}, []
    for key, row in evidence.items():
        original_id = "EV:document" if key == "D" else f"EV:synthetic:{key}"
        source = {"sample": key, "text": list(core.quotation_sources(base, key))}
        if key == "E5":
            source["text"] = ["synthetic-dismissal"]
        item = source if key == "D" else {"source": source}
        text = core.encode(item).decode()
        original_text[original_id] = text
        evidence_ids[key] = original_id
        sources.append({"id": original_id, "level": core.LEVELS[row[0]],
                        "kind": "snapshot" if key == "D" else "ai_request" if key.startswith("A") else "event",
                        "text": text, "excerpt_sha256": core.digest(text.encode()),
                        "source_sha256": core.digest(core.encode(source))})
    legacy = core.seal({"schema": "chapter-judge-packet-v1", "unit_id": "SYNTHETIC-LEGACY",
                        "chapter_text": final, "evidence": sources})
    receipt = {"source_kind": "synthetic-fixture-only", "original_evidence_text": original_text,
               "packets": {UNIT: {"bottom_up_sha256": core.digest(core.encode(base)), "evidence_ids": evidence_ids,
                                  "original_evidence_levels": {k: core.LEVELS[r[0]] for k, r in evidence.items()},
                                  "synthetic_v1_wire_sha256": core.digest(core.encode(legacy))}}}
    def judgment(alias, quote):
        answer = {"ratings": {d: "uncertain" for d in core.DIMENSIONS},
                  "rationale": {d: {"evidence_id": None, "quote": None, "explanation": "근거가 제한적입니다."}
                                for d in core.DIMENSIONS}}
        answer["ratings"]["expression"] = "2"
        answer["rationale"]["expression"] = {"evidence_id": alias, "quote": quote,
                                               "explanation": "채택문은 표현에 대한 제한된 근거입니다."}
        return answer
    return {"b0.json": base, "synthetic-v1.json": legacy, "receipt.json": receipt,
            "judgment-pass.json": judgment("E3", chosen.strip()),
            "judgment-fabricated.json": judgment("E3", "기록에 없는 문장입니다."),
            "judgment-ineligible.json": judgment("E5", "synthetic-dismissal")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    values = fixture()
    args.output.mkdir(mode=0o700)
    for name, value in values.items():
        path = args.output / name
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as handle:
            handle.write(core.encode(value))
    print(json.dumps({"synthetic_files": len(values)}))


if __name__ == "__main__":
    main()
