"""Lossless, model-readable alternatives to the frozen Bottom-up B0 wire format."""

from collections import Counter, defaultdict
from copy import deepcopy
from difflib import SequenceMatcher
from itertools import combinations, groupby
import re

from bottom_up import SCHEMA, decode_steps, encode, encode_steps, require

METHODS = ("B0", "B1", "B2", "B3", "B4", "B5", "B6")
OPTIMIZED_SCHEMA = "chapter-bottom-up-optimization-v1"
NOTES = {
    "quote": "An E evidence quote that is a number is in the net_edit of the group beginning at that event. The exact quote is labelled with the E ID there.",
    "context": "Read each context field as its string or concatenate its ordered parts. A block names literal text in context_blocks. No character offsets are needed.",
    "edits": "Human edit_stream retains the per-event edits. Read net_edit for the group's before/after change; use evidence for exact quotes. The deltas are for deterministic replay.",
    "layout": "In final_layout use the named chapter text or the literal separator. In provenance_groups, shared origin and AI metadata precede the spans. other_evidence groups ineligible rows by event ID ranges. An acceptance edit can name the chosen response candidate as its literal text.",
}
TIMELINE_COLUMNS = ("first_event", "type", "edits_or_stream", "human_net_edit_or_ai_action")


def size(value):
    return len(encode(value))


def event_number(evidence_id):
    require(bool(re.fullmatch(r"E[1-9][0-9]*", evidence_id)), "invalid event evidence ID")
    return int(evidence_id[1:])


def join_text(parts, named):
    return "".join(part if isinstance(part, str) else named(part) for part in parts)


def mark_quotes(packet):
    """Move an exact quote into its existing literal net edit, with one labelled lookup."""
    for group in packet["timeline"]:
        edit = group.get("net_edit")
        if not edit:
            continue
        first = group["first_event"]
        candidates = []
        for seq in range(first, first + len(group["edits"])):
            alias = f"E{seq}"
            row = packet["evidence"][alias]
            if len(row) == 4 and isinstance(row[3], str):
                candidates.append((alias, row[3]))
        chosen = set()
        for index in (1, 2):
            original = edit[index]
            intervals = []
            for alias, quote in sorted(candidates, key=lambda pair: -size(pair[1])):
                if alias in chosen:
                    continue
                start = original.find(quote)
                if start < 0 or original.find(quote, start + 1) >= 0:
                    continue
                end = start + len(quote)
                if any(start < b and a < end for a, b, _ in intervals):
                    continue
                trial = sorted([*intervals, (start, end, alias)])
                # The same quote must be cheaper after adding its inline evidence label.
                if size(labelled(original, trial)) + sum(size(first) for _ in trial) < (
                        size(original) + sum(size(packet["evidence"][key][3]) for _, _, key in trial)):
                    intervals = trial
                    chosen.add(alias)
            if intervals:
                edit[index] = labelled(original, intervals)
        for alias in chosen:
            packet["evidence"][alias][3] = first


def labelled(text, intervals):
    parts, cursor = [], 0
    for start, end, alias in intervals:
        if start > cursor:
            parts.append(text[cursor:start])
        parts.append({alias: text[start:end]})
        cursor = end
    if cursor < len(text):
        parts.append(text[cursor:])
    return parts


def unmark_quotes(packet):
    found = {}
    for group in packet["timeline"]:
        edit = group.get("net_edit")
        if not edit:
            continue
        for i in (1, 2):
            if isinstance(edit[i], list):
                def unlabel(part):
                    require(isinstance(part, dict) and len(part) == 1, "invalid labelled quote")
                    alias, quote = next(iter(part.items()))
                    require(alias not in found and isinstance(quote, str), "duplicate labelled quote")
                    found[alias] = (group["first_event"], quote)
                    return quote

                edit[i] = join_text(edit[i], unlabel)
    references = {alias: row[3] for alias, row in packet["evidence"].items()
                  if len(row) == 4 and type(row[3]) is int}
    require(references == {alias: start for alias, (start, _) in found.items()},
            "quote does not point to its labelled timeline group")
    for alias, (_, quote) in found.items():
        packet["evidence"][alias][3] = quote


def context_values(packet):
    return {(alias, field): value for alias, request in packet["ai_requests"].items()
            for field, value in request["context"].items()}


def split_block(parts, text, key):
    for index, part in enumerate(parts):
        if not isinstance(part, str):
            continue
        first, separator, last = part.partition(text)
        if separator:
            candidate = [*parts[:index], *([first] if first else []), {"block": key},
                         *([last] if last else []), *parts[index + 1:]]
            return candidate if len(candidate) <= 3 else parts
    return parts


def share_context(packet):
    """Share repeated exact request-context blocks, with at most one level of references."""
    values = context_values(packet)
    pieces = {key: [text] for key, text in values.items()}
    unique = sorted(set(values.values()) - {""})
    candidates = {text for text, count in Counter(values.values()).items() if count > 1 and text}
    for first, other in combinations(unique, 2):
        match = SequenceMatcher(None, first, other, autojunk=False)
        for offset, _, length in match.get_matching_blocks():
            text = first[offset:offset + length]
            if len(text.encode()) >= 24:
                candidates.add(text)
    pool = {}
    wire = lambda parts: parts[0] if len(parts) == 1 and isinstance(parts[0], str) else parts
    for text in sorted(candidates, key=lambda x: (-len(x.encode()), x)):
        name = f"T{len(pool) + 1}"
        changes = {}
        saving = 0
        for key, original in pieces.items():
            replacement = split_block(original, text, name)
            gain = size(wire(original)) - size(wire(replacement))
            if gain > 0:
                changes[key] = replacement
                saving += gain
        overhead = size({name: text}) + (size("context_blocks") + 1 if not pool else 0)
        if saving > overhead:
            pieces.update(changes)
            pool[name] = text
    if pool:
        packet["context_blocks"] = pool
        for (alias, field), parts in pieces.items():
            packet["ai_requests"][alias]["context"][field] = wire(parts)


def unshare_context(packet):
    pool = packet.pop("context_blocks", {})
    for req in packet["ai_requests"].values():
        for field, value in req["context"].items():
            if isinstance(value, list):
                require(1 <= len(value) <= 3, "invalid context segment count")
                req["context"][field] = join_text(value, lambda part: pool[part["block"]])


# Human edit stream. Printable single inserted characters remain literal. The notation carries
# the physical cursor between events, while an inverse operation refers only within one event.
RESERVED = frozenset("\n.< >@~!+-*=:")


def pack_edits(events):
    cursor, pieces = 0, []
    for event in events:
        event_parts = []
        prior = None
        for value in event:
            if type(value) is int and value > 0:
                event_parts.append("." if value == 1 else f"!{value}:")
                continue
            if type(value) is int:
                require(value == 0 and prior is not None, "invalid inverse step")
                position, deleted, inserted = prior[0], prior[2], prior[1]
                event_parts.append("~")
            else:
                position, deleted, inserted = next(decode_steps([value]))
                delta = position - cursor
                if delta:
                    movement = "<" if delta == -1 else ">" if delta == 1 else f"@{delta}:"
                    event_parts.append(movement)
                if not deleted and len(inserted) == 1:
                    event_parts.append(inserted if inserted not in RESERVED and inserted >= " " else "+" + inserted)
                elif not inserted and len(deleted) == 1:
                    event_parts.append("-" + deleted)
                elif not deleted:
                    event_parts.append(f"*{len(inserted)}:{inserted}")
                else:
                    event_parts.append(f"={len(deleted)}:{len(inserted)}:{deleted}{inserted}")
            prior = [position, deleted, inserted]
            cursor = position + len(inserted)
        pieces.append("".join(event_parts))
    return "\n".join(pieces)


def unpack_edits(stream):
    events, event = [], []
    cursor, at = 0, 0
    prior = None

    def integer():
        nonlocal at
        end = stream.find(":", at)
        require(end >= 0 and re.fullmatch(r"-?[0-9]+", stream[at:end]), "invalid edit-stream integer")
        value = int(stream[at:end])
        at = end + 1
        return value

    def literal(count):
        nonlocal at
        require(count >= 0 and at + count <= len(stream), "truncated edit-stream text")
        value = stream[at:at + count]
        at += count
        return value

    while at < len(stream):
        token = literal(1)
        if token == "\n":
            events.append(encode_steps(event))
            event, prior = [], None
            continue
        if token in {".", "!"}:
            count = 1 if token == "." else integer()
            require(0 < count <= 100_000, "invalid unchanged edit count")
            event.extend([None] * count)
            continue
        if token in {"<", ">", "@"}:
            cursor += (-1 if token == "<" else 1 if token == ">" else integer())
            token = literal(1)
            require(token not in "\n.< >@~!:", "movement must precede edit")
        require(cursor >= 0, "negative edit position")
        if token == "~":
            require(prior is not None, "inverse has no step in this event")
            position, deleted, inserted = prior[0], prior[2], prior[1]
        else:
            position = cursor
            if token == "+":
                deleted, inserted = "", literal(1)
            elif token == "-":
                deleted, inserted = literal(1), ""
            elif token == "*":
                deleted, inserted = "", literal(integer())
            elif token == "=":
                before, after = integer(), integer()
                deleted, inserted = literal(before), literal(after)
            else:
                require(token not in RESERVED and token >= " ", "invalid edit-stream operation")
                deleted, inserted = "", token
        require(deleted != inserted, "empty edit")
        prior = [position, deleted, inserted]
        event.append(prior)
        cursor = position + len(inserted)
    events.append(encode_steps(event))
    return events


def stream_human_edits(packet):
    for group in packet["timeline"]:
        if group["type"] != "human_input":
            continue
        stream = pack_edits(group["edits"])
        if size({"edit_stream": stream}) < size({"edits": group["edits"]}):
            group["edit_stream"] = stream
            del group["edits"]


def unstream_human_edits(packet):
    for group in packet["timeline"]:
        if "edit_stream" in group:
            group["edits"] = unpack_edits(group.pop("edit_stream"))


def share_final(packet):
    """Reference complete chapter strings in document order, keeping exact intervening text."""
    text = packet["final_text"]
    found = sorted((text.find(chapter), alias, chapter) for alias, chapter in packet["chapters"].items()
                   if chapter and chapter in text)
    if len(found) != len(packet["chapters"]) or any(
            position + len(chapter) > second[0] for (position, _, chapter), second in zip(found, found[1:])):
        return
    parts, cursor = [], 0
    for position, alias, chapter in found:
        if position > cursor:
            parts.append(text[cursor:position])
        parts.append({"chapter": alias})
        cursor = position + len(chapter)
    if cursor < len(text):
        parts.append(text[cursor:])
    if size({"final_layout": parts}) < size({"final_text": text}):
        packet["final_layout"] = parts
        del packet["final_text"]


def share_provenance(packet):
    old = packet["final_provenance"]
    groups = [[list(key), [row[:2] for row in rows]] for key, rows in groupby(old, lambda row: tuple(row[2:]))]
    if size({"provenance_groups": groups}) < size({"final_provenance": old}):
        packet["provenance_groups"] = groups
        del packet["final_provenance"]


def runs(numbers):
    if not numbers:
        return
    first = previous = numbers[0]
    for number in [*numbers[1:], None]:
        if number != previous + 1:
            yield f"E{first}" if first == previous else f"E{first}-E{previous}"
            first = number
        previous = number


def share_ineligible(packet):
    classes = defaultdict(list)
    for alias, row in packet["evidence"].items():
        if alias.startswith("E") and packet["evidence_levels"][row[0]] in ("unattributed", "operational"):
            classes[tuple(encode(row))].append(alias)
    groups, removed = [], []
    for aliases in classes.values():
        row = packet["evidence"][aliases[0]]
        entry = [row, list(runs(sorted(map(event_number, aliases))))]
        if size(entry) < size({alias: row for alias in aliases}) - 2:
            groups.append(entry)
            removed.extend(aliases)
    if groups:
        packet["other_evidence"] = groups
        for alias in removed:
            del packet["evidence"][alias]


def share_acceptances(packet):
    for group in packet["timeline"]:
        action = group.get("ai_action", {})
        index = action.get("candidate_index")
        if group["type"] != "ai_accept" or index is None:
            continue
        candidate = packet["ai_requests"][action["request"]]["response"]["candidates"][index]
        if not candidate:
            continue
        for event in group["edits"]:
            for change in event:
                if not isinstance(change, list):
                    continue
                for field in range(1, len(change)):
                    before, match, after = change[field].partition(candidate)
                    if match:
                        reference = {"candidate": index + 1}
                        if before:
                            reference["before"] = before
                        if after:
                            reference["after"] = after
                        if size(reference) < size(change[field]):
                            change[field] = reference


def unshare_acceptances(packet):
    for group in packet["timeline"]:
        if group["type"] != "ai_accept":
            continue
        action = group.get("ai_action", {})
        for event in group["edits"]:
            for change in event:
                if not isinstance(change, list):
                    continue
                for field in range(1, len(change)):
                    part = change[field]
                    if isinstance(part, dict):
                        index = part["candidate"]
                        require(index == action["candidate_index"] + 1, "wrong acceptance candidate")
                        candidate = packet["ai_requests"][action["request"]]["response"]["candidates"][index - 1]
                        change[field] = part.get("before", "") + candidate + part.get("after", "")


def unshare_layout(packet):
    unshare_acceptances(packet)
    if "final_layout" in packet:
        packet["final_text"] = join_text(packet.pop("final_layout"), lambda part: packet["chapters"][part["chapter"]])
    if "provenance_groups" in packet:
        packet["final_provenance"] = [span + attributes for attributes, spans in packet.pop("provenance_groups")
                                      for span in spans]
    for row, event_ranges in packet.pop("other_evidence", []):
        for label in event_ranges:
            ends = label.split("-")
            first, last = event_number(ends[0]), event_number(ends[-1])
            require(len(ends) <= 2 and 0 <= last - first <= 100_000, "invalid evidence range")
            for seq in range(first, last + 1):
                alias = f"E{seq}"
                require(alias not in packet["evidence"], "duplicate event evidence from range")
                packet["evidence"][alias] = row


def compact_timeline_rows(packet):
    rows = []
    for group in packet["timeline"]:
        edits = group["edit_stream"] if "edit_stream" in group else group["edits"]
        row = [group["first_event"], group["type"], edits]
        if group["type"] == "human_input":
            row.append(group["net_edit"])
        elif "ai_action" in group:
            row.append(group["ai_action"])
        rows.append(row)
    projected = {"timeline": rows, "timeline_columns": list(TIMELINE_COLUMNS)}
    if size(projected) < size({"timeline": packet["timeline"]}):
        packet.update(projected)


def timeline_objects(packet):
    if "timeline_columns" not in packet:
        return packet["timeline"]
    require(tuple(packet["timeline_columns"]) == TIMELINE_COLUMNS, "unexpected writing timeline columns")
    groups = []
    for row in packet["timeline"]:
        require(len(row) in (3, 4), "unexpected writing timeline row width")
        first, kind, edits = row[:3]
        group = {"first_event": first, "type": kind}
        group["edit_stream" if isinstance(edits, str) else "edits"] = edits
        if kind == "human_input":
            require(len(row) == 4, "human row has no net edit")
            group["net_edit"] = row[3]
        elif len(row) == 4:
            group["ai_action"] = row[3]
        groups.append(group)
    return groups


def optimize(baseline, method):
    require(method in METHODS, "unknown optimization")
    if method == "B0":
        return baseline
    result = deepcopy(baseline)
    result["schema"] = OPTIMIZED_SCHEMA
    result["optimization"] = method
    notes = {}
    if method == "B1":
        mark_quotes(result)
        if any(len(row) == 4 and type(row[3]) is int for row in result["evidence"].values()):
            notes["quote"] = NOTES["quote"]
    if method in ("B2", "B4", "B5", "B6"):
        share_context(result)
        if "context_blocks" in result:
            notes["context"] = NOTES["context"]
    if method in ("B3", "B4", "B5", "B6"):
        stream_human_edits(result)
        if any("edit_stream" in g for g in result["timeline"]):
            notes["edits"] = NOTES["edits"]
    if method in ("B5", "B6"):
        share_final(result)
        share_provenance(result)
        share_ineligible(result)
        share_acceptances(result)
        if any(key in result for key in ("final_layout", "provenance_groups", "other_evidence")):
            notes["layout"] = NOTES["layout"]
    if method == "B6":
        compact_timeline_rows(result)
    if notes:
        result["representation"] = notes
    return result


def expand(packet):
    if packet["schema"] == SCHEMA:
        return packet
    require(packet["schema"] == OPTIMIZED_SCHEMA and packet["optimization"] in METHODS[1:],
            "unsupported optimized Packet")
    result = deepcopy(packet)
    del result["optimization"]
    result.pop("representation", None)
    result["schema"] = SCHEMA
    if "timeline_columns" in result:
        result["timeline"] = timeline_objects(result)
        del result["timeline_columns"]
    unshare_layout(result)
    unstream_human_edits(result)
    unshare_context(result)
    unmark_quotes(result)
    return result
