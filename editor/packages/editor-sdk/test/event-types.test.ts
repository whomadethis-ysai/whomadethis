import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mockRequest } from "../src/mock";
import { TEXT_REVISION } from "../src/review";
import { CUSTOM_EVENT_TYPE, DOC_CHANGING, EVENT_TYPES } from "../src/types";
import { eventContentHash } from "../src/hash";

describe("event types", () => {
  it("match the fixture the server also checks (server/backend/tests/test_event_types.py)", () => {
    const fixture = JSON.parse(readFileSync(`${process.cwd()}/test/fixtures/event-types.json`, "utf8"));
    expect([...EVENT_TYPES]).toEqual(fixture.types);
    expect([...DOC_CHANGING].sort()).toEqual([...fixture.doc_changing].sort());
    expect([...TEXT_REVISION].sort()).toEqual([...fixture.text_revision].sort());
    expect(CUSTOM_EVENT_TYPE.source).toBe(fixture.custom_pattern);
  });

  it("mock rejects an unknown type like the server and accepts x_<name>", async () => {
    const { session_id: sid } = (await mockRequest("POST", "/sessions", { variant: "_template", topic: "주제" })) as { session_id: string };
    const ev = (seq: number, type: string) => {
      const e = { event_id: crypto.randomUUID(), session_id: sid, seq, ts: new Date().toISOString(), type, payload: {} };
      return { ...e, content_sha256: eventContentHash(e as never) };
    };
    await expect(mockRequest("POST", `/sessions/${sid}/events`, { base_seq: 0, events: [ev(1, "human_typo")] }))
      .rejects.toMatchObject({ status: 400, code: "invalid_request" });
    await expect(mockRequest("POST", `/sessions/${sid}/events`, { base_seq: 0, events: [ev(1, "x_my_metric")] }))
      .resolves.toEqual({ last_seq: 1 });
  });
});
