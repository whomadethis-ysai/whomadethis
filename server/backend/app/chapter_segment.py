"""Server port of the SDK's chapterManifest (segmentation policy document-grounded-v1).

It must give the same manifest as editor/packages/editor-sdk/src/chapter-analysis.ts for every
document. tests/fixtures/chapter-segmentation-cases.json is generated from the TS code and both
test suites check it. Traps kept on purpose, so a "simpler" Python form would drift from JS:

- JS Math.round is half up; Python round() is half to even (585 cp: JS 5 Chapters, round() 4).
  The target count uses integer arithmetic for half-up rounding.
- JS \\s (u flag) and Python \\s differ (Python also matches \\x1c-\\x1f and \\x85; JS also matches
  U+FEFF), so the whitespace class is spelled out. JS $ without m is \\Z here (Python's $ also
  matches before a final newline).
- Offsets: Python str indexes are code points (like Array.from in the TS code); ProseMirror
  positions count UTF-16 units.
- The balancing DP keeps the same loop order, strict < tie-break and float operation order.

Only the segmentation is ported. Event replay and evidence linking stay in the SDK.
"""

import math
import re

from app.hashing import json_sha256, str_sha256

POLICY = "document-grounded-v1"
SCHEMA = "chapter-manifest-v1"

# JS \s: [\t\n\v\f\r    -     　﻿]
_WS = "\t\n\x0b\x0c\r    -     　﻿"
_SENTENCE_END = re.compile("[.!?。！？]+[”’\"')\\]]*(?:[" + _WS + "]+|\\Z)")


class SegmentationError(ValueError):
    """The document cannot be segmented (the TS code throws for the same input)."""


def _utf16(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _paragraphs(doc: dict) -> list[tuple[int, str, int]]:
    """(index, text, pm_start) per top-level paragraph, like the TS paragraphs()."""
    result = []
    offset = 0
    for index, node in enumerate(doc.get("content") or []):
        if node.get("type") != "paragraph":
            raise SegmentationError("chapter-v1 supports paragraph nodes only")
        pieces = node.get("content") or []
        if any(piece.get("type") != "text" for piece in pieces):
            raise SegmentationError("chapter-v1 does not yet support hardBreak/inline atoms")
        text = "".join(piece.get("text", "") for piece in pieces)
        result.append((index, text, offset + 1))
        offset += _utf16(text) + 2
    return result


def _atom(index: int, start: int, end: int, text: str, pm_start: int) -> dict:
    return {
        "paragraph_index": index,
        "start": start,
        "end": end,
        "text": text[start:end],
        "length": end - start,
        "pm_start": pm_start,
    }


def _sentence_atoms(index: int, text: str, pm_start: int) -> list[dict]:
    """Split only at explicit sentence punctuation followed by whitespace or the end."""
    ends = {m.end() for m in _SENTENCE_END.finditer(text)}
    ends.add(len(text))
    result = []
    start = 0
    for end in sorted(ends):
        if end <= start:
            continue
        result.append(_atom(index, start, end, text, pm_start))
        start = end
    return result


def _group_atoms(atoms: list[dict], count: int) -> list[list[dict]]:
    """Adjacent groups with balanced code-point length (same DP as the TS groupAtoms)."""
    if count >= len(atoms):
        return [[a] for a in atoms]
    pref = [0]
    for a in atoms:
        pref.append(pref[-1] + a["length"])
    ideal = pref[-1] / count
    n = len(atoms)
    dp = [[math.inf] * (n + 1) for _ in range(count + 1)]
    prev = [[-1] * (n + 1) for _ in range(count + 1)]
    dp[0][0] = 0
    for k in range(1, count + 1):
        for i in range(k, n + 1):
            for j in range(k - 1, i):
                if not math.isfinite(dp[k - 1][j]):
                    continue
                length = pref[i] - pref[j]
                penalty = (length - ideal) ** 2 + (2000 if length < 30 else 0)
                cost = dp[k - 1][j] + penalty
                if cost < dp[k][i]:
                    dp[k][i] = cost
                    prev[k][i] = j
    groups = []
    i = n
    for k in range(count, 0, -1):
        j = prev[k][i]
        if j < 0:
            raise SegmentationError("chapter segmentation failed")
        groups.append(atoms[j:i])
        i = j
    groups.reverse()
    return groups


def chapter_manifest(doc: dict, final_seq: int) -> dict:
    """The document-grounded-v1 manifest of a final document, as the SDK computes it."""
    if not isinstance(final_seq, int) or isinstance(final_seq, bool) or final_seq < 0:
        raise SegmentationError("invalid final_seq")
    ps = _paragraphs(doc)
    total = sum(len(text) for _, text, _ in ps)
    if not total:
        raise SegmentationError("cannot review an empty document")
    # Math.round(total / 130), half up, exactly: floor((2 * total + 130) / 260).
    target = min(5, max(1, (2 * total + 130) // 260))
    nonempty = [p for p in ps if p[1]]
    # Keep paragraphs intact whenever they already provide enough distinct units.
    if len(nonempty) >= target:
        atoms = [_atom(i, 0, len(t), t, pm) for i, t, pm in nonempty]
    else:
        atoms = [a for i, t, pm in nonempty for a in _sentence_atoms(i, t, pm)]
    groups = _group_atoms(atoms, min(target, len(atoms)))
    texts = {i: t for i, t, _ in ps}
    chapters = []
    for idx, group in enumerate(groups, 1):
        spans: list[dict] = []
        for a in group:
            t = texts[a["paragraph_index"]]
            last = spans[-1] if spans else None
            if (
                last
                and last["paragraph_index"] == a["paragraph_index"]
                and last["end_cp"] == a["start"]
            ):
                last["end_cp"] = a["end"]
                last["to_pm"] = a["pm_start"] + _utf16(t[: a["end"]])
            else:
                spans.append(
                    {
                        "paragraph_index": a["paragraph_index"],
                        "start_cp": a["start"],
                        "end_cp": a["end"],
                        "from_pm": a["pm_start"] + _utf16(t[: a["start"]]),
                        "to_pm": a["pm_start"] + _utf16(t[: a["end"]]),
                    }
                )
        text = "\n".join(texts[s["paragraph_index"]][s["start_cp"] : s["end_cp"]] for s in spans)
        chapters.append(
            {
                "chapter_id": f"C{idx:02d}",
                "spans": spans,
                "text": text,
                "text_sha256": str_sha256(text),
                "length_cp": sum(a["length"] for a in group),
            }
        )
    # Every text code point must belong to exactly one Chapter. Empty paragraphs are allowed.
    for index, text, _ in ps:
        covered = 0
        entries = sorted(
            (s for ch in chapters for s in ch["spans"] if s["paragraph_index"] == index),
            key=lambda s: s["start_cp"],
        )
        for span in entries:
            if span["start_cp"] != covered or span["end_cp"] < span["start_cp"]:
                raise SegmentationError("chapter overlap or gap")
            covered = span["end_cp"]
        if covered != len(text):
            raise SegmentationError("chapter does not cover final document")
    return {
        "schema": SCHEMA,
        "segmentation_policy": POLICY,
        "final_seq": final_seq,
        "final_doc_sha256": json_sha256(doc),
        "chapters": chapters,
        "covered_cp": total,
    }
