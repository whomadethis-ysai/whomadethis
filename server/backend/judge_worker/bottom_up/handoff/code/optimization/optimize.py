"""Run the offline B0–B6 payload audit and compare against the original archive."""

import argparse
from collections import Counter, defaultdict
import csv
from io import StringIO
import json
from pathlib import Path
from statistics import median
import sys

HERE = Path(__file__).resolve().parent
RESULTS = HERE.parent
sys.path.insert(0, str(RESULTS))

import bottom_up as b0
from audit_payload import BUCKETS, TEXT_CATEGORIES, byte_inventory, exposure, overlaps, repeats
from representations import METHODS, expand, optimize, timeline_objects

ARCHIVE = RESULTS.parent / "judge-compare-raw-20261128.tgz"
BASELINE = RESULTS / "bottom-up-20261128"
OUTPUT = HERE / "run-20261128"
RISK = {
    "B0": "Exact evidence quotes and contexts are inline. Long edit arrays compete with the writing summary for attention.",
    "B1": "Some E IDs require one lookup to the labelled quote in an adjacent human bundle. All other exact quotes stay inline.",
    "B2": "A request context uses up to three literal/one-hop parts. Across-block phrases are no longer a single visible string.",
    "B3": "The edit stream exposes literal editing text but the opcode stream is harder to interpret than arrays. Group net edits and citation text remain readable. Python handles reconstruction.",
    "B4": "B2 and B3 together. B1 adds bytes and a lookup, so it remains an isolated comparison. Shared contexts use one lookup alongside a machine-oriented typing stream.",
    "B5": "B4 plus complete-chapter layout references, shared provenance metadata, accepted-candidate links and ranges for ineligible evidence. More routes to reconstruct the whole document; each eligible citation ID remains explicit.",
    "B6": "B5 with one shared writing timeline header. Rows require consulting that header, but the net edits, AI actions and quote links still display the same text.",
}
FAKE_QUOTE = "UNOBSERVED_QUOTE_739D80EE2EB143D2"


def plain_json(value):
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True).encode() + b"\n"


def make_judgment(evidence_id, quote):
    answer = {
        "ratings": {key: "uncertain" for key in b0.DIMENSIONS},
        "rationale": {key: {"evidence_id": None, "quote": None, "explanation": "Undetermined."}
                      for key in b0.DIMENSIONS},
    }
    answer["ratings"]["content"] = "1"
    answer["rationale"]["content"] = {"evidence_id": evidence_id, "quote": quote,
                                      "explanation": "A literal record."}
    return b0.encode(answer)


def verify_judgment(packet, private, raw):
    """Validate allowed output against the unmodified V1-backed B0 policy."""
    base = expand(packet)
    if "optimization" in packet:
        b0.require(b0.encode(optimize(base, packet["optimization"])) == b0.encode(packet),
                   "optimized citation representation was altered")
    return b0.validate_judgment(raw, base, private)


def check_citations(model, expanded, receipt, samples, invalid_samples):
    for alias, row in model["evidence"].items():
        if expanded["evidence_levels"][row[0]] not in b0.CITABLE:
            continue
        if len(row) != 4:
            continue
        if alias.startswith("E") and type(row[3]) is int:
            group = next(g for g in timeline_objects(model) if g["first_event"] == row[3])
            choices = [part[alias] for value in group["net_edit"][1:] if isinstance(value, list)
                       for part in value if isinstance(part, dict) and alias in part]
            b0.require(len(choices) == 1, "model quote label is missing or ambiguous")
            shown = choices
        elif alias.startswith("E"):
            shown = [row[3]]
        else:
            shown = list(b0.quotation_sources(model, alias))
        b0.require(shown == list(b0.quotation_sources(expanded, alias)),
                   "optimized packet changed the exact quote domain")
        b0.require(any(samples[alias] in part for part in shown), "eligible ID has no visible quote")
    visible = [key for key, row in model["evidence"].items()
               if model["evidence_levels"][row[0]] in b0.CITABLE]
    b0.require(len(visible) == len(samples) and set(visible) == set(samples), "eligible ID count changed")
    for alias, quote in samples.items():
        b0.require(not b0.validate_judgment(make_judgment(alias, quote), expanded, receipt),
                   "valid V1 quote rejected")
    for alias, quote in invalid_samples:
        errors = b0.validate_judgment(make_judgment(alias, quote), expanded, receipt)
        b0.require(errors == ["content:missing_ineligible_or_fabricated_quote"],
                   "invalid citation was accepted")
    return len(visible)


def citation_fixtures(base, receipt):
    binding = receipt["packets"][base["unit"]]
    samples = {}
    invalid = [("D", FAKE_QUOTE), ("E99999", base["chapters"][base["target_chapter"]])]
    for alias, label in binding["original_evidence_levels"].items():
        original = receipt["original_evidence_text"][binding["evidence_ids"][alias]]
        if label in b0.CITABLE:
            quote = next((fragment for part in b0.quotation_sources(base, alias)
                          for fragment in b0.safe_fragments(part) if fragment in original), None)
            b0.require(quote is not None, "B0 original eligible ID has no literal quote")
            samples[alias] = quote
        elif alias.startswith("E") and len(invalid) == 2:
            # Use original V1 text, so eligibility is tested even for a factually real quote.
            entry = json.loads(original)
            verbatim = next((fragment for text in (entry.get("text_after", ""), entry["source"]["type"])
                             for fragment in b0.safe_fragments(text) if fragment in original), None)
            if verbatim is not None:
                invalid.append((alias, verbatim))
    return samples, invalid


def source_sidecar(baselines):
    counts, sizes = Counter(), Counter()
    for base in baselines.values():
        source = base["source"]
        events = source["events"]
        private = base["private"]
        rows = source["ai_rows"]
        counts["raw_events"] += len(events)
        counts["technical_prosemirror_steps"] += sum(len(e["payload"].get("steps", [])) for e in events)
        for e in events:
            sizes["technical_prosemirror_steps"] += sum(len(b0.encode(step))
                                                       for step in e["payload"].get("steps", []))
        counts["v1_serialized_excerpts"] += len(private["original_evidence_text"])
        sizes["v1_serialized_excerpts"] += sum(len(text.encode())
                                             for text in private["original_evidence_text"].values())
        for row in rows:
            if row["SK"].endswith("#REQ") and "rendered_prompt" in row:
                counts["exact_rendered_ai_prompts"] += 1
                sizes["exact_rendered_ai_prompts"] += len(row["rendered_prompt"].encode())
            if "#RES#" in row["SK"]:
                counts["original_serialized_provider_reply_values"] += 1
                sizes["original_serialized_provider_reply_values"] += len(row["raw"].encode())
    return {
        "counts_unique_per_session": counts,
        "standalone_utf8_bytes_without_packet_json_envelope": sizes,
        "note": (
            "Packet-only decoding recovers every B0 logical value. This private-only inventory covers "
            "exact original archival representations excluded from all model projections. Provider "
            "reply text is recoverable from the model packet; the archived JSON formatting is private. "
            "V1's complete serialized evidence and non-exposed citations remain in Private Audit."
        ),
    }


def basic_stats(values):
    return {"total_bytes": sum(values), "median_bytes": median(values), "max_bytes": max(values),
            "min_bytes": min(values), "packets_at_or_below_20kb": sum(value <= 20_000 for value in values)}


def sums(rows):
    total = Counter()
    for row in rows:
        total.update(row)
    return dict(sorted(total.items()))


def wire_components(packet, wire):
    category_keys = {
        "ai_requests_and_shared_context": {"ai_requests", "context_blocks"},
        "timeline": {"timeline", "timeline_columns"},
        "evidence": {"evidence", "evidence_columns", "evidence_levels", "other_evidence"},
        "final_document_and_chapters": {"final_text", "chapters", "target_chapter", "final_layout"},
        "provenance": {"final_provenance", "provenance_groups"},
    }
    groups = {key: group for group, keys in category_keys.items() for key in keys}
    counts = Counter(dict.fromkeys(category_keys, 0))
    for key, value in packet.items():
        counts[groups.get(key, "envelope_and_format_notes")] += len(b0.encode(key)) + 1 + len(b0.encode(value))
    counts["outer_json_braces_and_commas"] = len(packet) + 1
    b0.require(sum(counts.values()) == len(wire), "candidate components do not sum to wire length")
    return dict(counts)


def measure_candidates(archive_path, baseline_path):
    archive = b0.Archive(archive_path)
    base_report = json.loads((baseline_path / "comparison.json").read_bytes())
    b0.require(base_report["archive_sha256"] == archive.sha256, "archive and B0 report do not match")
    b0.run(archive, baseline_path, verify=True)
    known_info = {row["unit"]: row["group"] for row in base_report["packets"]}
    paths = sorted((baseline_path / "packets").glob("*.json"))
    b0.require(len(paths) == 39 and set(known_info) == {p.stem for p in paths},
               "the B0 reference does not contain the audited 39 units")
    outputs, accounting, methods_by_unit, exposures_by_unit = {}, {}, {}, {}
    baselines, source_counts = {}, Counter()
    b0_all_strings = []
    b0_strings_per_session, repeat_per_packet = defaultdict(list), []
    b0_bytes_by_unit = {}
    baseline_integrity = {
        "saved_reference_report_sha256": b0.digest((baseline_path / "comparison.json").read_bytes()),
        "model_packet_sha256": {},
    }

    for path in paths:
        old_wire = path.read_bytes()
        base = json.loads(old_wire)
        unit = base["unit"]
        session = unit.split("-")[0]
        if session not in baselines:
            receipt_path = baseline_path / "private" / f"{session}.json"
            private = json.loads(receipt_path.read_bytes())
            source = archive.session(private["source_environment"], private["source_session"])
            history = b0.replay(source["events"])
            requests, aliases, raw_requests = b0.make_requests(source, history)
            timeline = b0.make_timeline(source, history, aliases, raw_requests, requests)
            baselines[session] = {"source": source, "history": history, "private": private,
                                  "requests": requests, "timeline": timeline}
            source_counts.update(
                event_boundaries=len(history.step_texts),
                plaintext_steps=sum(map(len, history.step_texts)),
                ai_requests=len(requests),
                raw_responses=sum(len(row["raw_responses"]) for row in requests.values()),
                candidates=sum(len(row["response"]["candidates"]) for row in requests.values() if row["response"]),
                accepts=sum(event["type"] == "ai_accept" for event in source["events"]),
                rejects=sum(event["type"] == "ai_reject" for event in source["events"]),
            )
        source = baselines[session]
        private = source["private"]
        binding = private["packets"][unit]
        b0.require(b0.encode(base) == old_wire and b0.digest(old_wire) == binding["bottom_up_sha256"],
                   "B0 byte or private receipt hash mismatch")
        baseline_integrity["model_packet_sha256"][unit] = b0.digest(old_wire)
        samples, invalid = citation_fixtures(base, private)
        buckets, strings = byte_inventory(base, old_wire)
        b0.require(sum(buckets.values()) == len(old_wire), "B0 composition does not add up")
        text_only = [s for s in strings if s[0] in TEXT_CATEGORIES]
        duplicate = repeats(strings)
        text_duplicate = repeats(text_only)
        repeat_per_packet.append((duplicate, text_duplicate))
        b0_bytes_by_unit[unit] = len(old_wire)
        b0_all_strings.extend(strings)
        b0_strings_per_session[session].extend(strings)
        accounting[unit] = {
            "group": known_info[unit], "packet_utf8_bytes": len(old_wire),
            "composition_bytes": buckets,
            "composition_share": {name: count / len(old_wire) for name, count in buckets.items()},
            "exact_scalar_duplicates_all": duplicate,
            "exact_scalar_duplicates_content_categories": text_duplicate,
            "targeted_overlaps": overlaps(base),
        }
        methods_by_unit[unit], exposures_by_unit[unit] = {}, {}
        for method in METHODS:
            optimized = optimize(base, method)
            wire = b0.encode(optimized)
            reconstructed = expand(json.loads(wire))
            b0.require(b0.encode(reconstructed) == old_wire,
                       f"{unit} {method} fails exact B0 restoration")
            b0.require(reconstructed["timeline"] == source["timeline"]
                       and reconstructed["ai_requests"] == source["requests"],
                       f"{unit} {method} changes archived event/AI data")
            steps = b0.check_timeline(reconstructed["timeline"], reconstructed["final_text"], source["history"])
            quotable = check_citations(optimized, reconstructed, private, samples, invalid)
            methods_by_unit[unit][method] = {
                "utf8_bytes": len(wire), "bytes_saved_against_b0": len(old_wire) - len(wire),
                "wire_components_utf8_bytes": wire_components(optimized, wire),
                "sha256": b0.digest(wire), "quotable_ids": quotable,
                "rejected_invalid_fixtures": len(invalid),
                "validated_steps": steps, "event_boundaries": len(source["history"].step_texts),
                "decoded_equals_b0_byte_for_byte": True,
            }
            exposures_by_unit[unit][method] = exposure(optimized, reconstructed)
            if method != "B0":
                outputs[f"packets/{method}/{unit}.json"] = wire

    expected = {"event_boundaries": 1104, "plaintext_steps": 9553, "ai_requests": 49,
                "raw_responses": 49, "candidates": 233, "accepts": 35, "rejects": 14}
    b0.require(dict(source_counts) == expected, "source audit invariants differ from B0")
    report = {
        "schema": "chapter-bottom-up-optimization-audit-v1",
        "archive_sha256": archive.sha256, "baseline_integrity": baseline_integrity,
        "units": len(paths), "sessions": len(baselines),
        "source_counts": dict(sorted(source_counts.items())),
        "original_source_provenance_audit": base_report["source_provenance_audit"],
        "private_only_exposure": source_sidecar(baselines),
        "comparison": {},
        "per_packet": {
            unit: {"group": known_info[unit], "methods": methods, "exposure": exposures_by_unit[unit]}
            for unit, methods in methods_by_unit.items()
        },
        "definitions": {
            "loss": "No logical B0 field may change. Each model packet is decoded, then compared to the canonical B0 bytes and to replay of the archived session.",
            "literal": "Nonempty text occurs contiguously in one decoded JSON string actually sent. A substring may occur in a different field. Physical field replacements are counted separately.",
            "public_reconstruction": "The B0 string is not present contiguously in a single visible scalar. The candidate packet alone can reconstruct it without Private Audit.",
            "citation": "All eligible IDs, levels and the entire B0 allowed quote domain check equal. One exact, visible V1-backed quote per eligible ID and negative fixtures are tested.",
            "ordinary_proxy": base_report["method"]["ordinary_proxy"],
            "llm_readability": "Potential risks are inspection findings, without external model calls.",
            "candidate_wire_components": "The bytes for each top-level key, colon, and value are grouped by field. Outer JSON braces and commas are separate.",
        },
    }
    for method in METHODS:
        rows = [values[method] for values in methods_by_unit.values()]
        ordinary = [values[method]["utf8_bytes"] for unit, values in methods_by_unit.items()
                    if known_info[unit] == "ordinary_proxy"]
        full = basic_stats([row["utf8_bytes"] for row in rows])
        full["reduction_vs_b0"] = 1 - full["total_bytes"] / sum(b0_bytes_by_unit.values())
        b0.require(sum(row["quotable_ids"] for row in rows) == 775, "citation invariant differs from B0")
        report["comparison"][method] = {
            "all": full,
            "ordinary_proxy": basic_stats(ordinary),
            "quotable_ids": sum(row["quotable_ids"] for row in rows),
            "rejected_invalid_fixtures": sum(row["rejected_invalid_fixtures"] for row in rows),
            "information_loss": "No change to the B0 logical representation or its V1-backed citation range.",
            "potential_readability_risk": RISK[method],
            "exposure_structural_changes": sums(values[method]["structural_changes"]
                                               for values in exposures_by_unit.values()),
            "wire_components_utf8_bytes": sums(row["wire_components_utf8_bytes"] for row in rows),
            "exposure_text": {
                category: sums(values[method]["text"][category] for values in exposures_by_unit.values())
                for category in next(iter(exposures_by_unit.values()))[method]["text"]
            },
        }
    original_components = report["comparison"]["B0"]["wire_components_utf8_bytes"]
    for comparison in report["comparison"].values():
        comparison["wire_component_utf8_bytes_saved_vs_b0"] = {
            key: original_components[key] - value for key, value in comparison["wire_components_utf8_bytes"].items()
        }
    report["size_differences_between_candidates"] = {
        method: {
            "packets_larger_than_b0": sum(row[method]["bytes_saved_against_b0"] < 0
                                          for row in methods_by_unit.values()),
            "packets_smaller_than_b0": sum(row[method]["bytes_saved_against_b0"] > 0
                                           for row in methods_by_unit.values()),
            "packets_same_as_b0": sum(row[method]["bytes_saved_against_b0"] == 0
                                      for row in methods_by_unit.values()),
        }
        for method in METHODS[1:]
    }

    all_bytes = sum(b0_bytes_by_unit.values())
    definitions = {
        "composition": "Additive accounting. Scalar UTF-8 text bytes and encoded numeric/Boolean/null tokens go to their owning field. ID object keys are metadata. Remaining keys, punctuation, quotes and string-escaping overhead go to JSON structural overhead.",
        "final_document": "Full final_text plus non-target chapters; the target chapter is measured independently.",
        "human_edit_timeline": "Writing-bundle metadata and net edits; Step deltas from every event are counted independently.",
        "accept_and_reject_events": "Event metadata/action fields only; their text deltas are in individual_edit_deltas.",
        "ai_request_and_response": "Request metadata, response original/proposed, and provider response attempts, excluding context and the normalized candidates.",
        "duplicate": "Identical nonempty scalar text measured within each packet. Repeated bytes exclude the first copy in wire order. Cross-packet repetition has a separate total, and no table includes raw string values.",
        "targeted_overlap": "Exact-scalar and contiguous substring matches in B0 physical fields. Substring counts include exact matches; the categories can overlap.",
    }
    overall_bucket = sums(row["composition_bytes"] for row in accounting.values())
    wire_duplicates = repeats(b0_all_strings)
    session_duplicates = {session: repeats(strings) for session, strings in b0_strings_per_session.items()}
    local_duplicate_bytes = sum(whole["repeat_utf8_bytes_beyond_first"] for whole, _ in repeat_per_packet)
    overlap_keys = sorted({key for row in accounting.values() for key in row["targeted_overlaps"]})
    payload_report = {
        "schema": "chapter-bottom-up-b0-byte-accounting-v1", "packets": len(paths),
        "utf8_bytes": all_bytes, "definitions": definitions, "buckets": {
            key: {"utf8_bytes": overall_bucket[key], "share": overall_bucket[key] / all_bytes}
            for key in BUCKETS
        },
        "exact_scalar_repeat_sum_of_within_packet_metrics": {
            "all": sum_repeat_fields(whole for whole, _ in repeat_per_packet),
            "content_categories": sum_repeat_fields(content for _, content in repeat_per_packet),
        },
        "exact_scalar_repeat_counted_across_entire_corpus_instead": wire_duplicates,
        "exact_scalar_repeat_counted_across_packets_within_each_session_instead": session_duplicates,
        "additional_cross_packet_repeat_utf8_bytes_within_sessions": (
            sum(r["repeat_utf8_bytes_beyond_first"] for r in session_duplicates.values())
            - local_duplicate_bytes
        ),
        "targeted_overlaps": {
            key: sums(row["targeted_overlaps"].get(key, {}) for row in accounting.values())
            for key in overlap_keys
        },
        "per_packet": accounting,
    }
    outputs["compare.json"] = plain_json(report)
    outputs["payload-audit.json"] = plain_json(payload_report)
    outputs["payload-breakdown.csv"] = csv_output(
        ["unit", "group", "packet_utf8_bytes", *BUCKETS],
        [[unit, row["group"], row["packet_utf8_bytes"], *[row["composition_bytes"][key] for key in BUCKETS]]
         for unit, row in accounting.items()]
    )
    outputs["candidate-sizes.csv"] = csv_output(
        ["unit", "group", *METHODS],
        [[unit, known_info[unit], *[methods_by_unit[unit][m]["utf8_bytes"] for m in METHODS]]
         for unit in methods_by_unit]
    )
    return outputs, report


def sum_repeat_fields(rows):
    rows = list(rows)
    keys = set(rows[0]) - {"repeat_utf8_bytes_by_category_after_first_in_wire_order"}
    total = {key: sum(row[key] for row in rows) for key in sorted(keys)}
    total["repeat_utf8_bytes_by_category_after_first_in_wire_order"] = sums(
        row["repeat_utf8_bytes_by_category_after_first_in_wire_order"] for row in rows)
    return total


def csv_output(header, rows):
    text = StringIO(newline="")
    writer = csv.writer(text, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(rows)
    return text.getvalue().encode()


def save(root, outputs):
    import os
    import tempfile

    b0.require(not root.exists() and not root.is_symlink(), "output directory already exists")
    with tempfile.TemporaryDirectory(dir=root.parent, prefix=".optimization-") as scratch:
        staging = Path(scratch) / "packet-optimization"
        staging.mkdir(mode=0o700)
        for name, payload in outputs.items():
            target = staging / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as fd:
                fd.write(payload)
        b0.require(not root.exists() and not root.is_symlink(), "output directory already exists")
        staging.rename(root)


def verify_saved(root, outputs):
    actual = {p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()}
    b0.require(actual == outputs.keys(), "saved optimization output file list differs")
    for name, wire in outputs.items():
        b0.require((root / name).read_bytes() == wire, f"output differs from regenerated bytes: {name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="operation", required=True)
    for name in ("generate", "verify"):
        command = sub.add_parser(name)
        command.add_argument("--archive", type=Path, default=ARCHIVE)
        command.add_argument("--baseline", type=Path, default=BASELINE)
        command.add_argument("--output", type=Path, default=OUTPUT)
    cite = sub.add_parser("validate-judgment")
    cite.add_argument("packet", type=Path)
    cite.add_argument("private_receipt", type=Path)
    cite.add_argument("judgment", type=Path)
    args = parser.parse_args()
    if args.operation == "validate-judgment":
        errors = verify_judgment(json.loads(args.packet.read_bytes()), json.loads(args.private_receipt.read_bytes()),
                                 args.judgment.read_bytes())
        print(json.dumps({"valid": not errors, "errors": errors}))
        return bool(errors)
    outputs, report = measure_candidates(args.archive, args.baseline)
    if args.operation == "generate":
        save(args.output, outputs)
    else:
        verify_saved(args.output, outputs)
    print(json.dumps({"operation": args.operation, "units_per_method": report["units"],
                      "methods": len(METHODS), "compared_output_files": len(outputs),
                      "report_sha256": b0.digest(outputs["compare.json"])}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
