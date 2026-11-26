/**
 * Server-recorded displays and client build info (contract 2.27.0): the SDK call and helper send
 * the server's path and body once per session and kind, the mock keeps the server's rules (shape,
 * status, first write wins with `differs`, 8 KB summary), and the export side applies the exposure
 * rule. Status codes shared with the server are in contract/cases.json.
 */
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { displaySummary, recordDisplay, resetDisplayRecords } from "../src/display";
import { displayRecordsFromExport, exposureTiming } from "../src/exposure";
import { canonicalBytes, sha256Json } from "../src/hash";
import { mockRequest } from "../src/mock";
import { DISPLAY_SUMMARY_MAX_BYTES } from "../src/types";

const VERSION = "rubric-copyright-results-v9";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetDisplayRecords();
});

function stub(replies: (() => Response)[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  let i = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const reply = replies[Math.min(i++, replies.length - 1)];
    return reply();
  }));
  return calls;
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const RECORD = { kind: "results_shown", results_ui_version: VERSION, shown_at: "2026-11-25T01:00:00Z", summary_sha256: "a".repeat(64), differs: false };

describe("api.recordDisplay and recordDisplay", () => {
  it("POSTs /sessions/{sid}/display with kind, version and summary", async () => {
    const calls = stub([json(RECORD)]);
    await expect(api.recordDisplay("s1", { kind: "results_shown", results_ui_version: VERSION, summary: { range_min_pct: 40 } })).resolves.toEqual(RECORD);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(new URL(calls[0].url).pathname).toBe("/api/v1/sessions/s1/display");
    expect(calls[0].body).toEqual({ kind: "results_shown", results_ui_version: VERSION, summary: { range_min_pct: 40 } });
  });

  it("sends once per session, kind and summary in a page, and again for a new summary", async () => {
    const calls = stub([json(RECORD), json({ ...RECORD, repeat: true, differs: true })]);
    const [a, b] = await Promise.all([
      recordDisplay("s1", "results_shown", { resultsUiVersion: VERSION, summary: { x: 1 } }),
      recordDisplay("s1", "results_shown", { resultsUiVersion: VERSION, summary: { x: 1 } }),
    ]);
    expect(a).toEqual(RECORD);
    expect(b).toBe(a);
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ kind: "results_shown", results_ui_version: VERSION, summary: { x: 1 }, sdk_tree_sha256: "dev" });
    // The values shown after a retry: sent too, so the server can count the later view.
    const later = await recordDisplay("s1", "results_shown", { resultsUiVersion: VERSION, summary: { x: 2 } });
    expect(later).toMatchObject({ repeat: true, differs: true });
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toMatchObject({ summary: { x: 2 } });
  });

  it("names the build that draws the screen", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_BUILD_GIT_SHA", "1".repeat(40));
    vi.stubEnv("NEXT_PUBLIC_VARIANT_TREE_SHA256", "2".repeat(64));
    vi.stubEnv("NEXT_PUBLIC_SDK_TREE_SHA256", "3".repeat(64));
    const calls = stub([json(RECORD)]);
    const fresh = await import("../src/display");
    await fresh.recordDisplay("s1", "post_opened", { resultsUiVersion: VERSION });
    expect(calls[0].body).toEqual({
      kind: "post_opened",
      results_ui_version: VERSION,
      build_git_sha: "1".repeat(40),
      variant_tree_sha256: "2".repeat(64),
      sdk_tree_sha256: "3".repeat(64),
    });
  });

  it("reads the stored results UI version when none is given", async () => {
    const calls = stub([json({ status: "revealed", results_ui_version: VERSION }), json({ ...RECORD, kind: "post_opened", summary_sha256: null })]);
    await recordDisplay("s1", "post_opened");
    expect(calls.map((c) => [c.method, new URL(c.url).pathname + new URL(c.url).search])).toEqual([
      ["GET", "/api/v1/sessions/s1?include_results_ui_version=true"],
      ["POST", "/api/v1/sessions/s1/display"],
    ]);
    expect(calls[1].body).toEqual({ kind: "post_opened", results_ui_version: VERSION, sdk_tree_sha256: "dev" });
  });

  it("retries a failed version read like the POST", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    let n = 0;
    const paths: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      paths.push(new URL(url).pathname);
      if (n++ === 0) throw new TypeError("offline");
      if (n === 2) return new Response(JSON.stringify({ status: "revealed", results_ui_version: VERSION }), { status: 200 });
      return new Response(JSON.stringify({ ...RECORD, kind: "post_opened" }), { status: 200 });
    }));
    const p = recordDisplay("s1", "post_opened");
    await vi.advanceTimersByTimeAsync(1500);
    await expect(p).resolves.toMatchObject({ kind: "post_opened" });
    expect(paths).toEqual(["/api/v1/sessions/s1", "/api/v1/sessions/s1", "/api/v1/sessions/s1/display"]);
    vi.useRealTimers();
  });

  it("records nothing for a session without a results UI version", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const calls = stub([json({ status: "revealed" })]);
    await expect(recordDisplay("s1", "post_opened")).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    warn.mockRestore();
  });

  it("never throws on a refusal, and asks again on a later call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const calls = stub([json({ error: { code: "conflict", message: "x", details: { status: "pre_done" } } }, 409), json(RECORD)]);
    await expect(recordDisplay("s1", "results_shown", { resultsUiVersion: VERSION })).resolves.toBeNull();
    await expect(recordDisplay("s1", "results_shown", { resultsUiVersion: VERSION })).resolves.toEqual(RECORD);
    expect(calls).toHaveLength(2);
    warn.mockRestore();
  });

  it("retries a network failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      if (n++ === 0) throw new TypeError("offline");
      return new Response(JSON.stringify(RECORD), { status: 200 });
    }));
    const p = recordDisplay("s1", "results_shown", { resultsUiVersion: VERSION });
    await vi.advanceTimersByTimeAsync(1500);
    await expect(p).resolves.toEqual(RECORD);
    expect(n).toBe(2);
    vi.useRealTimers();
  });

  it("takes a summary only with results_shown", () => {
    expect(() => recordDisplay("s1", "post_opened", { resultsUiVersion: VERSION, summary: {} })).toThrow();
  });

  it("marks an oversized summary as left out instead of cutting it", () => {
    const big = { text: "가".repeat(3000) };
    expect(canonicalBytes(big)).toBeGreaterThan(DISPLAY_SUMMARY_MAX_BYTES);
    expect(displaySummary(big)).toEqual({ summary_omitted: "too_large", canonical_bytes: canonicalBytes(big) });
    expect(displaySummary({ a: 1 })).toEqual({ a: 1 });
  });
});

describe("createSession client build info", () => {
  async function created(env: Record<string, string>) {
    vi.resetModules();
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const calls = stub([json({ session_id: "s1", status: "writing", last_seq: 0, buttons_sha256: "b" })]);
    const { createSession } = await import("../src/session");
    await createSession({ variant: "_template", topic: "주제" });
    return calls[0].body as Record<string, unknown>;
  }

  it("sends build_git_sha and variant_tree_sha256 from the build", async () => {
    const body = await created({ NEXT_PUBLIC_BUILD_GIT_SHA: "1".repeat(40), NEXT_PUBLIC_VARIANT_TREE_SHA256: "2".repeat(64) });
    expect(body).toMatchObject({ build_git_sha: "1".repeat(40), variant_tree_sha256: "2".repeat(64) });
  });

  it("sends neither without them (dev server, plain next build)", async () => {
    const body = await created({});
    expect(body).not.toHaveProperty("build_git_sha");
    expect(body).not.toHaveProperty("variant_tree_sha256");
  });
});

describe("mock POST /sessions/{sid}/display", () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ["setTimeout"] }); });
  afterAll(() => { vi.useRealTimers(); });

  async function call(method: string, path: string, body?: unknown) {
    const settled = mockRequest(method, path, body ?? {}).then(
      (r) => ({ status: 200, code: null as string | null, body: r as Record<string, unknown>, details: {} as Record<string, unknown> }),
      (e: { status: number; code: string; details?: Record<string, unknown> }) => ({ status: e.status, code: e.code, body: null, details: e.details ?? {} }),
    );
    await vi.advanceTimersByTimeAsync(200);
    return settled;
  }
  async function ok(method: string, path: string, body?: unknown) {
    const r = await call(method, path, body);
    expect(r, `${method} ${path}`).toMatchObject({ status: 200 });
    return r.body!;
  }
  /** _template session: submitted, PRE saved and, unless stopAt, results served (revealed). */
  async function session(stopAt?: "submitted" | "pre_done") {
    const { session_id } = await ok("POST", "/sessions", { variant: "_template", topic: "주제", sdk_version: "t", sdk_tree_sha256: "dev", schema_version: "1" });
    const url = `/sessions/${session_id}`;
    const clientId = crypto.randomUUID();
    await ok("POST", `${url}/lease`, { client_id: clientId });
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(150) }] }] };
    await ok("POST", `${url}/submit`, { client_id: clientId, final_seq: 0, doc, doc_sha256: sha256Json(doc), text: "글" });
    if (stopAt === "submitted") return url;
    await ok("POST", `${url}/survey/pre`, { self_pct: 50, reason: "판단" });
    if (stopAt === "pre_done") return url;
    await ok("GET", `${url}/metrics`);
    return url;
  }

  it("keeps the first record per kind and flags a different repeat", async () => {
    const url = await session();
    const first = await ok("POST", `${url}/display`, { kind: "results_shown", results_ui_version: VERSION, summary: { range_min_pct: 40 } });
    expect(first).toMatchObject({ kind: "results_shown", results_ui_version: VERSION, summary_sha256: sha256Json({ range_min_pct: 40 }), repeat: false, differs: false });
    expect(typeof first.shown_at).toBe("string");
    await vi.advanceTimersByTimeAsync(5000);
    const same = await ok("POST", `${url}/display`, { kind: "results_shown", results_ui_version: VERSION, summary: { range_min_pct: 40 } });
    expect(same).toMatchObject({ shown_at: first.shown_at, repeat: true, differs: false });
    const other = await ok("POST", `${url}/display`, { kind: "results_shown", results_ui_version: VERSION, summary: { range_min_pct: 99 } });
    expect(other).toMatchObject({ shown_at: first.shown_at, summary_sha256: first.summary_sha256, summary: { range_min_pct: 40 }, differs: true });
    const opened = await ok("POST", `${url}/display`, { kind: "post_opened", results_ui_version: VERSION });
    expect(opened).toMatchObject({ kind: "post_opened", summary_sha256: null, differs: false });
  });

  it("refuses the wrong status with 409 conflict and details.status", async () => {
    const url = await session("pre_done");
    expect(await call("POST", `${url}/display`, { kind: "results_shown", results_ui_version: VERSION })).toMatchObject({ status: 409, code: "conflict", details: { status: "pre_done" } });
    const revealed = await session();
    expect(await call("POST", `${revealed}/display`, { kind: "comparison_shown", results_ui_version: VERSION })).toMatchObject({ status: 409, code: "conflict", details: { status: "revealed", kind: "comparison_shown" } });
  });

  it("gives the server's details.rule for every summary rule", async () => {
    const url = await session();
    const body = { kind: "results_shown", results_ui_version: VERSION };
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      [{ ...body, summary_sha256: "0".repeat(64) }, { rule: "summary_sha256_without_summary" }],
      [{ ...body, kind: "post_opened", summary: { a: 1 } }, { rule: "summary_not_allowed", kind: "post_opened" }],
      [{ ...body, summary: { n: 2 ** 60 } }, { rule: "summary_not_canonical" }],
      [{ ...body, summary: { text: "가".repeat(3000) } }, { rule: "summary_too_large", max_bytes: DISPLAY_SUMMARY_MAX_BYTES, bytes: canonicalBytes({ text: "가".repeat(3000) }) }],
      [{ ...body, summary: { a: 1 }, summary_sha256: "0".repeat(64) }, { rule: "summary_sha256_mismatch", summary_sha256: sha256Json({ a: 1 }) }],
    ];
    for (const [b, details] of cases) {
      expect(await call("POST", `${url}/display`, b), details.rule as string).toEqual({ status: 400, code: "invalid_request", body: null, details });
    }
  });

  it("checks the body before the session (400 for an unknown session with a bad body)", async () => {
    expect(await call("POST", `/sessions/${crypto.randomUUID()}/display`, { kind: "results_seen", results_ui_version: VERSION })).toMatchObject({ status: 400, code: "invalid_request" });
    expect(await call("POST", `/sessions/${crypto.randomUUID()}/display`, { kind: "results_shown", results_ui_version: VERSION, summary_sha256: "0".repeat(64) })).toMatchObject({ status: 400, details: { rule: "summary_sha256_without_summary" } });
  });

  it("takes the rendering build in the server's formats", async () => {
    const url = await session();
    const body = { kind: "post_opened", results_ui_version: VERSION };
    await ok("POST", `${url}/display`, { ...body, build_git_sha: "a".repeat(40), variant_tree_sha256: "b".repeat(64), sdk_tree_sha256: "dev" });
    for (const bad of [{ build_git_sha: "abc" }, { variant_tree_sha256: "B".repeat(64) }, { sdk_tree_sha256: "" }, { sdk_tree_sha256: "x".repeat(101) }]) {
      expect(await call("POST", `${url}/display`, { ...body, ...bad }), JSON.stringify(bad)).toMatchObject({ status: 400 });
    }
  });

  it("refuses a bad shape with 400 invalid_request", async () => {
    const url = await session();
    for (const body of [
      { kind: "other", results_ui_version: VERSION },
      { kind: "results_shown" },
      { kind: "results_shown", results_ui_version: "Bad Version" },
      { kind: "post_opened", results_ui_version: VERSION, summary: { a: 1 } },
      { kind: "results_shown", results_ui_version: VERSION, summary: [1] },
      { kind: "results_shown", results_ui_version: VERSION, extra: true },
      { kind: "results_shown", results_ui_version: VERSION, summary: { text: "가".repeat(3000) } },
    ]) {
      expect(await call("POST", `${url}/display`, body), JSON.stringify(body).slice(0, 80)).toMatchObject({ status: 400, code: "invalid_request" });
    }
  });

  it("404 for an unknown session", async () => {
    expect(await call("POST", `/sessions/${crypto.randomUUID()}/display`, { kind: "post_opened", results_ui_version: VERSION })).toMatchObject({ status: 404, code: "not_found" });
  });

  it("checks the client build info formats on POST /sessions", async () => {
    const base = { variant: "_template", topic: "주제", sdk_version: "t", sdk_tree_sha256: "dev", schema_version: "1" };
    await ok("POST", "/sessions", { ...base, build_git_sha: "a".repeat(40), variant_tree_sha256: "b".repeat(64) });
    expect(await call("POST", "/sessions", { ...base, build_git_sha: "abc" })).toMatchObject({ status: 400 });
    expect(await call("POST", "/sessions", { ...base, variant_tree_sha256: "B".repeat(64) })).toMatchObject({ status: 400 });
  });
});

describe("export side", () => {
  const shown = { kind: "results_shown", shown_at: "2026-11-25T10:00:00.000Z", results_ui_version: VERSION, summary_sha256: null };
  const opened = { kind: "post_opened", shown_at: "2026-11-25T10:03:00.000Z", results_ui_version: VERSION, summary_sha256: null };

  it("reads display.json as a list, a wrapped list or an object by kind", () => {
    for (const value of [[shown, opened], { records: [shown, opened] }, { results_shown: shown, post_opened: opened }]) {
      const d = displayRecordsFromExport(value);
      expect(d.results_shown?.shown_at).toBe(shown.shown_at);
      expect(d.post_opened?.shown_at).toBe(opened.shown_at);
      expect(d.comparison_shown).toBeUndefined();
    }
    expect(displayRecordsFromExport(null)).toEqual({});
    expect(displayRecordsFromExport({ results_shown: { kind: "post_opened", shown_at: "x" } })).toEqual({});
  });

  it("uses the server display time, else metrics_first_served_at, and flags > 60 s client differences", () => {
    const display = displayRecordsFromExport([shown, opened]);
    const meta = { metrics_first_served_at: "2026-11-25T09:59:58.000Z" };
    expect(exposureTiming({ meta, display, surveys: { post: { results_shown_at: "2026-11-25T19:00:30.000+09:00" } } })).toEqual({
      server_results_shown_at: shown.shown_at,
      server_post_opened_at: opened.shown_at,
      baseline: shown.shown_at,
      baseline_source: "display",
      display_lag_seconds: 2,
      exposure_uncertain: false,
    });
    expect(exposureTiming({ meta, display, surveys: { post: { results_shown_at: "2026-11-25T10:01:01.000Z" } } }).exposure_uncertain).toBe(true);
    expect(exposureTiming({ meta, surveys: { post: { results_shown_at: "2026-11-25T10:05:00.000Z" } } })).toMatchObject({
      server_results_shown_at: null, baseline: meta.metrics_first_served_at, baseline_source: "metrics_first_served_at", exposure_uncertain: true,
    });
    expect(exposureTiming({ meta, display, surveys: { post: { results_shown_at: "not a time" } } }).exposure_uncertain).toBe(true);
    // With both server times and no client time, the display lag alone decides (2 s: certain).
    expect(exposureTiming({ meta, display, surveys: { post: { results_shown_at: null } } }).exposure_uncertain).toBe(false);
    expect(exposureTiming({ display, surveys: { post: { results_shown_at: null } } }).exposure_uncertain).toBeNull();
    expect(exposureTiming({ surveys: { post: { results_shown_at: shown.shown_at } } })).toMatchObject({ baseline: null, baseline_source: null, exposure_uncertain: null });
  });

  it("flags a display record long after the first metrics answer (a late revisit), even when the client agrees", () => {
    // Results served two days before the first display record reached the server; POST was then
    // submitted from the new tab, so the tab-local time matches the late server time.
    const late = { ...shown, shown_at: "2026-11-27T10:00:00.000Z" };
    const meta = { metrics_first_served_at: "2026-11-25T10:00:00.000Z" };
    const timing = exposureTiming({ meta, display: displayRecordsFromExport([late]), surveys: { post: { results_shown_at: "2026-11-27T10:00:01.000Z" } } });
    expect(timing).toMatchObject({ baseline: late.shown_at, baseline_source: "display", display_lag_seconds: 2 * 86400, exposure_uncertain: true });
  });
});
