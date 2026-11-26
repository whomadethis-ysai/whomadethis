"""DynamoDB access. Single table, PK/SK strings.

Item layout (based on server SPEC 6.1):
  PK M#<member>  SK S#<sid>#META            session meta: status, last_seq, created_at
  PK M#<member>  SK S#<sid>#EV#<seq:08d>    one event; full event kept as canonical JSON in `event`
                                            (payload > 64 KB: `event` without payload, payload in
                                            a blob file `payload_s3_key` + `payload_sha256`)
  PK M#<member>  SK S#<sid>#AI#<id>#REQ     AI request and its outcome
  PK M#<member>  SK S#<sid>#AI#<id>#RES#<n>  raw AI response per attempt
  PK M#<member>  SK S#<sid>#AIACTIVE        the one in-progress suggestion
  PK M#<member>  SK S#<sid>#SNAP#<seq:08d>  snapshot reference (file in DATA_LOCAL_DIR)
  PK M#<member>  SK S#<sid>#SURVEY#PRE|POST
  PK M#<member>  SK S#<sid>#METRICS
  PK M#<member>  SK S#<sid>#DISPLAY#<kind>  server-recorded display of the results/POST screens
                                            (results_shown | post_opened | comparison_shown;
                                            first write wins, contract 2.27.0)
  PK M#<member>  SK CONSENT#<consent_version>     participant consent (one per version)
  PK M#<member>  SK ONBOARDING#<consent_version>  chosen writing method (first write wins)
  PK RATE#<member> SK MIN#<yyyyMMddHHmm> | DAY#<yyyyMMdd>  AI rate counters

Events are stored as a JSON string so they come back byte-for-byte for replay
(the boto3 type layer would turn numbers into Decimal).
"""

import json
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Any

import boto3

from app.config import get_settings


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def now_dt() -> datetime:
    return datetime.now(UTC)


def iso(dt: datetime) -> str:
    """Fixed-width UTC ISO string so string comparison equals time comparison."""
    return dt.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def now_iso(offset_sec: float = 0) -> str:
    return iso(now_dt() + timedelta(seconds=offset_sec))


def pk(member_id: str) -> str:
    return f"M#{member_id}"


def meta_sk(sid: str) -> str:
    return f"S#{sid}#META"


def event_sk(sid: str, seq: int) -> str:
    return f"S#{sid}#EV#{seq:08d}"


def ai_req_sk(sid: str, suggestion_id: str) -> str:
    return f"S#{sid}#AI#{suggestion_id}#REQ"


def ai_res_sk(sid: str, suggestion_id: str, attempt: int = 1) -> str:
    return f"S#{sid}#AI#{suggestion_id}#RES#{attempt}"


def snap_sk(sid: str, seq: int) -> str:
    return f"S#{sid}#SNAP#{seq:08d}"


def aiactive_sk(sid: str) -> str:
    return f"S#{sid}#AIACTIVE"


def survey_sk(sid: str, kind: str) -> str:
    return f"S#{sid}#SURVEY#{kind}"


def metrics_sk(sid: str) -> str:
    return f"S#{sid}#METRICS"


def display_sk(sid: str, kind: str) -> str:
    return f"S#{sid}#DISPLAY#{kind}"


def consent_sk(consent_version: str) -> str:
    return f"CONSENT#{consent_version}"


def onboarding_sk(consent_version: str) -> str:
    return f"ONBOARDING#{consent_version}"


def key(member_id: str, sk: str) -> dict:
    return {"PK": {"S": pk(member_id)}, "SK": {"S": sk}}


def s(value: str) -> dict:
    return {"S": value}


def n(value: int) -> dict:
    return {"N": str(value)}


def is_cancelled(e: Exception) -> bool:
    from botocore.exceptions import ClientError

    return (
        isinstance(e, ClientError) and e.response["Error"]["Code"] == "TransactionCanceledException"
    )


def is_conflict(e: Exception) -> bool:
    """A single-item write that hit an item a transaction is writing right now. DynamoDB
    rejected the whole write, so trying it again is safe."""
    from botocore.exceptions import ClientError

    return (
        isinstance(e, ClientError) and e.response["Error"]["Code"] == "TransactionConflictException"
    )


def cancel_codes(e: Exception) -> list[str]:
    reasons = getattr(e, "response", {}).get("CancellationReasons", [])
    return [r.get("Code", "None") for r in reasons]


@lru_cache
def get_client():
    s = get_settings()
    kwargs: dict[str, Any] = {"region_name": s.aws_region}
    if s.ddb_endpoint_url:
        # DynamoDB Local accepts any credentials.
        kwargs.update(
            endpoint_url=s.ddb_endpoint_url,
            aws_access_key_id="local",
            aws_secret_access_key="local",
        )
    return boto3.client("dynamodb", **kwargs)


def table() -> str:
    return get_settings().ddb_table


def create_table_if_missing(name: str | None = None) -> bool:
    """Create the table. Returns True if it was created, False if it already existed."""
    client = get_client()
    name = name or table()
    existing = client.list_tables().get("TableNames", [])
    if name in existing:
        return False
    client.create_table(
        TableName=name,
        BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
    )
    client.get_waiter("table_exists").wait(TableName=name)
    return True


def get_item(member_id: str, sk: str) -> dict | None:
    resp = get_client().get_item(
        TableName=table(),
        Key={"PK": {"S": pk(member_id)}, "SK": {"S": sk}},
        ConsistentRead=True,
    )
    return resp.get("Item")


def query_prefix(member_id: str, prefix: str) -> list[dict]:
    client = get_client()
    items: list[dict] = []
    kwargs: dict[str, Any] = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk AND begins_with(SK, :p)",
        "ExpressionAttributeValues": {":pk": {"S": pk(member_id)}, ":p": {"S": prefix}},
        "ConsistentRead": True,
    }
    while True:
        resp = client.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            return items
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]


def query_range(member_id: str, start_sk: str, end_sk: str) -> list[dict]:
    client = get_client()
    items: list[dict] = []
    kwargs: dict[str, Any] = {
        "TableName": table(),
        "KeyConditionExpression": "PK = :pk AND SK BETWEEN :a AND :b",
        "ExpressionAttributeValues": {
            ":pk": {"S": pk(member_id)},
            ":a": {"S": start_sk},
            ":b": {"S": end_sk},
        },
        "ConsistentRead": True,
    }
    while True:
        resp = client.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            return items
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]


def committed_events(member_id: str, sid: str, after_seq: int, upto_seq: int) -> list[dict]:
    """Stored event JSON objects with after_seq < seq <= upto_seq, in seq order."""
    if upto_seq <= after_seq:
        return []
    items = query_range(member_id, event_sk(sid, after_seq + 1), event_sk(sid, upto_seq))
    return [load_event(i) for i in items]


def load_event(item: dict) -> dict:
    """Full event from an EV item, restoring an offloaded payload from the blob store."""
    import hashlib

    from app import blobs
    from app.hashing import jcs_bytes

    event = json.loads(item["event"]["S"])
    if "payload_s3_key" in item:
        payload = blobs.get_json(item["payload_s3_key"]["S"])
        if hashlib.sha256(jcs_bytes(payload)).hexdigest() != item["payload_sha256"]["S"]:
            raise RuntimeError(f"event payload blob does not match its hash: {item['SK']['S']}")
        event["payload"] = payload
    return event


def load_ai_item(item: dict) -> dict:
    """AI REQ/RES item as plain JSON with every text that went to the blob store (over 64 KB,
    blobs.text_attr) read back under its own name. The *_s3_key / *_sha256 references stay.
    Like load_event, a missing blob or a hash mismatch stops the caller (2장)."""
    import hashlib

    from app import blobs

    out = item_json(item)
    for name in list(out):
        if not name.endswith("_s3_key"):
            continue
        field = name[: -len("_s3_key")]
        text = blobs.get_json(out[name])[field]
        if hashlib.sha256(text.encode("utf-8")).hexdigest() != out.get(f"{field}_sha256"):
            raise RuntimeError(f"AI text blob does not match its hash: {item['SK']['S']} {field}")
        out[field] = text
    return out


def add_flag(member_id: str, sid: str, flag: str) -> None:
    get_client().update_item(
        TableName=table(),
        Key=key(member_id, meta_sk(sid)),
        UpdateExpression="ADD integrity_flags :f",
        ExpressionAttributeValues={":f": {"SS": [flag]}},
    )


def flags_of(meta: dict) -> list[str]:
    return sorted(meta.get("integrity_flags", {}).get("SS", []))


def opt_s(item: dict, name: str) -> str | None:
    return item[name]["S"] if name in item else None


def _attr_json(v: dict) -> Any:
    if "S" in v:
        return v["S"]
    if "N" in v:
        num = v["N"]
        return int(num) if num.lstrip("-").isdigit() else float(num)
    if "SS" in v:
        return sorted(v["SS"])
    if "BOOL" in v:
        return v["BOOL"]
    if "L" in v:
        return [_attr_json(x) for x in v["L"]]
    if "M" in v:
        return item_json(v["M"])
    return None


def item_json(item: dict) -> dict:
    """DynamoDB item as plain JSON (scripts, metrics). Lists and maps (e.g. `reopens`) too."""
    out: dict[str, Any] = {}
    for k, v in item.items():
        val = _attr_json(v)
        if val is not None:
            out[k] = val
    return out
