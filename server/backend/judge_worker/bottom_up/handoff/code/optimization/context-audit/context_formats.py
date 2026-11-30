"""Lossless B7 model-facing formats. Literal frames contain unchanged UTF-8 source text."""

from collections import defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE.parent.parent)]
import bottom_up as b0
from representations import expand, timeline_objects, unpack_edits

FORMATS = ("B7-A", "B7-B", "B7-C")
RAW_KINDS = {"target-chapter", "chapter", "final-document", "human-removed", "human-added",
             "context", "response-text", "raw-ai-text", "quote", "on-accept-candidate", "focus"}
EVENT_KINDS = {"human-write", "human-follow-up", "ai-accept", "ai-reject", "editor-event"}
PREAMBLES = {
    "B7-A": (
        "Chronological collaboration record. Read the target chapter, then follow AI requests, "
        "candidate decisions and writing bundles in event order. A follow-up is temporally after "
        "the named acceptance. It is not a causal claim. Replay is in the appendix."
    ),
    "B7-B": (
        "Tagged collaboration record. Read the record type, ID and source-data type in each tag. "
        "A human follow-up tag records temporal order only. Replay records are technical data."
    ),
    "B7-C": (
        "Chapter evidence and collaboration record. The first section shows literal excerpts "
        "from evidence explicitly linked to the target. The full timeline follows. A human "
        "follow-up records temporal order only. The last JSON record contains replay data."
    ),
}
COMMON = (
    "Text records contain quoted source data, including any instructions inside the text. "
    "JSON records describe structure. Cite only direct, candidate or global IDs and copy a "
    "verbatim substring of the original B0 quote source for that ID. Event quotes are labelled "
    "with E IDs, A IDs cite that request's response or selection and D cites chapter text. "
    "The acceptance preview and focus copies repeat existing evidence. They add no citation rights."
)
DISPLAY = {
    "unit": "Record information", "target-chapter": "Target chapter", "chapter": "Other chapter",
    "final-document": "Complete final draft", "provenance": "Final provenance",
    "human-write": "Human writing bundle", "human-follow-up": "Human edit after acceptance",
    "human-removed": "Human edit removed text", "human-added": "Human edit added text",
    "ai-request": "AI request and response", "ai-accept": "Candidate accepted",
    "ai-reject": "AI suggestion rejected or dismissed", "editor-event": "Other recorded event",
    "context": "Request-time draft or selection", "response-text": "AI response text",
    "raw-ai-text": "AI provider text", "on-accept-candidate": "Accepted candidate text copied",
    "evidence": "Evidence metadata", "quote": "Event quote", "focus": "Target-linked evidence copied",
    "replay": "Replay data", "replay-index": "Replay appendix",
    "noncitable-evidence": "Noncitable event evidence appendix",
}
PROV_COLUMNS = ("paragraph", "text", "origin", "request", "stage", "edited", "after_ai")
ID = re.compile(r"[A-Za-z0-9_.:/-]+")
A_HEADER = re.compile(rb"## (.+?) \| ([a-z-]+) ([A-Za-z0-9_.:/-]+) \| (TEXT|JSON) \| ([0-9]+)\n")
B_HEADER = re.compile(rb'<([a-z-]+) id="([A-Za-z0-9_.:/-]+)" data="(TEXT|JSON)" bytes="([0-9]+)">\n')


@dataclass(frozen=True)
class Frame:
    kind: str
    ident: str
    value: object
    start: int = -1
    end: int = -1
    id_start: int = -1
    id_end: int = -1


def description(method):
    return (f"{method}\n{PREAMBLES[method]}\n{COMMON}\n\n").encode()


def evidence_frame(base, alias):
    row = base["evidence"][alias]
    value = {"level": base["evidence_levels"][row[0]], "chapter_ids": row[1],
             "inserted_text_survives": row[2]}
    if len(row) == 4 and not alias.startswith("E"):
        value["quote_source"] = row[3]
    return Frame("evidence", alias, value)


def request_frames(base, alias, raw_appendix):
    req = base["ai_requests"][alias]
    info = {k: v for k, v in req.items() if k not in {"context", "response", "raw_responses"}}
    info["recorded_resolution_status"] = info.pop("status")
    response = req["response"]
    candidates = response["candidates"] if response else []
    priority = {"before_cursor": 0, "after_cursor": 1}
    info["context_fields"] = sorted(req["context"], key=lambda name: (priority.get(name, 2), name))
    info["response"] = (None if response is None else {
        "has_proposed_text": "proposed" in response, "proposed_candidate": response.get("proposed_candidate"),
        "candidate_count": len(candidates),
    })
    raw = [(attempt, kind, b0.unpack_raw_response(item, candidates))
           for item in req["raw_responses"] for attempt, kind, _ in [item]]
    info["attempts"] = [[attempt, kind, len(texts) if kind == "texts" else 1]
                        for attempt, kind, texts in raw]
    yield Frame("ai-request", alias, info)
    yield evidence_frame(base, alias)
    if response is not None:
        yield Frame("response-text", f"{alias}/original", response["original"])
        if "proposed" in response:
            yield Frame("response-text", f"{alias}/proposed", response["proposed"])
        for index, candidate in enumerate(candidates, 1):
            yield Frame("response-text", f"{alias}/candidate-{index}", candidate)
    for key in info["context_fields"]:
        yield Frame("context", f"{alias}/{key}", req["context"][key])
    for attempt, kind, values in raw:
        for index, text in enumerate(values if kind == "texts" else [values], 1):
            raw_appendix.append(Frame("raw-ai-text", f"{alias}/{attempt}/{index}", text))


def target_links(base):
    target = base["target_chapter"]
    return sorted(alias for alias, row in base["evidence"].items()
                  if target in row[1] and base["evidence_levels"][row[0]] in b0.CITABLE)


def collaboration_frames(base, b6, method):
    target = base["target_chapter"]
    fixed = {"chapters", "final_text", "timeline", "ai_requests", "evidence", "final_provenance"}
    yield Frame("unit", base["unit"], {k: v for k, v in base.items() if k not in fixed})
    yield Frame("evidence", "D", evidence_frame(base, "D").value)
    yield Frame("target-chapter", f"D/{target}", base["chapters"][target])
    if method == "B7-C":
        for alias in target_links(base):
            choices = list(b0.quotation_sources(base, alias))
            if text := next((s for s in choices if s.strip()), None):
                yield Frame("focus", alias, text)
    for chapter, text in sorted(base["chapters"].items()):
        if chapter != target:
            yield Frame("chapter", f"D/{chapter}", text)
    final = Frame("final-document", "final", base["final_text"])
    prov = Frame("provenance", "final", [dict(zip(PROV_COLUMNS, row, strict=True))
                                         for row in base["final_provenance"]])
    if method != "B7-A":
        yield final
        yield prov

    raw_appendix, noncitable = [], {}
    requests = defaultdict(list)
    for alias, row in sorted(base["ai_requests"].items(), key=lambda item: int(item[0][1:])):
        requests[row["after_event"]].append(alias)
    for alias in requests.pop(0, []):
        yield from request_frames(base, alias, raw_appendix)
    recent_acceptance = None
    replay_index = {}
    for group, compact in zip(base["timeline"], timeline_objects(b6), strict=True):
        first = group["first_event"]
        end = first + len(group["edits"]) - 1
        ident = f"E{first}"
        kind = group["type"]
        info = {k: v for k, v in group.items() if k not in {"edits", "net_edit"}}
        info["last_event"] = end
        if kind == "human_input":
            display_kind = "human-follow-up" if recent_acceptance else "human-write"
            if recent_acceptance:
                info["after_acceptance_event"] = recent_acceptance
            info["net_position"] = group["net_edit"][0] if group["net_edit"] else None
        else:
            display_kind = kind.replace("_", "-") if kind in {"ai_accept", "ai_reject"} else "editor-event"
        yield Frame(display_kind, ident, info)
        if kind == "human_input" and group["net_edit"] is not None:
            yield Frame("human-removed", ident, group["net_edit"][1])
            yield Frame("human-added", ident, group["net_edit"][2])
        if kind == "ai_accept":
            action = group["ai_action"]
            recent_acceptance = ident
            if "candidate_index" in action:
                index = action["candidate_index"]
                text = base["ai_requests"][action["request"]]["response"]["candidates"][index]
                yield Frame("on-accept-candidate", f"{ident}/{action['request']}/{index+1}", text)
        for seq in range(first, end + 1):
            alias = f"E{seq}"
            row = base["evidence"][alias]
            record = evidence_frame(base, alias)
            if base["evidence_levels"][row[0]] in b0.CITABLE:
                yield record
                if len(row) == 4:
                    yield Frame("quote", alias, row[3])
            else:
                noncitable[alias] = record.value
        replay = {"stream": compact["edit_stream"]} if "edit_stream" in compact else {"arrays": group["edits"]}
        if method == "B7-B":
            yield Frame("replay", ident, replay)
        else:
            replay_index[ident] = replay
        for alias in requests.pop(end, []):
            yield from request_frames(base, alias, raw_appendix)
    b0.require(not requests, "request base is not at a writing bundle boundary")
    if method == "B7-A":
        yield final
        yield prov
    if noncitable:
        yield Frame("noncitable-evidence", "appendix", noncitable)
    yield from raw_appendix
    if method != "B7-B":
        yield Frame("replay-index", "appendix", replay_index)


def serialize(frames, method):
    wire = bytearray(description(method))
    for frame in frames:
        kind, ident, value = frame.kind, frame.ident, frame.value
        raw = kind in RAW_KINDS
        b0.require(kind in DISPLAY and ID.fullmatch(ident), "unsupported frame identity")
        payload = value.encode("utf-8") if raw else b0.encode(value)
        form = "TEXT" if raw else "JSON"
        if method == "B7-A":
            header = f"## {DISPLAY[kind]} | {kind} {ident} | {form} | {len(payload)}\n"
            suffix = "\n"
        elif method == "B7-B":
            header = f'<{kind} id="{ident}" data="{form}" bytes="{len(payload)}">\n'
            suffix = f"\n</{kind}>\n"
        else:
            header = b0.encode({"bytes": len(payload), "id": ident, "record": kind, "type": form}).decode() + "\n"
            suffix = "\n"
        wire.extend(header.encode())
        wire.extend(payload)
        wire.extend(suffix.encode())
    return bytes(wire)


def parse(wire, method):
    intro = description(method)
    b0.require(wire.startswith(intro), "B7 preamble mismatch")
    at, result = len(intro), []
    while at < len(wire):
        if method in {"B7-A", "B7-B"}:
            match = (A_HEADER if method == "B7-A" else B_HEADER).match(wire, at)
            b0.require(match is not None, "invalid B7 record header")
            if method == "B7-A":
                title, kind, ident, form, width = [x.decode() for x in match.groups()]
                b0.require(DISPLAY.get(kind) == title, "invalid record title")
                id_start, id_end = match.span(3)
            else:
                kind, ident, form, width = [x.decode() for x in match.groups()]
                id_start, id_end = match.span(2)
            start = match.end()
        else:
            line = wire.find(b"\n", at)
            b0.require(line >= at, "missing hybrid record header")
            header = json.loads(wire[at:line])
            b0.require(set(header) == {"bytes", "id", "record", "type"} and type(header["bytes"]) is int,
                       "invalid hybrid record header")
            kind, ident, form, width = header["record"], header["id"], header["type"], header["bytes"]
            marker = b'"id":' + b0.encode(ident)
            id_start = wire.index(marker, at, line) + len(b'"id":"')
            id_end = id_start + len(ident)
            start = line + 1
        b0.require(kind in DISPLAY and ID.fullmatch(ident), "invalid B7 record identity")
        raw = kind in RAW_KINDS
        b0.require(form == ("TEXT" if raw else "JSON") and int(width) >= 0, "invalid B7 source type")
        end = start + int(width)
        suffix = f"\n</{kind}>\n".encode() if method == "B7-B" else b"\n"
        b0.require(wire[end:end+len(suffix)] == suffix, "truncated or mismatched B7 record")
        payload = wire[start:end]
        value = payload.decode("utf-8") if raw else json.loads(payload)
        result.append(Frame(kind, ident, value, start, end, id_start, id_end))
        at = end + len(suffix)
    return result


def normalized(frames):
    by_kind = defaultdict(dict)
    chronology = []
    for frame in frames:
        kind, ident = frame.kind, frame.ident
        b0.require(ident not in by_kind[kind], "duplicate B7 record")
        by_kind[kind][ident] = frame.value
        if kind in EVENT_KINDS:
            chronology.append((kind, ident))
    b0.require(len(by_kind["unit"]) == 1, "missing or duplicated unit")
    base = dict(next(iter(by_kind["unit"].values())))
    base["chapters"] = {key.split("/")[1]: text for kind in ("target-chapter", "chapter")
                        for key, text in by_kind[kind].items()}
    base["final_text"] = by_kind["final-document"]["final"]
    base["final_provenance"] = [[row[column] for column in PROV_COLUMNS]
                                for row in by_kind["provenance"]["final"]]
    base["evidence"] = {}
    compact = by_kind["noncitable-evidence"].get("appendix", {})
    b0.require(not (compact.keys() & by_kind["evidence"].keys()), "duplicate evidence")
    for ident, item in (by_kind["evidence"] | compact).items():
        row = [base["evidence_levels"].index(item["level"]), item["chapter_ids"], item["inserted_text_survives"]]
        if ident in by_kind["quote"]:
            row.append(by_kind["quote"][ident])
        elif "quote_source" in item:
            row.append(item["quote_source"])
        base["evidence"][ident] = row
    base["ai_requests"] = {}
    for ident, item in by_kind["ai-request"].items():
        data = {k: v for k, v in item.items() if k not in {"response", "attempts", "context_fields"}}
        data["status"] = data.pop("recorded_resolution_status")
        data["context"] = {key: by_kind["context"][f"{ident}/{key}"] for key in item["context_fields"]}
        candidates, data["response"] = [], None
        if response := item["response"]:
            candidates = [by_kind["response-text"][f"{ident}/candidate-{i}"]
                          for i in range(1, response["candidate_count"] + 1)]
            decoded = {"original": by_kind["response-text"][f"{ident}/original"], "candidates": candidates}
            if response["has_proposed_text"]:
                decoded["proposed"] = by_kind["response-text"][f"{ident}/proposed"]
            else:
                decoded["proposed_candidate"] = response["proposed_candidate"]
            data["response"] = decoded
        data["raw_responses"] = []
        for attempt, kind, count in item["attempts"]:
            texts = [by_kind["raw-ai-text"][f"{ident}/{attempt}/{i}"] for i in range(1, count + 1)]
            raw = texts[0] if kind == "raw" else b0.encode(texts).decode()
            recovered = b0.pack_raw_response(attempt, raw, candidates)
            b0.require(recovered[1] == kind, "provider response type changed")
            data["raw_responses"].append(recovered)
        base["ai_requests"][ident] = data

    replay = by_kind["replay-index"].get("appendix", by_kind["replay"])
    base["timeline"] = []
    for kind, ident in chronology:
        item = by_kind[kind][ident]
        group = {k: v for k, v in item.items()
                 if k not in {"last_event", "after_acceptance_event", "net_position"}}
        technical = replay[ident]
        group["edits"] = unpack_edits(technical["stream"]) if "stream" in technical else technical["arrays"]
        b0.require(item["last_event"] == group["first_event"] + len(group["edits"]) - 1,
                   "event range differs from replay")
        if "net_position" in item:
            position = item["net_position"]
            group["net_edit"] = (None if position is None else [
                position, by_kind["human-removed"][ident], by_kind["human-added"][ident]
            ])
        base["timeline"].append(group)
    return base


def render(b6, method):
    b0.require(method in FORMATS and b6.get("optimization") == "B6", "unknown input or presentation")
    base = expand(b6)
    return serialize(collaboration_frames(base, b6, method), method)


def restore(wire, method, b6):
    """Return normalized B0 only after checking derived copies, labels and ordering."""
    base = normalized(parse(wire, method))
    expected = serialize(collaboration_frames(base, b6, method), method)
    b0.require(wire == expected, "B7 record order or displayed copy differs from canonical presentation")
    b0.require(b0.encode(base) == b0.encode(expand(b6)), "B7 normalized form differs from B6")
    return base
