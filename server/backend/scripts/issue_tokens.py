"""Issue member tokens for a deployed environment (SPEC 5.1). Run by the lead.

    uv run python -m scripts.issue_tokens --out /tmp/member-tokens.json

Prints each new token ONCE (hand each to its member privately; do not paste them into chats,
issues or the repository) and writes only the hash map {"<sha256>": "<member_id>"} to --out,
for the SSM parameter:

    aws ssm put-parameter --name /cowrite/pilot/member-tokens --type SecureString \\
        --overwrite --value file:///tmp/member-tokens.json
    rm /tmp/member-tokens.json

Run alone, its map holds only the accounts given, so putting it replaces the whole map and every
earlier token stops working (within 5 minutes, the server's cache). The lead's
issue-<env>-tokens.sh (outside the repository) merges it instead: --add keeps every existing
token, --rotate replaces only the given accounts' tokens. Sessions are stored under the account
id, not the token, so neither changes which sessions belong to an account.
"""

import argparse
import json
import os
import secrets
import sys

from app.auth import token_hash

MEMBERS = ["member1", "member2", "member3", "member4", "lead"]


def main() -> int:
    p = argparse.ArgumentParser(description="Issue member tokens")
    p.add_argument("--out", required=True, help="where to write the hash map (JSON)")
    p.add_argument("--members", nargs="+", default=MEMBERS)
    a = p.parse_args()
    if os.path.exists(a.out):
        print(f"{a.out} exists; remove it first", file=sys.stderr)
        return 2
    tokens = {m: secrets.token_urlsafe(32) for m in a.members}
    mapping = {token_hash(t): m for m, t in tokens.items()}
    fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(mapping, f)
    print("New tokens (shown once):")
    for m, t in tokens.items():
        print(f"  {m}: {t}")
    print(f"\nHash map for SSM written to {a.out} (mode 600).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
