"""Candidates for output "continue" (CoAuthor, Lee et al. CHI 2022, appendix A.3).

From each raw model answer only the first sentence is kept (readability); empty and duplicate
suggestions are dropped. A leading space is added when the text before the cursor does not end
with whitespace, so the inserted text reads naturally. The text stored and hashed is exactly the
text the editor inserts.
"""

import re

from app.hashing import str_sha256

MAX_LEN = 200
_SENTENCE_END = re.compile(r"[.!?。…]+[\"\'”’)\]]*(?=\s|$)")


def first_sentence(text: str) -> str:
    text = " ".join(text.split())
    m = _SENTENCE_END.search(text)
    sentence = text[: m.end()] if m else text
    return sentence[:MAX_LEN].strip()


def build_candidates(raws: list[str], before_cursor: str) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for raw in raws:
        sentence = first_sentence(raw)
        if not sentence or sentence in seen:
            continue
        seen.add(sentence)
        needs_space = before_cursor and not before_cursor[-1].isspace()
        out.append(f" {sentence}" if needs_space else sentence)
    return out


def candidates_sha256(texts: list[str]) -> str:
    """Hash of the whole candidate set (used as proposed_sha256 for continue suggestions)."""
    return str_sha256("\n".join(texts))
