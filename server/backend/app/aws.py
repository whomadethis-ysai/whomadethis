"""boto3 clients for the deployed environment (S3, SSM, Bedrock). One per process.

The endpoint comes from the usual AWS settings (AWS_ENDPOINT_URL for a local emulator);
DynamoDB keeps its own client in store.py because it defaults to DynamoDB Local.
"""

from functools import lru_cache

import boto3
from botocore.config import Config

from app.config import get_settings


@lru_cache
def client(service: str):
    s = get_settings()
    if service == "bedrock-runtime":
        # The server does not retry model calls (SPEC 5.7 step 10): one attempt, bounded.
        config = Config(
            connect_timeout=5,
            read_timeout=s.llm_timeout_sec,
            retries={"max_attempts": 1, "mode": "standard"},
        )
    else:
        config = Config(connect_timeout=5, read_timeout=10, retries={"mode": "standard"})
    return boto3.client(service, region_name=s.aws_region, config=config)
