"""Node runner's private one-request Bedrock transport. Not mounted in FastAPI."""

import json
import os
import sys

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

MODELS = {
    "global.amazon.nova-2-lite-v1:0": "ap-northeast-2",
    "deepseek.v3.2": "us-east-1",
}


def converse(request: dict, client_factory=boto3.client):
    region, body = request["region"], request["body"]
    if region != MODELS.get(body["modelId"]):
        raise ValueError("unapproved Judge model or region")
    client = client_factory(
        "bedrock-runtime",
        region_name=region,
        config=Config(connect_timeout=5, read_timeout=60, retries={"total_max_attempts": 1}),
    )
    return client.converse(**body)


def main():
    if os.environ.get("COWRITE_JUDGE_BILLABLE_TRANSPORT") != "explicitly-approved":
        raise SystemExit("billable Judge transport is disabled")
    # boto3 emits ResponseMetadata (not the Node SDK metadata used by some receipts).
    try:
        result = converse(json.load(sys.stdin))
    except ClientError as exc:
        result = exc.response
    except BotoCoreError as exc:
        # Preserve the failure type without logging request content, endpoints or credentials.
        print("judge_converse_error:" + type(exc).__name__, file=sys.stderr)
        raise SystemExit(1) from None
    json.dump(result, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
