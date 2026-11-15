#!/usr/bin/env python3
"""Unpack pinned Issue #15 simulation code (no network, no credentials, no model calls)."""
import base64
import hashlib
import io
import shutil
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEST = HERE / "role_sim"
GZIP_SHA256 = "77b5cd2a286f30d7230cd4c8301cdf61196427b83ff7193b221cdfdc4c018c2b"
EXPECTED = {
    "simulate_roles.py",
    "score_evidence.py",
    "manual_judge.py",
    "integrity_audit.py",
    "manual_blind_cases.jsonl",
    "manual_blind_key.json",
    "README.md",
    "requirements.txt",
}
data = base64.b64decode((HERE / "role_sim_source_bundle.b64").read_text("ascii"))
actual = hashlib.sha256(data).hexdigest()
if actual != GZIP_SHA256:
    raise SystemExit("source archive SHA256 mismatch: " + actual)
DEST.mkdir(parents=True, exist_ok=True)
with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
    members = archive.getmembers()
    names = {m.name for m in members}
    if names != EXPECTED or any(not m.isfile() for m in members):
        raise SystemExit("Unexpected tar archive member list: " + str(names))
    for member in members:
        with archive.extractfile(member) as stream:
            (DEST / member.name).write_bytes(stream.read())
shutil.copyfile(HERE / "generate.py", DEST / "generate.py")
print("PASS: source bundle SHA256, all 8 source files, upstream generator copied")
