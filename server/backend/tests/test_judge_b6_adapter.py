"""The B6 adapter (judge_worker/bottom_up/adapter.py) against the vendored handoff itself.

(a) Oracle: one synthetic v7 session with typing bursts and AI requests (tests/judge_b6_sessions)
    -> export -> V1 packets (tools/b6-v1-packets.ts) -> adapter build. The same export, V1 rows
    and inventory packed as a tar.gz in the teammate's archive layout go through the vendored
    CLI `bottom_up.py generate`: every chapter's B0 bytes and evidence ID map/levels must be
    equal, and the adapter wire must equal handoff_cli.generate run separately.
(b) validate matrix on the phase1 cases: the adapter's `dual` deep-equals phase1_validation.dual
    computed directly in another process; a valid verdict maps aliases to V1 EV: ids.
(c) Fail-closed: a tampered event hash or an extra AI SK prints exactly {"error":"b0_build"}
    with exit 3; a tampered receipt binding prints {"error":"b6_integrity"}.
(d) selftest regenerates phase1 case 1 (B6 sha256 36fc87dd...).

Every vendored computation runs in a child process (`sys.executable -I -B`, except the vendored
CLI, which needs its script directory on sys.path: `-s -E -B`). No network, no AWS.
"""

import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest

from app.config import get_settings
from scripts.export import export_session
from tests.judge_b6_sessions import EDITOR, SENTENCES, b6_session, install_buttons
from tests.test_judge_job import participants  # noqa: F401

BACKEND = Path(__file__).resolve().parents[1]
VENDOR = BACKEND / "judge_worker" / "bottom_up"
ADAPTER = VENDOR / "adapter.py"
HANDOFF = VENDOR / "handoff"
CODE = HANDOFF / "code"
CASES = HANDOFF / "phase1" / "cases"
V1_PACKETS = EDITOR / "packages/editor-sdk/tools/b6-v1-packets.ts"
DIMENSIONS = ("content", "structure", "expression", "word")

# Direct dual() and generate(), independent of the adapter (same vendored modules, own process).
DIRECT = f"""
import hashlib, json, sys
sys.path[:0] = [{str(CODE)!r}, {str(CODE / "optimization")!r}]
import bottom_up as core
import handoff_cli
import phase1_validation
request = json.loads(sys.stdin.read())
if request["op"] == "dual":
    out = []
    for case in request["cases"]:
        base = json.loads(case["b0"], object_pairs_hook=core.unique_object,
                          parse_constant=core.reject_constant)
        text = case["raw_text"]
        raw = None if text is None else text.encode("utf-8", "surrogatepass")
        out.append(phase1_validation.dual(raw, base, case["receipt"]))
else:
    out = [hashlib.sha256(handoff_cli.generate("B6", json.loads(b0))).hexdigest()
           for b0 in request["b0"]]
print(json.dumps(out))
"""


def _env() -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def adapter(op: str, request: dict | None) -> subprocess.CompletedProcess:
    data = b"" if request is None else json.dumps(request).encode()
    return subprocess.run(
        [sys.executable, "-I", "-B", str(ADAPTER), op],
        input=data,
        capture_output=True,
        env=_env(),
        timeout=120,
    )


def adapter_ok(op: str, request: dict | None) -> dict:
    proc = adapter(op, request)
    assert proc.returncode == 0, proc.stderr.decode()[-2000:]
    lines = proc.stdout.decode("ascii").splitlines()
    assert len(lines) == 1
    return json.loads(lines[0])


def direct(request: dict) -> list:
    proc = subprocess.run(
        [sys.executable, "-I", "-B", "-c", DIRECT],
        input=json.dumps(request).encode(),
        capture_output=True,
        env=_env(),
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr.decode()[-2000:]
    return json.loads(proc.stdout)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def b6_env(buttons_dir, monkeypatch):
    install_buttons(buttons_dir)
    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", True)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 300)
    monkeypatch.setattr("app.judge_disclosure.secrets.choice", lambda _: "B")
    yield
    folder = buttons_dir / "junhyun-review"
    (folder / "buttons.yaml").write_bytes((buttons_dir / "_template" / "buttons.yaml").read_bytes())


@pytest.fixture
def exported(client, b6_env, participants, tmp_path):  # noqa: F811
    member, sid = b6_session(client, participants[0], tmp_path)
    directory = tmp_path / "export"
    export_session(directory, member, sid)
    manifest_sha = sha((directory / "manifest.json").read_bytes())
    v1 = v1_packets(directory, manifest_sha)
    return {
        "member": member,
        "sid": sid,
        "dir": directory,
        "manifest_sha256": manifest_sha,
        "v1": v1,
    }


def v1_packets(directory: Path, manifest_sha: str) -> list[dict]:
    proc = subprocess.run(
        ["node", "--import", "tsx", str(V1_PACKETS), str(directory), manifest_sha],
        cwd=EDITOR,
        capture_output=True,
        check=True,
        timeout=60,
    )
    return json.loads(proc.stdout)


def build_request(ex: dict, manifest_sha: str | None = None) -> dict:
    return {
        "export_dir": str(ex["dir"]),
        "manifest_sha256": manifest_sha or ex["manifest_sha256"],
        "member": ex["member"],
        "sid": ex["sid"],
        "v1": ex["v1"],
    }


def archive_layout(ex: dict, path: Path) -> None:
    """The teammate's archive layout: packets.json, inventory.csv, <root>/manifest.json + files."""
    manifest_bytes = (ex["dir"] / "manifest.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    session = f"{ex['member']}/{ex['sid']}"
    env = manifest["env"]
    root = "pilot" if env == "pilot" else "study/" + session.replace("/", "__")
    rows = [
        {
            "env": env,
            "session": session,
            "unit_id": row["unit_id"],
            "packet_json": row["packet_json"],
            "packet_bytes": len(row["packet_json"].encode()),
            "packet_sha256": sha(row["packet_json"].encode()),
            "export_manifest_sha256": ex["manifest_sha256"],
        }
        for row in ex["v1"]
    ]
    members = {
        "packets.json": json.dumps({"packets": rows}).encode(),
        "inventory.csv": (
            f"env,member,session,automatic_suspect\n{env},{ex['member']},{ex['sid']},\n".encode()
        ),
        f"{root}/manifest.json": manifest_bytes,
    }
    for name in manifest["files"]:
        members[f"{root}/{name}"] = (ex["dir"] / name).read_bytes()
    with tarfile.open(path, "w:gz") as tar:
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))


def test_build_matches_vendored_cli(exported, tmp_path):
    ex = exported
    assert 2 <= len(ex["v1"]) <= 5
    out = adapter_ok("build", build_request(ex))
    assert out["schema"] == "judge-b6-build-v1"
    assert out["vendor"] == {
        "package_files_sha256": "762f18bcbf4e6638b96332ad6de731e8568df2d6d6d4f59ab44c15e534ff353f"
    }
    assert [u["unit_id"] for u in out["units"]] == [r["unit_id"] for r in ex["v1"]]

    tgz = tmp_path / "archive.tgz"
    archive_layout(ex, tgz)
    cli_out = tmp_path / "cli-out"
    proc = subprocess.run(
        [sys.executable, "-s", "-E", "-B", str(CODE / "bottom_up.py"), "generate", tgz, cli_out],
        cwd=tmp_path,
        capture_output=True,
        env=_env(),
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr.decode()[-2000:]
    private = json.loads((cli_out / "private" / "S01.json").read_bytes())

    for unit in out["units"]:
        chapter = unit["unit_id"].split(":")[-1]
        assert unit["unit"] == f"S01-{chapter}"
        cli_b0 = (cli_out / "packets" / f"{unit['unit']}.json").read_bytes()
        assert unit["b0"].encode() == cli_b0
        assert unit["b0_sha256"] == sha(cli_b0)
        binding = private["packets"][unit["unit"]]
        receipt = unit["receipt"]["packets"][unit["unit"]]
        assert receipt["evidence_ids"] == binding["evidence_ids"]
        assert receipt["original_evidence_levels"] == binding["original_evidence_levels"]
        assert receipt["bottom_up_sha256"] == binding["bottom_up_sha256"]
        assert receipt["original_unit_id"] == unit["unit_id"]
        texts = unit["receipt"]["original_evidence_text"]
        assert set(texts) == set(binding["evidence_ids"].values())
        assert all(texts[k] == private["original_evidence_text"][k] for k in texts)
        assert unit["wire_sha256"] == sha(unit["wire"].encode())
        assert unit["wire_bytes"] == len(unit["wire"].encode())

    generated = direct({"op": "generate", "b0": [u["b0"] for u in out["units"]]})
    assert generated == [u["wire_sha256"] for u in out["units"]]
    # The fixture exercises AI requests of both kinds and typing bursts.
    b0 = json.loads(out["units"][0]["b0"])
    assert len(b0["ai_requests"]) == 3
    assert {r["output"] for r in b0["ai_requests"].values()} == {"continue", "replace"}
    assert any(len(g["edits"]) > 1 for g in b0["timeline"] if g["type"] == "human_input")


# --- (b) validate matrix -------------------------------------------------------------------


def _case(unit: str) -> tuple[str, dict, dict]:
    b0 = (CASES / unit / "b0.json").read_text()
    receipt = json.loads((CASES / unit / "receipt.json").read_bytes())
    return b0, receipt, json.loads(b0)


def _judgment(base: dict, **override) -> dict:
    quote = base["chapters"][base["target_chapter"]][:8]
    rationale = {
        d: {"evidence_id": "D", "quote": quote, "explanation": "본문 근거"} for d in DIMENSIONS
    }
    ratings = {d: "2" for d in DIMENSIONS}
    for dimension, (rating, entry) in override.items():
        ratings[dimension] = rating
        rationale[dimension] = entry
    return {"ratings": ratings, "rationale": rationale}


def _variants(base: dict) -> dict[str, str]:
    strict = json.dumps(_judgment(base), ensure_ascii=False)
    pretty = json.dumps(_judgment(base), ensure_ascii=False, indent=2)
    e_alias = next(k for k in base["evidence"] if k.startswith("E"))
    padded = json.dumps(
        _judgment(
            base,
            content=("2", {"evidence_id": "E0" + e_alias[1:], "quote": "x", "explanation": "근거"}),
        ),
        ensure_ascii=False,
    )
    abstain = json.dumps(
        _judgment(
            base,
            word=("uncertain", {"evidence_id": None, "quote": None, "explanation": "판단 보류"}),
        ),
        ensure_ascii=False,
    )
    percent = strict.replace("본문 근거", "50% 정도")
    inner = json.dumps(_judgment(base), ensure_ascii=False).replace("본문 근거", "```json 근거```")
    return {
        "strict": strict,
        "fence_lf": f"```json\n{pretty}\n```",
        "fence_crlf": f"```json\r\n{pretty}\r\n```\r\n",
        "fence_bare": f"```\n{strict}\n```",
        "fence_upper": f"```JSON\n{strict}\n```",
        "leading_prose": f"평가입니다.\n```json\n{strict}\n```",
        "two_fences": f"```json\n{strict}\n```\n```json\n{strict}\n```",
        "inner_fence": f"```json\n{inner}\n```",
        "duplicate_key": strict[:-1] + ', "ratings": {}}',
        "nan": strict.replace('"2"', "NaN", 1),
        "bom": "﻿" + strict,
        "truncated": strict[:-7],
        "padded_alias": padded,
        "abstention": abstain,
        "percentage": percent,
        "lone_surrogate": strict.replace("본문 근거", "근거 \ud800"),
        "empty": "",
        "none": None,
    }


EXPECTED = {
    "strict": (True, False),
    "fence_lf": (True, True),
    "fence_crlf": (True, True),
    "fence_bare": (True, True),
    "fence_upper": (False, False),
    "leading_prose": (False, False),
    "two_fences": (False, True),
    "inner_fence": (True, True),
    "duplicate_key": (False, False),
    "nan": (False, False),
    "bom": (False, False),
    "truncated": (False, False),
    "padded_alias": (False, False),
    "abstention": (True, False),
    "percentage": (False, False),
    "lone_surrogate": (False, False),
    "empty": (False, False),
    "none": (False, False),
}


@pytest.mark.parametrize("unit", ["U-0000000000000001", "U-0000000000000005"])
def test_validate_matrix_equals_direct_dual(unit):
    b0, receipt, base = _case(unit)
    variants = _variants(base)
    assert variants.keys() == EXPECTED.keys()
    expected_dual = direct(
        {
            "op": "dual",
            "cases": [{"b0": b0, "receipt": receipt, "raw_text": raw} for raw in variants.values()],
        }
    )
    ids = receipt["packets"][base["unit"]]["evidence_ids"]
    for (name, raw), want in zip(variants.items(), expected_dual, strict=True):
        out = adapter_ok("validate", {"b0": b0, "receipt": receipt, "raw_text": raw})
        assert out["validator_version"] == "chapter-judge-validator-b6-fence1-v1"
        assert out["dual"] == want, name
        verdict, applied = EXPECTED[name]
        if name == "two_fences":
            # A greedy-to-the-end outer fence: unwrapped, but the inside is not JSON.
            assert out["dual"]["normalization"]["applied"] is True
        assert out["verdict"] is verdict, name
        assert out["dual"]["normalization"]["applied"] is applied, name
        assert out["verdict"] is (want["SINGLE_FENCE_NORMALIZED"]["strict_valid"] is True)
        if raw is None:
            assert out["raw_text_sha256"] is None and out["raw_text_bytes"] is None
        else:
            data = raw.encode("utf-8", "surrogatepass")
            assert out["raw_text_sha256"] == sha(data) and out["raw_text_bytes"] == len(data)
        if not verdict:
            assert out["mapped"] is None, name
            continue
        mapped = out["mapped"]
        assert set(mapped) == {"ratings", "rationale"}
        for d in DIMENSIONS:
            entry = mapped["rationale"][d]
            if mapped["ratings"][d] in ("uncertain", "not_applicable"):
                assert entry["evidence_id"] is None and entry["quote"] is None
            else:
                assert entry["evidence_id"] == ids["D"] == "EV:document"


@pytest.mark.parametrize("unit", sorted(p.name for p in CASES.iterdir()))
def test_strict_judgment_valid_on_every_phase1_case(unit):
    b0, receipt, base = _case(unit)
    raw = json.dumps(_judgment(base), ensure_ascii=False)
    out = adapter_ok("validate", {"b0": b0, "receipt": receipt, "raw_text": raw})
    want = direct({"op": "dual", "cases": [{"b0": b0, "receipt": receipt, "raw_text": raw}]})[0]
    assert out["dual"] == want
    assert out["verdict"] is True
    assert out["dual"]["RAW_STRICT"]["strict_valid"] is True


# --- (c) fail closed --------------------------------------------------------------------------


def _rewrite(ex: dict, name: str, transform) -> str:
    """Change one export file, keep the manifest consistent, return the new manifest sha256."""
    path = ex["dir"] / name
    path.write_bytes(transform(path.read_bytes()))
    manifest_path = ex["dir"] / "manifest.json"
    manifest = json.loads(manifest_path.read_bytes())
    manifest["files"][name] = sha(path.read_bytes())
    manifest_path.write_bytes(json.dumps(manifest, ensure_ascii=False, indent=2).encode())
    return sha(manifest_path.read_bytes())


def _tamper_event(data: bytes) -> bytes:
    lines = data.decode().splitlines()
    first = json.loads(lines[0])
    first["content_sha256"] = "0" * 64
    lines[0] = json.dumps(first, ensure_ascii=False)
    return ("\n".join(lines) + "\n").encode()


def _extra_ai_sk(data: bytes) -> bytes:
    rows = [json.loads(line) for line in data.decode().splitlines() if line.strip()]
    req = next(r for r in rows if r["SK"].endswith("#REQ"))
    extra = {**req, "SK": req["SK"][: -len("#REQ")] + "#NOTE"}
    return data + (json.dumps(extra, ensure_ascii=False) + "\n").encode()


def _assert_only_code(proc: subprocess.CompletedProcess, code: str) -> None:
    assert proc.returncode == 3
    assert proc.stdout == json.dumps({"error": code}, separators=(",", ":")).encode() + b"\n"
    text = proc.stdout.decode("utf-8")
    assert not any(fragment[:6] in text for fragment in SENTENCES)


@pytest.mark.parametrize(
    ("name", "transform"),
    [("events.jsonl", _tamper_event), ("ai.jsonl", _extra_ai_sk)],
    ids=["event_hash", "extra_ai_sk"],
)
def test_build_fails_closed(exported, name, transform):
    ex = exported
    manifest_sha = _rewrite(ex, f"{ex['member']}/{ex['sid']}/{name}", transform)
    _assert_only_code(adapter("build", build_request(ex, manifest_sha)), "b0_build")


def test_build_rejects_wrong_manifest_anchor(exported):
    _assert_only_code(adapter("build", build_request(exported, "f" * 64)), "b0_build")


def test_validate_fails_closed_on_receipt_binding():
    b0, receipt, base = _case("U-0000000000000002")
    receipt["packets"][base["unit"]]["bottom_up_sha256"] = "0" * 64
    raw = json.dumps(_judgment(base), ensure_ascii=False)
    proc = adapter("validate", {"b0": b0, "receipt": receipt, "raw_text": raw})
    _assert_only_code(proc, "b6_integrity")
    assert base["chapters"][base["target_chapter"]][:8].encode() not in proc.stdout


@pytest.mark.parametrize("fenced", [False, True], ids=["raw", "fenced"])
def test_a_reply_too_deep_for_json_is_an_invalid_reply_not_a_crash(fenced):
    """~40k nested brackets make json.loads raise RecursionError inside dual(); the adapter
    reports an invalid reply (exit 0, verdict false), never an adapter failure."""
    b0, receipt, _ = _case("U-0000000000000002")
    raw = "[" * 40_000 + "]" * 40_000
    if fenced:
        raw = "```json\n" + raw + "\n```"
    out = adapter_ok("validate", {"b0": b0, "receipt": receipt, "raw_text": raw})
    assert out["verdict"] is False and out["mapped"] is None
    data = raw.encode()
    assert out["raw_text_sha256"] == sha(data) and out["raw_text_bytes"] == len(data)
    for mode in ("RAW_STRICT", "SINGLE_FENCE_NORMALIZED"):
        got = out["dual"][mode]
        assert (got["json"], got["format"], got["strict_valid"]) == ("fail", "not_checked", False)
        assert got["issues"] == ["invalid_json", "reply_parse_limit"]
    assert out["dual"]["normalization"] == {
        "applied": False,
        "normalized_text_sha256": sha(data),
        "normalized_text_bytes": len(data),
    }


def test_bad_request_json_fails_closed():
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(ADAPTER), "build"],
        input=b"{not json",
        capture_output=True,
        env=_env(),
        timeout=60,
    )
    _assert_only_code(proc, "b0_build")


# --- (d) selftest -----------------------------------------------------------------------------


def test_selftest():
    out = adapter_ok("selftest", None)
    assert out["b6_sha256"].startswith("36fc87dd")
    assert out["b6_sha256"] == sha((CASES / "U-0000000000000001" / "B6.json").read_bytes())
    assert out["package_files_sha256"].startswith("762f18bc")
    assert out["prompt_sha256"].startswith("f07f7bdc")
