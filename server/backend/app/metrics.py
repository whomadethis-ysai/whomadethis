"""Text-source metrics, formula temp-2 (SPEC 7.6). Pure function, no I/O."""

from collections import Counter
from typing import Any

FORMULA_VERSION = "temp-2"
LABEL = "텍스트 출처 비율(임시 지표)"
STAGES = ("idea", "structure", "sentence", "revision")
ABANDONED_LIKE = {"abandoned", "processing", "pending"}


def _prov(marks: list[dict] | None) -> dict:
    attrs: dict = {}
    for m in marks or []:
        if m.get("type") == "prov":
            attrs = {**(m.get("attrs") or {}), **attrs}
        elif m.get("type") == "influence":
            # The writer's own "AI-influenced" label; kept apart from the recorded origin.
            attrs = {**attrs, "influenced": True}
    return attrs


def doc_chars(doc: dict) -> list[tuple[str, dict]]:
    """(char, prov attrs) in document order. Block boundaries and hardBreak become ' '."""
    out: list[tuple[str, dict]] = []

    def walk(node: dict) -> None:
        kind = node.get("type")
        if kind == "text":
            attrs = _prov(node.get("marks"))
            out.extend((ch, attrs) for ch in node.get("text", ""))
            return
        if kind == "hardBreak":
            out.append((" ", {}))
            return
        for child in node.get("content") or []:
            walk(child)
        if kind != "doc":
            out.append((" ", {}))  # block boundary

    walk(doc)
    return out


def _sum_chars(events: list[dict], types: set[str], fields: tuple[str, ...]) -> int:
    total = 0
    for ev in events:
        if ev.get("type") in types:
            chars = (ev.get("payload") or {}).get("chars") or {}
            total += sum(int(chars.get(f, 0) or 0) for f in fields)
    return total


def compute_metrics(
    doc: dict, events: list[dict], req_statuses: list[str], verification: str = "unverified"
) -> dict[str, Any]:
    chars = doc_chars(doc)

    residual_human = residual_ai = ai_edited = human_after_ai = influenced = 0
    ai_by_stage = dict.fromkeys(STAGES, 0)
    for ch, a in chars:
        if ch.isspace():
            continue
        if a.get("origin") == "ai":
            residual_ai += 1
            if a.get("edited"):
                ai_edited += 1
            if a.get("stage") in ai_by_stage:
                ai_by_stage[a["stage"]] += 1
        else:
            residual_human += 1
            if a.get("after_ai"):
                human_after_ai += 1
            if a.get("influenced"):
                influenced += 1

    # Words: whitespace-separated runs over the whole document.
    words: list[dict] = []
    current: list[tuple[str, dict]] = []
    for ch, a in [*chars, (" ", {})]:
        if not ch.isspace():
            current.append((ch, a))
            continue
        if current:
            words.append(_word(current))
            current = []
    weight = {"human": 1.0, "ai_edited": 0.5, "ai": 0.0}
    score = sum(weight[w["origin"]] for w in words)
    human_pct = round(score / len(words) * 100, 1) if words else None

    counts = Counter(req_statuses)
    accepted, rejected = counts["accepted"], counts["rejected"]
    # "dismissed": a continue (CoAuthor) set closed without choosing; counts as not accepted.
    dismissed = counts["dismissed"]
    return {
        "formula_version": FORMULA_VERSION,
        "label": LABEL,
        "verification": verification,
        "text_source": {"human_pct": human_pct, "words_total": len(words), "words": words},
        "residual": {"human_chars": residual_human, "ai_chars": residual_ai},
        "direct_edit": {
            "inserted_chars": _sum_chars(events, {"human_input"}, ("inserted",)),
            "deleted_chars": _sum_chars(events, {"human_input"}, ("deleted",)),
        },
        "history": {
            "undo_chars": _sum_chars(events, {"undo"}, ("inserted", "deleted")),
            "redo_chars": _sum_chars(events, {"redo"}, ("inserted", "deleted")),
        },
        "paste": {"internal_chars": _sum_chars(events, {"paste_internal"}, ("inserted",))},
        "post_ai_edit": {"ai_chars_edited": ai_edited, "human_chars_after_ai": human_after_ai},
        # Writer's own labels: human-written characters marked "AI-influenced" (HaLLMark).
        "self_label": {"ai_influenced_chars": influenced},
        "ai_suggestions": {
            "requested": len(req_statuses),
            "accepted": accepted,
            "rejected": rejected,
            "dismissed": dismissed,
            "empty": counts["empty"],
            "stale": counts["stale"],
            "failed": counts["failed"] + counts["client_error"],
            "abandoned": sum(counts[k] for k in ABANDONED_LIKE),
            "panel": counts["panel"],
            "accept_rate": round(accepted / (accepted + rejected + dismissed), 3)
            if accepted + rejected + dismissed
            else None,
        },
        "by_stage": {
            "ai_chars": ai_by_stage,
            "panel_responses": counts["panel"],
            "outline_copies": sum(1 for ev in events if ev.get("type") == "outline_copy"),
        },
    }


def _word(chars: list[tuple[str, dict]]) -> dict:
    text = "".join(ch for ch, _ in chars)
    ai = [a for _, a in chars if a.get("origin") == "ai"]
    if len(ai) * 2 <= len(chars):  # tie -> human
        return {"text": text, "origin": "human"}
    stages = Counter(a.get("stage") for a in ai)
    stage = stages.most_common(1)[0][0]
    origin = "ai_edited" if any(a.get("edited") for a in ai) else "ai"
    return {"text": text, "origin": origin, "stage": stage}
