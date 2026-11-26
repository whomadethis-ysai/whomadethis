/**
 * The shared mock <-> server contract table (contract/cases.json at the repo root) against
 * src/mock.ts. server/backend/tests/test_contract.py runs the same table against the API.
 * Only the status, error.code and a details subset are compared. Scenarios are named code on
 * each side (below; keep in step with test_contract.py), so the table stays plain data.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { INDEPENDENT_JUDGE_UI_VERSION } from "../src/chapter-review";
import { chapterManifest } from "../src/chapter-analysis";
import { sha256Json, sha256Text } from "../src/hash";
import { JUDGE_RESULTS_UI_VERSION } from "../src/judge-results";

// The mock's buttons come from NEXT_PUBLIC_BUTTONS at import time: the template's five plus the
// instruction buttons of server tests/fixtures/buttons_instruction.yaml (scenario writing_instruction).
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BUTTONS = JSON.stringify([
    { id: "outline", label: "개요 제안", stage: "idea", input: "topic", output: "panel" },
    { id: "storyline", label: "스토리라인 변경", stage: "structure", input: "selection", output: "replace" },
    { id: "expand", label: "문장으로 풀어쓰기", stage: "sentence", input: "selection", output: "replace" },
    { id: "logic", label: "논리 검토", stage: "revision", input: "selection", output: "replace" },
    { id: "vocab", label: "어휘 변경", stage: "revision", input: "selection", output: "replace" },
    { id: "ask", label: "AI에게 묻기", stage: "idea", input: "document", output: "panel", instruction: true },
    { id: "polish", label: "이 부분 다듬기", stage: "revision", input: "selection", output: "replace", instruction: true },
    { id: "solo", label: "AI 혼자 쓴 글", stage: "idea", input: "topic", output: "panel", phase: "review" },
  ]);
});

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface Case {
  id: string;
  scenario: string;
  environment?: "study";
  /** STUDY_VARIANTS for an environment "study" case (default []). */
  study_variants?: string[];
  /** Server only (no mock setting): REQUIRED_CONSENT_VERSION and STUDY_TEST_MEMBERS = [caller]. */
  required_consent_version?: string;
  caller_is_test_member?: boolean;
  targets: ("mock" | "server")[];
  reason?: string;
  request: { method: string; path: string; body?: Json; headers?: Record<string, string> };
  expect: { status: number; code: string | null; details_subset?: Record<string, Json>; body_subset?: Record<string, Json>; body_absent?: string[] };
}
interface Table { version: number; scenarios: Record<string, string>; placeholders: Record<string, string>; cases: Case[] }

const TABLE: Table = JSON.parse(readFileSync(new URL("../../../../contract/cases.json", import.meta.url), "utf8"));
const MOCK_CASES = TABLE.cases.filter((c) => c.targets.includes("mock"));
const JR = "junhyun-review";
const SEED = { question: "최근 내 생각을 바꾼 작은 순간은 무엇인가요?", keywords: ["변화"], intent: "경험을 정리합니다" };
const PROV = { type: "prov", attrs: { origin: "human", suggestion_id: null, stage: null, edited: false, after_ai: false } };
const textDoc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text, marks: [PROV] }] }] });
/** The server's chapter_setup text: three sentences, three chapters. */
const CHAPTER_TEXT = "가".repeat(137) + ". " + "나".repeat(137) + ". " + "다".repeat(138) + ".";

// mockRequest waits 120 ms to feel like a network call; skip the wait so the table runs fast.
beforeAll(() => { vi.useFakeTimers({ toFake: ["setTimeout"] }); });
afterAll(() => { vi.useRealTimers(); });

type Outcome = { status: number; code: string | null; details: Record<string, unknown>; body?: unknown };
async function call(method: string, path: string, body?: unknown, environment?: Case["environment"], studyVariants?: string[]): Promise<Outcome> {
  const { mockRequest: request } = await import("../src/mock");
  const settled = request(method, path, body ?? {}, environment, studyVariants).then(
    (r) => ({ status: 200, code: null, details: {}, body: r }),
    (e: { status: number; code: string; details?: Record<string, unknown> }) => ({ status: e.status, code: e.code, details: e.details ?? {} }),
  );
  await vi.advanceTimersByTimeAsync(200);
  return settled;
}
async function ok(method: string, path: string, body?: unknown) {
  const r = await call(method, path, body);
  expect(r, `${method} ${path}`).toMatchObject({ status: 200 });
  return r.body as Record<string, unknown>;
}

let n = 0;
const uuid = () => crypto.randomUUID();

async function start(body: Record<string, unknown>) {
  const { session_id } = await ok("POST", "/sessions", { topic: "주제", variant: "_template", ...body });
  const url = `/sessions/${session_id}`;
  const clientId = uuid();
  await ok("POST", `${url}/lease`, { client_id: clientId });
  const s = { sid: String(session_id), url, clientId, lastSeq: 0 };
  await send(s, "human_input", { steps: [{ stepType: "replace" }], chars: { inserted: 1, deleted: 0 } });
  return s;
}
type S = Awaited<ReturnType<typeof start>>;
async function send(s: S, type: string, payload: Record<string, unknown>) {
  const ev = { event_id: uuid(), session_id: s.sid, seq: s.lastSeq + 1, ts: "2026-11-08T10:00:00.000+09:00", type, payload, content_sha256: `c${++n}` };
  const r = await ok("POST", `${s.url}/events`, { client_id: s.clientId, base_seq: s.lastSeq, events: [ev] });
  s.lastSeq = Number(r.last_seq);
}
async function submit(s: S, doc: unknown) {
  await ok("POST", `${s.url}/submit`, { client_id: s.clientId, final_seq: s.lastSeq, doc, doc_sha256: sha256Json(doc), text: "글" });
}
const pre = (s: S) => ok("POST", `${s.url}/survey/pre`, { self_pct: 50, reason: "판단" });

/** Same as server tests/test_chapter_segment.py shifted_manifest: valid partition, not the policy's split. */
function shiftedManifest(manifest: ReturnType<typeof chapterManifest>) {
  const shifted = structuredClone(manifest);
  const [first, second] = shifted.chapters;
  const a = first.spans[0], b = second.spans[0];
  a.end_cp -= 1; a.to_pm -= 1; b.start_cp -= 1; b.from_pm -= 1;
  const chars = Array.from(first.text);
  second.text = chars.pop()! + second.text;
  first.text = chars.join("");
  for (const ch of [first, second]) { ch.text_sha256 = sha256Text(ch.text); ch.length_cp = Array.from(ch.text).length; }
  return shifted;
}

function chapterValues(manifest: ReturnType<typeof chapterManifest>, events: number) {
  const tampered = structuredClone(manifest);
  tampered.chapters[0].text = "변조";
  const coverage = { events_expected: events, events_accounted: events, ai_requests_expected: 0, ai_requests_accounted: 0, missing_ids: [] };
  return {
    $manifest: manifest, $manifest_sha256: sha256Json(manifest), $tampered_manifest: tampered,
    $shifted_manifest: shiftedManifest(manifest),
    $chapter_id: manifest.chapters[0].chapter_id, $coverage: coverage, $short_coverage: { ...coverage, events_accounted: events - 1 },
  };
}

/** pre_done_reasons / post_done_reasons (contract 2.21.0). Keep in step with test_contract.py REASON_PRE/POST. */
const REASON_PRE = { self_pct: 60, reason: "", registration_guess: "partial", ai_pct: 40, coauthor: 3,
  reason_tags: ["wrote_most", "other"], reason_other: "\ufeff 내 경험\x85 " };
const REASON_POST = { changed: true, new_pct: 55, reason: "", liked: "", disliked: "", ai_pct: 45, coauthor: 3,
  reason_tags: ["other"], reason_other: " 다시 보니\u3000\x1c" };

/** test_contract.py DISPLAYED: the first results_shown record of scenario revealed_displayed (contract 2.27.0). */
const DISPLAY = { kind: "results_shown", results_ui_version: "contract-display-v1", summary: { range_min: 10, range_max: 30 } };

/** test_contract.py CONSENT / CONSENT_V2 / ONBOARDING / ONBOARDING_COPYRIGHT. */
const CONSENT = { consent_version: "study-consent-v1", consent_text_sha256: "a".repeat(64), agreed: true };
const CONSENT_V2 = { ...CONSENT, consent_version: "study-consent-v2", consent_text_sha256: "b".repeat(64) };
/** cases.json $approved_consent_sha256 (test_contract.py APPROVED_CONSENT_SHA256); the mock does not check it. */
const APPROVED_CONSENT_SHA256 = "e".repeat(64);
const ONBOARDING = { consent_version: "study-consent-v1", display_order: ["rubric-copyright", JR], chosen_variant: JR };
const ONBOARDING_COPYRIGHT = { ...ONBOARDING, display_order: [JR, "rubric-copyright"], chosen_variant: "rubric-copyright" };
const PARTICIPANT = ["participant_consented", "participant_onboarded", "participant_reconsented", "participant_chose_copyright"];
/** Scenarios without a session: their cases call paths without $sid (test_contract.py NO_SESSION). */
const NO_SESSION = ["none", ...PARTICIPANT];

/** Scenario state as placeholder values. Keep in step with test_contract.py build(). */
async function build(scenario: string, environment?: "study"): Promise<Record<string, unknown>> {
  return buildScenario(scenario, undefined, undefined, environment);
}

async function buildScenario(scenario: string, judgeVersion = JUDGE_RESULTS_UI_VERSION, reason = "판단", environment?: "study"): Promise<Record<string, unknown>> {
  if (scenario === "none") return {};
  if (PARTICIPANT.includes(scenario)) {
    // The study stores only the approved text (server check; the mock takes either, same scenario).
    const consent = environment === "study" ? { ...CONSENT, consent_text_sha256: APPROVED_CONSENT_SHA256 } : CONSENT;
    await ok("PUT", "/participant/consent", consent);
    if (scenario !== "participant_consented") {
      await ok("PUT", "/participant/onboarding", scenario === "participant_chose_copyright" ? ONBOARDING_COPYRIGHT : ONBOARDING);
    }
    if (scenario === "participant_reconsented") await ok("PUT", "/participant/consent", CONSENT_V2);
    return {};
  }
  let finalDoc: unknown = textDoc("가".repeat(150));
  let extra: Record<string, unknown> = {};
  let s: S;
  if (["writing", "submitted", "revealed", "revealed_displayed"].includes(scenario)) {
    s = await start({});
    if (scenario !== "writing") await submit(s, finalDoc);
    if (scenario.startsWith("revealed")) { await pre(s); await ok("GET", `${s.url}/metrics`); }
    // Contract 2.27.0: the first results_shown record (keep in step with test_contract.py DISPLAYED).
    if (scenario === "revealed_displayed") await ok("POST", `${s.url}/display`, DISPLAY);
  } else if (scenario === "pre_done_reasons" || scenario === "post_done_reasons") {
    s = await start({});
    await submit(s, finalDoc);
    await ok("POST", `${s.url}/survey/pre`, REASON_PRE);
    if (scenario === "post_done_reasons") {
      await ok("GET", `${s.url}/metrics`);
      await ok("POST", `${s.url}/survey/post`, REASON_POST);
    }
  } else if (scenario === "writing_instruction") {
    s = await start({ variant: "contract-instruction" });
  } else if (scenario.endsWith("_instruction")) {
    s = await start({ variant: "contract-instruction" });
    await submit(s, finalDoc);
    if (scenario !== "submitted_instruction") await pre(s);
    if (scenario === "revealed_instruction" || scenario === "post_done_instruction") await ok("GET", `${s.url}/metrics`);
    if (scenario === "post_done_instruction") {
      await ok("POST", `${s.url}/survey/post`, { changed: false, new_pct: 50, reason: "", liked: "", disliked: "" });
    }
  } else if (scenario === "writing_review_no_baseline") {
    s = await start({ review_enabled: true });
  } else if (scenario === "pre_done_adoption") {
    s = await start({ variant: JR, review_enabled: true, keyword_seed: { ...SEED, protocol: "keyword-adoption-v1" } });
    const id = uuid();
    const ai = await ok("POST", `${s.url}/ai`, { request_id: id, client_id: s.clientId, button_id: "vocab", base_seq: s.lastSeq,
      selection: { from: 1, to: 9, text: "오늘은 날씨가 좋다" } });
    await send(s, "ai_accept", { suggestion_id: id, base_seq: ai.base_seq, proposed_sha256: ai.proposed_sha256, applied_sha256: ai.proposed_sha256,
      steps: [{ stepType: "replace" }], chars: { inserted: 1, deleted: 0 } });
    await submit(s, finalDoc);
    await pre(s);
  } else if (scenario.startsWith("wait_v7_")) {
    // -judge-ab-v7 (contract 2.28.0). Keep in step with test_contract.py; the case runner turned the
    // Judge build flag on and set the JOB deadline (0 s for wait_v7_done).
    const rubric = "chapter-contribution-ownership-inverse-v2";
    s = await start({ variant: JR, review_enabled: true, submit_min_chars: 400, submit_max_chars: 700,
      results_ui_version: "junhyun-review-pilot-chapter-judge-ab-v7", rubric_version: rubric, judge_disclosure_consent: true,
      keyword_seed: { ...SEED, protocol: "keyword-chapter-v2", study_role: "free" } });
    finalDoc = textDoc(CHAPTER_TEXT);
    await submit(s, finalDoc);
    await ok("POST", `${s.url}/survey/pre`, { self_pct: 50, reason: "처음 판단", author_claim: "yes" });
    const manifest = chapterManifest(finalDoc, s.lastSeq);
    const values = chapterValues(manifest, s.lastSeq);
    extra = values;
    await ok("POST", `${s.url}/chapters`, { manifest, evidence_schema: "chapter-evidence-v2", evidence_sha256: "c".repeat(64), coverage: values.$coverage });
    if (scenario !== "wait_v7_frozen") {
      for (const { chapter_id } of manifest.chapters) {
        await ok("POST", `${s.url}/chapter-reviews`, { chapter_id, manifest_sha256: values.$manifest_sha256,
          rubric_version: rubric, ratings: { content: "3", structure: "3", expression: "3", word: "3" }, ownership: 3, reason: "판단" });
      }
    }
    if (scenario === "wait_v7_progress") {
      // test_contract.py writes the worker's validated CALL of the first Chapter instead.
      (await import("../src/mock")).markMockJudgeChapterValidated(s.sid, manifest.chapters[0].chapter_id);
    }
  } else if (scenario.startsWith("judge_") || scenario.endsWith("_chapter_v2") || scenario.startsWith("independent_")) {
    const judge = scenario.startsWith("judge_");
    const independent = scenario.startsWith("independent_") || (judge && judgeVersion === INDEPENDENT_JUDGE_UI_VERSION);
    const rubric = independent ? "chapter-contribution-ownership-inverse-v2" : "chapter-contribution-v1";
    s = await start({ variant: JR, review_enabled: true, submit_min_chars: 400, submit_max_chars: 700,
      results_ui_version: judge ? judgeVersion : independent ? "junhyun-review-pilot-chapter-v6" : "results-test-v1",
      ...(independent ? { rubric_version: rubric } : {}),
      ...(judge ? { judge_disclosure_consent: true } : {}), keyword_seed: { ...SEED, protocol: "keyword-chapter-v2", study_role: "free" } });
    finalDoc = textDoc(CHAPTER_TEXT);
    if (scenario === "judge_writing") return { $sid: s.sid };
    await submit(s, finalDoc);
    if (scenario !== "submitted_chapter_v2" && scenario !== "independent_submitted") {
      await ok("POST", `${s.url}/survey/pre`, { self_pct: independent ? 50 : 0, reason: independent ? "처음 판단" : "판단", author_claim: "yes" });
    }
    const manifest = chapterManifest(finalDoc, s.lastSeq);
    const values = chapterValues(manifest, s.lastSeq);
    extra = values;
    if (judge || scenario === "rated_chapter_v2" || scenario === "revealed_chapter_v2" || (independent && scenario !== "independent_submitted")) {
      await ok("POST", `${s.url}/chapters`, { manifest, evidence_schema: "chapter-evidence-v2", evidence_sha256: "c".repeat(64), coverage: values.$coverage });
      for (const { chapter_id } of manifest.chapters) {
        await ok("POST", `${s.url}/chapter-reviews`, { chapter_id, manifest_sha256: values.$manifest_sha256,
          rubric_version: rubric, ratings: { content: "3", structure: "3", expression: "3", word: "3" },
          ownership: 3, reason });
      }
      if (judge || independent || scenario === "revealed_chapter_v2") await ok("GET", `${s.url}/metrics`);
      if (scenario === "independent_post_done") await ok("POST", `${s.url}/survey/post`, {
        new_pct: 65, author_claim: "no", reason: "사후 판단", liked: "", disliked: "",
      });
      if (judge) {
        const view = await ok("GET", `${s.url}/judge-results`);
        extra.$judge_digest = view.display_sha256;
        if (scenario === "judge_published" || scenario === "judge_frozen_unavailable") {
          const { seedMockJudgePublication } = await import("../src/mock");
          seedMockJudgePublication(s.sid, "complete");
          const available = await ok("GET", `${s.url}/judge-results`);
          expect(available.status).toBe("available");
          extra.$judge_available_digest = available.display_sha256;
        }
        if (scenario === "judge_acknowledged" || scenario === "judge_frozen_unavailable") {
          await ok("POST", `${s.url}/judge-exposure`, { display_sha256: view.display_sha256, status: view.status });
        }
      }
    }
  } else if (scenario === "pre_done_chapter" || scenario === "pre_done_chapter_frozen") {
    s = await start({ variant: JR, review_enabled: true, submit_min_chars: 400, submit_max_chars: 700, keyword_seed: { ...SEED, protocol: "keyword-chapter-v1" } });
    finalDoc = textDoc(CHAPTER_TEXT);
    await submit(s, finalDoc);
    await pre(s);
    const values = chapterValues(chapterManifest(finalDoc, s.lastSeq), s.lastSeq);
    extra = values;
    if (scenario === "pre_done_chapter_frozen") {
      await ok("POST", `${s.url}/chapters`, { manifest: values.$manifest, evidence_schema: "chapter-evidence-v2", evidence_sha256: "c".repeat(64), coverage: values.$coverage });
    }
  } else {
    throw new Error(`unknown scenario ${scenario}`);
  }
  return {
    $sid: s.sid, $client_id: s.clientId, $other_client_id: uuid(), $last_seq: s.lastSeq,
    $final_doc: finalDoc, $final_doc_sha256: sha256Json(finalDoc), ...extra,
  };
}

function resolve(value: Json | undefined, values: Record<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map((v) => resolve(v, values));
  if (value && typeof value === "object") {
    const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, values)]));
    if (out.doc_sha256 === "$doc_sha256") out.doc_sha256 = sha256Json(out.doc);
    return out;
  }
  if (typeof value === "string" && value.startsWith("$")) {
    const m = /^\$doc:(\d+)$/.exec(value);
    if (m) return textDoc("가".repeat(Number(m[1])));
    if (value === "$doc_sha256") return value; // filled by the enclosing body
    if (!(value in values)) throw new Error(`placeholder ${value} is not available`);
    return values[value];
  }
  return value;
}

describe("contract table (mock)", () => {
  it.each(MOCK_CASES.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const judge = c.scenario.startsWith("judge_");
    const wait = c.scenario.startsWith("wait_v7_");
    if (judge) {
      vi.resetModules();
      vi.stubEnv("NEXT_PUBLIC_JUDGE_DISCLOSURE", "1");
      if (c.scenario === "judge_published" || c.scenario === "judge_frozen_unavailable") {
        vi.stubEnv("COWRITE_COMPAT_MOCK_ARM", "B");
      }
      vi.spyOn(Math, "random").mockReturnValue(c.scenario === "judge_facts_only" ? 0.25 : 0.75);
    } else if (wait) {
      // test_contract.py: judge_disclosure_enabled, no worker queue, JUDGE_DEADLINE_SEC 300 (0 when done).
      vi.stubEnv("NEXT_PUBLIC_JUDGE_DISCLOSURE", "1");
      (await import("../src/mock")).setMockJudgeDeadlineSec(c.scenario === "wait_v7_done" ? 0 : 300);
    } else {
      vi.stubEnv("NEXT_PUBLIC_JUDGE_DISCLOSURE", "0");
    }
    try {
      await check(c);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      (await import("../src/mock")).setMockJudgeDeadlineSec(300);
    }
  });

  async function check(c: Case) {
    // The server starts every case with an empty table; the mock keeps its participant in memory.
    (await import("../src/mock")).resetMockParticipant();
    const values = { ...(await build(c.scenario, c.environment)), $approved_consent_sha256: APPROVED_CONSENT_SHA256 };
    const path = c.request.path.replace("$sid", String(values.$sid));
    const r = await call(c.request.method, path, c.request.body === undefined ? undefined : resolve(c.request.body, values), c.environment, c.study_variants);
    expect({ status: r.status, code: r.code }).toEqual({ status: c.expect.status, code: c.expect.code });
    if (c.expect.body_subset) expect(r.body).toMatchObject(resolve(c.expect.body_subset, values) as object);
    for (const field of c.expect.body_absent ?? []) expect(r.body).not.toHaveProperty(field);
    if (c.expect.details_subset) expect(r.details).toMatchObject(c.expect.details_subset);
  }
});

describe("Mock Judge publication and first exposure", () => {
  async function fixture(arm: "A" | "B") {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_JUDGE_DISCLOSURE", "1");
    vi.stubEnv("COWRITE_COMPAT_MOCK_ARM", arm);
    vi.spyOn(Math, "random").mockReturnValue(arm === "A" ? 0.25 : 0.75);
    return (await import("../src/mock")).seedMockJudgePublication;
  }

  it.each([
    [JUDGE_RESULTS_UI_VERSION, "ordinal-v2"],
    [INDEPENDENT_JUDGE_UI_VERSION, "bar-dots-v1"],
  ])("checks late publication, hashes and retry for %s", async (version, presentation) => {
    try {
      const publish = await fixture("B");
      const { $sid } = await buildScenario("judge_unavailable", version);
      const path = `/sessions/${$sid}`;
      const unavailable = await ok("GET", `${path}/judge-results`);
      const { $judge_digest: otherHash } = await buildScenario("judge_unavailable", version, "다른 사람 평가");
      expect(otherHash).not.toBe(unavailable.display_sha256);
      publish(String($sid), "complete");
      const available = await ok("GET", `${path}/judge-results`);
      expect(available).toMatchObject({ status: "available", presentation });
      const acknowledge = (status: unknown, display_sha256: unknown) =>
        call("POST", `${path}/judge-exposure`, { status, display_sha256 });
      for (const hash of ["0".repeat(64), otherHash, available.display_sha256]) {
        expect(await acknowledge("unavailable", hash)).toMatchObject({ status: 409, code: "judge_result_invalid" });
      }
      const receipt = await acknowledge(unavailable.status, unavailable.display_sha256);
      expect(receipt).toMatchObject({ status: 200, body: { confirmed_at: expect.any(String) } });
      expect(await acknowledge(available.status, available.display_sha256)).toMatchObject({ status: 409, code: "judge_result_invalid" });
      expect(await acknowledge(unavailable.status, unavailable.display_sha256)).toEqual(receipt);
      expect(await ok("GET", `${path}/judge-results`)).toEqual(unavailable);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("retains review, consent and A-arm restrictions on unavailable acknowledgements", async () => {
    try {
      await fixture("A");
      const { $sid: writing } = await build("judge_writing");
      const { $sid: unconsented } = await build("revealed_chapter_v2");
      const { $sid: factsOnly, $judge_digest: factsHash } = await build("judge_facts_only");
      const acknowledge = (sid: unknown) => call("POST", `/sessions/${sid}/judge-exposure`, {
        status: "unavailable", display_sha256: factsHash,
      });
      expect(await acknowledge(writing)).toMatchObject({ status: 409, code: "review_required" });
      expect(await acknowledge(unconsented)).toMatchObject({ status: 409, code: "judge_result_invalid" });
      expect(await acknowledge(factsOnly)).toMatchObject({ status: 409, code: "judge_result_invalid" });
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });
});

describe("contract table is well formed", () => {
  const strings = (v: unknown): string[] =>
    typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];
  it("has unique ids, known scenarios and placeholders, and a reason for every one-sided case", () => {
    const ids = TABLE.cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const known = new Set([...Object.keys(TABLE.placeholders), "$doc"]);
    for (const c of TABLE.cases) {
      expect(Object.keys(TABLE.scenarios), c.id).toContain(c.scenario);
      expect(c.targets.length, c.id).toBeGreaterThan(0);
      for (const t of c.targets) expect(["mock", "server"], c.id).toContain(t);
      if (c.targets.length === 1) expect(c.reason?.trim(), c.id).toBeTruthy();
      for (const k of Object.keys(c.expect)) expect(["status", "code", "details_subset", "body_subset", "body_absent"], c.id).toContain(k);
      for (const s of strings(c.request.body).filter((x) => x.startsWith("$"))) {
        expect(s, c.id).toMatch(/^\$[a-z_0-9]+(:\d+)?$/);
        expect(known.has(s.split(":")[0]), `${c.id}: ${s}`).toBe(true);
      }
      if (!NO_SESSION.includes(c.scenario)) expect(c.request.path, c.id).toContain("$sid");
    }
  });
  it("declares a case for every scenario and runs every applicable mock case", () => {
    expect(new Set(TABLE.cases.map((c) => c.scenario))).toEqual(new Set(Object.keys(TABLE.scenarios)));
    for (const scenario of Object.keys(TABLE.scenarios)) {
      const cases = TABLE.cases.filter((c) => c.scenario === scenario);
      if (!cases.some(c => c.targets.includes("mock"))) {
        expect(cases.every(c => c.targets.length === 1 && c.targets[0] === "server" && c.reason?.trim())).toBe(true);
      }
    }
  });
});
