/**
 * Mock mode (SPEC 5.12): NEXT_PUBLIC_AI_MODE=mock runs the whole flow in memory without
 * the backend, for working on screens offline. Any token logs in as member1, AI answers
 * follow the server's mock rules, and events are printed to the console.
 * It does NOT check real storage, auth or the secret header: verify those against the
 * local backend. Data is lost on refresh.
 */
import { sha256Json, sha256Text } from "./hash";
import { computeMetrics } from "./metrics";
import { INITIAL_DOC } from "./schema";
import { isChangeAssessment, type Baseline, type ReviewResponse } from "./review";
import { adoptionTargets, validAdoption, validKeywordSeed, type KeywordSeed, type AdoptionResponse } from "./adoption";
import { SUBMIT_MAX_CHARS, SUBMIT_MIN_CHARS } from "./types";
import type { Button, CowriteEvent, ModelList, SessionState, Stage } from "./types";

type DocNode = { type?: string; text?: string; content?: DocNode[] };
/** Characters in text nodes (same count as the server's submit check). */
const docChars = (n: DocNode): number =>
  n.type === "text" ? Array.from(n.text ?? "").length : (n.content ?? []).reduce((a, c) => a + docChars(c), 0);

export const MOCK_MODE = process.env.NEXT_PUBLIC_AI_MODE === "mock";

const DEFAULT_BUTTONS: Button[] = [
  { id: "outline", label: "개요 제안", stage: "idea", input: "topic", output: "panel" },
  { id: "storyline", label: "스토리라인 변경", stage: "structure", input: "selection", output: "replace" },
  { id: "expand", label: "문장으로 풀어쓰기", stage: "sentence", input: "selection", output: "replace" },
  { id: "logic", label: "논리 검토", stage: "revision", input: "selection", output: "replace" },
  { id: "vocab", label: "어휘 변경", stage: "revision", input: "selection", output: "replace" },
];

/** The variant's own buttons (next.config.ts → NEXT_PUBLIC_BUTTONS), else the template's five. */
function variantButtons(): Button[] {
  try {
    const list = JSON.parse(process.env.NEXT_PUBLIC_BUTTONS || "null");
    if (Array.isArray(list) && list.length) return list as Button[];
  } catch {
    /* fall back */
  }
  return DEFAULT_BUTTONS;
}
const BUTTONS = variantButtons();

/** Two fake models so the pilot model picker can be seen offline (answers do not depend on them). */
export const MOCK_MODELS: ModelList = {
  models: [
    { id: "mock-a", label: "Mock A", provider: "Mock", region: "local" },
    { id: "mock-b", label: "Mock B", provider: "Mock", region: "local", expensive: true },
  ],
  default: "mock-a",
};

/** Same as server/backend/app/mock_ai.py mock_continuations + app/continuation.py. */
const CONTINUATIONS = [
  "그 순간 마음 한쪽이 조용히 가벼워졌다.",
  "돌아보면 그날의 작은 선택이 많은 것을 바꾸었다.",
  "나는 잠시 멈춰 서서 주변을 천천히 둘러보았다.",
  "생각보다 시간이 빠르게 흘러가고 있었다.",
  "그래서 다음에는 조금 다르게 해 보기로 마음먹었다.",
  "그 일은 오래도록 기억에 남을 것 같다.",
  "누군가와 이 이야기를 나누고 싶어졌다.",
  "결국 중요한 것은 끝까지 해 보는 마음이었다.",
];
function mockCandidates(before: string, n: number): string[] {
  const size = CONTINUATIONS.length;
  const start = Array.from(before).length % size;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const sentence = CONTINUATIONS[(start + i) % size]; // first sentence of the two-sentence raw answer
    if (out.some((t) => t.trim() === sentence)) continue;
    out.push(before && !/\s$/u.test(before) ? ` ${sentence}` : sentence);
  }
  return out;
}

interface MockReq {
  status: string;
  stage: Stage;
  started_at: string;
  context: string;
  button_id: string;
  base_seq: number;
  proposed_sha256: string;
  output: string;
  response: Record<string, unknown>;
}

interface MockSession {
  reviewEnabled: boolean;
  seed: KeywordSeed | null;
  adoptionResponses: AdoptionResponse[];
  /** Frozen once the session left "writing", like the server. */
  adoptionTargets?: ReturnType<typeof adoptionTargets>;
  baseline: Baseline | null;
  responses: ReviewResponse[];
  state: SessionState;
  events: CowriteEvent[];
  reqs: Map<string, MockReq>;
  finalDoc: unknown;
  metrics: unknown;
}

const sessions = new Map<string, MockSession>();

/** Same rules as server/backend/app/mock_ai.py. */
function mockAnswer(stage: Stage, selection: string, topic: string): string {
  if (stage === "revision") return selection.replace(/\S+/u, (w) => `[수정]${w}`);
  if (stage === "sentence") return `${selection} (mock 문장)`;
  if (stage === "structure") {
    if (selection.trim().includes("\n")) return selection.split("\n").reverse().join("\n");
    const sentences = selection.trim().split(/(?<=[.!?。])\s+/u).filter(Boolean);
    return sentences.length > 1 ? sentences.reverse().join(" ") : selection;
  }
  return `[mock] 개요\n1. ${topic} 소개\n2. 경험\n3. 정리`;
}

/** Same as server/backend/app/mock_ai.py mock_panel (answers shown on a card). */
function mockPanel(stage: Stage, text: string, topic: string): string {
  if (stage === "idea" || stage === "revision") return mockAnswer(stage, text, topic);
  if (stage === "structure") {
    const first = text.trim() ? text.trim().split(/(?<=[.!?。])\s+/u)[0] : topic;
    return `요약하면, ${first}`;
  }
  const size = CONTINUATIONS.length;
  const start = Array.from(text).length % size;
  return `${CONTINUATIONS[start]} ${CONTINUATIONS[(start + 1) % size]}`;
}

class MockError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

function get(sid: string): MockSession {
  const s = sessions.get(sid);
  if (!s) throw new MockError(404, "not_found");
  return s;
}

function writing(s: MockSession) {
  if (s.state.status !== "writing") throw new MockError(409, "session_closed");
}

const now = () => new Date().toISOString();

function route(method: string, path: string, body: Record<string, unknown>): unknown {
  path = path.split("?")[0];
  const parts = path.split("/").filter(Boolean); // e.g. ["sessions", sid, "events"]
  if (method === "GET" && path === "/me") return { member_id: "member1" };
  if (method === "GET" && path === "/models") return MOCK_MODELS;

  if (method === "POST" && path === "/sessions") {
    if (body.keyword_seed != null && (body.review_enabled !== true || !validKeywordSeed(body.keyword_seed))) throw new MockError(400, "invalid_request");
    const sid = crypto.randomUUID();
    sessions.set(sid, {
      reviewEnabled: body.review_enabled === true,
      seed: (body.keyword_seed as KeywordSeed | undefined) ?? null,
      adoptionResponses: [],
      baseline: null,
      responses: [],
      state: {
        session_id: sid,
        variant: String(body.variant),
        topic: String(body.topic),
        status: "writing",
        last_seq: 0,
        lease_client: null,
        lease_until: null,
        buttons_sha256: "mock",
        active_suggestion: null,
        replay_status: "unverified",
        integrity_flags: [],
        pre_submitted_at: null,
        metrics_first_served_at: null,
        post_submitted_at: null,
        reopen_count: 0,
        can_reopen: false,
      },
      events: [],
      reqs: new Map(),
      finalDoc: null,
      metrics: null,
    });
    return { session_id: sid, status: "writing", last_seq: 0, buttons_sha256: "mock" };
  }

  const s = get(parts[1]);
  const action = parts.slice(2).join("/");
  const st = s.state;

  switch (`${method} ${action}`) {
    case "GET baseline":
      return { enabled: s.reviewEnabled, baseline: s.baseline, ...(s.seed ? {seed: s.seed} : {}) };
    case "POST baseline": {
      writing(s);
      if (!s.reviewEnabled) throw new MockError(409, "review_disabled");
      if (s.seed) throw new MockError(409, "conflict");
      if (st.lease_client !== body.client_id) throw new MockError(409, "lease_held");
      const next = { seq: Number(body.seq), doc: body.doc, doc_sha256: String(body.doc_sha256), intent: String(body.intent).trim(), created_at: now() };
      if (s.baseline) {
        if (s.baseline.seq !== next.seq || s.baseline.doc_sha256 !== next.doc_sha256 || s.baseline.intent !== next.intent) throw new MockError(409, "baseline_frozen");
        return s.baseline;
      }
      if (next.seq !== st.last_seq) throw new MockError(409, "unsynced_events");
      if (!next.intent || !docChars(body.doc as DocNode) || next.doc_sha256 !== sha256Json(next.doc)) throw new MockError(400, "invalid_request");
      if (s.reqs.size) throw new MockError(409, "baseline_conflict");
      s.baseline = next;
      return next;
    }
    case "GET review":
      if (!s.reviewEnabled || !(s.seed ? ["pre_done", "revealed", "post_done"] : ["revealed", "post_done"]).includes(st.status)) throw new MockError(409, "conflict");
      return { ...(s.seed ? {adoption: adoptionState(s)} : {}), baseline: s.baseline, responses: s.responses, analysis_status: "not_connected", final_seq: st.last_seq, final_doc_sha256: sha256Json(s.finalDoc) };
    case "POST adoption-review": {
      if (!s.seed || st.status !== "pre_done") throw new MockError(409, "conflict");
      if (!validAdoption(body) || !adoptionState(s).targets.some((t) => t.seq === body.seq && t.event_id === body.event_id && t.end_seq === body.end_seq)) throw new MockError(400, "invalid_request");
      const old = s.adoptionResponses.find((r) => r.seq === body.seq);
      if (old && sha256Json(old) !== sha256Json(body)) throw new MockError(409, "review_conflict");
      if (!old) s.adoptionResponses.push(body);
      return {ok: true};
    }
    case "POST review": {
      if (body.change_assessment !== undefined && !isChangeAssessment(body.change_assessment)) throw new MockError(400, "invalid_request");
      if (!s.reviewEnabled || st.status !== "revealed") throw new MockError(409, "conflict");
      const ev = s.events.find((e) => e.seq === body.seq && e.event_id === body.event_id);
      if (!ev || !s.baseline || ev.seq <= s.baseline.seq || !["human_input", "undo", "redo", "paste_internal", "ai_accept", "outline_copy"].includes(ev.type)) throw new MockError(400, "invalid_request");
      const old = s.responses.find((r) => r.seq === body.seq && r.comparison === body.comparison);
      if (old && JSON.stringify(old) !== JSON.stringify(body)) throw new MockError(409, "review_conflict");
      if (!old) s.responses.push(body as unknown as ReviewResponse);
      return { ok: true, response: body };
    }
    case "GET ":
      return { ...st, active_suggestion: activeSuggestion(s), can_reopen: st.status === "submitted" };
    case "POST reopen":
      if (st.status === "writing" && st.reopen_count > 0) return { status: "writing" };
      if (st.status !== "submitted") throw new MockError(409, "conflict");
      st.status = "writing";
      st.reopen_count += 1;
      s.finalDoc = null;
      console.log("[cowrite mock] reopen", { via: body.via });
      return { status: "writing" };
    case "GET doc":
      return { snapshot_seq: 0, doc: INITIAL_DOC, doc_sha256: sha256Json(INITIAL_DOC), events: s.events };
    case "GET buttons":
      return { buttons: BUTTONS };
    case "GET ai":
      return {
        requests: [...s.reqs.entries()].map(([id, r]) => ({
          suggestion_id: id,
          button_id: r.button_id,
          stage: r.stage,
          output: r.output,
          status: r.status,
          base_seq: r.base_seq,
          started_at: r.started_at,
          resolved_seq: null,
          context: r.context,
          suggestion: r.response,
        })),
      };
    case "POST lease":
      writing(s);
      st.lease_client = String(body.client_id);
      st.lease_until = new Date(Date.now() + 60_000).toISOString();
      return { lease_until: st.lease_until };
    case "POST events": {
      writing(s);
      const base = Number(body.base_seq);
      const events = body.events as CowriteEvent[];
      if (st.last_seq < base) throw new MockError(409, "seq_gap", { expected_base_seq: st.last_seq });
      for (const ev of events) {
        if (ev.seq <= st.last_seq) {
          if (s.events[ev.seq - 1]?.content_sha256 !== ev.content_sha256) throw new MockError(409, "seq_conflict");
          continue;
        }
        console.log("[cowrite mock] event", ev.seq, ev.type, ev.payload);
        s.events.push(ev);
        st.last_seq = ev.seq;
        resolve(s, ev);
      }
      return { last_seq: st.last_seq };
    }
    case "POST snapshots":
      return { ok: true };
    case "POST ai": {
      writing(s);
      if (s.reviewEnabled && !s.baseline && !s.seed) throw new MockError(409, "baseline_required");
      const id = String(body.request_id);
      const existing = s.reqs.get(id);
      if (existing) return existing.response;
      if (activeSuggestion(s)) throw new MockError(409, "ai_busy", { active_suggestion_id: activeSuggestion(s)!.suggestion_id });
      // Like the server: a named model must be one GET /models offers.
      if (body.model !== undefined && body.model !== null && !MOCK_MODELS.models.some((m) => m.id === body.model)) {
        throw new MockError(400, "invalid_request");
      }
      // Mock only: the "model" each new AI request named (null = none), for the E2E picker test.
      const seen = globalThis as { __cowriteMockAiModels?: (string | null)[] };
      (seen.__cowriteMockAiModels ??= []).push(typeof body.model === "string" ? body.model : null);
      const button = BUTTONS.find((b) => b.id === body.button_id);
      if (!button) throw new MockError(400, "invalid_request");
      if (button.output === "continue") {
        const texts = mockCandidates(String(body.document ?? ""), button.candidates ?? 1);
        const response = {
          suggestion_id: id,
          button_id: button.id,
          stage: button.stage,
          output: "continue",
          original: "",
          proposed: texts[0] ?? "",
          candidates: texts.map((text) => ({ text, sha256: sha256Text(text) })),
          proposed_sha256: sha256Text(texts.join("\n")),
          base_seq: Number(body.base_seq),
        };
        s.reqs.set(id, {
          status: texts.length ? "pending" : "empty",
          stage: button.stage,
          started_at: now(),
          context: "",
          button_id: button.id,
          base_seq: response.base_seq,
          proposed_sha256: response.proposed_sha256,
          output: "continue",
          response,
        });
        return response;
      }
      const selection = button.input === "selection" ? ((body.selection as { text: string } | undefined)?.text ?? "") : "";
      const proposed =
        button.output === "panel"
          ? mockPanel(button.stage, selection || String(body.document ?? ""), st.topic)
          : mockAnswer(button.stage, selection, st.topic);
      const response = {
        suggestion_id: id,
        button_id: button.id,
        stage: button.stage,
        output: button.output,
        original: selection,
        proposed,
        proposed_sha256: sha256Text(proposed),
        base_seq: Number(body.base_seq),
      };
      s.reqs.set(id, {
        status: button.output === "panel" ? "panel" : "pending",
        stage: button.stage,
        started_at: now(),
        context: selection,
        button_id: button.id,
        base_seq: response.base_seq,
        proposed_sha256: response.proposed_sha256,
        output: button.output,
        response,
      });
      return response;
    }
    case "POST submit":
      writing(s);
      if (s.reviewEnabled && !s.baseline && !s.seed) throw new MockError(409, "baseline_required");
      if (Number(body.final_seq) !== st.last_seq) throw new MockError(409, "unsynced_events", { last_seq: st.last_seq });
      {
        const chars = docChars(body.doc as DocNode);
        if (chars < SUBMIT_MIN_CHARS || chars > SUBMIT_MAX_CHARS) {
          throw new MockError(400, "invalid_request", { chars, min: SUBMIT_MIN_CHARS, max: SUBMIT_MAX_CHARS });
        }
      }
      for (const r of s.reqs.values()) if (r.status === "pending") r.status = "abandoned";
      s.finalDoc = body.doc;
      st.status = "submitted";
      return { status: "submitted" };
    case "POST survey/pre":
      if (st.status !== "submitted") throw new MockError(409, "conflict");
      st.status = "pre_done";
      st.pre_submitted_at = now();
      return { status: "pre_done" };
    case "GET metrics":
      if (s.seed && !adoptionState(s).complete) throw new MockError(409, "review_required");
      if (!["pre_done", "revealed", "post_done"].includes(st.status)) throw new MockError(409, "conflict");
      if (!s.metrics) {
        s.metrics = computeMetrics(s.finalDoc, s.events, [...s.reqs.values()].map((r) => r.status));
        st.metrics_first_served_at = now();
        if (st.status === "pre_done") st.status = "revealed";
      }
      return s.metrics;
    case "POST survey/post":
      if (st.status !== "revealed") throw new MockError(409, "conflict");
      console.log("[cowrite mock] POST survey", body);
      st.status = "post_done";
      st.post_submitted_at = now();
      return { status: "post_done" };
  }
  throw new MockError(404, "not_found");
}

function activeSuggestion(s: MockSession): SessionState["active_suggestion"] {
  for (const [id, r] of s.reqs) {
    if (r.status === "pending") {
      return { suggestion_id: id, status: r.status, button_id: r.button_id, base_seq: r.base_seq, proposed_sha256: r.proposed_sha256 };
    }
  }
  return null;
}

/** Resolution events move a pending suggestion to its final state (SPEC 7.7). */
function resolve(s: MockSession, ev: CowriteEvent) {
  const conflict = () => (s.state.integrity_flags = [...new Set([...s.state.integrity_flags, "ai_conflict"])]);
  if (ev.type === "label_mark") {
    const linked = ev.payload.suggestion_id;
    if (typeof linked === "string" && !s.reqs.has(linked)) {
      s.state.integrity_flags = [...new Set([...s.state.integrity_flags, "label_conflict"])];
    }
    return;
  }
  if (ev.type === "outline_copy") {
    // Same rule as the server: the card must be a panel answer of this session.
    if (s.reqs.get(String(ev.payload.suggestion_id ?? ""))?.status !== "panel") conflict();
    return;
  }
  const contReq = s.reqs.get(String(ev.payload.suggestion_id ?? ""));
  if (contReq?.output === "continue" && ["ai_accept", "ai_reject", "ai_reopen", "ai_stale"].includes(ev.type)) {
    // Continue (CoAuthor): dismissed sets can be reopened and still accepted.
    const open = contReq.status === "pending" || contReq.status === "dismissed";
    if (ev.type === "ai_reopen") {
      if (contReq.status !== "dismissed") conflict();
    } else if (ev.type === "ai_accept") {
      if (open) contReq.status = "accepted";
      else conflict();
    } else if (ev.type === "ai_reject") {
      if (open) contReq.status = "dismissed";
      else conflict();
    } else if (contReq.status === "pending") contReq.status = "stale";
    else conflict();
    return;
  }
  const next = { ai_accept: "accepted", ai_reject: "rejected", ai_stale: "stale", ai_error: "client_error" }[
    ev.type as string
  ];
  if (!next) return;
  const id = String(ev.payload.suggestion_id ?? ev.payload.request_id);
  const req = s.reqs.get(id);
  if (req?.status === "pending") req.status = next;
  else if (ev.type !== "ai_error") s.state.integrity_flags = [...new Set([...s.state.integrity_flags, "ai_conflict"])];
}

/** Answer a request in memory, or throw {status, code, details} like the real API. */
export async function mockRequest(method: string, path: string, body: unknown): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 120)); // feel like a network call
  try {
    return structuredClone(route(method, path, (body ?? {}) as Record<string, unknown>));
  } catch (e) {
    if (e instanceof MockError) throw { status: e.status, code: e.code, details: e.details };
    throw e;
  }
}

function adoptionState(s: MockSession) {
  const episode = s.seed?.protocol === "keyword-adoption-v2";
  const targets = s.adoptionTargets ?? adoptionTargets(s.events, episode ? [...s.reqs.values()] : undefined, s.state.last_seq);
  if (s.state.status !== "writing") s.adoptionTargets = targets;
  return {seed:s.seed, targets, responses:s.adoptionResponses, selection_policy:episode ? "accepted-episode-v2" : "accepted-even-v1",
    complete:targets.every((t) => s.adoptionResponses.some((r) => r.seq === t.seq && r.event_id === t.event_id && r.end_seq === t.end_seq)),
    revealed:["revealed","post_done"].includes(s.state.status)};
}
