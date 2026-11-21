/**
 * Mock review buttons (contract 2.15.0): the same answer as the server mock
 * (server tests/test_review_phase.py SOLO_TEXT), the phase on GET /ai, and review requests
 * left out of the metrics. Status codes are in contract/cases.json.
 */
import { describe, expect, it, vi } from "vitest";
import { sha256Json } from "../src/hash";
import { mockRequest } from "../src/mock";
import type { AiRecord } from "../src/types";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BUTTONS = JSON.stringify([
    { id: "ask", label: "AI에게 묻기", stage: "idea", input: "document", output: "panel", instruction: true },
    { id: "solo", label: "AI 혼자 쓴 글", stage: "idea", input: "topic", output: "panel", phase: "review" },
  ]);
});

const SOLO_TEXT =
  "[mock] 비 오는 날에 대한 짧은 이야기. 누군가와 이 이야기를 나누고 싶어졌다. " +
  "결국 중요한 것은 끝까지 해 보는 마음이었다. 그 순간 마음 한쪽이 조용히 가벼워졌다.";

describe("mock review button", () => {
  it("answers after PRE like the server mock, marked as review and left out of the metrics", async () => {
    const { session_id } = (await mockRequest("POST", "/sessions", { topic: "비 오는 날", variant: "rubric-copyright" })) as { session_id: string };
    const url = `/sessions/${session_id}`;
    await mockRequest("POST", `${url}/lease`, { client_id: "c" });
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(150) }] }] };
    await mockRequest("POST", `${url}/submit`, { client_id: "c", final_seq: 0, doc, doc_sha256: sha256Json(doc), text: "글" });
    await mockRequest("POST", `${url}/survey/pre`, { self_pct: 50, reason: "r" });
    const answer = (await mockRequest("POST", `${url}/ai`, { request_id: crypto.randomUUID(), client_id: "c", button_id: "solo", base_seq: 0 })) as { proposed: string; output: string };
    expect(answer).toMatchObject({ proposed: SOLO_TEXT, output: "panel" });
    const { requests } = (await mockRequest("GET", `${url}/ai`)) as { requests: AiRecord[] };
    expect(requests.map((r) => r.phase)).toEqual(["review"]);
    const metrics = (await mockRequest("GET", `${url}/metrics`)) as { ai_suggestions: { requested: number } };
    expect(metrics.ai_suggestions.requested).toBe(0);
  });
});
