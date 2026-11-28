"""Judge model comparison (#106), step 2: one Converse call per packet x model x {plain, structured}, no retry.

server/backend/에서 (팀장 aws login 자격 증명):
  eval "$(aws configure export-credentials --format env)"
  uv run python -I ../../editor/scripts/experiments/judge-model-compare/call-models.py <dir> [model:mode ...]
"""
import json, sys, time, threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import boto3
from botocore.config import Config

S = Path(sys.argv[1]); only = sys.argv[2:]  # S holds packets.json; calls.jsonl is appended there. Optional filter "model:mode"
data = json.loads((S / "packets.json").read_text())
MODELS = {
    "nova-2-lite": ("global.amazon.nova-2-lite-v1:0", "ap-northeast-2"),
    "deepseek-v3.2": ("deepseek.v3.2", "us-east-1"),
    "gpt-oss-120b": ("openai.gpt-oss-120b-1:0", "us-east-1"),
    "gpt-oss-20b": ("openai.gpt-oss-20b-1:0", "us-east-1"),
    "qwen3-32b": ("qwen.qwen3-32b-v1:0", "us-east-1"),
}
DIMS = ["content", "structure", "expression", "word"]
NULLABLE = {"type": ["string", "null"]}
SCHEMA = {"type": "object", "additionalProperties": False, "required": ["ratings", "rationale"], "properties": {
    "ratings": {"type": "object", "additionalProperties": False, "required": DIMS,
                "properties": {d: {"type": "string", "enum": ["1", "2", "3", "4", "5", "uncertain", "not_applicable"]} for d in DIMS}},
    "rationale": {"type": "object", "additionalProperties": False, "required": DIMS, "properties": {d: {
        "type": "object", "additionalProperties": False, "required": ["evidence_id", "quote", "explanation"],
        "properties": {"evidence_id": NULLABLE, "quote": NULLABLE, "explanation": {"type": "string"}}} for d in DIMS}}}}
OUT = S / "calls.jsonl"; lock = threading.Lock()
clients = {}
def client(region):
    if region not in clients:
        clients[region] = boto3.client("bedrock-runtime", region_name=region,
            config=Config(read_timeout=150, connect_timeout=10, retries={"max_attempts": 1, "mode": "standard"}))
    return clients[region]

def call(model, mode, pk):
    mid, region = MODELS[model]
    req = dict(modelId=mid, system=[{"text": data["system"]}],
               messages=[{"role": "user", "content": [{"text": pk["packet_json"]}]}],
               inferenceConfig={"temperature": 0, "maxTokens": 2048})
    if mode == "structured":
        req["outputConfig"] = {"textFormat": {"type": "json_schema", "structure": {"jsonSchema": {
            "schema": json.dumps(SCHEMA), "name": "chapter_judgment", "description": "Chapter contribution judgment"}}}}
    t0 = time.time(); rec = {"model": model, "mode": mode, "sid": pk["sid"], "unit_id": pk["unit_id"]}
    try:
        r = client(region).converse(**req)
        blocks = r["output"]["message"]["content"]
        rec.update(text="".join(b.get("text", "") for b in blocks), reasoning=any("reasoningContent" in b for b in blocks),
                   stop=r.get("stopReason"), usage=r.get("usage", {}), latency_ms=r.get("metrics", {}).get("latencyMs"))
    except Exception as e:
        rec.update(error=type(e).__name__, error_code=getattr(e, "response", {}).get("Error", {}).get("Code"),
                   error_msg=str(e)[:300])
    rec["wall_s"] = round(time.time() - t0, 2)
    with lock:
        with OUT.open("a") as f: f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return rec

jobs = [(m, mode, pk) for m in MODELS for mode in ("plain", "structured") for pk in data["packets"]
        if not only or f"{m}:{mode}" in only]
# Warm each structured schema once per model first (grammar compile up to ~90 s), recorded separately.
print("calls", len(jobs), flush=True)
with ThreadPoolExecutor(max_workers=8) as ex:
    for r in ex.map(lambda j: call(*j), jobs):
        print(r["model"], r["mode"], r["unit_id"][-3:], r.get("error") or r.get("stop"), r["wall_s"], flush=True)
