"""Pin check for the vendored teammate handoff (B0/B6 bottom-up packet, frozen 2026-11-29).

handoff/ is a byte-identical copy of cowrite-judge-handoff v2 minus the reports and the prose
docs that no code reads (VENDOR.json lists them). Nothing under handoff/ is ever edited; the
adapter wraps it. verify_vendor() proves the copy is exactly what the teammate froze:

  every vendored file hashes to its package-files.json entry, nothing unlisted is present
  (__pycache__ aside) and nothing listed is missing; package-files.json and
  candidate-manifest.json hash to the VENDOR.json pins; the six candidate source files match
  candidate-manifest source_sha256; the P-noexample system prompt hashes to its pin.

Any difference raises ValueError. `python -m judge_worker.bottom_up.vendor_check` prints the pins.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE_FILES = "package-files.json"
CANDIDATE_MANIFEST = "candidate-manifest.json"


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _vendored(handoff: Path) -> set[str]:
    return {
        path.relative_to(handoff).as_posix()
        for path in handoff.rglob("*")
        if path.is_file() and "__pycache__" not in path.relative_to(handoff).parts
    }


def verify_vendor(root: Path = HERE) -> dict[str, str]:
    """Check root/handoff against root/VENDOR.json; return the pinned hashes."""
    pin = json.loads((root / "VENDOR.json").read_bytes())
    handoff = root / "handoff"
    for name, key in (
        (PACKAGE_FILES, "package_files_sha256"),
        (CANDIDATE_MANIFEST, "candidate_manifest_sha256"),
    ):
        if not (handoff / name).is_file() or _sha256(handoff / name) != pin[key]:
            raise ValueError(f"vendor pin mismatch: {name}")

    listed = json.loads((handoff / PACKAGE_FILES).read_bytes())["files"]
    excluded = set(pin["excluded"])
    if not excluded <= set(listed):
        raise ValueError("vendor pin mismatch: excluded path not in package-files.json")
    expected = set(listed) - excluded
    present = _vendored(handoff)
    # package-files.json does not list itself.
    unlisted = sorted(present - expected - {PACKAGE_FILES})
    if unlisted:
        raise ValueError(f"vendor unlisted file: {unlisted[0]}")
    missing = sorted(expected - present)
    if missing:
        raise ValueError(f"vendor missing file: {missing[0]}")
    for rel in sorted(expected):
        if _sha256(handoff / rel) != listed[rel]:
            raise ValueError(f"vendor hash mismatch: {rel}")

    sources = json.loads((handoff / CANDIDATE_MANIFEST).read_bytes())["source_sha256"]
    if len(sources) != 6:
        raise ValueError("vendor pin mismatch: candidate source count")
    for rel, digest in sorted(sources.items()):
        if not (handoff / rel).is_file() or _sha256(handoff / rel) != digest:
            raise ValueError(f"vendor source mismatch: {rel}")

    prompt = handoff / pin["prompt"]
    if not prompt.is_file() or _sha256(prompt) != pin["prompt_sha256"]:
        raise ValueError("vendor prompt mismatch")
    return {
        "source": pin["source"],
        "package_files_sha256": pin["package_files_sha256"],
        "candidate_manifest_sha256": pin["candidate_manifest_sha256"],
        "prompt_sha256": pin["prompt_sha256"],
    }


if __name__ == "__main__":
    print(json.dumps(verify_vendor(), sort_keys=True))
