#!/usr/bin/env python3
"""Offline, stdlib-only, evidence-bound Chapter judge contract (v1).

This module verifies output syntax, provenance quotations and repeat/peer agreement.
It DOES NOT establish creative authorship, semantic attribution or judge validity.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
from typing import Any

DIMS = ("content", "structure", "expression", "word")
VALUES = frozenset(("1", "2", "3", "4", "5", "uncertain", "not_applicable"))
LINK_LEVELS = frozenset(("direct", "candidate", "global", "unattributed", "operational"))
PACKET_SCHEMA = "chapter-judge-packet-v1"
RATING_SCHEMA = "chapter-judge-rating-v1"
RUBRIC = "chapter-contribution-v1"


def canonical(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def digest(obj: Any) -> str:
    return sha256(canonical(obj).encode("utf-8")).hexdigest()


def text_hash(value: str) -> str:
    return sha256(value.encode("utf-8")).hexdigest()


def _require(ok: bool, message: str) -> None:
    if not ok:
        raise ValueError(message)


def _sealed(record: dict, key: str) -> bool:
    return record[key] == digest({k: v for k, v in record.items() if k != key})


def make_packet(unit_id: str, chapter_text: str, evidence: list[dict]) -> dict:
    """Only frozen, blinded, evidence-linked excerpts; never scores/participant answers."""
    packet = dict(schema=PACKET_SCHEMA, unit_id=unit_id, chapter_text=chapter_text, evidence=evidence)
    packet["packet_sha256"] = digest(packet)
    validate_packet(packet)
    return packet


def validate_packet(packet: dict) -> None:
    _require(isinstance(packet, dict), "packet must be an object")
    _require(set(packet) == {"schema", "unit_id", "chapter_text", "evidence", "packet_sha256"}, "packet fields invalid (including participant leakage)")
    _require(packet["schema"] == PACKET_SCHEMA, "packet schema invalid")
    _require(isinstance(packet["unit_id"], str) and bool(packet["unit_id"]), "unit_id invalid")
    _require(isinstance(packet["chapter_text"], str) and bool(packet["chapter_text"]), "chapter_text invalid")
    _require(isinstance(packet["evidence"], list) and bool(packet["evidence"]), "evidence missing")
    ids: set[str] = set()
    for ev in packet["evidence"]:
        _require(isinstance(ev, dict) and set(ev) == {"id", "level", "kind", "text", "excerpt_sha256", "source_sha256"}, "evidence fields invalid")
        _require(isinstance(ev["id"], str) and ev["id"] not in ids and bool(ev["id"]), "duplicate/invalid evidence id")
        ids.add(ev["id"])
        _require(ev["level"] in LINK_LEVELS, "evidence level invalid")
        _require(ev["kind"] in ("ai_request", "event", "snapshot"), "evidence kind invalid")
        _require(isinstance(ev["text"], str) and bool(ev["text"]), "evidence text invalid")
        _require(isinstance(ev["source_sha256"], str) and len(ev["source_sha256"]) == 64, "source SHA missing")
        _require(ev["excerpt_sha256"] == text_hash(ev["text"]), "excerpt hash mismatch")
    _require(isinstance(packet["packet_sha256"], str) and _sealed(packet, "packet_sha256"), "packet SHA mismatch")


def make_rating(packet: dict, judge_id: str, repeat_index: int, ratings: dict, rationale: dict) -> dict:
    validate_packet(packet)
    record = dict(schema=RATING_SCHEMA, rubric_version=RUBRIC, unit_id=packet["unit_id"],
                  packet_sha256=packet["packet_sha256"], judge_id=judge_id,
                  repeat_index=repeat_index, ratings=ratings, rationale=rationale)
    record["response_sha256"] = digest(record)
    validate_rating(packet, record)
    return record


def validate_rating(packet: dict, record: dict) -> None:
    validate_packet(packet)
    _require(isinstance(record, dict) and set(record) == {"schema", "rubric_version", "unit_id", "packet_sha256", "judge_id", "repeat_index", "ratings", "rationale", "response_sha256"}, "rating fields invalid")
    _require(record["schema"] == RATING_SCHEMA and record["rubric_version"] == RUBRIC, "rating schema/rubric mismatch")
    _require(record["unit_id"] == packet["unit_id"] and record["packet_sha256"] == packet["packet_sha256"], "rating bound to different packet")
    _require(isinstance(record["judge_id"], str) and bool(record["judge_id"]), "judge_id missing")
    _require(type(record["repeat_index"]) is int and record["repeat_index"] >= 1, "repeat index invalid")
    _require(isinstance(record["ratings"], dict) and set(record["ratings"]) == set(DIMS), "rating dimensions invalid")
    _require(isinstance(record["rationale"], dict) and set(record["rationale"]) == set(DIMS), "rationale dimensions invalid")
    eligible = {e["id"]: e for e in packet["evidence"] if e["level"] in ("direct", "candidate", "global")}
    for dim in DIMS:
        value = record["ratings"][dim]
        _require(type(value) is str and value in VALUES, f"invalid {dim} rating")
        reason = record["rationale"][dim]
        _require(isinstance(reason, dict) and set(reason) == {"evidence_id", "quote", "explanation"}, f"{dim}: rationale invalid")
        _require(isinstance(reason["explanation"], str) and bool(reason["explanation"].strip()), f"{dim}: explanation missing")
        if value in ("uncertain", "not_applicable"):
            _require(reason["quote"] is None and reason["evidence_id"] is None, f"{dim}: nonnumeric should not assert evidence")
        else:
            ev = eligible.get(reason["evidence_id"])
            _require(ev is not None, f"{dim}: missing or ineligible evidence")
            _require(isinstance(reason["quote"], str) and bool(reason["quote"].strip()) and reason["quote"] in ev["text"], f"{dim}: fabricated quote")
    _require(isinstance(record["response_sha256"], str) and _sealed(record, "response_sha256"), "rating hash mismatch")


def weighted_kappa(pairs: list[tuple[int, int]]) -> float | None:
    """Quadratic weighted kappa on valid 1-5 pairs only; undefined if no variance."""
    if not pairs:
        return None
    n = len(pairs)
    l = Counter(a for a, _ in pairs)
    r = Counter(b for _, b in pairs)
    observed = sum(((a - b) / 4) ** 2 for a, b in pairs) / n
    expected = sum((l[i] / n) * (r[j] / n) * ((i - j) / 4) ** 2
                   for i in range(1, 6) for j in range(1, 6))
    if expected == 0:
        return 1.0 if observed == 0 else None
    return round(1 - observed / expected, 6)


def agreement(packets: list[dict], ratings: list[dict]) -> dict:
    pindex = {}
    for packet in packets:
        validate_packet(packet)
        _require(packet["unit_id"] not in pindex, "duplicate unit_id")
        pindex[packet["unit_id"]] = packet
    groups: dict[tuple[str, str], dict[int, dict]] = defaultdict(dict)
    for record in ratings:
        packet = pindex.get(record["unit_id"])
        _require(packet is not None, "unrecognized rating unit")
        validate_rating(packet, record)
        key = (record["unit_id"], record["judge_id"])
        _require(record["repeat_index"] not in groups[key], "duplicate judge repeat")
        groups[key][record["repeat_index"]] = record
    _require(bool(groups), "no judge ratings")
    # All comparison pairs grouped by independent unit; more repeats do NOT increase N.
    repeats = []
    between = []
    per_dimension = {}
    for unit in pindex:
        judges = {judge: runs for (uid, judge), runs in groups.items() if uid == unit}
        for judge, runs in judges.items():
            _require(1 in runs, "missing judge baseline repeat")
            for i in sorted(runs):
                if i != 1:
                    repeats.append((runs[1], runs[i]))
        names = sorted(judges)
        for i in range(len(names)):
            for j in range(i + 1, len(names)):
                between.append((judges[names[i]][1], judges[names[j]][1]))
    for dim in DIMS:
        repeated_values = [(a["ratings"][dim], b["ratings"][dim]) for a, b in repeats]
        peer_values = [(a["ratings"][dim], b["ratings"][dim]) for a, b in between]
        numeric = [(int(a), int(b)) for a, b in peer_values if a in "12345" and b in "12345"]
        per_dimension[dim] = {
            "repeat_pairs": len(repeated_values),
            "repeat_exact": None if not repeated_values else round(sum(a == b for a, b in repeated_values) / len(repeated_values), 6),
            "peer_pairs": len(peer_values),
            "peer_exact_all_labels": None if not peer_values else round(sum(a == b for a, b in peer_values) / len(peer_values), 6),
            "peer_numeric_pairs": len(numeric),
            "peer_weighted_kappa_numeric": weighted_kappa(numeric),
            "baseline_uncertain_count": sum(r[1]["ratings"][dim] == "uncertain" for r in groups.values()),
            "baseline_not_applicable_count": sum(r[1]["ratings"][dim] == "not_applicable" for r in groups.values()),
        }
    return {"schema": "chapter-judge-audit-v1", "units": len(pindex),
            "judge_baselines": len(groups), "total_rating_records": len(ratings),
            "by_dimension": per_dimension,
            "scientific_validity": "NOT_TESTED", "human_comparison": "NOT_MEASURED"}


def difference_in_change(records: list[dict]) -> dict:
    """Descriptive A/B contrast; never labels self-report as ground truth or causal proof."""
    arms = {"log_only": [], "log_plus_judge": []}
    seen = set()
    for record in records:
        _require(set(record) == {"session_id", "arm", "pre_pct", "post_pct"}, "survey fields invalid")
        session = record["session_id"]
        _require(isinstance(session, str) and session and session not in seen, "duplicate session")
        seen.add(session)
        arm = record["arm"]
        _require(arm in arms, "unknown experimental arm")
        for name in ("pre_pct", "post_pct"):
            value = record[name]
            _require(type(value) in (float, int) and 0 <= value <= 100, "survey percent out of bounds")
        arms[arm].append(record["post_pct"] - record["pre_pct"])
    _require(all(arms.values()), "both arms need completed sessions")
    means = {arm: round(sum(values) / len(values), 6) for arm, values in arms.items()}
    return {"schema": "chapter-exposure-contrast-v1", "n_by_arm": {k: len(v) for k, v in arms.items()},
            "mean_delta_by_arm": means,
            "difference_log_plus_judge_minus_log_only": round(means["log_plus_judge"] - means["log_only"], 6),
            "interpretation": "DESCRIPTIVE_ONLY; random assignment, blinding and real human data not verified"}


def load_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def main() -> None:
    ap = argparse.ArgumentParser(description="Audit evidence-bound, blinded judge ratings (no LLM calls)")
    ap.add_argument("--packets", type=Path, required=True)
    ap.add_argument("--ratings", type=Path, required=True)
    args = ap.parse_args()
    print(json.dumps(agreement(load_jsonl(args.packets), load_jsonl(args.ratings)), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
