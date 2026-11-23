/**
 * Mock review buttons (contract 2.15.0): the same answer as the server mock
 * (server tests/test_review_phase.py SOLO_TEXT), the phase on GET /ai, and review requests
 * left out of the metrics. Status codes are in contract/cases.json.
 */
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { publicButtonsJson } from "../build/buttons-env.mjs";
import { INSTRUCTION_REFUSAL } from "../src/answer-parts";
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

  it("refuses a request with the mock marker like the server mock (MOCK_REFUSE_MARKER)", async () => {
    const { session_id } = (await mockRequest("POST", "/sessions", { topic: "비 오는 날", variant: "rubric-copyright" })) as { session_id: string };
    const url = `/sessions/${session_id}`;
    await mockRequest("POST", `${url}/lease`, { client_id: "c" });
    const ask = (instruction: string) =>
      mockRequest("POST", `${url}/ai`, { request_id: crypto.randomUUID(), client_id: "c", button_id: "ask", base_seq: 0, document: "", instruction }) as Promise<{ proposed: string }>;
    expect((await ask("[mock-refuse] 날씨 알려 줘")).proposed).toBe(INSTRUCTION_REFUSAL);
    expect((await ask("첫 문장을 제안해 줘")).proposed).not.toBe(INSTRUCTION_REFUSAL);
  });
});

describe("rubric-copyright buttons.yaml in mock mode (contract 2.19.0)", () => {
  it("keeps the solo review button public without its prompt, {{text_chars}}, {{instructions}} or {{form}}", () => {
    const json = publicButtonsJson(join(__dirname, "../../../variants/rubric-copyright"));
    const buttons = JSON.parse(json) as Record<string, unknown>[];
    expect(buttons.find((b) => b.id === "solo")).toEqual({ id: "solo", label: "AI 혼자 쓴 글", stage: "idea", input: "topic", output: "panel", phase: "review" });
    expect(json).not.toContain("prompt");
    expect(json).not.toContain("text_chars");
    expect(json).not.toContain("instructions");
    expect(json).not.toContain("{{form}}");
    expect(json).not.toContain("참가자 글의 형식");
  });
});

describe("mock POST self_quadrant and GET survey/post (contract 2.16.0)", () => {
  async function revealed() {
    const { session_id } = (await mockRequest("POST", "/sessions", { topic: "주제", variant: "rubric-copyright" })) as { session_id: string };
    const url = `/sessions/${session_id}`;
    await mockRequest("POST", `${url}/lease`, { client_id: "c" });
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(150) }] }] };
    await mockRequest("POST", `${url}/submit`, { client_id: "c", final_seq: 0, doc, doc_sha256: sha256Json(doc), text: "글" });
    await mockRequest("POST", `${url}/survey/pre`, { self_pct: 50, reason: "r", registration_guess: "partial", ownership: 4 });
    await mockRequest("GET", `${url}/metrics`, undefined);
    return url;
  }
  const POST = { changed: false, new_pct: 40, reason: "", liked: "", disliked: "" };

  it("stores the POST survey like the server and returns it only after POST", async () => {
    const url = await revealed();
    await expect(mockRequest("GET", `${url}/survey/post`, undefined)).rejects.toMatchObject({ status: 409, code: "conflict", details: { status: "revealed" } });
    await mockRequest("POST", `${url}/survey/post`, { ...POST, ownership: 3, registration_guess: "partial", self_quadrant: "under_attribution" });
    const stored = await mockRequest("GET", `${url}/survey/post`, undefined);
    // Same fields as the server's survey JSON (server tests/test_review_phase.py).
    expect(stored).toEqual({
      ...POST, results_shown_at: null, post_opened_at: null, registration_guess: "partial", ownership: 3,
      self_quadrant: "under_attribution", changed_computed: true, registration_guess_changed_computed: false, ownership_changed_computed: true,
    });
  });

  it("leaves self_quadrant out when not sent, and refuses unknown values and PRE", async () => {
    const url = await revealed();
    for (const bad of ["over", 1, true, ""]) {
      await expect(mockRequest("POST", `${url}/survey/post`, { ...POST, self_quadrant: bad })).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    }
    await mockRequest("POST", `${url}/survey/post`, POST);
    expect(await mockRequest("GET", `${url}/survey/post`, undefined)).not.toHaveProperty("self_quadrant");
    await expect(mockRequest("GET", "/sessions/nope/survey/post", undefined)).rejects.toMatchObject({ status: 404 });
  });
});
