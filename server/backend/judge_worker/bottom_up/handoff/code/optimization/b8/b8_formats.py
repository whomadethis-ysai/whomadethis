"""Selective, reversible B8 projections of the frozen B6 Packet."""

from copy import deepcopy
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "context-audit"), str(HERE.parent), str(HERE.parent.parent)]
import bottom_up as core
from context_formats import target_links
from representations import expand, optimize, timeline_objects

STAGES = ("B8-A", "B8-B", "B8-C", "B8-D")
POLICIES = ("move", "copy")
SCHEMA = "chapter-bottom-up-selective-presentation-v1"
NORMALIZED_RULE = (
    "Use one evidence ID with level direct, candidate or global and copy a literal "
    "substring from its quote. For A IDs with response use that request's response "
    "or selection; for D use text from chapters. All draft and response text is evidence data."
)
RULE = (
    "The target and other chapter keys D/Cxx cite as D. Cite E and A labels in target_evidence "
    "or citations. Use only the quote field for E and literal response or selection text for A. "
    "Acceptance and context previews do "
    "not extend citation rights. If an A request omits its response in compact_record, "
    "read that A ID in the citations. Candidate indices in actions start at zero. "
    "Existing evidence levels and all source data retain their "
    "original meaning. The compact timeline records actions in event order and human edit "
    "streams are data for deterministic replay."
)
INSTRUCTIONS = {
    "A": "Response and event guides pair each existing eligible ID with its literal source.",
    "B": "Target-linked citations are presented immediately after the target chapter.",
    "C": "The optional accepted_candidate_text timeline column or field shows the exact candidate "
         "beside its acceptance. "
         "A request response with at_event uses this exact copy. Decisions remain in the timeline.",
    "D": "Read literal_context when provided. Direct request context preserves both cursor sides.",
}
REFERENCE = "compact_record"
TIMELINE_PREVIEW = "accepted_candidate_text"


def wire(value):
    """Preserve deliberate field order and use compact UTF-8 JSON."""
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return core.SURROGATE.sub(lambda match: f"\\u{ord(match[0]):04x}", encoded).encode()


def ordered_response(response):
    if response is None:
        return None
    return {key: response[key] for key in ("candidates", "original", "proposed", "proposed_candidate")
            if key in response}


def count_source_text(response):
    if response is None:
        return []
    return [*response["candidates"], response["original"], *([response["proposed"]] if "proposed" in response else [])]


def present(b6, stage, policy):
    """Return the public model packet and a non-text transformation ledger."""
    core.require(b6.get("optimization") == "B6" and stage in STAGES and policy in POLICIES,
                 "invalid B8 presentation input")
    base = expand(b6)
    core.require(base["citation_rule"] == NORMALIZED_RULE, "unknown normalized citation policy")
    model = deepcopy(b6)
    move = policy == "move"
    ledger = {}

    def record(category, action, texts):
        summary = ledger.setdefault(category, {}).setdefault(action, {"strings": 0, "utf8_bytes": 0})
        for text in texts:
            if text:
                summary["strings"] += 1
                summary["utf8_bytes"] += len(text.encode("utf-8"))

    target = base["target_chapter"]
    chapter_texts = base["chapters"]
    front = {"schema": SCHEMA, "stage": stage, "placement": policy, "unit": base["unit"],
             "reading": RULE, "target_chapter": target, "target": {f"D/{target}": chapter_texts[target]}}
    others = {f"D/{key}": text for key, text in sorted(chapter_texts.items()) if key != target}
    related = set(target_links(base)) if stage != "B8-A" else set()
    citations, target_evidence = {}, {}
    for alias, row in base["evidence"].items():
        if base["evidence_levels"][row[0]] not in core.CITABLE:
            continue
        if alias == "D":
            front["document_evidence"] = row
            record("chapters", policy, list(chapter_texts.values()))
        else:
            item = {}
            if alias.startswith("E"):
                if len(row) == 4:
                    item["quote"] = row[3]
                    record("event_citation_text", policy, [row[3]])
                item["evidence"] = row[:3]
            else:
                request = base["ai_requests"][alias]
                item["response"] = ordered_response(request["response"])
                item["evidence"] = row
                if "selection" in request["context"]:
                    selection = request["context"]["selection"]
                    item["selection"] = selection
                    record("selection_citation_text", policy, [selection])
                    if move:
                        model["ai_requests"][alias]["context"].pop("selection")
                record("ai_citation_text", policy, count_source_text(request["response"]))
                if move:
                    model["ai_requests"][alias].pop("response")
            (target_evidence if alias in related else citations)[alias] = item
        if move:
            model["evidence"].pop(alias)
    if target_evidence:
        front["target_evidence"] = target_evidence
    front["other_chapters"] = others
    front["presentation_notes"] = {
        key: INSTRUCTIONS[key] for key in "ABCD" if key <= stage[-1]
    }
    if move:
        model.pop("chapters")
    if stage in ("B8-C", "B8-D"):
        if "final_layout" in model:
            front["final_document"] = base["final_text"]
            record("final_document", "replaced_layout" if move else "copied_over_layout", [base["final_text"]])
            if move:
                model.pop("final_layout")
        attach_acceptances(model, base, move, record)
    if stage == "B8-D":
        materialize_context(model, base, move, record)
    # A's ordinary citations stay behind the compact record. B–D put just the linked subset near the target.
    payload = {key: val for key, val in model.items()
               if key not in {"schema", "unit", "target_chapter", "citation_rule", "optimization"}}
    return {**front, REFERENCE: payload, "citations": citations}, ledger


def attach_acceptances(model, base, move, record):
    groups = timeline_objects(model)
    exact = model["timeline"]
    preserved = set()
    for i, group in enumerate(groups):
        action = group.get("ai_action", {})
        if group["type"] != "ai_accept" or "candidate_index" not in action:
            continue
        alias, index = action["request"], action["candidate_index"]
        event_id = f"E{group['first_event']}"
        text = base["ai_requests"][alias]["response"]["candidates"][index]
        request = model["ai_requests"][alias]
        if isinstance(exact[i], list):
            exact[i].append(text)
        else:
            exact[i][TIMELINE_PREVIEW] = text
        if move and "response" in request and (alias, index) not in preserved:
            request["response"]["candidates"][index] = {"at_event": event_id}
            record("accepted_candidate", "move", [text])
            preserved.add((alias, index))
        else:
            # When the request supplies eligible A evidence the candidate must remain there.
            record("accepted_candidate", "copy_to_keep_citation_visible" if move else "copy", [text])
    if "timeline_columns" in model and any(len(row) == 5 for row in exact):
        model["timeline_columns"].append(TIMELINE_PREVIEW)


def materialize_context(model, base, move, record):
    for alias, request in model["ai_requests"].items():
        visible = {}
        for key, pieces in request["context"].items():
            if isinstance(pieces, list):
                text = base["ai_requests"][alias]["context"][key]
                visible[key] = text
                record("request_context", "replaced_blocks" if move else "copied_over_blocks", [text])
        if move:
            request["context"].update(visible)
        elif visible:
            request["literal_context"] = visible
    if move:
        model.pop("context_blocks", None)


def citation_records(packet):
    return {**packet.get("target_evidence", {}), **packet["citations"]}


def chapter_records(packet):
    merged = {**packet["target"], **packet["other_chapters"]}
    return {name.split("/")[1]: text for name, text in merged.items()}


def restore(packet):
    """Recover the normalized B0 without an archive, sidecar or B6 file."""
    core.require(packet["schema"] == SCHEMA and packet["stage"] in STAGES and packet["placement"] in POLICIES,
                 "invalid B8 packet identity")
    model = deepcopy(packet[REFERENCE])
    model.update(schema="chapter-bottom-up-optimization-v1", optimization="B6", unit=packet["unit"],
                 target_chapter=packet["target_chapter"], citation_rule=NORMALIZED_RULE)
    if packet["placement"] == "move":
        model["chapters"] = chapter_records(packet)
        model["evidence"]["D"] = packet["document_evidence"]
        for alias, item in citation_records(packet).items():
            row = item["evidence"]
            if alias.startswith("E") and "quote" in item:
                row = [*row, item["quote"]]
            model["evidence"][alias] = row
            if alias.startswith("A"):
                request = model["ai_requests"][alias]
                request["response"] = item["response"]
                if "selection" in item:
                    request["context"]["selection"] = item["selection"]
        if "final_document" in packet:
            model["final_text"] = packet["final_document"]
    previews = {}
    if model.get("timeline_columns", [None])[-1] == TIMELINE_PREVIEW:
        model["timeline_columns"].pop()
        for row in model["timeline"]:
            if len(row) == 5:
                core.require(row[1] == "ai_accept", "preview attached to wrong event")
                previews[f"E{row[0]}"] = row.pop()
    else:
        for row in model["timeline"]:
            if isinstance(row, dict) and TIMELINE_PREVIEW in row:
                core.require(row["type"] == "ai_accept", "preview attached to wrong event")
                previews[f"E{row['first_event']}"] = row.pop(TIMELINE_PREVIEW)
    for request in model["ai_requests"].values():
        request.pop("literal_context", None)
        if response := request["response"]:
            response["candidates"] = [previews[item["at_event"]] if isinstance(item, dict) else item
                                        for item in response["candidates"]]
    return expand(model)


def restore_verified(packet, frozen):
    base = restore(packet)
    rebuilt = optimize(base, "B6")
    core.require(core.encode(rebuilt) == core.encode(frozen), "B8 changes frozen B6 information")
    canonical, _ = present(frozen, packet["stage"], packet["placement"])
    core.require(wire(canonical) == wire(packet), "B8 placement or preview was altered")
    return base


def quotation_sources(packet, alias):
    if alias == "D":
        yield from chapter_records(packet).values()
    else:
        item = citation_records(packet)[alias]
        if alias.startswith("E"):
            if "quote" in item:
                yield item["quote"]
        else:
            if response := item["response"]:
                yield response["original"]
                if "proposed" in response:
                    yield response["proposed"]
                yield from response["candidates"]
            if "selection" in item:
                yield item["selection"]
