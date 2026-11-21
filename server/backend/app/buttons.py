"""buttons.yaml loading and validation (SPEC 5.8, 7.3).

The raw file is copied into session META at creation; AI requests only use that copy.
"""

import hashlib
import re
from pathlib import Path

import yaml

from app.config import get_settings
from app.errors import ApiError

MAX_BYTES = 32 * 1024
ID_RE = re.compile(r"^[a-z0-9_]{1,32}$")
VAR_RE = re.compile(r"\{\{\s*([^}]*?)\s*\}\}")
STAGES = {"idea", "structure", "sentence", "revision"}
INPUTS = {"selection", "topic", "document"}
OUTPUTS = {"replace", "panel", "continue"}
MAX_CANDIDATES = 5
VARIABLES = {"selection", "topic", "document"}
PUBLIC_FIELDS = ("id", "label", "stage", "input", "output")


def _invalid(reason: str) -> ApiError:
    return ApiError(422, "invalid_buttons_config", reason)


def load_variant_yaml(variant: str, preview_version: str | None = None) -> bytes:
    """The variant's buttons.yaml: s3://CONFIG_BUCKET/config/<variant>/buttons.yaml when the
    bucket is set (SPEC 5.8), else BUTTONS_LOCAL_DIR/<variant>/buttons.yaml. A preview build's
    own copy is config/preview/<variant>/<version>/buttons.yaml (the local folder is the
    checkout being previewed, so the local path is the same)."""
    if bucket := get_settings().config_bucket:
        from app.aws import client

        s3 = client("s3")
        prefix = (
            f"config/preview/{variant}/{preview_version}"
            if preview_version
            else f"config/{variant}"
        )
        try:
            obj = s3.get_object(Bucket=bucket, Key=f"{prefix}/buttons.yaml")
        except s3.exceptions.NoSuchKey as e:
            raise _invalid(f"buttons.yaml not found for variant {variant}") from e
        except s3.exceptions.ClientError as e:
            # Without s3:ListBucket a missing key reads as AccessDenied, not NoSuchKey.
            if e.response.get("Error", {}).get("Code") in ("AccessDenied", "403"):
                raise _invalid(f"buttons.yaml not found for variant {variant}") from e
            raise ApiError(503, "retry_later", "config store is unavailable") from e
        return obj["Body"].read(MAX_BYTES + 1)
    path = Path(get_settings().buttons_local_dir) / variant / "buttons.yaml"
    if not path.is_file():
        raise _invalid(f"buttons.yaml not found for variant {variant}")
    return path.read_bytes()


def parse_buttons(raw: bytes) -> list[dict]:
    """Validate against 7.3 and return the button list. Raises 422 with the reason."""
    if len(raw) > MAX_BYTES:
        raise _invalid("buttons.yaml is larger than 32 KB")
    try:
        data = yaml.safe_load(raw.decode("utf-8"))
    except (yaml.YAMLError, UnicodeDecodeError) as e:
        raise _invalid(f"buttons.yaml is not valid YAML: {e}") from e
    if not isinstance(data, dict) or data.get("version") != 1:
        raise _invalid("version must be 1")
    buttons = data.get("buttons")
    if not isinstance(buttons, list) or not 1 <= len(buttons) <= 10:
        raise _invalid("buttons must be a list of 1 to 10 items")
    seen: set[str] = set()
    for i, b in enumerate(buttons):
        where = f"buttons[{i}]"
        if not isinstance(b, dict):
            raise _invalid(f"{where} must be a mapping")
        bid = b.get("id")
        if not isinstance(bid, str) or not ID_RE.match(bid):
            raise _invalid(f"{where}.id must match ^[a-z0-9_]{{1,32}}$")
        if bid in seen:
            raise _invalid(f"duplicate button id: {bid}")
        seen.add(bid)
        label = b.get("label")
        if not isinstance(label, str) or not 1 <= len(label) <= 20:
            raise _invalid(f"{where}.label must be 1 to 20 characters")
        if b.get("stage") not in STAGES:
            raise _invalid(f"{where}.stage must be one of {sorted(STAGES)}")
        if b.get("input") not in INPUTS:
            raise _invalid(f"{where}.input must be one of {sorted(INPUTS)}")
        if b.get("output") not in OUTPUTS:
            raise _invalid(f"{where}.output must be one of {sorted(OUTPUTS)}")
        if b["output"] == "replace" and b["input"] != "selection":
            raise _invalid(f"{where}: output replace is only allowed with input selection")
        # continue: text after the cursor, from the text before it (CoAuthor-style).
        if b["output"] == "continue" and b["input"] != "document":
            raise _invalid(f"{where}: output continue is only allowed with input document")
        cands = b.get("candidates", 1)
        bad = isinstance(cands, bool) or not isinstance(cands, int)
        if bad or not 1 <= cands <= MAX_CANDIDATES:
            raise _invalid(f"{where}.candidates must be an integer from 1 to {MAX_CANDIDATES}")
        if "candidates" in b and b["output"] != "continue":
            raise _invalid(f"{where}.candidates is only allowed with output continue")
        temp = b.get("temperature", 0.2)
        if isinstance(temp, bool) or not isinstance(temp, int | float) or not 0 <= temp <= 1:
            raise _invalid(f"{where}.temperature must be between 0 and 1")
        max_tokens = b.get("max_tokens", 600)
        if isinstance(max_tokens, bool) or not isinstance(max_tokens, int):
            raise _invalid(f"{where}.max_tokens must be an integer")
        if not 1 <= max_tokens <= 2000:
            raise _invalid(f"{where}.max_tokens must be between 1 and 2000")
        for field in ("prompt", "pilot_prompt"):
            if field == "pilot_prompt" and field not in b:
                continue
            prompt = b.get(field)
            if not isinstance(prompt, str) or not prompt.strip():
                raise _invalid(f"{where}.{field} is required")
            if field == "pilot_prompt" and b["output"] != "continue":
                raise _invalid(f"{where}.pilot_prompt is only allowed with output continue")
            for var in VAR_RE.findall(prompt):
                if var not in VARIABLES:
                    raise _invalid(f"{where}.{field} uses unknown variable {{{{{var}}}}}")
    return buttons


def buttons_sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def find_button(buttons: list[dict], button_id: str) -> dict | None:
    return next((b for b in buttons if b["id"] == button_id), None)


def public_buttons(buttons: list[dict]) -> list[dict]:
    """Buttons without prompt text (the editor never sees prompts)."""
    out = []
    for b in buttons:
        pub = {k: b[k] for k in PUBLIC_FIELDS}
        if b["output"] == "continue":
            pub["candidates"] = b.get("candidates", 1)
        out.append(pub)
    return out


def render_prompt(prompt: str, selection: str, topic: str, document: str) -> str:
    values = {"selection": selection, "topic": topic, "document": document}
    return VAR_RE.sub(lambda m: values[m.group(1)], prompt)
