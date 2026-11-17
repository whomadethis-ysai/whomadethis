#!/usr/bin/env python3
"""Unpack offline Chapter judge mock source with strict SHA and member checks."""
import base64
import gzip
import hashlib
import io
from pathlib import Path
import tarfile

HERE = Path(__file__).resolve().parent
BUNDLE = HERE / "judge_sim_source_bundle.b64"
SHA256 = "6aa943fa45ad61465d2ad15f8c99ae2df320023379f14c6c80b1bc4cf0572bac"
FILES = {"judge_protocol.py", "mock_judge_pilot.py", "test_judge_protocol.py"}


def main():
    data = base64.b64decode(BUNDLE.read_text(encoding="ascii").strip(), validate=True)
    actual = hashlib.sha256(data).hexdigest()
    if actual != SHA256:
        raise ValueError(f"bundle SHA256 mismatch: {actual}")
    with tarfile.open(fileobj=io.BytesIO(gzip.decompress(data)), mode="r:") as archive:
        members = archive.getmembers()
        if {m.name for m in members} != FILES or any(not m.isfile() for m in members):
            raise ValueError("unexpected judge bundle member")
        out = HERE / "judge_sim"
        out.mkdir(exist_ok=True)
        for member in members:
            source = archive.extractfile(member)
            if source is None:
                raise ValueError("missing archived content")
            raw = source.read()
            dest = out / member.name
            if dest.exists() and dest.read_bytes() != raw:
                raise FileExistsError(f"would overwrite modified source: {dest}")
            dest.write_bytes(raw)
        print(f"verified {actual}; extracted {len(members)} Python files to {out}")


if __name__ == "__main__":
    main()
