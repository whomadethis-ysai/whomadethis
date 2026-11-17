"""boto3 clients for the deployed environment (S3, SSM, Bedrock). One per process.

The endpoint comes from the usual AWS settings (AWS_ENDPOINT_URL for a local emulator);
DynamoDB keeps its own client in store.py because it defaults to DynamoDB Local.
"""

import threading
from functools import lru_cache

import boto3
from botocore.config import Config

from app.config import get_settings

_lock = threading.Lock()


def client(service: str, region: str | None = None):
    """region: another region than AWS_REGION (model picker models in us-east-1). Cached per
    (service, region). Created under a lock: boto3's default session is not thread-safe, and
    continue candidates call a new region's client from several threads at once."""
    with _lock:
        return _client(service, region)


@lru_cache
def _client(service: str, region: str | None):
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
    return boto3.client(service, region_name=region or s.aws_region, config=config)
