"""Byte-exact B0 accounting and physical overlap measurements."""

from collections import Counter, defaultdict

from bottom_up import decode_steps, encode, unpack_raw_response
from representations import timeline_objects

BUCKETS = (
    "target_chapter", "final_document", "human_edit_timeline", "individual_edit_deltas",
    "ai_request_context", "ai_request_and_response", "ai_candidates", "accept_and_reject_events",
    "evidence_quotes", "provenance", "evidence_id_and_metadata", "json_structural_overhead",
)
TEXT_CATEGORIES = set(BUCKETS) - {"evidence_id_and_metadata", "json_structural_overhead"}
ACTIONS = {"ai_accept", "ai_reject"}
META = "evidence_id_and_metadata"


def text_bytes(text):
    return len(text.encode("utf-8", errors="surrogatepass"))


def category(packet, path):
    root, *tail = path
    if root == "chapters" and tail:
        return "target_chapter" if tail[0] == packet["target_chapter"] else "final_document"
    if root == "final_text":
        return "final_document"
    if root == "final_provenance":
        return "provenance"
    if root == "timeline" and len(tail) >= 2:
        index, field = tail[:2]
        if field == "edits":
            return "individual_edit_deltas"
        kind = packet["timeline"][index]["type"]
        if field == "net_edit" or kind == "human_input":
            return "human_edit_timeline"
        if kind in ACTIONS:
            return "accept_and_reject_events"
    if root == "ai_requests" and len(tail) >= 2:
        if tail[1] == "context":
            return "ai_request_context"
        if tail[1:3] == ["response", "candidates"] or tail[1:3] == ["response", "proposed_candidate"]:
            return "ai_candidates"
        return "ai_request_and_response"
    if root == "evidence" and len(tail) == 2 and tail[0].startswith("E") and tail[1] == 3:
        return "evidence_quotes"
    return META


def visit(value, path=()):
    """Yield scalar leaves in wire order, plus link keys with their own payload semantics."""
    if isinstance(value, dict):
        for key in sorted(value, key=lambda item: item.encode("utf-16-be", errors="surrogatepass")):
            if path in (("evidence",), ("ai_requests",), ("chapters",)):
                yield (*path, key, "@id"), key
            yield from visit(value[key], (*path, key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from visit(item, (*path, index))
    else:
        yield path, value


def byte_inventory(packet, wire):
    size = Counter(dict.fromkeys(BUCKETS, 0))
    strings = []
    for path, value in visit(packet):
        bucket = META if path[-1] == "@id" else category(packet, path)
        if isinstance(value, str):
            size[bucket] += min(text_bytes(value), len(encode(value)) - 2)
            if value:
                strings.append((bucket, value))
        else:
            size[bucket] += len(encode(value))
    size["json_structural_overhead"] = len(wire) - sum(size.values())
    if size["json_structural_overhead"] < 0:
        raise ValueError("invalid byte accounting")
    return dict(size), strings


def repeats(strings):
    counts = Counter(value for _, value in strings)
    counts = {value: count for value, count in counts.items() if count > 1}
    allocated = defaultdict(list)
    for category, value in strings:
        if value in counts:
            allocated[value].append(category)
    per_bucket = Counter()
    for value, categories in allocated.items():
        for category in categories[1:]:
            per_bucket[category] += text_bytes(value)
    return {
        "distinct_repeated_strings": len(counts),
        "occurrences_of_repeated_strings": sum(counts.values()),
        "repeat_occurrences_beyond_first": sum(count - 1 for count in counts.values()),
        "utf8_bytes_of_repeated_strings_including_first": sum(text_bytes(s) * n for s, n in counts.items()),
        "repeat_utf8_bytes_beyond_first": sum(per_bucket.values()),
        "repeat_utf8_bytes_by_category_after_first_in_wire_order": dict(sorted(per_bucket.items())),
    }


def overlaps(packet):
    """B1/B2/B5 target overlaps. Count target occurrences once per relationship."""
    steps, nets, by_event = [], [], {}
    for g in packet["timeline"]:
        net = (g.get("net_edit") or [0, "", ""])[1:]
        nets.extend(net)
        for i, encoded in enumerate(g["edits"], g["first_event"]):
            changes = [part for edit in encoded if isinstance(edit, list) for part in edit[1:] if part]
            steps.extend(changes)
            by_event[i] = (changes, net)
    all_timeline = [*nets, *steps]
    measures = defaultdict(Counter)

    def track(case, value, sources):
        if not value:
            return
        sources = list(sources)
        measure = measures[case]
        measure["nonempty_targets"] += 1
        measure["target_utf8_bytes"] += text_bytes(value)
        for label, hit in (("exact_scalar", value in sources),
                           ("literal_substring", any(value in other for other in sources))):
            if hit:
                measure[label + "_targets"] += 1
                measure[label + "_utf8_bytes"] += text_bytes(value)

    for alias, row in packet["evidence"].items():
        if alias.startswith("E") and len(row) == 4:
            quote = row[-1]
            changes, net = by_event[int(alias[1:])]
            track("evidence_quote_in_any_timeline_literal", quote, all_timeline)
            track("evidence_quote_in_same_group_net_edit", quote, net)
            track("evidence_quote_in_same_event_delta", quote, changes)

    for alias, request in packet["ai_requests"].items():
        ctx = request["context"]
        context_doc = (ctx["before_cursor"] + ctx["after_cursor"] if "before_cursor" in ctx
                       else ctx.get("document", ctx.get("document_at_request", "")))
        track("ai_request_draft_in_one_timeline_literal", context_doc, all_timeline)
        for value in ctx.values():
            track("ai_context_field_in_one_timeline_literal", value, all_timeline)
            others = [v for other_id, other in packet["ai_requests"].items()
                      if other_id != alias for v in other["context"].values()]
            track("ai_context_field_in_other_request", value, others)
        response = request["response"]
        if not response:
            continue
        candidates = response["candidates"]
        for candidate in candidates:
            raw_pieces = [v for attempt in request["raw_responses"] for v in raw_literal_strings(attempt)]
            track("candidate_in_literal_raw_response_field", candidate, raw_pieces)
        proposed = candidates[response["proposed_candidate"] - 1] if "proposed_candidate" in response else response["proposed"]
        target = "proposal_reference_in_b0" if "proposed_candidate" in response else "proposal_literal_in_candidates"
        track(target, proposed, candidates)
        for group in packet["timeline"]:
            action = group.get("ai_action", {})
            if group["type"] == "ai_accept" and action.get("request") == alias and "candidate_index" in action:
                candidate = candidates[action["candidate_index"]]
                payloads = by_event[group["first_event"]][0]
                track("accepted_candidate_in_acceptance_delta", candidate, payloads)
                track("accepted_trimmed_candidate_in_acceptance_delta", candidate.strip(), payloads)
    track("target_chapter_in_final_document", packet["chapters"][packet["target_chapter"]], [packet["final_text"]])
    for text in packet["chapters"].values():
        track("any_chapter_in_final_document", text, [packet["final_text"]])
    for row in packet["final_provenance"]:
        track("provenance_span_text_in_final_document", row[1], [packet["final_text"]])
        track("provenance_span_text_in_timeline", row[1], all_timeline)
        track("provenance_tuple_repeated", encode(row[2:]).decode(),
              [encode(other[2:]).decode() for other in packet["final_provenance"] if other is not row])
    return {case: dict(count) for case, count in sorted(measures.items())}


def raw_literal_strings(attempt):
    _, kind, payload = attempt
    if kind == "raw":
        return [payload]
    return [piece for item in payload for piece in
            ([item] if isinstance(item, str) else item[1:] if isinstance(item, list) else [])]


def exposure(packet, restored):
    """Logical B0 fields whose original string is visible as one physical JSON scalar/substring."""
    notes = {}
    public_strings = [value for path, value in visit(packet) if isinstance(value, str)]
    for category_name, values in (
        ("target_chapter", [restored["chapters"][restored["target_chapter"]]]),
        ("whole_final_document", [restored["final_text"]]),
        ("request_context_fields", [v for req in restored["ai_requests"].values() for v in req["context"].values()]),
        ("request_context_documents", [
            ctx["before_cursor"] + ctx["after_cursor"] if "before_cursor" in ctx
            else ctx.get("document", ctx.get("document_at_request", ""))
            for req in restored["ai_requests"].values() for ctx in [req["context"]]
        ]),
        ("normalized_candidates", [c for r in restored["ai_requests"].values()
                                   if r["response"] for c in r["response"]["candidates"]]),
        ("raw_response_texts", [
            text for req in restored["ai_requests"].values() for attempt in req["raw_responses"]
            for result in [unpack_raw_response(attempt, req["response"]["candidates"] if req["response"] else [])]
            for text in (result if isinstance(result, list) else [result]) if isinstance(text, str)
        ]),
        ("event_quotes", [r[-1] for key, r in restored["evidence"].items()
                          if key.startswith("E") and len(r) == 4]),
        ("provenance_span_texts", [span[1] for span in restored["final_provenance"]]),
        ("edit_delta_texts", [
            value for g in restored["timeline"] for e in g["edits"]
            for change in decode_steps(e) if change for value in change[1:]
        ]),
    ):
        notes[category_name] = {"literal_occurrences": 0, "literal_utf8_bytes": 0,
                                "public_reconstruction_occurrences": 0, "public_reconstruction_utf8_bytes": 0}
        for value in values:
            if value:
                mode = ("literal" if any(value in other for other in public_strings)
                        else "public_reconstruction")
                notes[category_name][f"{mode}_occurrences"] += 1
                notes[category_name][f"{mode}_utf8_bytes"] += text_bytes(value)
    # These are physical representations changed, distinct from logical recoverability.
    model_timeline = timeline_objects(packet)
    counts = {
        "quotes_placed_inside_timeline": sum(1 for row in packet["evidence"].values()
                                             if len(row) == 4 and type(row[3]) is int),
        "context_fields_using_blocks": sum(isinstance(v, list) for req in packet["ai_requests"].values()
                                           for v in req["context"].values()),
        "context_block_count": len(packet.get("context_blocks", {})),
        "human_groups_using_stream": sum("edit_stream" in g for g in model_timeline),
        "human_events_using_stream": sum(len(old["edits"]) for g, old in
                                         zip(model_timeline, restored["timeline"], strict=True) if "edit_stream" in g),
        "timeline_rows_with_shared_column_names": len(model_timeline) if "timeline_columns" in packet else 0,
        "explicit_ineligible_event_rows_replaced_by_ranges": len(restored["evidence"]) - len(packet["evidence"]),
        "full_final_document_field_replaced": int("final_layout" in packet),
        "provenance_metadata_rows_factored": (len(restored["final_provenance"]) - len(packet["provenance_groups"])
                                              if "provenance_groups" in packet else 0),
        "acceptance_delta_strings_replaced_by_candidate_links": sum(
            isinstance(part, dict) for g in model_timeline if g["type"] == "ai_accept"
            for event in g["edits"] for change in event if isinstance(change, list) for part in change[1:]
        ),
    }
    return {"text": dict(notes), "structural_changes": counts}
