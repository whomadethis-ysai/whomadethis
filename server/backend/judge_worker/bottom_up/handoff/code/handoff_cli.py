"""Offline generation, integrity verification, citation checks, and private regression entry."""

import argparse
import json
from pathlib import Path
import sys
import unittest

CODE = Path(__file__).resolve().parent
OPT = CODE / "optimization"
sys.path[:0] = [str(OPT / "b8"), str(OPT / "context-audit"), str(OPT), str(CODE)]

import bottom_up as core
from b8_formats import present, restore, wire
from representations import expand, optimize

CANDIDATES = ("B6", "B8-B-move", "B8-D-move")


def load(path):
    return json.loads(path.read_bytes(), object_pairs_hook=core.unique_object,
                      parse_constant=core.reject_constant)


def generate(candidate, baseline):
    core.require(candidate in CANDIDATES and baseline["schema"] == core.SCHEMA,
                 "unknown frozen candidate or normalized B0 schema")
    canonical_base = json.loads(core.encode(baseline))
    b6_wire = core.encode(optimize(canonical_base, "B6"))
    if candidate == "B6":
        return b6_wire
    stage, policy = candidate.rsplit("-", 1)
    # The frozen B8 audit consumed the serialized B6 representation. Preserve that exact
    # field order even when generation starts directly from a normalized B0 object.
    packet, _ = present(json.loads(b6_wire), stage, policy)
    return wire(packet)


def verify(candidate, raw, baseline=None, receipt=None):
    parsed = json.loads(raw, object_pairs_hook=core.unique_object, parse_constant=core.reject_constant)
    core.require(candidate in CANDIDATES, "unknown frozen candidate")
    if candidate == "B6":
        core.require(parsed.get("optimization") == "B6", "wrong B6 presentation")
        normalized = expand(parsed)
    else:
        stage, policy = candidate.rsplit("-", 1)
        core.require(parsed.get("stage") == stage and parsed.get("placement") == policy,
                     "wrong B8 presentation")
        normalized = restore(parsed)
    core.require(raw == generate(candidate, normalized), "noncanonical or modified Packet")
    trace = list(core.iter_plaintext(normalized))
    core.require(trace == list(core.iter_plaintext(normalized, reverse=True))[::-1],
                 "nonreversible plaintext edits")
    if baseline is not None:
        core.require(core.encode(normalized) == core.encode(baseline), "normalized reference differs")
    if receipt is not None:
        bound = receipt["packets"][normalized["unit"]]["bottom_up_sha256"]
        core.require(core.digest(core.encode(normalized)) == bound, "private source binding differs")
    return normalized, {"wire_sha256": core.digest(raw), "normalized_sha256": core.digest(core.encode(normalized)),
                        "plaintext_states": len(trace), "matches_supplied_b0": baseline is not None,
                        "matches_private_receipt": receipt is not None}


def private_tests(args):
    import optimize as opt
    import run_context_audit as ctx
    import run_b8 as b8

    root = args.private_results.resolve()
    baseline = root / "bottom-up-20261128"
    previous = root / "optimization" / "run-20261128"
    opt.BASELINE = ctx.BASELINE = b8.BASELINE = baseline
    ctx.OPTIMIZATION = b8.OPT = previous
    import test_bottom_up
    import test_optimization
    import test_context_audit
    import test_b8

    test_bottom_up.ARCHIVE = args.archive.resolve()
    loader = unittest.defaultTestLoader
    suite = unittest.TestSuite(loader.loadTestsFromModule(m) for m in (
        test_bottom_up, test_optimization, test_context_audit, test_b8
    ))
    core.require(suite.countTestCases() == 36, "distribution does not contain exactly 36 tests")
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    gen = sub.add_parser("generate")
    gen.add_argument("candidate", choices=CANDIDATES)
    gen.add_argument("normalized_b0", type=Path)
    gen.add_argument("output", type=Path)
    for mode in ("verify", "validate-judgment"):
        cmd = sub.add_parser(mode)
        cmd.add_argument("candidate", choices=CANDIDATES)
        cmd.add_argument("packet", type=Path)
        cmd.add_argument("--normalized-b0", type=Path)
        if mode == "validate-judgment":
            cmd.add_argument("receipt", type=Path)
            cmd.add_argument("judgment", type=Path)
        else:
            cmd.add_argument("--receipt", type=Path)
    audit = sub.add_parser("private-tests")
    audit.add_argument("--private-results", required=True, type=Path)
    audit.add_argument("--archive", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "private-tests":
            return private_tests(args)
        if args.command == "generate":
            raw = generate(args.candidate, load(args.normalized_b0))
            import os
            with os.fdopen(os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as sink:
                sink.write(raw)
            print(json.dumps({"candidate": args.candidate, "bytes": len(raw), "sha256": core.digest(raw)}))
            return 0
        receipt = load(args.receipt) if args.receipt else None
        reference = load(args.normalized_b0) if args.normalized_b0 else None
        base, checks = verify(args.candidate, args.packet.read_bytes(), reference, receipt)
        if args.command == "validate-judgment":
            errors = core.validate_judgment(args.judgment.read_bytes(), base, receipt)
            print(json.dumps({"valid": not errors, "errors": errors, **checks}))
            return int(bool(errors))
        print(json.dumps({"verified": True, **checks}))
        return 0
    except (ValueError, OSError, KeyError, TypeError, IndexError) as error:
        parser.exit(2, f"local contract check stopped: {type(error).__name__}: {error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
