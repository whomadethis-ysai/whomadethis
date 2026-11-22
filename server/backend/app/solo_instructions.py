"""{{instructions}} of the AI solo draft without the participant's own text (quote-strip-v1).

The solo draft (review button, e.g. COPYRIGHT_VARIANTS E4) must not see the participant's text:
it is the "what would the AI have written alone" baseline. {{instructions}} carries the
participant's writing-phase requests, and a participant can paste body sentences into a
request ("가로등 하나 없는 … 이 중간에 들어갈 말 써 줘"). Such pasted text then reaches the
solo prompt and the baseline copies it. This module removes it, at solo time, for every
session (also sessions recorded before the filter existed).

Rule (pure and deterministic; numbers from the pilot data, see AGENTS.md 7.4):

1. Normalise: Unicode NFC, every whitespace run becomes one space, ends trimmed. Positions
   are code points.
2. References of request i (what the participant could have copied at that time):
   - the document at request time: its stored `request_document` (instruction buttons, new
     REQs), or for older REQs the rendered prompts of every writing request with base_seq at
     or below i's (each without its own instruction block, the fixed instruction guard, the
     role prompt and the button's fixed prompt wording; a document-input button's prompt holds
     the document then, a selection button's prompt the selection);
   - the selection of those requests;
   - the AI answers (proposed text and candidates) of writing requests ordered before i,
     refusals left out;
   - the session's keyword seed as the participant wrote it (intent and keywords; not the
     fixed question the screen showed), which every writing prompt carries and the solo prompt
     leaves out.
   Never the final text (a request whose wording the participant later
     put into the text is the participant's idea, not a quote) and never the topic (the solo
     prompt has it anyway): a piece that occurs in the topic is never removed.
3. Every common substring of at least QUOTE_MIN_CHARS (15) code points between the request
   and a reference is a quote. Natural reuse of a phrase stayed at or below 14 characters on
   the pilot data; the pastes were 69 characters and longer. A pasted piece shorter than 15
   characters stays (known limit). So does text that was in none of the references: e.g. body
   text after the cursor of a continue button with an instruction (its request sends only the
   text before the cursor; no variant has such a button with {{instructions}} yet).
4. Each quoted run (runs separated only by spaces or punctuation count as one, and punctuation
   right next to a run goes with it) becomes one QUOTE_MARKER. A request with fewer than
   MIN_MEANINGFUL_CHARS letters or digits left outside the markers is dropped. A request with
   no quote is passed on exactly as it was (not normalised).
"""

import json
import re
import unicodedata
from dataclasses import dataclass, field

from app.answer_parts import js_trim
from app.buttons import (
    INSTRUCTION_GUARD,
    INSTRUCTION_REFUSAL,
    VAR_RE,
    find_button,
    instruction_block,
    parse_buttons,
)

QUOTE_STRIP_VERSION = "quote-strip-v1"
QUOTE_MIN_CHARS = 15
QUOTE_MARKER = "(참가자 글 인용 생략)"
MIN_MEANINGFUL_CHARS = 2

_SPACES = re.compile(r"\s+")


def normalize(text: str) -> str:
    return _SPACES.sub(" ", unicodedata.normalize("NFC", text)).strip()


def _meaningful(ch: str) -> bool:
    return unicodedata.category(ch)[0] in ("L", "N")


@dataclass(frozen=True)
class Stripped:
    text: str
    quoted: bool
    dropped: bool
    # Code points of the normalised request that were replaced by markers.
    stripped_chars: int


def strip_quotes(
    instruction: str, references: list[str], keep: str = "", min_chars: int = QUOTE_MIN_CHARS
) -> Stripped:
    """`instruction` without the pieces it shares with `references` (rule 3-4 above).
    Windows that occur in `keep` (the topic) are never quotes."""
    norm = normalize(instruction)
    size = len(norm)
    if size < min_chars:
        return Stripped(instruction, False, False, 0)
    # Normalised references joined by "\n": no normalised text holds a newline, so no window
    # of the request can match across two references.
    haystack = "\n".join(normalize(r) for r in references if r)
    kept = normalize(keep)
    covered = [False] * size
    for j in range(size - min_chars + 1):
        window = norm[j : j + min_chars]
        if window in haystack and window not in kept:
            for k in range(j, j + min_chars):
                covered[k] = True
    runs: list[list[int]] = []
    j = 0
    while j < size:
        if not covered[j]:
            j += 1
            continue
        start = j
        while j < size and covered[j]:
            j += 1
        if runs and not any(_meaningful(c) for c in norm[runs[-1][1] : start]):
            runs[-1][1] = j  # only spaces or punctuation in between: one quote
        else:
            runs.append([start, j])
    if not runs:
        return Stripped(instruction, False, False, 0)
    for run in runs:
        # A window may end on the space after a quote; that space is not part of it.
        while norm[run[0]].isspace():
            run[0] += 1
        while norm[run[1] - 1].isspace():
            run[1] -= 1
        # Punctuation touching the run (quotes, an ellipsis typed after a pasted piece) goes too.
        while run[0] > 0 and not norm[run[0] - 1].isspace() and not _meaningful(norm[run[0] - 1]):
            run[0] -= 1
        while run[1] < size and not norm[run[1]].isspace() and not _meaningful(norm[run[1]]):
            run[1] += 1
    out = []
    last = 0
    for a, b in runs:
        out.append(norm[last:a])
        out.append(f" {QUOTE_MARKER} ")
        last = b
    out.append(norm[last:])
    text = normalize("".join(out))
    rest = text.replace(QUOTE_MARKER, "")
    dropped = sum(1 for c in rest if _meaningful(c)) < MIN_MEANINGFUL_CHARS
    return Stripped(text, True, dropped, sum(b - a for a, b in runs))


@dataclass(frozen=True)
class WritingReq:
    """One writing-phase REQ, as much of it as the filter needs."""

    order: tuple  # (base_seq, started_at, SK): the {{instructions}} order
    base_seq: int
    instruction: str | None
    # Goes into {{instructions}} (answered, not refused; see routes/ai.py _writing_instructions).
    counted: bool
    selection: str
    # The document at request time (request_document), else the cleaned rendered prompt.
    context: str
    answers: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class Filtered:
    instructions: list[str]
    audit: dict


def filter_instructions(
    reqs: list[WritingReq], topic: str, session_refs: tuple[str, ...] = ()
) -> Filtered:
    """The {{instructions}} list (counted requests in order, quotes removed, empty ones
    dropped) and its audit counts for the solo REQ. `session_refs`: references for every
    request (the keyword seed's texts, `seed_texts`)."""
    ordered = sorted(reqs, key=lambda r: r.order)
    out: list[str] = []
    count = quoted = dropped = stripped_chars = 0
    for idx, req in enumerate(ordered):
        if not req.counted or req.instruction is None:
            continue
        count += 1
        refs = [*session_refs, req.selection, req.context]
        for other in ordered:
            if other.base_seq <= req.base_seq:
                refs.extend((other.selection, other.context))
        for other in ordered[:idx]:
            refs.extend(other.answers)
        result = strip_quotes(req.instruction, refs, keep=topic)
        if result.quoted:
            quoted += 1
            stripped_chars += result.stripped_chars
        if result.dropped:
            dropped += 1
            continue
        out.append(result.text)
    return Filtered(
        out,
        {
            "instructions_filter": QUOTE_STRIP_VERSION,
            "instructions_quote_min_chars": QUOTE_MIN_CHARS,
            "instructions_count": count,
            "instructions_quoted": quoted,
            "instructions_dropped": dropped,
            "instructions_stripped_chars": stripped_chars,
        },
    )


def seed_texts(seed: dict | None) -> tuple[str, ...]:
    """The participant's own texts of a keyword seed (app/adoption.py KeywordSeed): intent and
    keywords. The question is the fixed one the screen showed, like the task wording."""
    if not seed:
        return ()
    keywords = seed.get("keywords") or []
    return tuple(t for t in (seed.get("intent"), *keywords) if isinstance(t, str) and t)


def prompt_context(
    rendered: str, instruction: str | None, prompts: list[str], role: str, seed_block: str = ""
) -> str:
    """A writing REQ's rendered prompt as a reference: without its own instruction block, the
    fixed instruction guard, the session's role prompt, its seed block (the seed's own texts
    are references for every request, `seed_texts`; its question is fixed wording) and the
    button's fixed wording (the task text a participant may copy from the screen is not their
    text), so what is left is the topic, document or selection that went in."""
    text = rendered
    if instruction is not None:
        text = text.replace(instruction_block(instruction), "\n")
    for fixed in (INSTRUCTION_GUARD, role, seed_block):
        if fixed:
            text = text.replace(fixed, "\n")
    for prompt in prompts:
        for i, chunk in enumerate(VAR_RE.split(prompt)):
            # Even pieces are the fixed text between variables, odd ones variable names. A short
            # piece ("주제: ") cannot make a quote alone and could also sit inside the document.
            if i % 2 == 0 and len(normalize(chunk)) >= QUOTE_MIN_CHARS:
                text = text.replace(chunk, "\n")
    return text


def answer_texts(response_json: str | None) -> tuple[str, ...]:
    """Proposed text and candidates of a stored response; nothing for the fixed refusal."""
    if not response_json:
        return ()
    response = json.loads(response_json)
    proposed = response.get("proposed") or ""
    if js_trim(proposed) == INSTRUCTION_REFUSAL:
        return ()
    texts = [proposed]
    for cand in response.get("candidates") or []:
        if isinstance(cand, dict) and isinstance(cand.get("text"), str):
            texts.append(cand["text"])
    return tuple(t for t in texts if t)


def button_prompts(buttons_yaml: str, button_id: str) -> list[str]:
    """The fixed prompts (prompt, pilot_prompt) of a session's button; none if it is gone."""
    button = find_button(parse_buttons(buttons_yaml.encode("utf-8")), button_id)
    if button is None:
        return []
    return [p for p in (button.get("prompt"), button.get("pilot_prompt")) if p]
