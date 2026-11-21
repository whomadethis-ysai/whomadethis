"""Sentence parts of a panel answer: a line-by-line port of SDK `src/answer-parts.ts`
(`splitAnswerParts`, contract 2.15.0). The server uses it to check that an `outline_copy` of
one part carries exactly that part (`part_index`) of an answer of `part_count` parts.

Kept identical to JS on purpose: the regex is the same (Python str indexes code points, like
the JS /u flag), and trimming uses JS String.prototype.trim's characters (JS whitespace and
line terminators), not Python str.strip(), which also removes U+001C–U+001F and U+0085 but not
U+FEFF.
"""

from __future__ import annotations

import re

_PART_RE = re.compile(
    "[^.!?…。！？\n]+(?:[.!?…。！？]+[\"'”’)\\]」』]*)?|[.!?…。！？]+[\"'”’)\\]」』]*"
)
# JS trim(): WhiteSpace + LineTerminator.
_JS_TRIM = "\t\n\x0b\x0c\r \xa0 " + "".join(chr(c) for c in range(0x2000, 0x200B)) + "    　﻿"


def js_trim(text: str) -> str:
    """JS `String.prototype.trim()`: the SDK trims instructions this way before sending."""
    return text.strip(_JS_TRIM)


def split_answer_parts(text: str) -> list[str]:
    """Each part ends at a sentence terminator (kept, with closing quotes/brackets) or a line
    break; parts are trimmed and empty ones dropped."""
    parts: list[str] = []
    for line in text.split("\n"):
        for m in _PART_RE.finditer(line):
            kept = js_trim(m.group(0))
            if kept:
                parts.append(kept)
    return parts
