/**
 * Automatic Judge wait (results UI -judge-ab-v7, contract 2.28.0): `api.judgePreparation` sends the
 * server's path and body, and the mock keeps the server's rules (v7 only in local, and in the study only with the server's worker queue, the
 * JOB written at the first Chapter freeze, waiting → done at the deadline or when the JOB ends,
 * GET /metrics 409 judge_preparing while waiting, the same answer for A and B). The status codes
 * shared with the server are in contract/cases.json.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, CONTRACT_VERSION, api } from "../src/api";
import { chapterManifest } from "../src/chapter-analysis";
import {
  INDEPENDENT_JUDGE_UI_VERSION,
  INDEPENDENT_JUDGE_UI_VERSION_V7,
  usesBarDotsJudge,
  usesIndependentSurveys,
  usesJudgeWait,
  usesPilotChapterUI,
} from "../src/chapter-review";
import { errorMessage } from "../src/errors";
import { sha256Json } from "../src/hash";
import { judgeMeasurementScope, judgeProgressPercent } from "../src/judge-results";

const PROV = { type: "prov", attrs: { origin: "human", suggestion_id: null, stage: null, edited: false, after_ai: false } };
const TEXT = "가".repeat(137) + ". " + "나".repeat(137) + ". " + "다".repeat(138) + ".";
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: TEXT, marks: [PROV] }] }] };
const SEED = { question: "질문", keywords: ["변화"], intent: "의도", protocol: "keyword-chapter-v2" };
const RUBRIC = "chapter-contribution-ownership-inverse-v2";

type Env = "local" | "pilot" | "study";
type Failure = { status: number; code: string; details?: Record<string, unknown> };

async function load() {
  return await import("../src/mock");
}

async function call(method: string, path: string, body?: unknown, environment: Env = "local", variants: string[] = []) {
  const { mockRequest } = await load();
  return mockRequest(method, path, body, environment, variants) as Promise<Record<string, unknown>>;
}

async function fail(promise: Promise<unknown>): Promise<Failure> {
  try {
    await promise;
  } catch (e) {
    const { status, code, details } = e as Failure;
    return { status, code, ...(details && Object.keys(details).length ? { details } : {}) };
  }
  throw new Error("expected a failure");
}

function createBody(ui = INDEPENDENT_JUDGE_UI_VERSION_V7, consent = true) {
  return {
    variant: "junhyun-review", topic: "주제", sdk_version: "test", sdk_tree_sha256: "dev", schema_version: "1",
    review_enabled: true, submit_min_chars: 400, submit_max_chars: 700, keyword_seed: SEED,
    results_ui_version: ui, rubric_version: RUBRIC, judge_disclosure_consent: consent,
  };
}

/** A v7 session at pre_done; `reviews` saves every Chapter review after the freeze. */
async function v7Session({ freeze = true, reviews = true, environment = "local" as Env } = {}) {
  const { session_id } = await call("POST", "/sessions", createBody(), environment, ["junhyun-review"]);
  const url = `/sessions/${session_id}`;
  const clientId = crypto.randomUUID();
  await call("POST", `${url}/lease`, { client_id: clientId });
  const ev = { event_id: crypto.randomUUID(), session_id, seq: 1, ts: "2026-11-26T10:00:00.000+09:00", type: "human_input",
    payload: { steps: [{ stepType: "replace" }], chars: { inserted: TEXT.length, deleted: 0 } }, content_sha256: "c1" };
  await call("POST", `${url}/events`, { client_id: clientId, base_seq: 0, events: [ev] });
  await call("POST", `${url}/submit`, { client_id: clientId, final_seq: 1, doc: DOC, doc_sha256: sha256Json(DOC), text: TEXT });
  await call("POST", `${url}/survey/pre`, { self_pct: 50, reason: "처음 판단", author_claim: "yes" });
  const manifest = chapterManifest(DOC, 1);
  const coverage = { events_expected: 1, events_accounted: 1, ai_requests_expected: 0, ai_requests_accounted: 0, missing_ids: [] };
  const freezeBody = { manifest, evidence_schema: "chapter-evidence-v2", evidence_sha256: "c".repeat(64), coverage };
  if (freeze) await call("POST", `${url}/chapters`, freezeBody);
  if (freeze && reviews) {
    for (const { chapter_id } of manifest.chapters) {
      await call("POST", `${url}/chapter-reviews`, { chapter_id, manifest_sha256: sha256Json(manifest), rubric_version: RUBRIC,
        ratings: { content: "3", structure: "3", expression: "3", word: "3" }, ownership: 3, reason: "판단" });
    }
  }
  return { sid: String(session_id), url, freezeBody };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_JUDGE_DISCLOSURE", "1");
});

afterEach(async () => {
  (await load()).setMockJudgeDeadlineSec(300);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("v7 constants", () => {
  it("is a v6-style independent bar-dots Judge UI with its own measurement cohort", () => {
    expect(usesJudgeWait(INDEPENDENT_JUDGE_UI_VERSION_V7)).toBe(true);
    expect(usesJudgeWait(INDEPENDENT_JUDGE_UI_VERSION)).toBe(false);
    for (const check of [usesIndependentSurveys, usesBarDotsJudge, usesPilotChapterUI]) {
      expect(check(INDEPENDENT_JUDGE_UI_VERSION_V7)).toBe(true);
    }
    const scope = "chapter-judge-disclosure-ab-v4#study#main";
    expect(judgeMeasurementScope(scope, INDEPENDENT_JUDGE_UI_VERSION)).toBe(scope + "#independent-post-v6");
    expect(judgeMeasurementScope(scope, INDEPENDENT_JUDGE_UI_VERSION_V7)).toBe(scope + "#independent-post-v7-wait");
    expect(errorMessage(new ApiError(409, "judge_preparing", "x"))).toBe("결과를 준비하는 중이에요. 잠시 뒤 다시 확인해 주세요.");
  });
});

describe("api.judgePreparation", () => {
  it("POSTs {} to /judge-preparation with the contract header and the signal", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ status: "waiting", deadline_at: "2026-11-26T01:05:00.000Z" }), { status: 200 });
    }));
    const controller = new AbortController();
    await expect(api.judgePreparation("sid-1", controller.signal)).resolves.toEqual({ status: "waiting", deadline_at: "2026-11-26T01:05:00.000Z" });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe("/api/v1/sessions/sid-1/judge-preparation");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({});
    expect((calls[0].init?.headers as Record<string, string>)["X-Contract-Version"]).toBe(CONTRACT_VERSION);
    expect(CONTRACT_VERSION).toBe("2.28.0");
    expect(calls[0].init?.signal).toBe(controller.signal);
  });

  it("rethrows an abort instead of calling it a network error", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return new Response("{}");
    }));
    const controller = new AbortController();
    controller.abort();
    await expect(api.judgePreparation("sid-1", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("goes to the mock in mock mode and honours an aborted signal", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_AI_MODE", "mock");
    const fresh = await import("../src/api");
    const controller = new AbortController();
    controller.abort();
    await expect(fresh.api.judgePreparation("unknown", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(fresh.api.judgePreparation("unknown")).rejects.toMatchObject({ status: 404, code: "not_found" });
    vi.resetModules();
  });
});

// (C, N) -> progress_percent. Server tests/test_judge_job.py PROGRESS_TABLE checks the same rows.
const PROGRESS_TABLE: [number, number, number][] = [
  [0, 1, 0], [1, 1, 50], [1, 2, 33], [2, 2, 67], [1, 3, 25], [3, 3, 75],
  [1, 7, 13], [5, 7, 63], [9, 3, 75], [199, 199, 99],
];

describe("judgeProgressPercent", () => {
  it.each(PROGRESS_TABLE)("C=%i of N=%i -> %i", (c, n, expected) => {
    expect(judgeProgressPercent(c, n)).toBe(expected);
  });

  it("needs a Chapter", () => {
    expect(() => judgeProgressPercent(0, 0)).toThrow();
  });
});

describe("mock: who gets v7", () => {
  it("starts v7 in local, never in the pilot or the default study, and only with consent and the build flag", async () => {
    expect(await call("POST", "/sessions", createBody())).toHaveProperty("session_id");
    // The study takes v7 only with the server's JUDGE_ENQUEUE_ENABLED (off by default, not modelled here); v6 stays.
    expect(await fail(call("POST", "/sessions", createBody(), "study", ["junhyun-review"]))).toEqual({ status: 400, code: "invalid_request", details: { rule: "judge_disabled" } });
    expect(await call("POST", "/sessions", createBody(INDEPENDENT_JUDGE_UI_VERSION), "study", ["junhyun-review"])).toHaveProperty("session_id");
    for (const preview of ["", "1"]) {
      vi.stubEnv("NEXT_PUBLIC_PREVIEW", preview);
      expect(await fail(call("POST", "/sessions", createBody(), "pilot"))).toEqual({ status: 400, code: "invalid_request", details: { rule: "judge_disabled" } });
      // The v6 A/B stays available in the pilot preview (the plain pilot needs a server switch the mock does not model).
      if (preview) expect(await call("POST", "/sessions", createBody(INDEPENDENT_JUDGE_UI_VERSION), "pilot")).toHaveProperty("session_id");
    }
    vi.stubEnv("NEXT_PUBLIC_PREVIEW", "");
    expect(await fail(call("POST", "/sessions", createBody(INDEPENDENT_JUDGE_UI_VERSION_V7, false)))).toEqual({ status: 400, code: "invalid_request", details: { rule: "judge_consent" } });
    vi.stubEnv("NEXT_PUBLIC_JUDGE_DISCLOSURE", "0");
    expect(await fail(call("POST", "/sessions", createBody()))).toEqual({ status: 400, code: "invalid_request", details: { rule: "judge_disabled" } });
  });
});

describe("mock: the wait", () => {
  it("waits until the JOB ends, then serves the results; a retried freeze keeps the JOB", async () => {
    const { endMockJudgeJob } = await load();
    const { sid, url, freezeBody } = await v7Session();
    const waiting = await call("POST", `${url}/judge-preparation`, {});
    expect(Object.keys(waiting)).toEqual(["status", "deadline_at", "progress_percent"]);
    expect(waiting.progress_percent).toBe(0);
    expect(waiting.status).toBe("waiting");
    const deadline = Date.parse(String(waiting.deadline_at));
    expect(deadline - Date.now()).toBeGreaterThan(290_000);
    expect(await fail(call("GET", `${url}/metrics`))).toEqual({ status: 409, code: "judge_preparing" });
    expect((await call("GET", url)).results_locked_by).toEqual([]);  // the gate itself is unchanged
    await call("POST", `${url}/chapters`, freezeBody);  // retry: same receipt, same JOB
    expect((await call("POST", `${url}/judge-preparation`, {})).deadline_at).toBe(waiting.deadline_at);
    endMockJudgeJob(sid, "published");
    endMockJudgeJob(sid, "closed");  // the first end wins
    expect(await call("POST", `${url}/judge-preparation`, {})).toEqual({ status: "done" });
    expect(await call("GET", `${url}/metrics`)).toHaveProperty("verification");
    expect((await call("GET", url)).status).toBe("revealed");
    expect(await call("POST", `${url}/judge-preparation`, {})).toEqual({ status: "done" });
  });

  it("closes at the deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-11-26T01:00:00.000Z");
    vi.setSystemTime(start);
    const { url } = await v7Session();
    expect(await call("POST", `${url}/judge-preparation`, {})).toEqual({ status: "waiting", deadline_at: "2026-11-26T01:05:00.000Z", progress_percent: 0 });
    vi.setSystemTime(new Date(start.getTime() + 300_000));
    expect(await call("POST", `${url}/judge-preparation`, {})).toEqual({ status: "done" });
    expect(await call("GET", `${url}/metrics`)).toHaveProperty("verification");
  });

  it("raises progress_percent per Chapter with a validated evaluation; done has none", async () => {
    const { markMockJudgeChapterValidated, endMockJudgeJob } = await load();
    const { sid, url, freezeBody } = await v7Session();
    const ids = freezeBody.manifest.chapters.map((c) => c.chapter_id);
    const n = ids.length;
    expect(n).toBeGreaterThanOrEqual(2);
    const progress = async () => (await call("POST", `${url}/judge-preparation`, {})).progress_percent;
    expect(await progress()).toBe(0);
    markMockJudgeChapterValidated(sid, ids[0]);
    expect(await progress()).toBe(judgeProgressPercent(1, n));
    markMockJudgeChapterValidated(sid, ids[0]);  // a Chapter counts once
    expect(await progress()).toBe(judgeProgressPercent(1, n));
    for (const id of ids) markMockJudgeChapterValidated(sid, id);
    expect(await progress()).toBe(judgeProgressPercent(n, n));
    expect(await progress()).toBeLessThan(100);
    expect(() => markMockJudgeChapterValidated(sid, "nope")).toThrow();
    endMockJudgeJob(sid, "published");
    expect(await call("POST", `${url}/judge-preparation`, {})).toEqual({ status: "done" });
  });

  it("is done at once with a zero deadline (setMockJudgeDeadlineSec)", async () => {
    (await load()).setMockJudgeDeadlineSec(0);
    const { url } = await v7Session();
    expect(await call("POST", `${url}/judge-preparation`, {})).toEqual({ status: "done" });
  });

  it("follows the server's order of checks", async () => {
    const plain = await call("POST", "/sessions", { variant: "_template", topic: "주제", sdk_version: "t", sdk_tree_sha256: "dev", schema_version: "1" });
    expect(await fail(call("POST", `/sessions/${plain.session_id}/judge-preparation`, {}))).toEqual({ status: 409, code: "wrong_protocol" });
    expect(await fail(call("POST", "/sessions/unknown/judge-preparation", { arm: "B" }))).toEqual({ status: 400, code: "invalid_request" });
    expect(await fail(call("POST", "/sessions/unknown/judge-preparation", {}))).toEqual({ status: 404, code: "not_found" });
    const unfrozen = await v7Session({ freeze: false });
    const locked = { status: 409, code: "review_required", details: { locked_by: ["chapter_review"] } };
    expect(await fail(call("POST", `${unfrozen.url}/judge-preparation`, {}))).toEqual(locked);
    const unrated = await v7Session({ reviews: false });
    expect(await fail(call("POST", `${unrated.url}/judge-preparation`, {}))).toEqual(locked);
    expect(await fail(call("GET", `${unrated.url}/metrics`))).toEqual(locked);
  });

  it("answers A and B with the same body", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T02:00:00.000Z"));
    const seen: Record<string, unknown[]> = {};
    for (const [arm, random] of [["A", 0.25], ["B", 0.75]] as const) {
      vi.resetModules();
      vi.spyOn(Math, "random").mockReturnValue(random);
      const { url } = await v7Session();
      const metrics = await fail(call("GET", `${url}/metrics`));
      seen[arm] = [await call("POST", `${url}/judge-preparation`, {}), metrics];
      vi.restoreAllMocks();
    }
    expect(seen.A).toEqual(seen.B);
    vi.resetModules();
  });
});
