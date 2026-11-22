"""Deterministic mock AI (server SPEC 5.9). Same input always gives the same output."""

import re

from app.buttons import INSTRUCTION_REFUSAL

# A request containing this marker gets the fixed refusal (INSTRUCTION_REFUSAL), as a real
# model does for an off-topic request under the instruction guard. Local tests use it to make
# a refused request (the SDK mock does the same: src/mock.ts MOCK_REFUSE_MARKER).
MOCK_REFUSE_MARKER = "[mock-refuse]"


def mock_suggestion(stage: str, selection: str, topic: str = "") -> str:
    if stage == "revision":
        # Prefix the first word: "오늘은 날씨가" -> "[수정]오늘은 날씨가"
        return re.sub(r"\S+", lambda m: "[수정]" + m.group(0), selection, count=1)
    if stage == "sentence":
        return selection + " (mock 문장)"
    if stage == "structure":
        # Several paragraphs: reverse the paragraph order and keep the breaks.
        if "\n" in selection.strip():
            return "\n".join(reversed(selection.split("\n")))
        sentences = [s for s in re.split(r"(?<=[.!?。])\s+", selection.strip()) if s]
        return " ".join(reversed(sentences)) if len(sentences) > 1 else selection
    if stage == "idea":
        return f"[mock] 개요\n1. {topic} 소개\n2. 경험\n3. 정리"
    raise ValueError(f"unknown stage: {stage}")


# Continuations (output "continue"). Each raw answer has two sentences, so the server's
# "first sentence only" step is exercised the same way as with a real model.
_CONTINUATIONS = [
    "그 순간 마음 한쪽이 조용히 가벼워졌다.",
    "돌아보면 그날의 작은 선택이 많은 것을 바꾸었다.",
    "나는 잠시 멈춰 서서 주변을 천천히 둘러보았다.",
    "생각보다 시간이 빠르게 흘러가고 있었다.",
    "그래서 다음에는 조금 다르게 해 보기로 마음먹었다.",
    "그 일은 오래도록 기억에 남을 것 같다.",
    "누군가와 이 이야기를 나누고 싶어졌다.",
    "결국 중요한 것은 끝까지 해 보는 마음이었다.",
]


def mock_continuations(document: str, n: int) -> list[str]:
    """n raw continuations of `document` (the text before the cursor). Deterministic."""
    start = len(document) % len(_CONTINUATIONS)
    pool = _CONTINUATIONS
    size = len(pool)
    return [f"{pool[(start + i) % size]} {pool[(start + i + 1) % size]}" for i in range(n)]


def mock_panel(stage: str, text: str, topic: str = "") -> str:
    """Answer shown on a card (output "panel"); the writer may insert it at the cursor.

    idea keeps the outline answer; other stages give short new text so an insert reads
    naturally (HaLLMark-style prompt cards).
    """
    if stage == "idea":
        return mock_suggestion("idea", text, topic)
    if stage == "revision":
        return mock_suggestion("revision", text, topic)
    if stage == "structure":
        first = re.split(r"(?<=[.!?。])\s+", text.strip())[0] if text.strip() else topic
        return f"요약하면, {first}"
    start = len(text) % len(_CONTINUATIONS)
    size = len(_CONTINUATIONS)
    return f"{_CONTINUATIONS[start]} {_CONTINUATIONS[(start + 1) % size]}"


def mock_instruction_panel(instruction: str) -> str:
    """Answer of a panel button with a participant instruction (free prompt): three short
    Korean sentences, picked by the instruction length so the same request repeats."""
    if MOCK_REFUSE_MARKER in instruction:
        return INSTRUCTION_REFUSAL
    size = len(_CONTINUATIONS)
    start = len(instruction) % size
    return " ".join(_CONTINUATIONS[(start + i) % size] for i in range(3))


def mock_instruction_rewrite(selection: str, instruction: str) -> str:
    """Rewrite of the selection for a replace button with an instruction ("이 부분 다듬기")."""
    if MOCK_REFUSE_MARKER in instruction:
        return INSTRUCTION_REFUSAL
    # Otherwise the mock does not follow it; the answer only has to differ.
    return re.sub(r"\S+", lambda m: "[다듬음]" + m.group(0), selection, count=1)


def mock_review_panel(topic: str) -> str:
    """Answer of a `phase: review` button (AI solo draft on the topic, after PRE): one
    opening sentence with the topic and three fixed sentences picked by the topic length."""
    size = len(_CONTINUATIONS)
    start = len(topic) % size
    rest = " ".join(_CONTINUATIONS[(start + i) % size] for i in range(3))
    return f"[mock] {topic}에 대한 짧은 이야기. {rest}"
