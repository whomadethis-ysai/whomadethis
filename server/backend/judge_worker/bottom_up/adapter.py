"""Thin adapter around the vendored B0/B6 handoff (handoff/, frozen 2026-11-29, VENDOR.json).

Run as a short-lived child of the Node Runner, never imported by the worker shell:

  python -I -B adapter.py build|validate|selftest   < one JSON object on stdin

stdout is exactly one JSON line (ensure_ascii). Nothing under handoff/ is edited; the adapter
only feeds it in memory and reads its results:

  build     one exported session + its V1 packets -> per chapter the B0 packet, the B6 wire
            (handoff_cli.generate) checked by handoff_cli.verify, and a reduced receipt that
            keeps only the evidence ID map, levels and the V1 excerpts those IDs name.
            bottom_up.run() does replay, requests, timeline, evidence and seal unchanged; its
            write_output is swapped for an in-memory sink, so no file with participant text
            is written. The full private receipt (raw source) never leaves this process.
  validate  one model reply -> phase1_validation.dual() (RAW_STRICT and
            SINGLE_FENCE_NORMALIZED), verdict = SINGLE_FENCE_NORMALIZED.strict_valid, and on a
            valid verdict the judgment with each B6 evidence alias mapped back to its V1 EV: id.
  selftest  phase1 case 1 regenerated (B6 sha256 36fc87dd...) plus the vendor pins.

On any failure stdout is only {"error": "b0_build" | "b6_integrity"} and the exit code is 3;
the exception class name goes to stderr. No participant text crosses stdout on failure. A reply
that Python cannot parse within its limits (RecursionError on deeply nested brackets, MemoryError)
is not a failure of the adapter: validate reports it as an invalid reply (json fail, issue
`reply_parse_limit`, verdict false), shaped like dual()'s invalid_utf8 result.
"""

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
HANDOFF = HERE / "handoff"
CODE = HANDOFF / "code"
# -I drops the script directory and PYTHON* variables; the handoff layout goes on sys.path here.
sys.path[:0] = [str(CODE), str(CODE / "optimization"), str(HERE)]

import bottom_up as core  # noqa: E402
import handoff_cli  # noqa: E402
import phase1_validation  # noqa: E402
import yaml  # noqa: E402
from vendor_check import verify_vendor  # noqa: E402

BUILD_SCHEMA = "judge-b6-build-v1"
VALIDATOR_VERSION = "chapter-judge-validator-b6-fence1-v1"
CANDIDATE = "B6"
SESSION_ALIAS = "S01"  # one session per JOB, so bottom_up.run names it S01
SELFTEST_CASE = "U-0000000000000001"
FAILURES = (ValueError, KeyError, IndexError, TypeError, AttributeError, OSError, yaml.YAMLError)
# Raised by the untrusted reply itself (json.loads on ~40k nested brackets, a huge reply).
REPLY_LIMITS = (RecursionError, MemoryError)


class Stop(Exception):
    """A deterministic failure code; the cause stays on stderr."""

    def __init__(self, code, cause=None):
        super().__init__(code)
        self.code = code
        self.cause = cause


def strict_json(data):
    return json.loads(
        data, object_pairs_hook=core.unique_object, parse_constant=core.reject_constant
    )


class _Sink:
    def __init__(self):
        self.outputs = None

    def __call__(self, output, outputs):
        core.require(self.outputs is None, "bottom_up wrote twice")
        self.outputs = dict(outputs)


def _archive(request):
    """A bottom_up.Archive holding exactly one exported session, built without a tar file."""
    export = Path(request["export_dir"])
    member, sid = request["member"], request["sid"]
    core.require(
        isinstance(member, str)
        and isinstance(sid, str)
        and member
        and sid
        and "/" not in member + sid
        and ".." not in (member, sid),
        "invalid session identity",
    )
    session = f"{member}/{sid}"
    manifest_bytes = (export / "manifest.json").read_bytes()
    core.require(core.digest(manifest_bytes) == request["manifest_sha256"], "manifest anchor")
    manifest = json.loads(manifest_bytes)
    env = manifest["env"]
    core.require(isinstance(env, str) and env, "export environment")
    listed = manifest["files"]
    core.require(all(name.startswith(session + "/") for name in listed), "export scope")
    root = "pilot" if env == "pilot" else "study/" + session.replace("/", "__")
    files = {f"{root}/manifest.json": manifest_bytes}
    for name in listed:
        parts = name.split("/")
        core.require("" not in parts and "." not in parts and ".." not in parts, "export path")
        files[f"{root}/{name}"] = (export / name).read_bytes()

    rows = []
    for entry in request["v1"]:
        wire = entry["packet_json"].encode("utf-8")
        embedded = json.loads(wire)
        core.require(
            embedded.get("packet_sha256") == entry["packet_sha256"]
            and embedded.get("unit_id") == entry["unit_id"],
            "V1 packet identity",
        )
        rows.append(
            {
                "env": env,
                "session": session,
                "unit_id": entry["unit_id"],
                "packet_json": entry["packet_json"],
                "packet_bytes": len(wire),
                "packet_sha256": core.digest(wire),
                "export_manifest_sha256": request["manifest_sha256"],
            }
        )
    core.require(bool(rows), "no V1 packets")
    files["packets.json"] = json.dumps({"packets": rows}, ensure_ascii=False).encode()
    files["inventory.csv"] = (
        f"env,member,session,automatic_suspect\n{env},{member},{sid},\n".encode()
    )

    archive = core.Archive.__new__(core.Archive)
    archive.files = files
    archive.rows = rows
    archive.manifest_hashes = {core.digest(manifest_bytes)}
    archive.sha256 = core.digest(
        core.encode(
            {
                "schema": "judge-b6-adapter-archive-v1",
                "export_manifest_sha256": request["manifest_sha256"],
                "session": session,
                "packets": [row["packet_sha256"] for row in rows],
            }
        )
    )
    return archive, rows


def build(request):
    try:
        archive, rows = _archive(request)
        sink = _Sink()
        saved = core.write_output
        core.write_output = sink
        try:
            core.run(archive, Path("capture"))
        finally:
            core.write_output = saved
        core.require(sink.outputs is not None, "bottom_up wrote nothing")
        private = strict_json(sink.outputs[f"private/{SESSION_ALIAS}.json"])
        staged = []
        for row in rows:
            chapter = row["unit_id"].split(":")[-1]
            unit = f"{SESSION_ALIAS}-{chapter}"
            b0 = sink.outputs[f"packets/{unit}.json"]
            binding = private["packets"][unit]
            core.require(
                binding["original_unit_id"] == row["unit_id"]
                and binding["bottom_up_sha256"] == core.digest(b0),
                "B0 binding",
            )
            ids = binding["evidence_ids"]
            receipt = {
                "packets": {
                    unit: {
                        "original_unit_id": binding["original_unit_id"],
                        "bottom_up_sha256": binding["bottom_up_sha256"],
                        "evidence_ids": ids,
                        "original_evidence_levels": binding["original_evidence_levels"],
                    }
                },
                "original_evidence_text": {
                    v1: private["original_evidence_text"][v1] for v1 in sorted(set(ids.values()))
                },
            }
            staged.append((row["unit_id"], unit, b0, receipt))
    except FAILURES as error:
        raise Stop("b0_build", error) from None

    units = []
    try:
        for unit_id, unit, b0, receipt in staged:
            base = strict_json(b0)
            wire = handoff_cli.generate(CANDIDATE, base)
            normalized, _ = handoff_cli.verify(CANDIDATE, wire, baseline=base, receipt=receipt)
            core.require(core.encode(normalized) == b0 and normalized["unit"] == unit, "B6 restore")
            units.append(
                {
                    "unit_id": unit_id,
                    "unit": unit,
                    "wire": wire.decode("utf-8"),
                    "wire_sha256": core.digest(wire),
                    "wire_bytes": len(wire),
                    "b0": b0.decode("utf-8"),
                    "b0_sha256": core.digest(b0),
                    "receipt": receipt,
                }
            )
        pins = verify_vendor(HERE)
    except FAILURES as error:
        raise Stop("b6_integrity", error) from None
    return {
        "schema": BUILD_SCHEMA,
        "units": units,
        "vendor": {"package_files_sha256": pins["package_files_sha256"]},
    }


def _map(cleaned, base, receipt):
    """The valid judgment with each B6 alias replaced by its V1 EV: id (abstentions stay null)."""
    data = strict_json(cleaned)
    ids = receipt["packets"][base["unit"]]["evidence_ids"]
    rationale = {}
    for dimension, entry in data["rationale"].items():
        alias = entry["evidence_id"]
        mapped = dict(entry)
        mapped["evidence_id"] = None if alias is None else ids[alias]
        rationale[dimension] = mapped
    return {**data, "rationale": rationale}


def _unparseable(raw):
    """An invalid reply that dual() could not finish: like its invalid_utf8 branch, json fail."""
    bad = phase1_validation.empty_mode()
    bad.update(json="fail", strict_valid=False, issues=["invalid_json", "reply_parse_limit"])
    return {
        "RAW_STRICT": bad,
        "SINGLE_FENCE_NORMALIZED": dict(bad),
        "normalization": {
            "applied": False,
            "normalized_text_sha256": core.digest(raw),
            "normalized_text_bytes": len(raw),
        },
    }


def validate(request):
    try:
        text = request["raw_text"]
        raw = None if text is None else text.encode("utf-8", "surrogatepass")
        base = strict_json(request["b0"])
        receipt = request["receipt"]
        try:
            dual = phase1_validation.dual(raw, base, receipt)
            verdict = dual["SINGLE_FENCE_NORMALIZED"]["strict_valid"] is True
            mapped = None
            if verdict:
                # Same single-fence rule as dual(): only a RAW_STRICT JSON failure is unwrapped.
                match = (
                    phase1_validation.FENCE.fullmatch(raw)
                    if dual["RAW_STRICT"]["json"] == "fail"
                    else None
                )
                cleaned = match.group(1) if match else raw
                core.require(
                    core.digest(cleaned) == dual["normalization"]["normalized_text_sha256"],
                    "normalized text differs",
                )
                mapped = _map(cleaned, base, receipt)
        except REPLY_LIMITS:
            dual, verdict, mapped = _unparseable(raw), False, None
    except FAILURES as error:
        raise Stop("b6_integrity", error) from None
    return {
        "validator_version": VALIDATOR_VERSION,
        "raw_text_sha256": None if raw is None else core.digest(raw),
        "raw_text_bytes": None if raw is None else len(raw),
        "dual": dual,
        "verdict": verdict,
        "mapped": mapped,
    }


def selftest(_request):
    from phase1_cases import CASES
    from phase1_cases import build as build_case

    try:
        pins = verify_vendor(HERE)
        b0, _, _ = build_case(1, CASES[0])
        wire = handoff_cli.generate(CANDIDATE, b0)
        golden = (HANDOFF / "phase1" / "cases" / SELFTEST_CASE / "B6.json").read_bytes()
        core.require(wire == golden, "phase1 golden differs")
    except FAILURES as error:
        raise Stop("b6_integrity", error) from None
    return {
        "case": SELFTEST_CASE,
        "b6_sha256": core.digest(wire),
        "package_files_sha256": pins["package_files_sha256"],
        "prompt_sha256": pins["prompt_sha256"],
    }


OPS = {"build": build, "validate": validate, "selftest": selftest}


def main(argv):
    if len(argv) != 2 or argv[1] not in OPS:
        print("usage: adapter.py build|validate|selftest", file=sys.stderr)
        return 2
    op = argv[1]
    try:
        data = sys.stdin.buffer.read()
        request = strict_json(data) if data.strip() else {}
        if not isinstance(request, dict):
            raise TypeError("request must be an object")
    except FAILURES as error:
        code = "b0_build" if op == "build" else "b6_integrity"
        return _fail(Stop(code, error))
    try:
        result = OPS[op](request)
    except Stop as stop:
        return _fail(stop)
    sys.stdout.write(json.dumps(result, ensure_ascii=True, separators=(",", ":")) + "\n")
    return 0


def _fail(stop):
    cause = type(stop.cause).__name__ if stop.cause is not None else "-"
    print(f"adapter stopped: {stop.code} ({cause})", file=sys.stderr)
    sys.stdout.write(json.dumps({"error": stop.code}, separators=(",", ":")) + "\n")
    return 3


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
