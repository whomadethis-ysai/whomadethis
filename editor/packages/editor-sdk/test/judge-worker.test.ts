import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Json } from "../src/hash";
import { DEFAULT_SETTINGS } from "../src/offline/judge-contract";
import { MAX_MESSAGE_BYTES, parseStart, slotId, WORKER_PROTOCOL } from "../tools/judge-worker-protocol";

const scenarios: {name:string; calls:number; extra:number; succeeded:number}[] =
  readFileSync(new URL("../../../../contract/judge-worker/scenarios.jsonl", import.meta.url), "utf8")
    .trim().split("\n").map(line => JSON.parse(line));

describe("judge-worker-ipc-v1", () => {
  const valid = {
    op:"start", protocol:WORKER_PROTOCOL, export_dir:"/tmp/export",
    member:"synthetic-member", sid:"12345678-1234-1234-1234-123456789abc",
    manifest_sha256:"a".repeat(64), run_id:"jw-" + "b".repeat(24), settings:DEFAULT_SETTINGS,
    slot_max_tries:2, per_model_concurrency:2, mode:"mock", prices:[], used_tries:{}, prior_calls:[],
  };

  it("accepts the shell's start envelope and CALL key components", () => {
    expect(parseStart(valid)).toEqual(valid);
    expect(slotId({unit_id:"U:C01", model_key:"nova", repeat_index:2})).toBe("U:C01#nova#2");
    expect(MAX_MESSAGE_BYTES).toBe(1_000_000);
    for (const lanes of [1, 2, 5, 8]) expect(parseStart({...valid, per_model_concurrency:lanes}).per_model_concurrency).toBe(lanes);
  });

  it.each([
    {protocol:"judge-worker-ipc-v2"}, {op:"reply"}, {member:"../member"}, {sid:"../session"},
    {run_id:"manual-run"}, {manifest_sha256:"A".repeat(64)}, {slot_max_tries:3},
    {per_model_concurrency:0}, {per_model_concurrency:9}, {per_model_concurrency:2.5}, {per_model_concurrency:"2"}, {used_tries:[]}, {mode:"live"},
  ])("rejects a malformed start envelope %o", override => {
    expect(() => parseStart({...valid, ...override})).toThrow("invalid_start");
  });

  it.each(scenarios)("shares the five-Chapter call ceilings for $name", ({calls, extra, succeeded}) => {
    expect(calls).toBeLessThanOrEqual(40);
    expect(extra).toBeLessThanOrEqual(20);
    expect(succeeded).toBeLessThanOrEqual(20);
    expect(calls - extra).toBeLessThanOrEqual(21); // includes a possible technical retry
  });

  it("seals a zero-success result with the canonical empty import", () => {
    expect(sha256Json([])).toBe("4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945");
  });
});
