"""Audit original B0–B6 presentation and create three reversible B7 wire formats."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys

from context_formats import FORMATS, HERE, b0, normalized, parse, render, restore
from context_metrics import distance_metrics, layouts, string_metrics, summarize
from optimize import ARCHIVE, BASELINE, METHODS, citation_fixtures, csv_output, make_judgment, plain_json, save, verify_saved
from representations import expand

OPTIMIZATION = HERE.parent / "run-20261128"
OUTPUT = HERE / "run-20261128"
MODES = (*METHODS, *FORMATS)
SUFFIX = {"B7-A": "txt", "B7-B": "tagged", "B7-C": "txt"}
LEXICAL = re.compile(r"[^\W_]+|[^\w\s]|_", re.UNICODE)
MODE_NOTES = {
    "B0": "Complete final text and all request-time fields are inline. Requests and evidence are separate JSON maps. Dense Step and evidence rows compete with the writing summary.",
    "B1": "Adds a one-hop quote location from some evidence rows to a labelled timeline net edit. An aligned quote label can make the nearest valid quotation physically close.",
    "B2": "Keeps B0's writing layout and shares draft clauses across requests. The reader may have to join pieces that break words or sentences.",
    "B3": "The edit stream is for Python. Readers can use the named net edit arrays and original event quotes without decoding it.",
    "B4": "Combines B2's context-block lookups and B3's separate machine replay representation.",
    "B5": "Uses final-document chapter links and ineligible ID ranges. All citable ID rows stay individually addressable.",
    "B6": "Adds column positions for every timeline group. Evidence, request context and selected text are in separate logical locations.",
    "B7-A": "Chronological human-readable headings. Exact request drafts and accepted text are shown in place. Final draft, provider responses and machine replay follow the chronology.",
    "B7-B": "Explicit typed opening and closing tags around each record. The complete final draft is early and replay is adjacent to events. Tag repetition and local machine data increase visual density.",
    "B7-C": "JSON record headers with raw prose bodies. Adds a literal target-linked evidence panel immediately after the target chapter and keeps the complete chronology. The repeated quotes can overemphasize target-linked evidence.",
}
EXPECTED = {
    "event_boundaries": 1104, "plaintext_steps": 9553, "ai_requests": 49,
    "raw_responses": 49, "candidates": 233, "accepts": 35, "rejects": 14,
}


class TokenCounts:
    def __init__(self, files):
        self.loaded = {}
        self.details = {}
        if files:
            from tokenizers import Tokenizer
            for path in files:
                key = path.stem
                b0.require(key not in self.loaded, "duplicate tokenizer name")
                self.loaded[key] = Tokenizer.from_file(str(path))
                self.details[key] = {"config_sha256": artifact_sha(path), "special_tokens_added": False}

    def measure(self, wire):
        text = wire.decode("utf-8")
        return {
            "local_model_tokenizers": {name: len(tokenizer.encode(text, add_special_tokens=False).ids)
                                       for name, tokenizer in self.loaded.items()},
            "unicode_regex_proxy": len(LEXICAL.findall(text)),
            "whitespace_proxy": len(text.split()),
        }


def artifact_sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def summation(rows):
    total = Counter()
    for row in rows:
        total.update(row)
    return dict(sorted(total.items()))


def summarize_mode(rows):
    common = [row for row in rows if row["group"] == "ordinary_proxy"]
    contexts = [context for row in rows for context in row["references"]["request_context"]]
    finals = [row["references"]["final_document"] for row in rows]
    accepts = [item for row in rows for item in row["references"]["acceptances"]]
    evidence = [item for row in rows for item in row["evidence_distances"]]
    related = [item for row in rows for item in row["related_chapter_distances"]]
    kinds = rows[0]["strings"]["continuity"]
    tokenizer_names = rows[0]["tokens"]["local_model_tokenizers"]
    return {
        "wire_bytes": summarize(row["wire_bytes"] for row in rows),
        "ordinary_proxy_wire_bytes": summarize(row["wire_bytes"] for row in common),
        "tokens": {
            "local_model_tokenizers": {name: summarize(row["tokens"]["local_model_tokenizers"][name] for row in rows)
                                       for name in tokenizer_names},
            "unicode_regex_proxy": summarize(row["tokens"]["unicode_regex_proxy"] for row in rows),
            "whitespace_proxy": summarize(row["tokens"]["whitespace_proxy"] for row in rows),
        },
        "array_headers": summation(row["references"]["array_headers"] for row in rows),
        "id_links": summation(row["references"]["id_links"] for row in rows),
        "request_context_pieces": summarize(item["pieces"] for item in contexts),
        "request_context_minimum_operations": summarize(item["minimum_reconstruction_operations"] for item in contexts),
        "request_context_lookup_and_join_totals": {k: sum(item[k] for item in contexts) for k in ("lookups", "joins")},
        "final_document_pieces": summarize(item["pieces"] for item in finals),
        "final_document_minimum_operations": summarize(item["minimum_reconstruction_operations"] for item in finals),
        "final_document_lookup_and_join_totals": {k: sum(item[k] for item in finals) for k in ("lookups", "joins")},
        "acceptance_minimum_operations": summarize(item["operations_to_read_selected_text"] for item in accepts),
        "acceptance_normalized_link_edges": sum(item["normalized_link_edges"] for item in accepts),
        "other_source_fragment_counts": {
            key: summation(row["references"]["other_source_fragment_counts"][key] for row in rows)
            for key in rows[0]["references"]["other_source_fragment_counts"]
        },
        "evidence_distances": {k: summarize(item[k] for item in evidence)
                               for k in ("primary_evidence_id_to_quote_bytes", "nearest_matching_label_to_quote_bytes")},
        "related_chapter_distances": {k: summarize(item[k] for item in related)
                                      for k in ("chapter_to_primary_evidence_id_bytes",
                                                "chapter_to_nearest_label_or_focus_id_bytes")},
        "target_related_focus_copies": sum(item["explicit_focus_copy"] for item in related),
        "strings": {"exact_repeats": summation({k: v for k, v in row["strings"]["exact_repeats"].items()
                                                if type(v) is int} for row in rows),
                    "continuity": {k: summation(row["strings"]["continuity"][k] for row in rows) for k in kinds}},
        "citations": summation(row["citations"] for row in rows),
        "separate_python_and_model_counts": summation(
            row["references"]["separate_python_and_model_counts"] for row in rows),
    }


def validate_citations(base, receipt, samples, bad):
    for evidence_id, quote in samples.items():
        b0.require(not b0.validate_judgment(make_judgment(evidence_id, quote), base, receipt),
                   "valid original quote rejected")
    for evidence_id, quote in bad:
        b0.require(b0.validate_judgment(make_judgment(evidence_id, quote), base, receipt)
                   == ["content:missing_ineligible_or_fabricated_quote"], "bad citation accepted")


def validate_request_clock(frames, base):
    position = 0
    for frame in frames:
        if frame.kind in ("human-write", "human-follow-up", "ai-accept", "ai-reject", "editor-event"):
            b0.require(frame.value["first_event"] == position + 1, "chronological event gap")
            position = frame.value["last_event"]
        elif frame.kind == "ai-request":
            b0.require(frame.value["after_event"] == position, "misplaced AI request")


def inputs_for(unit, baseline, optimization):
    yield "B0", (baseline / "packets" / f"{unit}.json")
    for method in METHODS[1:]:
        yield method, (optimization / "packets" / method / f"{unit}.json")


def compute(baseline, optimization, archive_path, tokenizers):
    immutable_report = optimization / "compare.json"
    prior = json.loads(immutable_report.read_bytes())
    baseline_report = json.loads((baseline / "comparison.json").read_bytes())
    archive = b0.Archive(archive_path)
    b0.require(archive.sha256 == prior["archive_sha256"] == baseline_report["archive_sha256"],
               "archive does not match both baselines")
    b0.run(archive, baseline, verify=True)
    units = sorted(prior["per_packet"])
    b0.require(len(units) == 39, "invalid B0–B6 unit count")
    sidecar, history, frozen, output, per_unit = {}, {}, {}, {}, {}
    unique = Counter()
    for unit in units:
        group = prior["per_packet"][unit]["group"]
        session = unit.split("-")[0]
        if session not in sidecar:
            receipt = json.loads((baseline / "private" / f"{session}.json").read_bytes())
            source = archive.session(receipt["source_environment"], receipt["source_session"])
            sidecar[session] = receipt
            history[session] = b0.replay(source["events"])
            requests, aliases, raw = b0.make_requests(source, history[session])
            unique.update(
                event_boundaries=len(source["events"]),
                plaintext_steps=sum(map(len, history[session].step_texts)),
                ai_requests=len(requests),
                raw_responses=sum(len(x["raw_responses"]) for x in requests.values()),
                candidates=sum(len(x["response"]["candidates"]) for x in requests.values() if x["response"]),
                accepts=sum(event["type"] == "ai_accept" for event in source["events"]),
                rejects=sum(event["type"] == "ai_reject" for event in source["events"]),
            )
        receipt, source_history = sidecar[session], history[session]
        raw_models = {}
        frozen_b0 = (baseline / "packets" / f"{unit}.json").read_bytes()
        base = json.loads(frozen_b0)
        samples, bad = citation_fixtures(base, receipt)
        per_unit[unit] = {}
        for method, path in inputs_for(unit, baseline, optimization):
            wire = path.read_bytes()
            expected = prior["per_packet"][unit]["methods"][method]["sha256"]
            b0.require(b0.digest(wire) == expected, f"{unit} {method} frozen hash differs")
            model = json.loads(wire)
            b0.require(b0.encode(expand(model)) == frozen_b0, f"{unit} {method} normalization differs")
            raw_models[method] = (wire, model)
        frozen[unit] = b0.digest(raw_models["B6"][0])
        for method in MODES:
            if method in FORMATS:
                model = raw_models["B6"][1]
                wire = render(model, method)
                frames = parse(wire, method)
                reconstructed = restore(wire, method, model)
                validate_request_clock(frames, reconstructed)
                b0.require(b0.encode(reconstructed) == frozen_b0, "B7 differs from frozen B0")
                output[f"packets/{method}/{unit}.{SUFFIX[method]}"] = wire
            else:
                frames = None
                wire, model = raw_models[method]
                reconstructed = expand(model)
            b0.check_timeline(reconstructed["timeline"], reconstructed["final_text"], source_history)
            validate_citations(reconstructed, receipt, samples, bad)
            eligible, related = distance_metrics(wire, reconstructed, model, samples, frames)
            per_unit[unit][method] = {
                "group": group, "wire_bytes": len(wire), "sha256": b0.digest(wire),
                "tokens": tokenizers.measure(wire),
                "references": layouts(model, reconstructed, method, frames),
                "strings": string_metrics(reconstructed, model, frames),
                "evidence_distances": eligible, "related_chapter_distances": related,
                "citations": {"valid_visible_v1_quotes": len(eligible), "negative_fixtures_rejected": len(bad)},
                "canonical_normalized_equals_b0_and_b6": True,
            }
    b0.require(dict(unique) == EXPECTED, "source preservation counts differ")
    comparison = {method: summarize_mode([row[method] for row in per_unit.values()]) for method in MODES}
    for method, audit in comparison.items():
        audit["structural_reading_note"] = MODE_NOTES[method]
        b0.require(audit["citations"] == {
            "valid_visible_v1_quotes": 775, "negative_fixtures_rejected": 107,
        }, "citation coverage or negative fixtures changed")
    freeze = {"format": "B6", "archive_sha256": archive.sha256, "units": len(units),
              "existing_optimization_compare_sha256": artifact_sha(immutable_report), "packet_sha256": frozen}
    result = {
        "schema": "chapter-context-presentation-audit-v1",
        "archive_sha256": archive.sha256, "units": len(units), "sessions": len(history),
        "source_counts_unique_per_session": dict(sorted(unique.items())),
        "original_source_provenance_audit": baseline_report["source_provenance_audit"],
        "definitions": {
            "headers": "One required position-to-name mapping per applicable displayed row. Explicit evidence level lookups and implicit arrays are counted separately. B7 named records do not require array column mapping.",
            "id_links": "Counts are by relationship type. Required lookups for a particular task are separate from all ID-bearing relationships and from machine replay steps.",
            "operations": "One operation per external block/chapter lookup and per concatenation of nonempty adjacent pieces. Counting an empty string as zero material pieces preserves all data.",
            "acceptance": "Without a local copy, read the request ID and then the chosen candidate index. B7 displays exact local text while retaining the original two normalized relationships.",
            "distance": "UTF-8 bytes strictly between wire spans. The same first B0-visible V1-valid quotation is tested per ID in every format. The primary anchor is the evidence directory row/header. Nearest labels may use a repeated labelled source or focus copy.",
            "related": "An evidence row is relevant here when its recorded chapter link explicitly names the target and its V1 level is eligible. Global document context without a recorded target link is excluded.",
            "continuity": "A nonempty logical source appears contiguously inside one decoded wire string or B7 text frame. A copy elsewhere can count. Joined strings can still be recovered from public packet data.",
            "repeats": "Within-packet equality of nonempty string values. The first occurrence is excluded from repeated bytes. JSON keys and generated frame headings are excluded.",
            "tokens": "Model vocabulary token counts are only reported for explicit local tokenizer JSON inputs. Whitespace and Unicode regex segmentation are lexical proxies, not LLM tokens.",
            "reading": "Reference counts and distances describe presentation. They do not measure attention cost, comprehension or answer quality.",
            "ordinary_proxy": baseline_report["method"]["ordinary_proxy"],
        },
        "local_tokenizer_configs": tokenizers.details,
        "comparison": comparison, "per_packet": per_unit,
    }
    output["b6-freeze.json"] = plain_json(freeze)
    output["context-comparison.json"] = plain_json(result)
    output["packet-metrics.csv"] = csv_output(
        ["unit", "method", "group", "wire_bytes", "unicode_regex_proxy", "whitespace_proxy",
         "evidence_ids", "chapter_linked_ids", "context_lookup_join_operations",
         "final_lookup_join_operations", "acceptance_lookup_operations"],
        [[unit, method, row["group"], row["wire_bytes"], row["tokens"]["unicode_regex_proxy"],
          row["tokens"]["whitespace_proxy"], len(row["evidence_distances"]),
          len(row["related_chapter_distances"]),
          sum(req["minimum_reconstruction_operations"] for req in row["references"]["request_context"]),
          row["references"]["final_document"]["minimum_reconstruction_operations"],
          sum(item["operations_to_read_selected_text"] for item in row["references"]["acceptances"])]
         for unit, methods in per_unit.items() for method, row in methods.items()],
    )
    return result, output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for name in ("generate", "verify"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--archive", type=Path, default=ARCHIVE)
        cmd.add_argument("--baseline", type=Path, default=BASELINE)
        cmd.add_argument("--optimization", type=Path, default=OPTIMIZATION)
        cmd.add_argument("--output", type=Path, default=OUTPUT)
        cmd.add_argument("--tokenizer-json", type=Path, action="append", default=[])
    cmd = sub.add_parser("normalize")
    cmd.add_argument("method", choices=FORMATS)
    cmd.add_argument("packet", type=Path)
    args = parser.parse_args()
    if args.action == "normalize":
        sys.stdout.buffer.write(b0.encode(normalized(parse(args.packet.read_bytes(), args.method))))
        return
    result, output = compute(args.baseline, args.optimization, args.archive, TokenCounts(args.tokenizer_json))
    if args.action == "generate":
        save(args.output, output)
    else:
        verify_saved(args.output, output)
    print(json.dumps({"action": args.action, "methods": len(MODES), "units_per_method": result["units"],
                      "output_files": len(output), "report_sha256": b0.digest(output["context-comparison.json"])}))


if __name__ == "__main__":
    main()
