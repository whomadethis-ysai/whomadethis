"""Plain-text projection of the archived CoWrite paragraph/UTF-16 step grammar."""

from dataclasses import dataclass

OPEN, CLOSE = -1, -2
INITIAL = (OPEN, CLOSE)
EDIT_EVENTS = frozenset({
    "human_input", "undo", "redo", "paste_internal", "ai_accept",
    "outline_copy", "label_mark",
})


class InvalidEvidence(ValueError):
    """A source or packet violates its recorded contract."""


def require(condition, reason):
    if not condition:
        raise InvalidEvidence(reason)


def utf16(text):
    data = text.encode("utf-16-le", errors="surrogatepass")
    return tuple(lo | hi << 8 for lo, hi in zip(data[::2], data[1::2]))


def from_utf16(units):
    return b"".join(n.to_bytes(2, "little") for n in units).decode(
        "utf-16-le", errors="surrogatepass"
    )


def node_tokens(node):
    kind = node["type"]
    if kind == "text":
        require(isinstance(node["text"], str) and bool(node["text"]), "invalid text node")
        return utf16(node["text"])
    require(kind == "paragraph", "unsupported document node")
    content = node.get("content", [])
    require(all(child["type"] == "text" for child in content), "unsupported inline node")
    return (OPEN, *(token for child in content for token in node_tokens(child)), CLOSE)


def paragraphs(tokens):
    """Return half-open inline token ranges in a valid paragraph-only document."""
    start = None
    ranges = []
    for pos, token in enumerate(tokens):
        if token == OPEN:
            require(start is None, "nested paragraph")
            start = pos + 1
        elif token == CLOSE:
            require(start is not None, "unmatched paragraph close")
            ranges.append((start, pos))
            start = None
        else:
            require(start is not None and 0 <= token <= 0xFFFF, "text outside paragraph")
    require(start is None and bool(ranges), "unclosed or empty document")
    return ranges


def snapshot_tokens(doc):
    require(doc["type"] == "doc", "invalid snapshot root")
    tokens = tuple(token for node in doc["content"] for token in node_tokens(node))
    paragraphs(tokens)
    return tokens


def text_between(tokens, start=0, end=None):
    """Project PM textBetween with a newline block separator and no inline leaves."""
    end = len(tokens) if end is None else end
    require(0 <= start <= end <= len(tokens), "position outside document")
    return "\n".join(
        from_utf16(tokens[max(start, a):min(end, b)])
        for a, b in paragraphs(tokens)
        if a - 1 < end and b + 1 > start
    )


def document_text(tokens):
    return "\n".join(from_utf16(tokens[a:b]) for a, b in paragraphs(tokens))


def apply_step(tokens, step):
    kind = step["stepType"]
    start, end = step["from"], step["to"]
    require(type(start) is int and type(end) is int and 0 <= start <= end <= len(tokens),
            "invalid step positions")
    if kind in {"addMark", "removeMark"}:
        require(step["mark"]["type"] in {"prov", "influence"}, "unsupported mark")
        return tokens
    require(kind == "replace", "unsupported ProseMirror step")
    sliced = step.get("slice", {})
    nodes = sliced.get("content", [])
    left, right = sliced.get("openStart", 0), sliced.get("openEnd", 0)
    require(type(left) is int and type(right) is int and left in (0, 1) and right in (0, 1),
            "unsupported open slice depth")
    replacement = tuple(token for node in nodes for token in node_tokens(node))
    require(not left or replacement[:1] == (OPEN,), "open slice start is not a paragraph")
    require(not right or replacement[-1:] == (CLOSE,), "open slice end is not a paragraph")
    if step.get("structure"):
        wrapped = tokens[start:end]
        require(all(token in (OPEN, CLOSE) for token in wrapped)
                and wrapped == tuple(sorted(wrapped)), "structure step overwrites content")
    result = tokens[:start] + replacement[left:len(replacement) - right] + tokens[end:]
    paragraphs(result)
    return result


def splice(before, after):
    """Return [code point offset, deleted text, inserted text], or null for no change."""
    if before == after:
        return None
    limit = min(len(before), len(after))
    left = 0
    while left < limit and before[left] == after[left]:
        left += 1
    right = 0
    while right < limit - left and before[-1 - right] == after[-1 - right]:
        right += 1
    return [left, before[left:len(before) - right], after[left:len(after) - right]]


def apply_splice(text, change, reverse=False):
    if change is None:
        return text
    offset, deleted, inserted = change
    require(type(offset) is int and 0 <= offset <= len(text), "invalid splice offset")
    old, new = (inserted, deleted) if reverse else (deleted, inserted)
    require(isinstance(old, str) and isinstance(new, str) and (old != new),
            "invalid splice text")
    require(text[offset:offset + len(old)] == old, "splice does not match source text")
    return text[:offset] + new + text[offset + len(old):]


@dataclass(frozen=True)
class History:
    event_tokens: tuple
    step_texts: tuple
    deltas: tuple


def replay(events):
    """Retain all event boundaries and all intermediate plaintext step states."""
    tokens = INITIAL
    text = ""
    event_tokens = [tokens]
    step_texts, deltas = [], []
    for seq, event in enumerate(events, 1):
        require(event["seq"] == seq, "missing, duplicate or unsorted event sequence")
        states, operations = [], []
        payload = event["payload"]
        steps = payload.get("steps", [])
        require(isinstance(steps, list) and (not steps or event["type"] in EDIT_EVENTS),
                "unexpected document steps")
        for step in steps:
            tokens = apply_step(tokens, step)
            current = document_text(tokens)
            operations.append(splice(text, current))
            states.append(current)
            text = current
        event_tokens.append(tokens)
        step_texts.append(tuple(states))
        deltas.append(operations)
    return History(tuple(event_tokens), tuple(step_texts), tuple(deltas))
