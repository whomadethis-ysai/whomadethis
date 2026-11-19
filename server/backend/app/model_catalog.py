"""Bedrock models a pilot writer may pick (pilot-only model picker).

Off unless BEDROCK_MODEL_CHOICES is set ("*" = the whole catalog, or comma-separated ids).
Deployed, the choices count only when BEDROCK_MODEL_ID is set too (llm.enabled()); locally
the list is served so the picker can be tried, but the mock model still answers.

This module does not import app.config, so Settings can validate the choices at startup.
"""

from __future__ import annotations  # the deploy job imports this with any python3

from dataclasses import dataclass


@dataclass(frozen=True)
class ModelSpec:
    id: str
    label: str
    provider: str
    region: str
    # False: the model rejects the temperature field, so it is not sent.
    temperature: bool = True
    # True: the model thinks before answering (more output tokens; text blocks only).
    reasoning: bool = False
    # True: clearly pricier than the default (about 5x or more per request); the picker marks it.
    expensive: bool = False


SEOUL = "ap-northeast-2"
US_EAST = "us-east-1"

# First entry = the default when BEDROCK_MODEL_ID is not one of the choices.
CATALOG: tuple[ModelSpec, ...] = (
    ModelSpec("global.amazon.nova-2-lite-v1:0", "Nova 2 Lite (기본)", "Amazon", SEOUL),
    ModelSpec("apac.amazon.nova-pro-v1:0", "Nova Pro", "Amazon", SEOUL),
    ModelSpec("apac.amazon.nova-lite-v1:0", "Nova Lite", "Amazon", SEOUL),
    ModelSpec("apac.amazon.nova-micro-v1:0", "Nova Micro", "Amazon", SEOUL),
    ModelSpec(
        "global.moonshotai.kimi-k3.1",
        "Kimi K3.1",
        "Moonshot",
        SEOUL,
        temperature=False,
        reasoning=True,
        expensive=True,
    ),
    ModelSpec(
        "global.moonshotai.kimi-k3",
        "Kimi K3",
        "Moonshot",
        SEOUL,
        temperature=False,
        reasoning=True,
        expensive=True,
    ),
    ModelSpec("moonshotai.kimi-k2.5", "Kimi K2.5", "Moonshot", US_EAST),
    ModelSpec("deepseek.v3.2", "DeepSeek V3.2", "DeepSeek", US_EAST),
    ModelSpec("openai.gpt-oss-120b-1:0", "gpt-oss 120B", "OpenAI", US_EAST, reasoning=True),
    ModelSpec("openai.gpt-oss-20b-1:0", "gpt-oss 20B", "OpenAI", US_EAST, reasoning=True),
    ModelSpec("qwen.qwen3-vl-235b-a22b", "Qwen3 VL 235B", "Qwen", US_EAST),
    ModelSpec("qwen.qwen3-next-80b-a3b", "Qwen3 Next 80B", "Qwen", US_EAST),
    ModelSpec("qwen.qwen3-32b-v1:0", "Qwen3 32B", "Qwen", US_EAST),
    ModelSpec("zai.glm-5", "GLM 5", "Z.AI", US_EAST),
    ModelSpec("zai.glm-4.7", "GLM 4.7", "Z.AI", US_EAST),
    ModelSpec("zai.glm-4.7-flash", "GLM 4.7 Flash", "Z.AI", US_EAST),
    ModelSpec("mistral.mistral-large-3-675b-instruct", "Mistral Large 3", "Mistral", US_EAST),
    ModelSpec(
        "mistral.mistral-large-2402-v1:0",
        "Mistral Large (2402)",
        "Mistral",
        US_EAST,
        expensive=True,
    ),
    ModelSpec("mistral.magistral-small-2509", "Magistral Small", "Mistral", US_EAST),
    ModelSpec("mistral.ministral-3-14b-instruct", "Ministral 3 14B", "Mistral", US_EAST),
    ModelSpec("mistral.ministral-3-8b-instruct", "Ministral 3 8B", "Mistral", US_EAST),
    ModelSpec("mistral.ministral-3-3b-instruct", "Ministral 3 3B", "Mistral", US_EAST),
    ModelSpec("minimax.minimax-m2.5", "MiniMax M2.5", "MiniMax", US_EAST, reasoning=True),
    ModelSpec("minimax.minimax-m2.1", "MiniMax M2.1", "MiniMax", US_EAST, reasoning=True),
    ModelSpec("minimax.minimax-m2", "MiniMax M2", "MiniMax", US_EAST, reasoning=True),
    ModelSpec("nvidia.nemotron-super-3-120b", "Nemotron Super 3 120B", "NVIDIA", US_EAST),
    ModelSpec("nvidia.nemotron-nano-3-30b", "Nemotron Nano 3 30B", "NVIDIA", US_EAST),
    ModelSpec("nvidia.nemotron-nano-12b-v2", "Nemotron Nano 12B v2", "NVIDIA", US_EAST),
    ModelSpec("google.gemma-3-27b-it", "Gemma 3 27B", "Google", US_EAST),
    ModelSpec("google.gemma-3-12b-it", "Gemma 3 12B", "Google", US_EAST),
    ModelSpec("google.gemma-3-4b-it", "Gemma 3 4B", "Google", US_EAST),
)

BY_ID: dict[str, ModelSpec] = {m.id: m for m in CATALOG}

# Reasoning models spend output tokens on thinking first; short buttons (max_tokens 80)
# would otherwise end before any text.
REASONING_MIN_TOKENS = 2048


def parse_choices(raw: str | None) -> tuple[ModelSpec, ...]:
    """BEDROCK_MODEL_CHOICES -> catalog entries in the order given. Empty/unset -> off.
    Unknown ids raise ValueError (the server refuses to start)."""
    if raw is None or not raw.strip():
        return ()
    if raw.strip() == "*":
        return CATALOG
    ids = [i.strip() for i in raw.split(",") if i.strip()]
    unknown = [i for i in ids if i not in BY_ID]
    if unknown:
        raise ValueError(f"BEDROCK_MODEL_CHOICES has ids not in the catalog: {unknown}")
    return tuple(BY_ID[i] for i in dict.fromkeys(ids))


def default_of(choices: tuple[ModelSpec, ...], model_id: str | None) -> ModelSpec | None:
    """BEDROCK_MODEL_ID when it is one of the choices, else the first choice."""
    for m in choices:
        if m.id == model_id:
            return m
    return choices[0] if choices else None
