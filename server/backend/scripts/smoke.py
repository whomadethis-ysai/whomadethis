"""Smoke test of a deployed environment through its CloudFront address (SPEC 10, P2).

    SMOKE_TOKEN_FILE=<file holding a member token> uv run python -m scripts.smoke --base https://<site>

The token is read from a file (SMOKE_TOKEN_FILE) or the environment (SMOKE_TOKEN), never from
the command line, so it stays out of shell history, process lists and agent transcripts.
It writes one small session (topic "[smoke] ...") for the token's member and leaves it in
writing; use the lead's token so teammates' records stay clean. Exit code 0 = every check
passed. Prints status codes and sizes only, never the token or any text.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from datetime import UTC, datetime

from app.config import CONTRACT_VERSION
from app.hashing import event_content_sha256, str_sha256

results: list[tuple[str, bool, str]] = []


def call(base: str, method: str, path: str, token: str | None, body: dict | None = None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + "/api/v1" + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    req.add_header("X-Contract-Version", CONTRACT_VERSION)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if origin := os.environ.get("SMOKE_ORIGIN_VERIFY"):
        # Only for a server run without CloudFront in front (CloudFront adds this header).
        req.add_header("X-Origin-Verify", origin)
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except json.JSONDecodeError:
            return e.code, None


def check(name: str, ok: bool, note: str = "") -> bool:
    results.append((name, ok, note))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{'  - ' + note if note else ''}")
    return ok


def event(sid: str, seq: int, payload: dict) -> dict:
    e = {
        "event_id": str(uuid.uuid4()),
        "session_id": sid,
        "seq": seq,
        "ts": datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "type": "human_input",
        "payload": payload,
    }
    e["content_sha256"] = event_content_sha256(e)
    return e


def main() -> int:
    p = argparse.ArgumentParser(description="Smoke test a deployed environment")
    p.add_argument("--base", required=True, help="site URL, e.g. https://dxxxx.cloudfront.net")
    p.add_argument("--variant", default="_template")
    p.add_argument("--expect-sha", help="git SHA the health check must report")
    a = p.parse_args()
    base = a.base.rstrip("/")
    token_file = os.environ.get("SMOKE_TOKEN_FILE")
    if token_file:
        with open(token_file) as f:
            token = f.read().strip()
    else:
        token = os.environ.get("SMOKE_TOKEN", "").strip()
    if not token:
        print("set SMOKE_TOKEN_FILE (or SMOKE_TOKEN)", file=sys.stderr)
        return 2

    st, health = call(base, "GET", "/health", None)
    sha = (health or {}).get("git_sha", "")
    check(
        "health 200", st == 200, f"git_sha={sha} contract={(health or {}).get('contract_version')}"
    )
    if a.expect_sha:
        check("health git_sha matches", sha == a.expect_sha, f"expected {a.expect_sha}")
    st, _ = call(base, "GET", "/me", None)
    check("no token -> 401", st == 401, str(st))
    st, me = call(base, "GET", "/me", token)
    if not check("token login (SSM)", st == 200, str(st)):
        return 1
    print(f"      member: {me['member_id']}")

    body = {
        "variant": a.variant,
        "topic": "[smoke] 배포 확인",
        "sdk_version": "smoke",
        "sdk_tree_sha256": "0" * 64,
        "schema_version": "1",
    }
    st, sess = call(base, "POST", "/sessions", token, body)
    if not check("create session (buttons.yaml from S3, snapshot to S3)", st == 200, str(st)):
        print(f"      {sess}")
        return 1
    sid, client_id = sess["session_id"], str(uuid.uuid4())
    st, _ = call(base, "POST", f"/sessions/{sid}/lease", token, {"client_id": client_id})
    check("lease", st == 200, str(st))

    small = event(sid, 1, {"steps": [{"stepType": "replace"}]})
    big = event(sid, 2, {"steps": [{"stepType": "replace", "pad": "x" * 70_000}]})
    st, r = call(
        base,
        "POST",
        f"/sessions/{sid}/events",
        token,
        {"client_id": client_id, "base_seq": 0, "events": [small, big]},
    )
    check("events, one over 64 KB (blob to S3)", st == 200 and r["last_seq"] == 2, str(st))

    st, btns = call(base, "GET", f"/sessions/{sid}/buttons", token)
    choice = next((b for b in (btns or {}).get("buttons", []) if b["input"] == "selection"), None)
    if check("buttons", st == 200 and choice is not None, str(st)):
        text = "오늘은 날씨가 좋다"
        ai_body = {
            "request_id": str(uuid.uuid4()),
            "client_id": client_id,
            "button_id": choice["id"],
            "base_seq": 2,
            "selection": {"from": 1, "to": 1 + len(text), "text": text},
            "selection_sha256": str_sha256(text),
        }
        st, ai = call(base, "POST", f"/sessions/{sid}/ai", token, ai_body)
        note = f"{st}, {len((ai or {}).get('proposed', ''))} chars" if st == 200 else f"{st} {ai}"
        check("AI request (mock or Bedrock)", st == 200 and bool((ai or {}).get("proposed")), note)

    st, _ = call(base, "GET", f"/sessions/{sid}", token)
    check("read session back", st == 200, str(st))
    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed; session {sid}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
