"""Generate and verify private, offline Bottom-up Evidence Packets from a CoWrite archive."""

import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
from statistics import median
import tarfile
import tempfile

import yaml

from packet_replay import (
    EDIT_EVENTS, InvalidEvidence, apply_splice, document_text, replay, require,
    snapshot_tokens, splice, text_between,
)

SCHEMA = "chapter-bottom-up-packet-v1"
CITABLE = {"direct", "candidate", "global"}
LEVELS = ("unattributed", "operational", "direct", "candidate", "global")
DIMENSIONS = ("content", "structure", "expression", "word")
RATINGS = {"1", "2", "3", "4", "5", "uncertain", "not_applicable"}
PERCENTAGE = re.compile(r"[%％]|percent(?:age)?|백분율|퍼센트", re.IGNORECASE)
SURROGATE = re.compile("[\ud800-\udfff]")
JS_WHITESPACE = "\t\n\v\f\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
BURST_GAP_SECONDS = 3
CONTEXT_WINDOW = 40


def sorted_json(value):
    if isinstance(value, list):
        return [sorted_json(x) for x in value]
    if isinstance(value, dict):
        return {key: sorted_json(value[key])
                for key in sorted(value, key=lambda x: x.encode("utf-16-be", "surrogatepass"))}
    return value


def encode(value):
    """Canonical wire encoding for the integer/string evidence format."""
    text = json.dumps(sorted_json(value), ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return SURROGATE.sub(lambda match: f"\\u{ord(match[0]):04x}", text).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def seal(packet):
    return {**packet, "packet_sha256": digest(encode(packet))}


def seal_body(packet):
    return seal({key: value for key, value in packet.items() if key != "packet_sha256"})


class Archive:
    """Read regular members without extracting them or following links."""

    def __init__(self, path):
        self.sha256 = digest(path.read_bytes())
        self.files = {}
        with tarfile.open(path, "r:gz") as archive:
            for item in archive:
                parts = PurePosixPath(item.name).parts
                if any(part.startswith("._") for part in parts):
                    continue
                if item.isdir():
                    continue
                require(item.isfile() and parts and "/" not in parts and ".." not in parts,
                        "unexpected archive member")
                name = "/".join(parts)
                require(name not in self.files, "duplicate archive member")
                self.files[name] = archive.extractfile(item).read()
        self.rows = self.json("packets.json")["packets"]
        self.manifest_hashes = {
            digest(data) for path, data in self.files.items()
            if path.endswith("/manifest.json") and path.startswith(("pilot/", "study/"))
        }

    def json(self, path):
        return json.loads(self.files[path])

    def lines(self, path):
        return [json.loads(line) for line in self.files[path].splitlines() if line.strip()]

    def session(self, env, session):
        root = "pilot" if env == "pilot" else "study/" + session.replace("/", "__")
        path = f"{root}/{session}"
        manifest_path = f"{root}/manifest.json"
        manifest = self.json(manifest_path)
        manifest_sha = digest(self.files[manifest_path])
        require(manifest["env"] == env and session in manifest["sessions"], "wrong export manifest")
        files = {name: sha for name, sha in manifest["files"].items() if name.startswith(session + "/")}
        observed = {name[len(root)+1:] for name in self.files if name.startswith(path + "/")}
        require(observed == files.keys(), "session files differ from export manifest")
        for name, sha in files.items():
            require(digest(self.files[f"{root}/{name}"]) == sha, "export member hash mismatch")
        events = self.lines(f"{path}/events.jsonl")
        require(len(events) == manifest["sessions"][session]["event_count"], "event count mismatch")
        for event in events:
            require(event["session_id"] == session.split("/")[1], "mixed sessions in event log")
            original = {k: event[k] for k in ("event_id", "session_id", "seq", "ts", "type", "payload")}
            require(digest(encode(original)) == event["content_sha256"], "event hash mismatch")
        meta = self.json(f"{path}/meta.json")
        snapshots = {int(PurePosixPath(name).stem): self.json(f"{root}/{name}")
                     for name in files if name.startswith(f"{session}/snapshots/")}
        require(digest(encode(snapshots[meta["final_seq"]])) == meta["final_doc_sha256"],
                "final document hash mismatch")
        return {
            "events": events,
            "snapshots": snapshots,
            "ai_rows": self.lines(f"{path}/ai.jsonl"),
            "meta": meta,
            "frozen": self.json(f"{path}/chapter_manifest.json"),
            "manifest_sha256": manifest_sha,
            "session_file_sha256": files,
        }


def load_original(row):
    wire = row["packet_json"].encode()
    require(len(wire) == row["packet_bytes"] and digest(wire) == row["packet_sha256"],
            "original Packet wire hash or length mismatch")
    v1 = json.loads(wire)
    require(v1["schema"] == "chapter-judge-packet-v1" and v1["unit_id"] == row["unit_id"],
            "original Packet identity mismatch")
    require(encode(v1) == wire and seal_body(v1) == v1, "original Packet canonical seal mismatch")
    seen = set()
    for evidence in v1["evidence"]:
        require(evidence["id"] not in seen, "duplicate original evidence ID")
        seen.add(evidence["id"])
        text = evidence["text"]
        value = json.loads(text)
        require(digest(text.encode()) == evidence["excerpt_sha256"], "original excerpt hash mismatch")
        require(digest(encode(value if evidence["kind"] == "snapshot" else value["source"]))
                == evidence["source_sha256"], "original evidence source hash mismatch")
    return v1


def unpack_ai(rows):
    requests, responses = {}, defaultdict(list)
    for item in rows:
        fields = item["SK"].split("#")
        require(len(fields) in (5, 6) and fields[2] == "AI", "invalid AI archive row")
        request_id = fields[3]
        if fields[4] == "REQ" and len(fields) == 5:
            require(request_id not in requests, "duplicate AI request")
            requests[request_id] = item
        else:
            require(fields[4] == "RES" and len(fields) == 6, "unknown AI archive row")
            responses[request_id].append((int(fields[5]), item["raw"]))
    require(responses.keys() <= requests.keys(), "AI response without request")
    for attempts in responses.values():
        require(len({n for n, _ in attempts}) == len(attempts), "duplicate AI attempt")
        attempts.sort()
    return requests, responses


def request_context(req, meta, tokens):
    """Recover recorded selection or exact continue prefix, failing if it cannot be verified."""
    full_text = document_text(tokens)
    selection = json.loads(req.get("selection", "null"))
    if selection is not None:
        start, end = selection["from"], selection["to"]
        require(type(start) is int and type(end) is int and start < end, "invalid AI selection positions")
        selected = text_between(tokens, start, end)
        require(selected == selection["text"], "AI selection does not match replay")
        if req.get("selection_sha256"):
            require(digest(selected.encode()) == req["selection_sha256"], "AI selection hash mismatch")
        return {"document": full_text, "selection": selected}

    if req["output"] != "continue":
        return {"document_at_request": full_text}
    definitions = yaml.safe_load(meta["buttons_yaml"])["buttons"]
    button = next((item for item in definitions if item["id"] == req["button_id"]), None)
    require(button is not None, "missing AI button template")
    name = "pilot_prompt" if meta.get("pilot_button_prompts") and button.get("pilot_prompt") else "prompt"
    template = button[name].replace("{{topic}}", req["topic"]).replace("{{selection}}", "")
    require(template.count("{{document}}") == 1 and "{{" not in template.replace("{{document}}", ""),
            "unsupported continue prompt template")
    before, after = template.split("{{document}}")
    rendered = req["rendered_prompt"]
    require(rendered.endswith(after), "AI prompt suffix mismatch")
    end = len(rendered) - len(after)
    candidates = set()
    offset = rendered.find(before, 0, end)
    while offset >= 0:
        prefix = rendered[offset + len(before):end]
        if full_text.startswith(prefix):
            candidates.add(prefix)
        offset = rendered.find(before, offset + 1, end)
    require(len(candidates) == 1, "AI cursor prefix unrecoverable or ambiguous")
    prefix = candidates.pop()
    return {"before_cursor": prefix, "after_cursor": full_text[len(prefix):]}


def make_requests(source, history):
    requests, responses = unpack_ai(source["ai_rows"])
    ordered = sorted(requests, key=lambda key: (int(requests[key]["base_seq"]), requests[key]["started_at"], key))
    aliases = {key: f"A{i}" for i, key in enumerate(ordered, 1)}
    result = {}
    for key in ordered:
        request = requests[key]
        base = int(request["base_seq"])
        require(0 <= base < len(history.event_tokens), "request base outside event history")
        response = json.loads(request.get("response", "null"))
        row = {field: request[field] for field in ("button_id", "stage", "output", "status")}
        row["after_event"] = base
        row["context"] = request_context(request, source["meta"], history.event_tokens[base])
        if "instruction" in request:
            row["instruction"] = request["instruction"]
        row["response"] = None
        if response is not None:
            require(response["suggestion_id"] == key and int(response["base_seq"]) == base
                    and all(response[f] == request[f] for f in ("button_id", "stage", "output")),
                    "AI response identity mismatch")
            candidates = [c["text"] for c in response.get("candidates", [])]
            for candidate in response.get("candidates", []):
                require(digest(candidate["text"].encode()) == candidate["sha256"], "candidate hash mismatch")
            proposed = "\n".join(candidates) if request["output"] == "continue" else response["proposed"]
            require(digest(proposed.encode()) == response["proposed_sha256"] == request["proposed_sha256"],
                    "AI proposed text hash mismatch")
            normalized = {
                "original": response["original"],
                "candidates": candidates,
            }
            if candidates and response["proposed"] == candidates[0]:
                normalized["proposed_candidate"] = 1
            else:
                normalized["proposed"] = response["proposed"]
            row["response"] = normalized
            require(bool(responses[key]), "missing original AI response attempt")
        candidates = row["response"]["candidates"] if row["response"] else []
        row["raw_responses"] = [pack_raw_response(n, raw, candidates) for n, raw in responses[key]]
        for packed, (_, original) in zip(row["raw_responses"], responses[key], strict=True):
            expected = json.loads(original) if packed[1] == "texts" else original
            require(unpack_raw_response(packed, candidates) == expected, "raw AI response round trip failed")
        result[aliases[key]] = row
    return result, aliases, requests


def pack_raw_response(attempt, raw, candidates):
    """Retain every provider text, referencing duplicated normalized candidates."""
    try:
        texts = json.loads(raw)
    except (ValueError, TypeError):
        texts = None
    if not isinstance(texts, list) or not all(isinstance(text, str) for text in texts):
        return [attempt, "raw", raw]
    packed = []
    for text in texts:
        alternatives = [text]
        for index, candidate in enumerate(candidates, 1):
            if text == candidate:
                alternatives.append(index)
            base = candidate.strip()
            position = text.find(base) if base else -1
            if position >= 0:
                alternatives.append([index, text[:position], text[position + len(base):]])
        packed.append(min(alternatives, key=lambda value: len(encode(value))))
    return [attempt, "texts", packed]


def unpack_raw_response(packed, candidates):
    _, kind, data = packed
    if kind == "raw":
        return data
    require(kind == "texts" and isinstance(data, list), "invalid raw AI response format")
    texts = []
    for item in data:
        if isinstance(item, str):
            texts.append(item)
        elif type(item) is int:
            require(1 <= item <= len(candidates), "raw AI candidate reference is out of range")
            texts.append(candidates[item - 1])
        else:
            index, before, after = item
            require(1 <= index <= len(candidates), "raw AI candidate reference is out of range")
            texts.append(before + candidates[index - 1].strip() + after)
    return texts


def encode_steps(changes):
    """Run-length encode unchanged steps and pack reversible IME edits."""
    output = []
    prior = None
    for change in changes:
        if change is None:
            if output and type(output[-1]) is int and output[-1] > 0:
                output[-1] += 1
            else:
                output.append(1)
            continue
        offset, deleted, inserted = change
        if prior == [offset, inserted, deleted]:
            output.append(0)
        elif not deleted:
            output.append([offset, inserted])
        elif not inserted:
            output.append([~offset, deleted])
        else:
            output.append(change)
        prior = change
    return output


def decode_steps(encoded):
    prior = None
    for item in encoded:
        if type(item) is int and item > 0:
            yield from (None for _ in range(item))
        else:
            if type(item) is int and item == 0:
                require(prior is not None, "inverse step has no preceding edit")
                offset, deleted, inserted = prior
                prior = [offset, inserted, deleted]
            else:
                require(isinstance(item, list) and len(item) in (2, 3)
                        and type(item[0]) is int, "invalid plaintext step")
                if len(item) == 2:
                    offset, value = item
                    prior = [offset, "", value] if offset >= 0 else [~offset, value, ""]
                else:
                    prior = item
            yield prior


def iso(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def action_of(event, aliases, requests, model_requests):
    payload = event["payload"]
    key = payload.get("suggestion_id")
    if key is None:
        require(event["type"] not in {"ai_accept", "ai_reject", "outline_copy"}, "AI event has no request")
        return None
    require(key in aliases, "event refers to a missing AI request")
    alias = aliases[key]
    result = {"request": alias}
    for field in ("candidate_index", "index", "part_index", "part_count", "reason"):
        if field in payload:
            result[field] = payload[field]
    request = requests[key]
    if "base_seq" in payload:
        require(payload["base_seq"] == int(request["base_seq"]), "AI action base mismatch")
    if "proposed_sha256" in payload:
        require(payload["proposed_sha256"] == request["proposed_sha256"], "AI action proposal mismatch")
    if "candidate_index" in payload:
        response = model_requests[alias]["response"]
        index = payload["candidate_index"]
        require(type(index) is int and response and 0 <= index < len(response["candidates"])
                and digest(response["candidates"][index].encode()) == payload["candidate_sha256"],
                "AI acceptance candidate mismatch")
    return result


def make_timeline(source, history, aliases, requests, model_requests):
    timeline = []
    prior_time = None
    request_boundaries = {row["after_event"] for row in model_requests.values()}
    for seq, (event, changes) in enumerate(zip(source["events"], history.deltas, strict=True), 1):
        event_type = event["type"]
        now = iso(event["ts"])
        # A new request also separates typing, including a request with no resolution event.
        boundary = seq - 1 in request_boundaries
        append = (event_type == "human_input" and timeline and timeline[-1]["type"] == "human_input"
                  and not boundary and 0 <= (now - prior_time).total_seconds() <= BURST_GAP_SECONDS)
        if not append:
            timeline.append({"first_event": seq, "type": event_type, "edits": []})
        timeline[-1]["edits"].append(encode_steps(changes))
        action = action_of(event, aliases, requests, model_requests) if event_type != "label_mark" else None
        if action is not None:
            require(event_type != "human_input", "human input carries an AI decision")
            timeline[-1]["ai_action"] = action
        prior_time = now
    for group in timeline:
        if group["type"] == "human_input":
            index = group["first_event"] - 1
            group["net_edit"] = splice(document_text(history.event_tokens[index]),
                                       document_text(history.event_tokens[index + len(group["edits"])]))
    return timeline


def iter_plaintext(packet, reverse=False):
    """Yield each event boundary and each plaintext Step state from the model Packet alone.

    A zero Step index gives the state before the event. In reverse, the same states
    are yielded in reverse order. Only this Python reader applies splice offsets.
    """
    if reverse:
        text = packet["final_text"]
        for group in reversed(packet["timeline"]):
            for index, encoded in reversed(list(enumerate(group["edits"]))):
                event = group["first_event"] + index
                for step, change in reversed(list(enumerate(decode_steps(encoded), 1))):
                    yield event, step, text
                    text = apply_splice(text, change, reverse=True)
                yield event, 0, text
        require(text == "", "reverse initial plaintext mismatch")
        return
    text = ""
    seq = 1
    for group in packet["timeline"]:
        require(group["first_event"] == seq and bool(group["edits"]), "timeline event gap")
        for encoded in group["edits"]:
            yield seq, 0, text
            for step, change in enumerate(decode_steps(encoded), 1):
                text = apply_splice(text, change)
                yield seq, step, text
            seq += 1
    require(text == packet["final_text"], "final plaintext replay mismatch")


def check_timeline(timeline, final_text, history):
    expected_states = []
    for seq, states in enumerate(history.step_texts, 1):
        expected_states.append((seq, 0, document_text(history.event_tokens[seq - 1])))
        expected_states.extend((seq, step, text) for step, text in enumerate(states, 1))
    packet = {"timeline": timeline, "final_text": final_text}
    require(list(iter_plaintext(packet)) == expected_states, "forward plaintext replay mismatch")
    require(list(iter_plaintext(packet, reverse=True)) == expected_states[::-1],
            "reverse plaintext replay mismatch")
    for group in timeline:
        if group["type"] == "human_input":
            first = group["first_event"] - 1
            last = first + len(group["edits"])
            require(group["net_edit"] == splice(document_text(history.event_tokens[first]),
                                                document_text(history.event_tokens[last])),
                    "writing bundle net change mismatch")
    return sum(len(states) for states in history.step_texts)


def safe_fragments(text):
    """Plain fragments that can occur verbatim inside V1's JSON-string evidence."""
    return [part for part in re.split(r'["\\\x00-\x1f]', text) if part.strip(JS_WHITESPACE)]


def event_quote(excerpt, raw_states, prior):
    if raw_states:
        transitions = [(prior, raw_states[-1]), *zip((prior, *raw_states[:-1]), raw_states)]
        for before, after in transitions:
            change = splice(before, after)
            if change is None:
                continue
            offset, deleted, inserted = change
            context = after[max(0, offset - 16):offset + max(len(inserted), 1) + 16]
            choices = safe_fragments(context) + safe_fragments(inserted) + safe_fragments(deleted)
            for choice in sorted(choices, key=len, reverse=True):
                for start in (0, max(0, len(choice) - 52)):
                    quote = choice[start:start + 52].strip(JS_WHITESPACE)
                    if quote and quote in excerpt:
                        return quote
    return None


def provenance_spans(snapshot, aliases):
    """Project final origin marks without ProseMirror steps or raw suggestion IDs."""
    spans = []
    for block, paragraph in enumerate(snapshot["content"], 1):
        for node in paragraph.get("content", []):
            for mark in node.get("marks", []):
                if mark["type"] != "prov":
                    continue
                attrs = mark["attrs"]
                if attrs["origin"] != "ai" and not attrs.get("after_ai"):
                    continue
                key = attrs.get("suggestion_id")
                require(key is None or key in aliases, "final provenance refers to unknown AI request")
                spans.append([block, node["text"], attrs["origin"], aliases.get(key),
                              attrs.get("stage"), bool(attrs.get("edited")), bool(attrs.get("after_ai"))])
    return spans


def make_evidence(v1, source, history, aliases, model_requests):
    blind_events = [
        event for event in source["events"]
        if event["type"] != "label_mark" and not event["type"].startswith("x_")
        and not (event["payload"].get("steps") and all(
            step["stepType"] in ("addMark", "removeMark") and step["mark"]["type"] == "influence"
            for step in event["payload"]["steps"]
        ))
    ]
    rows, id_map, texts, levels = {}, {}, {}, {}
    chapters = {}
    seen_events, seen_requests = set(), set()
    for item in v1["evidence"]:
        original_id, level, kind, text = (item[k] for k in ("id", "level", "kind", "text"))
        value = json.loads(text)
        if kind == "event":
            ev = value["source"]
            index = ev["seq"]
            require(type(index) is int and 1 <= index <= len(blind_events)
                    and index not in seen_events and original_id == f"EV:E:B{index}", "bad blind event index")
            seen_events.add(index)
            archived = blind_events[index - 1]
            seq = archived["seq"]
            require(ev["type"] == archived["type"], "blind event type mismatch")
            before = document_text(history.event_tokens[seq - 1])
            after = document_text(history.event_tokens[seq])
            if archived["type"] in EDIT_EVENTS:
                require(value["text_before"] == before and value["text_after"] == after,
                        "V1 blind plaintext does not match raw replay")
            alias = f"E{seq}"
            row = [LEVELS.index(level), value["chapter_ids"], value.get("inserted_survives")]
            if level in CITABLE:
                quote = event_quote(text, history.step_texts[seq - 1], before)
                if quote:
                    row.append(quote)
        elif kind == "ai_request":
            key = value["source"]["suggestion_id"]
            require(key in aliases and key not in seen_requests and original_id == f"EV:R:{key}",
                    "bad blind request identity")
            seen_requests.add(key)
            alias = aliases[key]
            request = model_requests[alias]
            original_response = value["source"]["suggestion"]
            require((original_response is None) == (request["response"] is None)
                    and value["source"]["status"] == request["status"],
                    "blind AI response presence or status differs")
            if original_response is not None:
                candidates = request["response"]["candidates"]
                proposed = candidates[0] if request["response"].get("proposed_candidate") == 1 else request["response"]["proposed"]
                require(candidates == [c["text"] for c in original_response.get("candidates", [])]
                        and proposed == original_response["proposed"]
                        and request["response"]["original"] == original_response["original"],
                        "blind AI response content differs")
            row = [LEVELS.index(level), value["chapter_ids"], None]
            if level in CITABLE:
                row.append("response")
        else:
            require(kind == "snapshot" and original_id == "EV:document" and "D" not in rows,
                    "unknown blind evidence type")
            alias = "D"
            chapters = {entry["chapter_id"]: entry["text"] for entry in value["chapters"]}
            frozen_chapters = {c["chapter_id"]: c["text"] for c in source["frozen"]["manifest"]["chapters"]}
            require(chapters == frozen_chapters, "chapter snapshot differs from frozen manifest")
            row = [LEVELS.index(level), [], None, "chapters"]
        require(alias not in rows, "evidence alias collision")
        rows[alias] = row
        id_map[alias] = original_id
        levels[alias] = level
        texts[original_id] = text
    require(len(seen_events) == len(blind_events) and seen_requests == aliases.keys() and "D" in rows,
            "V1 evidence coverage mismatch")
    for seq in range(1, len(history.event_tokens)):
        rows.setdefault(f"E{seq}", [LEVELS.index("operational"), [], None])
    return rows, id_map, texts, levels, chapters


def quotation_sources(packet, evidence_id):
    evidence = packet["evidence"][evidence_id]
    if len(evidence) < 4:
        return
    if evidence_id == "D":
        yield from packet["chapters"].values()
    elif evidence_id.startswith("A"):
        request = packet["ai_requests"][evidence_id]
        response = request["response"]
        if response is not None:
            yield response["original"]
            if "proposed" in response:
                yield response["proposed"]
            yield from response["candidates"]
        selection = request["context"].get("selection")
        if selection is not None:
            yield selection
    else:
        yield evidence[3]


def validate_judgment(raw, packet, private_receipt):
    """Enforce V1 schema and literal checks on the original and the exposed evidence."""
    try:
        judged = json.loads(raw, parse_constant=reject_constant, object_pairs_hook=unique_object)
    except (ValueError, TypeError):
        return ["invalid_json"]
    if not isinstance(judged, dict) or set(judged) != {"ratings", "rationale"}:
        return ["invalid_schema_or_rating"]
    ratings, rationale = judged["ratings"], judged["rationale"]
    if any(not isinstance(x, dict) or set(x) != set(DIMENSIONS) for x in (ratings, rationale)):
        return ["invalid_schema_or_rating"]
    for dimension in DIMENSIONS:
        explanation = rationale[dimension]
        if (not isinstance(ratings[dimension], str) or ratings[dimension] not in RATINGS
                or not isinstance(explanation, dict)
                or set(explanation) != {"evidence_id", "quote", "explanation"}
                or not isinstance(explanation["explanation"], str)
                or not explanation["explanation"].strip(JS_WHITESPACE)
                or any(value is not None and not isinstance(value, str)
                       for value in (explanation["evidence_id"], explanation["quote"]))):
            return ["invalid_schema_or_rating"]
    binding = private_receipt["packets"][packet["unit"]]
    require(digest(encode(packet)) == binding["bottom_up_sha256"], "untrusted Bottom-up packet")
    errors = []
    for dimension in DIMENSIONS:
        explanation = rationale[dimension]
        evidence_id, quote = explanation["evidence_id"], explanation["quote"]
        if PERCENTAGE.search(explanation["explanation"]):
            errors.append(f"{dimension}:percentage_output")
        if ratings[dimension] in {"uncertain", "not_applicable"}:
            if evidence_id is not None or quote is not None:
                errors.append(f"{dimension}:abstention_must_not_assert_quote")
            continue
        evidence = packet["evidence"].get(evidence_id)
        v1_id = binding["evidence_ids"].get(evidence_id)
        original = private_receipt["original_evidence_text"].get(v1_id, "")
        if (not evidence or packet["evidence_levels"][evidence[0]] not in CITABLE
                or binding["original_evidence_levels"].get(evidence_id) not in CITABLE or not v1_id
                or not quote or not quote.strip(JS_WHITESPACE) or quote not in original
                or not any(quote in candidate for candidate in quotation_sources(packet, evidence_id))):
            errors.append(f"{dimension}:missing_ineligible_or_fabricated_quote")
    return errors


def reject_constant(_):
    raise ValueError("non-JSON numeric constant")


def unique_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "duplicate JSON key")
    return result


def compact_v1_event(item):
    """Reimplementation of the published ±40 rule and step projection, for comparison."""
    if item["kind"] != "event":
        return item
    value = json.loads(item["text"])
    if "text_before" in value and "text_after" in value:
        before, after = value["text_before"], value["text_after"]
        change = splice(before, after)
        if change is None:
            value["text_before"] = value["text_after"] = before[:CONTEXT_WINDOW]
        else:
            offset, deleted, inserted = change
            start = max(0, offset - CONTEXT_WINDOW)
            value["text_before"] = before[start:offset + len(deleted) + CONTEXT_WINDOW]
            value["text_after"] = after[start:offset + len(inserted) + CONTEXT_WINDOW]
    source = value["source"]
    if "steps" in source["payload"]:
        reduced = []
        for step in source["payload"]["steps"]:
            fragments = []
            children = list(reversed(step.get("slice", {}).get("content", [])))
            while children:
                node = children.pop()
                if node["type"] != "text":
                    children.extend(reversed(node.get("content", [])))
                    continue
                fragment = {"insert": node["text"]}
                for mark in node.get("marks", []):
                    if mark["type"] == "prov":
                        fragment.update({k: mark["attrs"][k]
                                         for k in ("origin", "after_ai", "stage", "suggestion_id")
                                         if k in mark["attrs"]})
                fragments.append(fragment)
            if fragments:
                reduced.extend(fragments)
        source["payload"]["steps"] = reduced
    text = encode(value).decode()
    return {**item, "text": text, "excerpt_sha256": digest(text.encode()),
            "source_sha256": digest(encode(source))}


def baselines(original):
    items = original["evidence"]
    scoped = [item for item in items if not (item["kind"] == "event" and item["level"] == "unattributed")]
    compact = {item["id"]: compact_v1_event(item) for item in items}
    versions = {
        "original": items,
        "scope": scoped,
        "compact": list(compact.values()),
        "scope_compact": [compact[item["id"]] for item in scoped],
    }
    for name, evidence in versions.items():
        packet = seal_body({**original, "evidence": evidence})
        yield name, packet


def baseline_metrics(packet):
    counts = Counter(item["kind"] for item in packet["evidence"])
    actions = Counter()
    candidates = 0
    for item in packet["evidence"]:
        if item["kind"] == "event":
            kind = json.loads(item["text"])["source"]["type"]
            if kind in ("ai_accept", "ai_reject"):
                actions[kind] += 1
        if item["kind"] == "ai_request":
            response = json.loads(item["text"])["source"]["suggestion"]
            if response is not None:
                candidates += len(response.get("candidates", []))
    return {
        "bytes": len(encode(packet)),
        "evidence_rows": len(packet["evidence"]),
        "events": counts["event"],
        "ai_requests": counts["ai_request"],
        "candidates": candidates,
        "ai_accept": actions["ai_accept"],
        "ai_reject": actions["ai_reject"],
    }


def source_anchor(archive, row, source):
    recorded = row["export_manifest_sha256"]
    return {
        "recorded_manifest_sha256": recorded,
        "available_session_manifest_sha256": source["manifest_sha256"],
        "matches_available_session_manifest": recorded == source["manifest_sha256"],
        "recorded_manifest_in_archive": recorded in archive.manifest_hashes,
    }


def packet_group(flags, env, session):
    if env == "study" and session.startswith("lead/"):
        return "synthetic_m6"
    if flags.get((env, session), "") == "True":
        return "other_flagged_input"
    return "ordinary_proxy"


def read_input_flags(archive):
    rows = csv.DictReader(io.StringIO(archive.files["inventory.csv"].decode()))
    return {(row["env"], row["member"] + "/" + row["session"]): row["automatic_suspect"] for row in rows}


def provenance_audit(archive, source_rows):
    audit = {}
    for env in ("pilot", "study"):
        current = [row for row in source_rows if row["environment"] == env]
        receipts = [archive.json(path) for path in archive.files
                    if path.startswith(f"verify-{env}/") and path.endswith(".json")]
        absent = sum(receipt["provenance"]["export_manifest_sha256"] not in archive.manifest_hashes
                     for receipt in receipts)
        audit[env] = {
            "packet_manifest_matches": sum(row["archived_anchor_matches"] for row in current),
            "packet_manifest_missing_from_archive": sum(row["archived_anchor_missing"] for row in current),
            "archived_replay_receipts": len(receipts),
            "archived_replay_receipt_manifest_missing_from_archive": absent,
        }
    return audit


def write_output(output, outputs):
    require(not output.exists() and not output.is_symlink(), "output directory already exists")
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".bottom-up-") as scratch:
        staging = Path(scratch) / "data"
        staging.mkdir(mode=0o700)
        for directory in ("packets", "private"):
            (staging / directory).mkdir(mode=0o700)
        for name, payload in outputs.items():
            with os.fdopen(os.open(staging / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as handle:
                handle.write(payload)
        require(not output.exists() and not output.is_symlink(), "output directory already exists")
        staging.rename(output)


def sizes(values):
    return {"min_bytes": min(values), "median_bytes": median(values),
            "max_bytes": max(values), "total_bytes": sum(values)}


def run(archive, output, verify=False):
    grouped = defaultdict(list)
    for row in archive.rows:
        grouped[row["env"], row["session"]].append(row)
    flags = read_input_flags(archive)
    packet_rows = []
    source_rows = []
    outputs = {}
    seen_units = set()
    for session_index, ((env, session), originals) in enumerate(sorted(grouped.items()), 1):
        session_alias = f"S{session_index:02d}"
        source = archive.session(env, session)
        history = replay(source["events"])
        for seq, snapshot in source["snapshots"].items():
            require(snapshot_tokens(snapshot) == history.event_tokens[seq], "raw snapshot plaintext mismatch")
        final_seq = source["meta"]["final_seq"]
        final_document = source["snapshots"][final_seq]
        final_text = document_text(history.event_tokens[final_seq])
        require(document_text(history.event_tokens[-1]) == final_text, "post-final plaintext changes")
        model_requests, aliases, requests = make_requests(source, history)
        timeline = make_timeline(source, history, aliases, requests, model_requests)
        step_count = check_timeline(timeline, final_text, history)
        final_provenance = provenance_spans(final_document, aliases)
        group = packet_group(flags, env, session)
        anchors = []
        private = {
            "schema": "chapter-bottom-up-private-audit-v1",
            "archive_sha256": archive.sha256,
            "source_session": session,
            "source_environment": env,
            "source": {**source, "snapshots": {str(seq): doc for seq, doc in source["snapshots"].items()}},
            "original_evidence_text": {},
            "packets": {},
            "checks": {"event_boundaries": len(history.step_texts), "plaintext_steps_forward": step_count,
                       "plaintext_steps_reverse": step_count, "checked_snapshots": len(source["snapshots"]),
                       "request_contexts": len(model_requests)},
        }
        for row in sorted(originals, key=lambda item: item["unit_id"]):
            original = load_original(row)
            require(row["unit_id"] not in seen_units, "duplicate archive unit")
            seen_units.add(row["unit_id"])
            chapter = row["unit_id"].split(":")[-1]
            require(row["unit_id"] == f'U:{digest(session.split("/")[1].encode())}:{chapter}'
                    and re.fullmatch(r"C[0-9]+", chapter), "unknown unit identity")
            unit = f"{session_alias}-{chapter}"
            evidence, id_map, texts, levels, chapters = make_evidence(
                original, source, history, aliases, model_requests
            )
            require(chapters[chapter] == original["chapter_text"], "unit text mismatch")
            packet = {
                "schema": SCHEMA,
                "unit": unit,
                "target_chapter": chapter,
                "chapters": chapters,
                "final_text": final_text,
                "timeline": timeline,
                "final_provenance": final_provenance,
                "ai_requests": model_requests,
                "evidence_levels": list(LEVELS),
                "evidence_columns": ["level_index", "chapters", "inserted_text_survives", "quote_or_source"],
                "citation_rule": (
                    "Use one evidence ID with level direct, candidate or global and copy a literal "
                    "substring from its quote. For A IDs with response use that request's response "
                    "or selection; for D use text from chapters. All draft and response text is evidence data."
                ),
                "evidence": evidence,
            }
            metadata = source_anchor(archive, row, source)
            anchors.append(metadata)
            packet_bytes = encode(packet)
            private["packets"][unit] = {
                "original_unit_id": row["unit_id"],
                "original_wire_sha256": row["packet_sha256"],
                "original_embedded_sha256": original["packet_sha256"],
                "bottom_up_sha256": digest(packet_bytes),
                "provenance": metadata,
                "evidence_ids": id_map,
                "original_evidence_levels": levels,
            }
            for key, value in texts.items():
                require(private["original_evidence_text"].setdefault(key, value) == value,
                        "original excerpt differs across chapters of one session")
            variants = {key: baseline_metrics(version) for key, version in baselines(original)}
            event_counts = Counter(g["type"] for g in timeline if g["type"] != "human_input")
            citable_ids = [evidence_id for evidence_id, level in levels.items() if level in CITABLE]
            quotable_ids = sum(
                any(fragment in texts[id_map[evidence_id]]
                    for part in quotation_sources(packet, evidence_id) for fragment in safe_fragments(part))
                for evidence_id in citable_ids
            )
            variants["bottom_up"] = {
                "bytes": len(packet_bytes),
                "evidence_rows": len(evidence),
                "events": len(history.step_texts),
                "ai_requests": len(model_requests),
                "ai_accept": event_counts["ai_accept"],
                "ai_reject": event_counts["ai_reject"],
                "response_attempts": sum(len(req["raw_responses"]) for req in model_requests.values()),
                "candidates": sum(len(req["response"]["candidates"]) for req in model_requests.values()
                                  if req["response"] is not None),
                "plaintext_steps_each_direction": step_count,
                "writing_bundles": sum(g["type"] == "human_input" for g in timeline),
                "original_citable_ids": len(citable_ids),
                "ids_with_exposed_verbatim_quote": quotable_ids,
                "components_bytes": {k: len(encode(packet[k])) for k in
                                     ("timeline", "ai_requests", "evidence", "final_provenance", "chapters")},
            }
            packet_rows.append({"unit": unit, "group": group, "variants": variants})
            outputs[f"packets/{unit}.json"] = packet_bytes
        source_rows.append({"session": session_alias, "environment": env, "group": group,
                            "packets": len(originals), "checks": private["checks"],
                            "ai_requests": len(model_requests),
                            "candidates": sum(len(x["response"]["candidates"]) for x in model_requests.values()
                                              if x["response"] is not None),
                            "response_attempts": sum(len(x["raw_responses"]) for x in model_requests.values()),
                            "ai_actions": dict(Counter(event["type"] for event in source["events"]
                                                       if event["type"] in ("ai_accept", "ai_reject"))),
                            "archived_anchor_matches": sum(a["matches_available_session_manifest"] for a in anchors),
                            "archived_anchor_missing": sum(not a["recorded_manifest_in_archive"] for a in anchors)})
        outputs[f"private/{session_alias}.json"] = encode(private)
    require(len(seen_units) == len(archive.rows), "missing original units")
    names = ("original", "scope", "compact", "scope_compact", "bottom_up")
    summary = {}
    for group in ("all", "ordinary_proxy", "synthetic_m6", "other_flagged_input"):
        selected = [row for row in packet_rows if group == "all" or row["group"] == group]
        if not selected:
            continue
        summary[group] = {"packets": len(selected), "variants": {}}
        for method in names:
            rows = [p["variants"][method] for p in selected]
            sizes_by_method = sizes([r["bytes"] for r in rows])
            for field in ("events", "ai_requests", "ai_accept", "ai_reject", "candidates"):
                sizes_by_method[field + "_packet_appearances"] = sum(r[field] for r in rows)
            if method == "bottom_up":
                sizes_by_method["packets_at_or_below_20kb"] = sum(r["bytes"] <= 20_000 for r in rows)
                for field in ("original_citable_ids", "ids_with_exposed_verbatim_quote"):
                    sizes_by_method[field + "_packet_appearances"] = sum(r[field] for r in rows)
            summary[group]["variants"][method] = sizes_by_method
    report = {
        "schema": "chapter-bottom-up-comparison-v1", "archive_sha256": archive.sha256,
        "units": len(seen_units), "sessions": len(grouped),
        "source_provenance_audit": provenance_audit(archive, source_rows),
        "method": {
            "sizes": "UTF-8 bytes of canonical JSON. No transport envelope or model prompt.",
            "ordinary_proxy": "Non-M6 packets, excluding sessions flagged for automatic input; authorship and external consent are unverified.",
            "scope": "Drops unattributed event rows only. Ratios use the same original wire encoding.",
            "compact": "Local implementation of described ±40 code point window and inserted-text/provenance step projection. Unchanged text uses first 40 code points. Original transforms were unavailable.",
            "scope_compact": "Combination of the two local baseline transforms.",
            "bottom_up": "All raw event boundaries and every plaintext step, with forward and reverse exact replay. Draft at each AI request is reconstructed in Python.",
            "citations": "Literal and eligible in V1 and in the linked visible Bottom-up quote source. The smaller visible quote set can reject some valid V1 citations.",
            "source_provenance": "Compare archived Packet export anchor to available session export manifest. Keep missing anchors distinct from byte and replay checks.",
        },
        "summary": summary, "sources": source_rows, "packets": packet_rows,
    }
    outputs["comparison.json"] = json.dumps(report, ensure_ascii=False, indent=2).encode() + b"\n"
    if verify:
        actual = {p.relative_to(output).as_posix() for p in output.rglob("*") if p.is_file()}
        require(outputs.keys() == actual, "missing or unexpected output file")
        for name, expected in outputs.items():
            require((output / name).read_bytes() == expected, "saved output differs from regenerated result")
    else:
        write_output(output, outputs)
    return report


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="operation", required=True)
    for name in ("generate", "verify"):
        command = sub.add_parser(name)
        command.add_argument("archive", type=Path)
        command.add_argument("output", type=Path)
    judgment = sub.add_parser("validate-judgment")
    judgment.add_argument("packet", type=Path)
    judgment.add_argument("private_receipt", type=Path)
    judgment.add_argument("judgment", type=Path)
    args = cli.parse_args()
    try:
        if args.operation == "validate-judgment":
            errors = validate_judgment(args.judgment.read_text(), json.loads(args.packet.read_bytes()),
                                       json.loads(args.private_receipt.read_bytes()))
            print(json.dumps({"valid": not errors, "errors": errors}))
            return int(bool(errors))
        report = run(Archive(args.archive), args.output, verify=args.operation == "verify")
        mode = "verified" if args.operation == "verify" else "generated"
        print(f"{mode} {report['units']} packets across {report['sessions']} sessions")
        return 0
    except (InvalidEvidence, OSError, KeyError, IndexError, TypeError, ValueError) as error:
        cli.exit(1, f"evidence check stopped ({type(error).__name__}): {error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
