/**
 * reviewAI (contract 2.15.0): a review button after PRE, one answer per session and button,
 * the same request_id after a lost response, a new one after a settled failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../src/api";
import { createSession, reviewAI, survey } from "../src/session";
import type { AiRecord } from "../src/types";

// Node has no sessionStorage: a small in-memory one per test.
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  });
});
afterEach(() => vi.unstubAllGlobals());

const SOLO = { id: "solo", phase: "review" as const };
const answer = (id: string) => ({ suggestion_id: id, button_id: "solo", stage: "idea", output: "panel", original: "", proposed: "초안.", proposed_sha256: "h", base_seq: 3 });

type Reply = { status: number; body: unknown } | "network";
function stub(handlers: Record<string, Reply[]>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname.replace(/^\/api\/v1/, "");
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const reply = handlers[`${method} ${path}`]?.shift();
    if (!reply) throw new Error(`unexpected ${method} ${path}`);
    if (reply === "network") throw new TypeError("offline");
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  vi.stubGlobal("fetch", fetch);
  return calls;
}

describe("reviewAI", () => {
  it("refuses a writing button without a request", async () => {
    const calls = stub({});
    await expect(reviewAI("s1", { id: "ask" })).rejects.toThrow(/not a review button/);
    expect(calls).toHaveLength(0);
  });

  it("returns the answer the session already has", async () => {
    const record = { suggestion_id: "r1", button_id: "solo", status: "panel", phase: "review", suggestion: answer("r1") } as unknown as AiRecord;
    const calls = stub({ "GET /sessions/s1/ai": [{ status: 200, body: { requests: [record] } }] });
    expect(await reviewAI("s1", SOLO)).toEqual(answer("r1"));
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("sends the topic-only body at the final seq and reuses the id after a lost response", async () => {
    const calls = stub({
      "GET /sessions/s1/ai": [{ status: 200, body: { requests: [] } }, { status: 200, body: { requests: [] } }],
      "GET /sessions/s1": [{ status: 200, body: { last_seq: 3 } }, { status: 200, body: { last_seq: 3 } }],
      "POST /sessions/s1/ai": ["network", { status: 200, body: answer("x") }],
    });
    await expect(reviewAI("s1", SOLO)).rejects.toBeInstanceOf(NetworkError);
    expect(await reviewAI("s1", SOLO)).toEqual(answer("x"));
    const posts = calls.filter((c) => c.method === "POST").map((c) => c.body as Record<string, unknown>);
    expect(Object.keys(posts[0]).sort()).toEqual(["base_seq", "button_id", "client_id", "request_id"]);
    expect(posts[0]).toMatchObject({ button_id: "solo", base_seq: 3 });
    expect(posts[1].request_id).toBe(posts[0].request_id);
  });

  it("asks with a new id after a settled failure", async () => {
    const calls = stub({
      "GET /sessions/s1/ai": [{ status: 200, body: { requests: [] } }, { status: 200, body: { requests: [] } }],
      "GET /sessions/s1": [{ status: 200, body: { last_seq: 3 } }, { status: 200, body: { last_seq: 3 } }],
      "POST /sessions/s1/ai": [
        { status: 502, body: { error: { code: "llm_error", message: "x" } } },
        { status: 200, body: answer("y") },
      ],
    });
    await expect(reviewAI("s1", SOLO)).rejects.toBeInstanceOf(ApiError);
    await reviewAI("s1", SOLO);
    const ids = calls.filter((c) => c.method === "POST").map((c) => (c.body as { request_id: string }).request_id);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("study fields", () => {
  it("createSession sends the study versions only when given", async () => {
    const calls = stub({
      "POST /sessions": [
        { status: 200, body: { session_id: "a", status: "writing", last_seq: 0, buttons_sha256: "h" } },
        { status: 200, body: { session_id: "b", status: "writing", last_seq: 0, buttons_sha256: "h" } },
      ],
    });
    await createSession({ variant: "rubric-copyright", topic: "주제" });
    await createSession({
      variant: "rubric-copyright",
      topic: "주제",
      resultsUiVersion: "copyright-results-v1",
      studyVersions: { analysisVersion: "a-v1", rubricVersion: "r-v1", task: { version: "t-v1", text: "과제" } },
    });
    const [plain, full] = calls.map((c) => c.body as Record<string, unknown>);
    expect(Object.keys(plain)).not.toContain("task_text");
    expect(full).toMatchObject({ results_ui_version: "copyright-results-v1", analysis_version: "a-v1", rubric_version: "r-v1", task_version: "t-v1", task_text: "과제" });
  });

  it("submitPost sends solo_difference only when given", async () => {
    const calls = stub({ "POST /sessions/s1/survey/post": [{ status: 200, body: { status: "post_done" } }, { status: 200, body: { status: "post_done" } }] });
    const base = { changed: false, newPct: 40, reason: "", liked: "", disliked: "" };
    await survey.submitPost("s1", base);
    await survey.submitPost("s1", { ...base, soloDifference: 2 });
    expect(calls[0].body).not.toHaveProperty("solo_difference");
    expect(calls[1].body).toMatchObject({ solo_difference: 2 });
  });

  it("submitPost sends self_quadrant only when given; getPost reads the stored POST survey", async () => {
    const stored = { changed: false, new_pct: 40, reason: "", liked: "", disliked: "", results_shown_at: null, post_opened_at: null, changed_computed: true, self_quadrant: "aligned_low" };
    const calls = stub({
      "POST /sessions/s1/survey/post": [{ status: 200, body: { status: "post_done" } }, { status: 200, body: { status: "post_done" } }],
      "GET /sessions/s1/survey/post": [{ status: 200, body: stored }, { status: 409, body: { error: { code: "conflict", message: "m", details: { status: "revealed" } } } }],
    });
    const base = { changed: false, newPct: 40, reason: "", liked: "", disliked: "" };
    await survey.submitPost("s1", base);
    await survey.submitPost("s1", { ...base, selfQuadrant: "aligned_low" });
    expect(calls[0].body).not.toHaveProperty("self_quadrant");
    expect(calls[1].body).toMatchObject({ self_quadrant: "aligned_low" });
    expect(await survey.getPost("s1")).toEqual(stored);
    await expect(survey.getPost("s1")).rejects.toMatchObject({ status: 409, code: "conflict", details: { status: "revealed" } });
    expect(calls.slice(2).map((c) => `${c.method} ${c.path}`)).toEqual(["GET /sessions/s1/survey/post", "GET /sessions/s1/survey/post"]);
  });
});
