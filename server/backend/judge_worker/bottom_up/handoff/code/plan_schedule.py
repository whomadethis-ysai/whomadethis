"""Generate an offline 3×2 schedule from opaque metadata. This never dispatches a job."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from random import Random
import re

from handoff_cli import CANDIDATES, core, generate
from make_synthetic import fixture

ARMS = ("P-anchor", "P-neutral")
CELLS = [(candidate, arm) for candidate in CANDIDATES for arm in ARMS]
WILLIAMS = (0, 1, 5, 2, 4, 3)
ALIAS = {kind: re.compile(kind + r"-[0-9a-f]{16}") for kind in "UGM"}
HASH = re.compile(r"[0-9a-f]{64}")


def synthetic_source():
    baseline = fixture()["b0.json"]
    return {
        "run_id": "synthetic-plan-only",
        "schedule_seed": 7201,
        "repeats": 2,
        "models": ["M-0000000000000001"],
        "units": [{
            "opaque_unit_key": "U-0000000000000001",
            "opaque_document_cluster_key": "G-0000000000000001",
            "privacy_class": "synthetic",
            "normalized_b0_sha256": sha256(core.encode(baseline)).hexdigest(),
            "packet_wire_sha256": {tag: sha256(generate(tag, baseline)).hexdigest() for tag in CANDIDATES},
        }],
    }


def schedule(source, arms=ARMS):
    if tuple(arms) not in (ARMS, ("P-anchor", "P-noexample")):
        raise ValueError("invalid prompt pair")
    cells = [(candidate, arm) for candidate in CANDIDATES for arm in arms]
    if set(source) != {"run_id", "schedule_seed", "repeats", "models", "units"}:
        raise ValueError("expected only allowlisted offline plan metadata")
    models, units = source["models"], source["units"]
    if type(source["repeats"]) is not int or source["repeats"] < 1 or type(source["schedule_seed"]) is not int:
        raise ValueError("invalid seed or repeat count")
    if not models or len(set(models)) != len(models) or not all(ALIAS["M"].fullmatch(key) for key in models):
        raise ValueError("invalid opaque model labels")
    seen = set()
    for item in units:
        if set(item) != {"opaque_unit_key", "opaque_document_cluster_key", "privacy_class",
                          "normalized_b0_sha256", "packet_wire_sha256"}:
            raise ValueError("unexpected unit metadata")
        key = item["opaque_unit_key"]
        if key in seen or not ALIAS["U"].fullmatch(key) or not ALIAS["G"].fullmatch(item["opaque_document_cluster_key"]):
            raise ValueError("invalid opaque unit or cluster labels")
        if item["privacy_class"] not in {"synthetic", "consented_team", "consented_participant"}:
            raise ValueError("unknown privacy classification")
        if set(item["packet_wire_sha256"]) != set(CANDIDATES) or not all(
                HASH.fullmatch(digest) for digest in [item["normalized_b0_sha256"], *item["packet_wire_sha256"].values()]):
            raise ValueError("frozen digest unavailable")
        seen.add(key)
    if not units:
        raise ValueError("empty plan")

    random = Random(source["schedule_seed"])
    blocks = []
    for model in sorted(models):
        for repeat in range(1, source["repeats"] + 1):
            pool = sorted(units, key=lambda row: row["opaque_unit_key"])
            random.shuffle(pool)
            offset = random.randrange(6)
            for seq, unit in enumerate(pool):
                blocks.append((model, repeat, unit, (seq + offset) % 6))
    random.shuffle(blocks)
    order = 0
    for model, repeat, unit, sequence in blocks:
        for index, ordinal in enumerate(WILLIAMS, 1):
            candidate, arm = cells[(ordinal + sequence) % 6]
            order += 1
            stable = "|".join([source["run_id"], model, unit["opaque_unit_key"], str(repeat), candidate, arm])
            yield {
                "schedule_id": "T-" + sha256(stable.encode()).hexdigest()[:24],
                "run_id": source["run_id"], "opaque_unit_key": unit["opaque_unit_key"],
                "opaque_document_cluster_key": unit["opaque_document_cluster_key"],
                "privacy_class": unit["privacy_class"], "opaque_model_key": model,
                "repeat_index": repeat, "presentation": candidate, "prompt_arm": arm,
                "block_order": index, "global_order": order, "packet_wire_sha256": unit["packet_wire_sha256"][candidate],
                "normalized_b0_sha256": unit["normalized_b0_sha256"],
            }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    allowed = parser.add_mutually_exclusive_group(required=True)
    allowed.add_argument("--synthetic", action="store_true")
    allowed.add_argument("--metadata", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = synthetic_source() if args.synthetic else json.loads(args.metadata.read_bytes())
    rows = list(schedule(source))
    import os
    with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
        for row in rows:
            handle.write(json.dumps(row, separators=(",", ":"), sort_keys=True) + "\n")
    print(json.dumps({"scheduled_offline_only": len(rows), "provider_calls": 0}))


if __name__ == "__main__":
    main()
