"""Self-contained shareable-package test. Invented data only."""

from hashlib import sha256
import json
from pathlib import Path
import re

from handoff_cli import CANDIDATES, core, generate, verify
from make_synthetic import fixture
from plan_schedule import schedule, synthetic_source

ROOT = Path(__file__).resolve().parent.parent
SCHEMAS = {"B6": "b6-packet", "B8-B-move": "b8-b-move-packet", "B8-D-move": "b8-d-move-packet"}


def check_schema(root, name, value):
    try:
        from jsonschema import Draft202012Validator
    except ModuleNotFoundError:
        return False
    schema = json.loads((root / "contracts" / (name + ".schema.json")).read_bytes())
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate(value)
    return True


def main():
    data = fixture()
    b0, receipt = data["b0.json"], data["receipt.json"]
    schemas_checked = 0
    for candidate in CANDIDATES:
        raw = generate(candidate, b0)
        recovered, _ = verify(candidate, raw, b0, receipt)
        if check_schema(ROOT, SCHEMAS[candidate], json.loads(raw)):
            schemas_checked += 1
        for decision, valid in (("pass", True), ("fabricated", False), ("ineligible", False)):
            result = core.validate_judgment(core.encode(data[f"judgment-{decision}.json"]), recovered, receipt)
            assert (not result) == valid
        assert verify(candidate, raw)[0] == recovered
        try:
            verify(candidate, raw + b" ")
        except core.InvalidEvidence:
            pass
        else:
            raise AssertionError("rewritten wire unexpectedly accepted")
    prompts = {}
    manifest = json.loads((ROOT / "prompts" / "prompt-manifest.json").read_bytes())
    for name, meta in manifest["arms"].items():
        raw = (ROOT / "prompts" / meta["file"]).read_bytes()
        assert sha256(raw).hexdigest() == meta["sha256"]
        prompts[name] = raw.decode()
    snippet = r'(```json\n\{\n  "ratings": \{\n)(.*?)(\n  \},\n  "rationale")'
    def skeleton(prompt):
        return re.sub(snippet, lambda x: x[1] + "<REMOVED_RATINGS>" + x[3], prompt, count=1, flags=re.S)
    assert prompts["P-anchor"] != prompts["P-neutral"]
    assert skeleton(prompts["P-anchor"]) == skeleton(prompts["P-neutral"])
    rows = list(schedule(synthetic_source()))
    assert len(rows) == 12 and len({s["schedule_id"] for s in rows}) == 12
    for row in rows:
        check_schema(ROOT, "schedule-row", row)
    print(json.dumps({"synthetic_candidates_verified": len(CANDIDATES),
                      "synthetic_positive_judgments": 3, "synthetic_negative_judgments_rejected": 6,
                      "payload_schemas_validated": schemas_checked, "factorial_schedule_rows": len(rows),
                      "prompt_hashes_and_isolated_example_manipulation_verified": True}))


if __name__ == "__main__":
    main()
