"""Byte-distance and reference accounting over the exact model-visible serialization."""

from collections import Counter
import json
import re
from statistics import median

from context_formats import FORMATS, RAW_KINDS, b0, target_links
from audit_payload import repeats
from representations import timeline_objects

STRING = re.compile(rb'"(?:[^"\\]|\\.)*"')
NUMBER = re.compile(rb'-?[0-9]+(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?|true|false|null')


class JsonSpans:
    """Index string values and object keys by tuple path without decoding positions to code points."""

    def __init__(self, raw):
        self.raw, self.values, self.keys = raw, {}, {}
        end = self.index(0, ())
        b0.require(end == len(raw), "extra content after canonical JSON")

    def index(self, at, path):
        token = self.raw[at]
        if token == ord('"'):
            match = STRING.match(self.raw, at)
            b0.require(match is not None, "unclosed JSON string")
            self.values[path] = (at + 1, match.end() - 1)
            return match.end()
        if token in (ord("{"), ord("[")):
            mapping = token == ord("{")
            closing = ord("}") if mapping else ord("]")
            at += 1
            index = 0
            if self.raw[at] == closing:
                return at + 1
            while True:
                if mapping:
                    key = STRING.match(self.raw, at)
                    b0.require(key is not None, "invalid JSON object key")
                    name = json.loads(key[0])
                    self.keys[(*path, name)] = (key.start() + 1, key.end() - 1)
                    at = key.end()
                    b0.require(self.raw[at] == ord(":"), "missing JSON colon")
                    at += 1
                else:
                    name = index
                at = self.index(at, (*path, name))
                if self.raw[at] == closing:
                    return at + 1
                b0.require(self.raw[at] == ord(","), "missing JSON comma")
                index += 1
                at += 1
        match = NUMBER.match(self.raw, at)
        b0.require(match is not None, "unexpected canonical JSON scalar")
        self.values[path] = match.span()
        return match.end()


def frame_positions(frames):
    return {(frame.kind, frame.ident): frame for frame in frames}


def exact_spans(raw, positions, quote, json_value):
    needle = b0.encode(quote)[1:-1] if json_value else quote.encode("utf-8", "surrogatepass")
    spans = []
    for start, end in positions:
        at = raw.find(needle, start, end)
        while at >= 0:
            spans.append((at, at + len(needle)))
            at = raw.find(needle, at + 1, end)
    return spans


def gap(first, other):
    """Bytes strictly between spans. Adjacent or overlapping spans have zero gap."""
    return min(max(0, s - first[1], first[0] - e) for s, e in other)


def json_evidence_sources(model, positions, alias):
    if alias == "D":
        return [positions.values["chapters", chapter] for chapter in model["chapters"]]
    row = model["evidence"][alias]
    if alias.startswith("E"):
        if type(row[3]) is int:
            for i, group in enumerate(timeline_objects(model)):
                edit = group.get("net_edit")
                if group["first_event"] == row[3]:
                    return [positions.values["timeline", i, "net_edit", j, k, alias]
                            for j, parts in enumerate(edit) if isinstance(parts, list)
                            for k, part in enumerate(parts) if isinstance(part, dict) and alias in part]
        return [positions.values["evidence", alias, 3]]
    root = ("ai_requests", alias)
    req = model["ai_requests"][alias]
    result = []
    if response := req["response"]:
        result.extend(positions.values[(*root, "response", field)]
                      for field in ("original", "proposed") if field in response)
        result.extend(positions.values[(*root, "response", "candidates", i)]
                      for i in range(len(response["candidates"])))
    selection = (*root, "context", "selection")
    if selection in positions.values:
        result.append(positions.values[selection])
    return result


def distance_metrics(raw, base, model, samples, frames=None):
    """Use the same V1-valid fixed quote per ID across formats to control the comparison."""
    eligible, related = [], []
    if frames is None:
        positions = JsonSpans(raw)
        primary = {alias: positions.keys["evidence", alias] for alias in samples}
        nearest = {alias: [span] for alias, span in primary.items()}
        for alias in samples:
            if alias.startswith("A"):
                nearest[alias].append(positions.keys["ai_requests", alias])
            if alias.startswith("E") and type(model["evidence"][alias][3]) is int:
                for path, location in positions.keys.items():
                    if path[-1] == alias and path[0] == "timeline":
                        nearest[alias].append(location)
        source = {alias: json_evidence_sources(model, positions, alias) for alias in samples}
        target = positions.values["chapters", base["target_chapter"]]
        focus = {}
    else:
        primary, nearest, source, focus = {}, {}, {}, {}
        target = next((f.start, f.end) for f in frames if f.kind == "target-chapter")
        for alias in samples:
            frame = next(f for f in frames if f.kind == "evidence" and f.ident == alias)
            primary[alias] = frame.id_start, frame.id_end
            local = []
            for candidate in frames:
                if candidate.kind == "focus" and candidate.ident == alias:
                    focus[alias] = (candidate.id_start, candidate.id_end)
                    local.append(candidate)
                if (alias == "D" and candidate.kind in {"target-chapter", "chapter"}
                        or alias.startswith("E") and candidate.kind == "quote" and candidate.ident == alias
                        or alias.startswith("A") and candidate.ident.startswith(alias + "/")
                        and (candidate.kind == "response-text"
                             or candidate.kind == "context" and candidate.ident.endswith("/selection"))):
                    local.append(candidate)
            source[alias] = [(f.start, f.end) for f in local]
            nearest[alias] = [primary[alias], *[(f.id_start, f.id_start + len(alias)) for f in local]]
    for alias, quote in samples.items():
        fragments = exact_spans(raw, source[alias], quote, json_value=frames is None)
        b0.require(bool(fragments), "model wire has no V1-valid literal at the declared source")
        eligible.append({
            "id": alias,
            "primary_evidence_id_to_quote_bytes": gap(primary[alias], fragments),
            "nearest_matching_label_to_quote_bytes": min(gap(anchor, fragments) for anchor in nearest[alias]),
        })
    for alias in target_links(base):
        related.append({
            "id": alias,
            "chapter_to_primary_evidence_id_bytes": gap(target, [primary[alias]]),
            "chapter_to_nearest_label_or_focus_id_bytes": gap(target, nearest[alias]),
            "explicit_focus_copy": alias in focus,
        })
    return eligible, related


def layouts(model, base, method, frames=None):
    b7 = method in FORMATS
    timeline = base["timeline"] if b7 else timeline_objects(model)
    counts = Counter()
    headers = Counter()
    references = Counter()
    if not b7:
        headers["evidence_columns_rows"] = len(model["evidence"]) + len(model.get("other_evidence", []))
        headers["evidence_levels_rows"] = headers["evidence_columns_rows"]
        headers["timeline_columns_rows"] = len(timeline) if "timeline_columns" in model else 0
        headers["implicit_provenance_rows"] = len(model.get("final_provenance", []))
        headers["implicit_provenance_groups"] = len(model.get("provenance_groups", []))
        headers["implicit_net_edits"] = sum(g.get("net_edit") is not None for g in timeline)
        headers["implicit_provider_attempt_rows"] = sum(len(r["raw_responses"]) for r in model["ai_requests"].values())
        visible_evidence = [*model["evidence"].values(), *(row for row, _ in model.get("other_evidence", []))]
    else:
        visible_evidence = list(base["evidence"].values())
        headers["explicit_named_evidence_records"] = len(visible_evidence)
        headers["implicit_net_edits"] = 0
        counts["named_human_follow_up_records"] = sum(f.kind == "human-follow-up" for f in frames)
        counts["named_literal_acceptance_records"] = sum(f.kind == "on-accept-candidate" for f in frames)
    references["linked_chapter_ids_in_evidence"] = sum(len(row[1]) for row in visible_evidence)
    references["provenance_to_ai_request"] = sum(row[3] is not None for row in base["final_provenance"])
    references["event_to_ai_request"] = sum("request" in g.get("ai_action", {}) for g in timeline)
    references["timeline_quote_ref"] = 0 if b7 else sum(len(row) == 4 and type(row[3]) is int
                                                        for row in model["evidence"].values())
    references["explicit_evidence_response_or_chapter_source"] = sum(
        len(row) == 4 and row[3] in ("response", "chapters") for row in visible_evidence)
    references["response_proposed_candidate_index"] = sum(
        r["response"] is not None and "proposed_candidate" in r["response"]
        for r in base["ai_requests"].values()
    )
    references["provider_text_candidate_parts"] = 0 if b7 else sum(
        not isinstance(part, str) for r in model["ai_requests"].values()
        for _, kind, parts in r["raw_responses"] if kind == "texts" for part in parts
    )
    references["request_time_to_separate_timeline"] = 0 if b7 else len(base["ai_requests"])
    references["noncitable_id_range_descriptors"] = 0 if b7 else sum(
        len(aliases) for _, aliases in model.get("other_evidence", [])
    )
    references["named_follow_up_to_prior_acceptance"] = counts["named_human_follow_up_records"] if b7 else 0
    references["focus_copy_evidence_ids"] = sum(f.kind == "focus" for f in frames) if b7 else 0
    references["technical_candidate_links_in_delta"] = 0 if b7 else sum(
        isinstance(value, dict) for g in timeline if g["type"] == "ai_accept"
        for edits in g["edits"] for change in edits if isinstance(change, list) for value in change[1:]
    )

    contexts = []
    for alias, req in (base if b7 else model)["ai_requests"].items():
        words = req["context"]
        necessary = ("before_cursor", "after_cursor") if "before_cursor" in words else tuple(
            key for key in words if key != "selection"
        )
        pieces = lookups = 0
        fields = []
        for key, value in words.items():
            parts = value if isinstance(value, list) else [value] if value else []
            refs = sum(isinstance(part, dict) for part in parts)
            fields.append({"field": key, "pieces": len(parts), "block_lookups": refs})
            references["request_context_block_refs"] += refs
            if key in necessary:
                pieces += len(parts)
                lookups += refs
        joins = max(0, pieces - 1)
        contexts.append({"id": alias, "pieces": pieces, "lookups": lookups, "joins": joins,
                         "minimum_reconstruction_operations": lookups + joins, "fields": fields})
    final = [base["final_text"]] if b7 else (model["final_layout"] if "final_layout" in model
                                              else [model["final_text"]])
    final = [value for value in final if value]
    references["final_document_chapter_refs"] = sum(isinstance(value, dict) for value in final)
    final_steps = {"pieces": len(final), "lookups": sum(isinstance(value, dict) for value in final),
                   "joins": max(0, len(final) - 1)}
    final_steps["minimum_reconstruction_operations"] = final_steps["lookups"] + final_steps["joins"]
    accepts = []
    for group in timeline:
        if group["type"] != "ai_accept" or "candidate_index" not in group.get("ai_action", {}):
            continue
        references["acceptance_selected_candidate_indices"] += 1
        accepts.append({
            "id": f"E{group['first_event']}", "request": group["ai_action"]["request"],
            "operations_to_read_selected_text": 0 if b7 else 2,
            "normalized_link_edges": 2,
        })
    counts["event_boundaries_in_python_replay"] = sum(len(g["edits"]) for g in base["timeline"])
    counts["plaintext_steps_in_python_replay"] = sum(len(list(b0.decode_steps(edits)))
                                                   for g in base["timeline"] for edits in g["edits"])
    return {"array_headers": dict(headers), "id_links": dict(references),
            "request_context": contexts, "final_document": final_steps, "acceptances": accepts,
            "other_source_fragment_counts": other_fragments(model, base, b7),
            "separate_python_and_model_counts": dict(counts)}


def other_fragments(model, base, b7):
    """Count pieces beyond draft/final reconstruction, including provider string templates."""
    totals = {name: Counter({"strings": 0, "pieces": 0, "lookups": 0, "joins": 0})
              for name in ("human_net_edits", "normalized_candidates", "provider_reply_texts", "event_quotes")}

    def add(name, count, lookups=0):
        if count:
            totals[name].update(strings=1, pieces=count, lookups=lookups, joins=max(0, count - 1))

    for group in base["timeline"] if b7 else timeline_objects(model):
        if change := group.get("net_edit"):
            for part in change[1:]:
                add("human_net_edits", len(part) if isinstance(part, list) else bool(part))
    for request in (base if b7 else model)["ai_requests"].values():
        response = request["response"]
        for text in response["candidates"] if response else []:
            add("normalized_candidates", bool(text))
        candidates = response["candidates"] if response else []
        for attempt in request["raw_responses"]:
            _, kind, payload = attempt
            if kind == "raw":
                add("provider_reply_texts", bool(payload))
            elif b7:
                for full in b0.unpack_raw_response(attempt, candidates):
                    add("provider_reply_texts", bool(full))
            else:
                for part in payload:
                    if type(part) is int:
                        add("provider_reply_texts", 1, 1)
                    elif isinstance(part, list):
                        add("provider_reply_texts", 1 + sum(bool(piece) for piece in part[1:]), 1)
                    else:
                        add("provider_reply_texts", bool(part))
    for alias, row in (base if b7 else model)["evidence"].items():
        if alias.startswith("E") and len(row) == 4:
            add("event_quotes", 1, int(type(row[3]) is int))
    return {key: dict(values) for key, values in totals.items()}


def physical_strings(value):
    """Comparison intentionally excludes JSON keys and generated frame headings."""
    if isinstance(value, str):
        if value:
            yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from physical_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from physical_strings(item)


def string_metrics(base, model, frames=None):
    on_wire = list(physical_strings(model) if frames is None
                   else (text for frame in frames for text in physical_strings(frame.value)))
    tests = {
        "target_chapter": [base["chapters"][base["target_chapter"]]],
        "final_document": [base["final_text"]],
        "request_context_fields": [value for req in base["ai_requests"].values() for value in req["context"].values()],
        "whole_request_drafts": [
            ctx["before_cursor"] + ctx["after_cursor"] if "before_cursor" in ctx else ctx.get(
                "document", ctx.get("document_at_request", ""))
            for req in base["ai_requests"].values() for ctx in [req["context"]]
        ],
        "event_quotes": [row[3] for key, row in base["evidence"].items() if key.startswith("E") and len(row) == 4],
        "normalized_ai_candidates": [text for req in base["ai_requests"].values() if req["response"]
                                     for text in req["response"]["candidates"]],
        "provider_reply_texts": [
            text for req in base["ai_requests"].values() for attempt in req["raw_responses"]
            for values in [b0.unpack_raw_response(attempt, req["response"]["candidates"] if req["response"] else [])]
            for text in (values if isinstance(values, list) else [values])
        ],
    }
    continuity = {}
    for kind, values in tests.items():
        values = [value for value in values if value]
        shown = [value for value in values if any(value in physical for physical in on_wire)]
        continuity[kind] = {"total_nonempty": len(values), "contiguous": len(shown),
                            "needs_public_reconstruction": len(values) - len(shown)}
    return {"exact_repeats": repeats([("values", text) for text in on_wire]), "continuity": continuity}


def summarize(values):
    ordered = sorted(values)
    if not ordered:
        return {"count": 0, "sum": 0, "median": None, "p95_nearest_rank": None, "max": None}
    p95 = (len(ordered) * 95 + 99) // 100 - 1
    return {"count": len(ordered), "sum": sum(ordered), "median": median(ordered),
            "p95_nearest_rank": ordered[p95], "max": ordered[-1]}
