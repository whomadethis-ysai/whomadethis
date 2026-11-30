"""Apply the final B8 presentations to the frozen 39-packet corpus."""

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

from b8_formats import (
    HERE, POLICIES, STAGES, REFERENCE, TIMELINE_PREVIEW,
    core, present, quotation_sources, restore, restore_verified, wire,
)
from context_formats import FORMATS, target_links
from context_metrics import JsonSpans, exact_spans, gap, string_metrics, summarize
from optimize import ARCHIVE, BASELINE, METHODS, citation_fixtures, make_judgment, plain_json, csv_output, save, verify_saved

OPT = HERE.parent / "run-20261128"
CONTEXT = HERE.parent / "context-audit" / "run-20261128"
OUTPUT = HERE / "run-20261128"
EXPECTED = {"event_boundaries": 1104, "plaintext_steps": 9553, "ai_requests": 49,
            "raw_responses": 49, "candidates": 233, "accepts": 35, "rejects": 14}


def group_key(packet, alias):
    return "target_evidence" if alias in packet.get("target_evidence", {}) else "citations"


def quote_display_spans(packet, positions, alias):
    if alias == "D":
        return [(positions.keys[name, key], positions.values[name, key])
                for name in ("target", "other_chapters") for key in packet[name]]
    root = group_key(packet, alias), alias
    anchor = positions.keys[root]
    item = packet[root[0]][alias]
    spans = []
    if alias.startswith("E"):
        if "quote" in item:
            spans.append(positions.values[(*root, "quote")])
    else:
        response = item["response"]
        if response:
            spans.extend(positions.values[(*root, "response", "candidates", i)]
                         for i in range(len(response["candidates"])))
            spans.extend(positions.values[(*root, "response", field)]
                         for field in ("original", "proposed") if field in response)
        if "selection" in item:
            spans.append(positions.values[(*root, "selection")])
    return [(anchor, span) for span in spans]


def evidence_metrics(raw, packet, base, samples):
    positions = JsonSpans(raw)
    eligible, related = [], []
    target = positions.values["target", f"D/{base['target_chapter']}"]
    for alias, sample in samples.items():
        chosen = []
        for anchor, source in quote_display_spans(packet, positions, alias):
            fragments = exact_spans(raw, [source], sample, json_value=True)
            if fragments:
                chosen.append(gap(anchor, fragments))
        core.require(bool(chosen), "declared display has no exact V1-compatible quote")
        eligible.append({"id": alias, "display_id_to_quote_bytes": min(chosen)})
    for alias in target_links(base):
        anchor = positions.keys[group_key(packet, alias), alias]
        related.append({"id": alias, "target_to_display_id_bytes": gap(target, [anchor])})
    return eligible, related


def part_counts(values):
    parts = refs = 0
    for value in values:
        if isinstance(value, list):
            parts += len(value)
            refs += sum(isinstance(part, dict) for part in value)
        elif value:
            parts += 1
    joins = max(0, parts - 1)
    return {"pieces": parts, "lookups": refs, "joins": joins, "operations": refs + joins}


def references(packet, base, frozen):
    data = packet[REFERENCE]
    counts = Counter()
    contexts, accepts = [], []
    for alias, request in data["ai_requests"].items():
        fields = {**request["context"], **request.get("literal_context", {})}
        if "selection" in packet[group_key(packet, alias)].get(alias, {}):
            fields["selection"] = packet[group_key(packet, alias)][alias]["selection"]
        ctx = part_counts([value for key, value in fields.items() if key != "selection"])
        contexts.append({"id": alias, **ctx})
        counts["display_context_block_links"] += ctx["lookups"]
        counts["request_to_citation_response_links"] += int("response" not in request)
        if response := request.get("response"):
            counts["candidate_to_acceptance_text_links"] += sum(
                isinstance(text, dict) for text in response["candidates"])
    final = (part_counts([packet["final_document"]]) if "final_document" in packet
             else part_counts([data["final_layout"]]) if "final_layout" in data
             else part_counts([data["final_text"]]))
    counts["display_final_chapter_links"] = final["lookups"]
    for a, b in zip(data["timeline"], frozen["timeline"], strict=True):
        if isinstance(b, list):
            core.require(len(a) in (len(b), len(b) + 1) and a[:len(b)] == b,
                         "B8 changed a compact timeline row")
            first, kind = b[:2]
            action = b[3] if len(b) > 3 and isinstance(b[3], dict) else {}
            preview = a[-1] if len(a) == 5 else None
        else:
            core.require({k: v for k, v in a.items() if k != TIMELINE_PREVIEW} == b,
                         "B8 changed a timeline row")
            first, kind, action = b["first_event"], b["type"], b.get("ai_action", {})
            preview = a.get(TIMELINE_PREVIEW)
        if kind == "human_input":
            core.require(a == b, "B8 changed compact human edits")
            counts["human_timeline_rows_unchanged"] += 1
        if kind in ("ai_accept", "ai_reject"):
            counts["normalized_action_request_links"] += int("request" in action)
        if kind == "ai_accept" and "candidate_index" in action:
            literal = preview is not None
            if literal:
                selected = base["ai_requests"][action["request"]]["response"]["candidates"][action["candidate_index"]]
                core.require(preview == selected, "displayed candidate was not accepted")
            accepts.append({"id": f"E{first}", "operations": 0 if literal else 2, "has_literal": literal})
    counts["evidence_level_position_mappings"] = (
        len(data["evidence"]) + len(data.get("other_evidence", []))
        + len(packet["citations"]) + len(packet.get("target_evidence", {})) + 1
    )
    counts["timeline_column_position_mappings"] = len(data["timeline"]) if "timeline_columns" in data else 0
    counts["ai_requests_separate_from_timeline"] = len(data["ai_requests"])
    return {"counts": dict(counts), "contexts": contexts, "final_document": final, "accepts": accepts}


def citation_checks(packet, base, sidecar, samples, bad):
    for alias, quote in samples.items():
        new = list(quotation_sources(packet, alias))
        old = list(core.quotation_sources(base, alias))
        core.require(sorted(new) == sorted(old), "B8 changed the literal quote domain")
        core.require(not core.validate_judgment(make_judgment(alias, quote), base, sidecar),
                     "a valid original quote fails the original validator")
    for alias, quote in bad:
        core.require(core.validate_judgment(make_judgment(alias, quote), base, sidecar)
                     == ["content:missing_ineligible_or_fabricated_quote"],
                     "an invalid citation passed original validation")


def validate_judgment(packet, raw, sidecar, frozen):
    base = restore_verified(packet, frozen)
    return core.validate_judgment(raw, base, sidecar)


def merge(rows):
    total = Counter()
    for row in rows:
        total.update(row)
    return dict(sorted(total.items()))


def merge_ledger(rows):
    totals = defaultdict(lambda: defaultdict(Counter))
    for row in rows:
        for category, values in row.items():
            for action, tally in values.items():
                totals[category][action].update(tally)
    return {category: {action: dict(tally) for action, tally in values.items()}
            for category, values in totals.items()}


def stat_candidate(rows):
    ordinary = [row["utf8_bytes"] for row in rows if row["group"] == "ordinary_proxy"]
    refs = [row["references"] for row in rows]
    contexts = [context for item in refs for context in item["contexts"]]
    accepts = [accept for item in refs for accept in item["accepts"]]
    finals = [item["final_document"] for item in refs]
    return {
        "all_bytes": summarize(row["utf8_bytes"] for row in rows),
        "ordinary_bytes": summarize(ordinary),
        "ordinary_in_25_to_40_KB": sum(25_000 <= size <= 40_000 for size in ordinary),
        "distance": {
            "display_id_to_quote_bytes": summarize(item["display_id_to_quote_bytes"]
                                                     for row in rows for item in row["evidence_distances"]),
            "target_to_display_id_bytes": summarize(item["target_to_display_id_bytes"]
                                                     for row in rows for item in row["target_distances"]),
        },
        "reference_counts": merge(item["counts"] for item in refs),
        "draft_pieces_and_steps": merge({k: item[k] for k in ("pieces", "lookups", "joins", "operations")}
                                       for item in contexts),
        "final_pieces_and_steps": merge(finals),
        "accepted_candidate_read_operations": sum(item["operations"] for item in accepts),
        "accepted_candidate_direct_displays": sum(item["has_literal"] for item in accepts),
        "continuity": {name: merge(row["strings"]["continuity"][name] for row in rows)
                       for name in rows[0]["strings"]["continuity"]},
        "whole_scalar_repetition": merge({k: v for k, v in row["strings"]["exact_repeats"].items()
                                          if type(v) is int} for row in rows),
        "placement_ledger": merge_ledger(row["placement_ledger"] for row in rows),
        "citations": merge(row["citation_validation"] for row in rows),
        "chapter_bytes_also_in_direct_final": sum(row["chapter_bytes_also_in_direct_final"] for row in rows),
    }


def previous_wires(unit, baseline, optimization, ctx):
    yield "B0", baseline / "packets" / f"{unit}.json"
    for name in METHODS[1:]:
        yield name, optimization / "packets" / name / f"{unit}.json"
    for name in FORMATS:
        suffix = ".tagged" if name == "B7-B" else ".txt"
        yield name, ctx / "packets" / name / f"{unit}{suffix}"


def compute(archive_path, baseline, optimization, ctx):
    old = json.loads((ctx / "context-comparison.json").read_bytes())
    frozen = json.loads((ctx / "b6-freeze.json").read_bytes())
    archive = core.Archive(archive_path)
    core.require(archive.sha256 == old["archive_sha256"] == frozen["archive_sha256"], "archive SHA differs")
    core.run(archive, baseline, verify=True)
    per_unit, output, sessions = {}, {}, {}
    source_totals = Counter()
    prior_hashes = {}
    for unit, versions in sorted(old["per_packet"].items()):
        session = unit.split("-")[0]
        if session not in sessions:
            sidecar = json.loads((baseline / "private" / f"{session}.json").read_bytes())
            source = archive.session(sidecar["source_environment"], sidecar["source_session"])
            history = core.replay(source["events"])
            requests, aliases, raw_requests = core.make_requests(source, history)
            timeline = core.make_timeline(source, history, aliases, raw_requests, requests)
            sessions[session] = sidecar, history, requests, timeline
            source_totals.update(
                event_boundaries=len(source["events"]), plaintext_steps=sum(map(len, history.step_texts)),
                ai_requests=len(requests),
                raw_responses=sum(len(x["raw_responses"]) for x in requests.values()),
                candidates=sum(len(x["response"]["candidates"]) for x in requests.values() if x["response"]),
                accepts=sum(event["type"] == "ai_accept" for event in source["events"]),
                rejects=sum(event["type"] == "ai_reject" for event in source["events"]),
            )
        prior_hashes[unit] = {}
        preserved_wires = {}
        for method, location in previous_wires(unit, baseline, optimization, ctx):
            raw = location.read_bytes()
            prior_hashes[unit][method] = core.digest(raw)
            core.require(prior_hashes[unit][method] == versions[method]["sha256"],
                         f"{unit} {method} previous wire hash differs")
            if method in ("B0", "B6"):
                preserved_wires[method] = raw
        core.require(prior_hashes[unit]["B6"] == frozen["packet_sha256"][unit], "frozen B6 mismatch")
        sidecar, history, requests, timeline = sessions[session]
        b6 = json.loads(preserved_wires["B6"])
        base = json.loads(preserved_wires["B0"])
        samples, bad = citation_fixtures(base, sidecar)
        per_unit[unit] = {}
        for stage in STAGES:
            for policy in POLICIES:
                key = f"{stage}-{policy}"
                packet, ledger = present(b6, stage, policy)
                raw = wire(packet)
                decoded = json.loads(raw)
                normalized = restore_verified(decoded, b6)
                core.require(core.encode(normalized) == preserved_wires["B0"]
                             and normalized["ai_requests"] == requests and normalized["timeline"] == timeline,
                             "normalized B8 changes raw session timeline or request context")
                core.check_timeline(normalized["timeline"], normalized["final_text"], history)
                citation_checks(packet, normalized, sidecar, samples, bad)
                evidence, related = evidence_metrics(raw, decoded, normalized, samples)
                chapter_overlap = sum(len(text.encode()) for text in normalized["chapters"].values()
                                      if "final_document" in packet and text in packet["final_document"])
                per_unit[unit][key] = {
                    "group": versions["B6"]["group"], "sha256": core.digest(raw), "utf8_bytes": len(raw),
                    "normalized_bytes_identical": True,
                    "references": references(packet, normalized, b6),
                    "evidence_distances": evidence, "target_distances": related, "placement_ledger": ledger,
                    "strings": string_metrics(normalized, decoded),
                    "citation_validation": {"eligible_visible": len(samples), "invalid_rejected": len(bad)},
                    "chapter_bytes_also_in_direct_final": chapter_overlap,
                }
                output[f"packets/{key}/{unit}.json"] = raw
    core.require(dict(source_totals) == EXPECTED and len(per_unit) == 39, "corpus preservation counts differ")
    comparison = {key: stat_candidate([value[key] for value in per_unit.values()])
                  for key in next(iter(per_unit.values()))}
    for value in comparison.values():
        core.require(value["citations"] == {"eligible_visible": 775, "invalid_rejected": 107},
                     "corpus citation counts differ")
    result = {
        "schema": "b8-selective-presentation-audit-v1", "archive_sha256": archive.sha256,
        "source_counts_unique": dict(source_totals),
        "baseline_reference": {name: old["comparison"][name] for name in ("B0", "B6", *FORMATS)},
        "previous_wire_files_hash_checked": sum(map(len, prior_hashes.values())),
        "b6_freeze_sha256": core.digest((ctx / "b6-freeze.json").read_bytes()),
        "source_provenance_audit": old["original_source_provenance_audit"],
        "definitions": {
            "distances": "Same original V1-compatible quotation per evidence ID. The primary B8 display uses the ID in citations or target_evidence. Chapter keys labelled D use their nearby D/Cxx label. Distances count bytes strictly between spans.",
            "target_related": "Eligible evidence explicitly linked to the target Chapter in existing B0 metadata. The same 677 packet-level evidence relationships are compared across formats.",
            "move_vs_copy": "Move transfers the source or replaces an indirection. Copy retains the original placement or indirection and adds a view. Move still copies accepted text if required to preserve a citable A source.",
            "final_substrings": "For direct final document views, separately count chapter text that still appears both as a citable chapter and within the direct draft. Do not interpret these as equal whole scalar occurrences.",
            "repeats": "Whole nonempty string value repetitions, excluding object keys and the first occurrence per packet. Placement ledger separately reports moved, copied and restored text bytes.",
            "continuity": "A nonempty B0 original value occurs inside some one public JSON string. Other B0 values are reconstructable from the packet. Only original technical source data remains in Private Audit.",
            "reference_operations": "Counts only visible-field lookups and needed joins. Technical AI resolution references and unchanged compressed human edits remain reconstructable in Python.",
            "size": "Compact UTF-8 JSON in intentional display order. No request envelope or surrounding prompt. Ordinary group excludes M6 and automatic-input flags.",
            "performance": "All findings are structural measurements, not evidence of model comprehension, answer quality or effects of duplicate exposure.",
        },
        "comparison": comparison, "per_packet": per_unit,
    }
    output["b8-comparison.json"] = plain_json(result)
    output["packet-metrics.csv"] = csv_output(
        ["unit", "candidate", "group", "utf8_bytes", "eligible_visible", "rejected_negative",
         "request_pieces", "request_operations", "final_operations", "selected_text_operations"],
        [[unit, name, row["group"], row["utf8_bytes"], row["citation_validation"]["eligible_visible"],
          row["citation_validation"]["invalid_rejected"],
          sum(x["pieces"] for x in row["references"]["contexts"]),
          sum(x["operations"] for x in row["references"]["contexts"]),
          row["references"]["final_document"]["operations"],
          sum(x["operations"] for x in row["references"]["accepts"])]
         for unit, candidates in per_unit.items() for name, row in candidates.items()],
    )
    return result, output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for name in ("generate", "verify"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--archive", type=Path, default=ARCHIVE)
        cmd.add_argument("--baseline", type=Path, default=BASELINE)
        cmd.add_argument("--optimization", type=Path, default=OPT)
        cmd.add_argument("--context-audit", type=Path, default=CONTEXT)
        cmd.add_argument("--output", type=Path, default=OUTPUT)
    sub.add_parser("normalize").add_argument("packet", type=Path)
    judge = sub.add_parser("validate-judgment")
    for name in ("packet", "frozen_b6", "private_receipt", "judgment"):
        judge.add_argument(name, type=Path)
    args = parser.parse_args()
    if args.action == "normalize":
        sys.stdout.buffer.write(core.encode(restore(json.loads(args.packet.read_bytes()))))
        return
    if args.action == "validate-judgment":
        errors = validate_judgment(
            json.loads(args.packet.read_bytes()), args.judgment.read_bytes(),
            json.loads(args.private_receipt.read_bytes()), json.loads(args.frozen_b6.read_bytes()),
        )
        print(json.dumps({"valid": not errors, "errors": errors}))
        return int(bool(errors))
    result, output = compute(args.archive, args.baseline, args.optimization, args.context_audit)
    if args.action == "generate":
        save(args.output, output)
    else:
        verify_saved(args.output, output)
    print(json.dumps({"action": args.action, "policies_and_stages": len(result["comparison"]),
                      "units": len(result["per_packet"]), "output_files": len(output),
                      "report_sha256": core.digest(output["b8-comparison.json"])}))


if __name__ == "__main__":
    raise SystemExit(main())
