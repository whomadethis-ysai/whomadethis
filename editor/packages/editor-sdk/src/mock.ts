/**
 * Mock mode (SPEC 5.12): NEXT_PUBLIC_AI_MODE=mock runs the whole flow in memory without
 * the backend, for working on screens offline. Any token logs in as member1, AI answers
 * follow the server's mock rules, and events are printed to the console.
 * It does NOT check real storage, auth or the secret header: verify those against the
 * local backend. Data is lost on refresh.
 */
import { INSTRUCTION_REFUSAL, splitAnswerParts } from "./answer-parts";
import { canonicalBytes, sha256Json, sha256Text } from "./hash";
import { computeMetrics } from "./metrics";
import { JUDGE_RESULTS_UI_VERSION, judgeProgressPercent, type JudgeResults, type JudgeScoreView } from "./judge-results";
import { INITIAL_DOC } from "./schema";
import { TEXT_REVISION, isChangeAssessment, type Baseline, type ReviewResponse } from "./review";
import { adoptionTargets, validAdoption, validKeywordSeed, type KeywordSeed, type AdoptionResponse } from "./adoption";
import { RESULTS_LOCK, baselineMissing, creationAllowed, protocolOf, reviewMode, submitRange } from "./protocols";
import { CUSTOM_EVENT_TYPE, EVENT_TYPES, REASON_OTHER_MAX_CHARS, REASON_TAGS, trimReasonOther } from "./types";
import { chapterManifest } from "./chapter-analysis";
import type { ChapterManifest } from "./chapter-analysis";
import { chapterComplete, storedChapterRubric, hasProcessingChapterRequests, INVERSE_OWNERSHIP_RUBRIC, LEGACY_CHAPTER_RUBRIC, AB_JUDGE_UI_VERSION, DEFAULTED_POST_UI_VERSION, MAIN_JUDGE_UI_VERSION, MAIN_REPLAY_UI_VERSION, usesBarDotsJudge, usesIndependentSurveys, usesJudgeWait, usesServerComputedChange, usesPilotChapterUI, type ChapterResponse } from "./chapter-review";
import { validRubricAnswer } from "./rubric";
import { aiRecordFromExportRow } from "./ai-record";
import { DISPLAY_KINDS, DISPLAY_SUMMARY_MAX_BYTES, ONBOARDING_VARIANTS } from "./types";
import type { DisplayKind, DisplayRecord } from "./types";
import type { Button, ConsentRecord, CowriteEvent, ModelList, OnboardingRecord, ResultsLock, SessionState, Stage } from "./types";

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
  /** Instruction buttons only (trimmed), like the server's REQ item. */
  instruction?: string;
  /** Review buttons only (asked after PRE), like the server's REQ item. */
  phase?: "review";
}

interface MockSession {
  reviewEnabled: boolean;
  judgeArm?: "A" | "B";
  mockJudgePublication?: "complete" | "partial";
  mockFirstJudgeDisplay?: Exclude<JudgeResults, { arm: null }>;
  judgeExposure?: { display_sha256: string; status: string; confirmed_at: string };
  resultsUiVersion?: string;
  rubricVersion?: string;
  comparisonSeenAt?: string;
  seed: KeywordSeed | null;
  adoptionResponses: AdoptionResponse[];
  chapterManifest?:ChapterManifest;
  chapterEvidenceHash?:string;
  chapterEvidenceSchema?:import("./chapter-analysis").ChapterEvidenceSchema;
  chapterCoverage?:unknown;
  chapterResponses:ChapterResponse[];
  /** Frozen once the session left "writing", like the server. */
  adoptionTargets?: ReturnType<typeof adoptionTargets>;
  baseline: Baseline | null;
  responses: ReviewResponse[];
  state: SessionState;
  events: CowriteEvent[];
  reqs: Map<string, MockReq>;
  finalDoc: unknown;
  metrics: unknown;
  /** First display record per kind (server SK S#<sid>#DISPLAY#<kind>, contract 2.27.0). */
  displays: Map<DisplayKind, DisplayRecord>;
  /** Stored survey answers (server SURVEY#PRE / SURVEY#POST `survey` JSON). */
  pre?: Record<string, unknown>;
  post?: Record<string, unknown>;
  /** -judge-ab-v7 only (contract 2.28.0): the Judge JOB written at the Chapter freeze (server JW#…/JOB). */
  judgeJob?: MockJudgeJob;
}

/** Server app/judge_job.py JOB, reduced to what the participant API reads. */
interface MockJudgeJob {
  state: "queued" | "running" | "published" | "closed";
  deadlineAt: string;
  endReason?: string;
  /** The JOB's frozen Chapter count (N of progress_percent). */
  chapters: number;
  /** Chapter ids with a validated evaluation: the server's units with a CALL status "succeeded". */
  validated: Set<string>;
}

const sessions = new Map<string, MockSession>();
// Mock logs in as one participant. This assignment lasts as long as its in-memory sessions.
const judgeArms = new Map<string, "A" | "B">();

// The mock participant's consent records and first onboarding choices, both by consent_version
// (server PK M#<member>, SK CONSENT#<version> / ONBOARDING#<version>; contract 2.26.0). Lost on refresh.
const consents = new Map<string, ConsentRecord>();
const onboardings = new Map<string, OnboardingRecord>();

/** Forget the mock participant's consent and onboarding (tests: one fresh member per case, like the server). */
export function resetMockParticipant(): void {
  consents.clear();
  onboardings.clear();
}

// JUDGE_DEADLINE_SEC of the server (default 300 s): a v7 JOB's deadline is its freeze time + this.
let judgeDeadlineSec = 300;

/** Test hook: the mock's JUDGE_DEADLINE_SEC for JOBs frozen from now on (0 = the wait ends at once). */
export function setMockJudgeDeadlineSec(seconds: number): void {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("deadline seconds must be >= 0");
  judgeDeadlineSec = seconds;
}

/**
 * Test hook, a stand-in for the worker (there is none in the mock): end a waiting v7 JOB as
 * published (the server's worker publish) or closed (cancel / no success). The first end wins,
 * like the server. A published JOB does not add Judge results to the mock (B stays unavailable).
 */
export function endMockJudgeJob(sid: string, state: "published" | "closed", endReason = state === "published" ? "complete" : "no_success"): void {
  const job = sessions.get(sid)?.judgeJob;
  if (!job) throw new Error("no Judge JOB for this mock session");
  if (job.state === "queued" || job.state === "running") Object.assign(job, { state, endReason });
}

/**
 * Test hook, a stand-in for the worker's validated CALL (status "succeeded"): count `chapterId` as a
 * Chapter with at least one validated evaluation, which raises the waiting progress_percent.
 */
export function markMockJudgeChapterValidated(sid: string, chapterId: string): void {
  const s = sessions.get(sid);
  const job = s?.judgeJob;
  if (!job) throw new Error("no Judge JOB for this mock session");
  if (!s.chapterManifest?.chapters.some((c) => c.chapter_id === chapterId)) throw new Error("not a frozen Chapter of this session");
  job.validated.add(chapterId);
}

/** Same rule as server app/judge_job.py settle_job: past the deadline, a queued/running JOB closes. */
function settleMockJudgeJob(s: MockSession): "not_enqueued" | "waiting" | "done" {
  const job = s.judgeJob;
  if (!job) return "not_enqueued";
  if ((job.state === "queued" || job.state === "running") && new Date().toISOString() >= job.deadlineAt) {
    // The mock has no worker queue (JUDGE_ENQUEUE_ENABLED off): the server's reason is worker_disabled.
    Object.assign(job, { state: "closed", endReason: "worker_disabled" });
  }
  return job.state === "queued" || job.state === "running" ? "waiting" : "done";
}

const isJudgeWaitSession = (s: MockSession) => !!s.judgeArm && usesJudgeWait(s.resultsUiVersion);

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

/** Same as server mock_ai.MOCK_REFUSE_MARKER: a request with it gets the fixed refusal, like an off-topic one. */
const MOCK_REFUSE_MARKER = "[mock-refuse]";

/** Same as server mock_ai.mock_instruction_panel: three sentences picked by the instruction length. */
function mockInstructionPanel(instruction: string): string {
  if (instruction.includes(MOCK_REFUSE_MARKER)) return INSTRUCTION_REFUSAL;
  const size = CONTINUATIONS.length;
  const start = Array.from(instruction).length % size;
  return [0, 1, 2].map((i) => CONTINUATIONS[(start + i) % size]).join(" ");
}

/** Same as server mock_ai.mock_review_panel: the AI solo draft on the topic (review buttons). */
function mockReviewPanel(topic: string): string {
  const size = CONTINUATIONS.length;
  const start = Array.from(topic).length % size;
  const rest = [0, 1, 2].map((i) => CONTINUATIONS[(start + i) % size]).join(" ");
  return `[mock] ${topic}에 대한 짧은 이야기. ${rest}`;
}

/** Requests of the writing process: review-button requests (after PRE) are left out, like the server. */
const writingReqs = (s: MockSession) => [...s.reqs.values()].filter((r) => r.phase !== "review");

/** Server sessions.CreateSessionRequest: optional study version ids and the shown task wording. */
const VERSION_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
function validStudyVersions(body: Record<string, unknown>): boolean {
  for (const name of ["analysis_version", "rubric_version", "task_version"]) {
    const v = body[name];
    if (v != null && (typeof v !== "string" || v.length > 64 || !VERSION_RE.test(v))) return false;
  }
  const text = body.task_text;
  if (text != null && (typeof text !== "string" || Array.from(text).length > 500 || !text.trim())) return false;
  return (text == null) === (body.task_version == null);
}

const SHA256_RE = /^[0-9a-f]{64}$/;
/** A version id like the other study versions: the server's pattern, at most 64 characters. */
const versionId = (v: unknown): v is string => typeof v === "string" && v.length <= 64 && VERSION_RE.test(v);
/** Same as the server's CLIENT_TIME_PATTERN: an ISO 8601 date-time with seconds and an offset. */
const CLIENT_TIME_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$/;
/** Optional client time: absent/null, or an ISO 8601 time of at most 64 characters (no free text). */
const clientTime = (v: unknown) => v == null || (typeof v === "string" && v.length <= 64 && CLIENT_TIME_RE.test(v));
/** Unknown fields are refused like the server's extra="forbid" request models. */
const onlyKeys = (body: Record<string, unknown>, keys: readonly string[]) => Object.keys(body).every((k) => keys.includes(k));

/** PUT /participant/consent (contract 2.26.0): validate, then store once per consent_version. */
function putConsent(body: Record<string, unknown>): ConsentRecord {
  if (!onlyKeys(body, ["consent_version", "consent_text_sha256", "agreed"]) || !versionId(body.consent_version) ||
    typeof body.consent_text_sha256 !== "string" || !SHA256_RE.test(body.consent_text_sha256) || body.agreed !== true) {
    throw new MockError(400, "invalid_request");
  }
  const old = consents.get(body.consent_version);
  if (old) {
    if (old.consent_text_sha256 !== body.consent_text_sha256) throw new MockError(409, "conflict", { consent_version: old.consent_version });
    return old;
  }
  const record: ConsentRecord = { consent_version: body.consent_version, consent_text_sha256: body.consent_text_sha256, agreed_at: now() };
  consents.set(record.consent_version, record);
  return record;
}

/**
 * PUT /participant/onboarding (contract 2.26.0), in the server's order: the body shape (display_order
 * is exactly the ONBOARDING_VARIANTS pair in some order, 400), then in the study 403
 * variant_not_allowed for the first shown method not in STUDY_VARIANTS, then the consent of that
 * version (409 consent_required). One record per consent_version, first write wins (a different
 * order or choice for the same version: 409 conflict with the stored order and choice).
 */
function putOnboarding(body: Record<string, unknown>, environment: "local" | "pilot" | "study", studyVariants: readonly string[]): OnboardingRecord {
  const order = body.display_order;
  if (!onlyKeys(body, ["consent_version", "display_order", "chosen_variant", "shown_at", "chosen_at"]) ||
    !versionId(body.consent_version) || !Array.isArray(order) || order.length !== 2 ||
    !order.every((v) => typeof v === "string") || [...order].sort().join("\n") !== [...ONBOARDING_VARIANTS].sort().join("\n") ||
    typeof body.chosen_variant !== "string" || !order.includes(body.chosen_variant) ||
    !clientTime(body.shown_at) || !clientTime(body.chosen_at)) {
    throw new MockError(400, "invalid_request");
  }
  const displayOrder = order as string[];
  if (environment === "study") {
    const unlisted = displayOrder.find((v) => !studyVariants.includes(v));
    if (unlisted !== undefined) throw new MockError(403, "variant_not_allowed", { variant: unlisted });
  }
  if (!consents.has(body.consent_version)) throw new MockError(409, "consent_required", { consent_version: body.consent_version });
  const stored = onboardings.get(body.consent_version);
  if (stored) {
    const same = stored.chosen_variant === body.chosen_variant && stored.display_order.join("\n") === displayOrder.join("\n");
    if (!same) throw new MockError(409, "conflict", { display_order: [...stored.display_order], chosen_variant: stored.chosen_variant });
    return stored;
  }
  const record: OnboardingRecord = {
    consent_version: body.consent_version,
    display_order: [...displayOrder],
    chosen_variant: body.chosen_variant,
    shown_at: (body.shown_at as string | null | undefined) ?? null,
    chosen_at: (body.chosen_at as string | null | undefined) ?? null,
    received_at: now(),
  };
  onboardings.set(record.consent_version, record);
  return record;
}

/**
 * GET /participant/consent[?consent_version=]: that version's consent (or, without the parameter,
 * the latest stored one, insertion order) and the onboarding of the same consent version.
 */
function participantState(query: string | undefined) {
  const params = new URLSearchParams(query ?? "");
  let consent: ConsentRecord | null;
  if (params.has("consent_version")) {
    const version = params.get("consent_version");
    if (!versionId(version)) throw new MockError(400, "invalid_request");
    consent = consents.get(version) ?? null;
  } else {
    consent = [...consents.values()].at(-1) ?? null;
  }
  return { consent, onboarding: consent ? onboardings.get(consent.consent_version) ?? null : null };
}

/** Same as server mock_ai.mock_instruction_rewrite. */
function mockInstructionRewrite(selection: string, instruction: string): string {
  if (instruction.includes(MOCK_REFUSE_MARKER)) return INSTRUCTION_REFUSAL;
  return selection.replace(/\S+/u, (w) => `[다듬음]${w}`);
}

/** Server ai.request_ai: instruction required (1-500 after trimming) on instruction buttons, refused elsewhere. */
/** Server buttons.INSTRUCTION_RAW_MAX: the raw value's cap; 1-500 applies after trimming. */
const INSTRUCTION_RAW_MAX = 2000;
/** Server buttons.INSTRUCTION_MAX (and SDK INSTRUCTION_MAX_CHARS), after trimming. */
const INSTRUCTION_MAX = 500;

function instructionOf(button: Button, body: Record<string, unknown>): string | undefined {
  const raw = body.instruction;
  if (raw !== undefined && raw !== null && (typeof raw !== "string" || Array.from(raw).length > INSTRUCTION_RAW_MAX)) {
    throw new MockError(400, "invalid_request");
  }
  if (!button.instruction) {
    if (raw !== undefined && raw !== null) throw new MockError(400, "invalid_request");
    return undefined;
  }
  const text = typeof raw === "string" ? raw.trim() : "";
  const n = Array.from(text).length;
  if (n < 1 || n > INSTRUCTION_MAX) throw new MockError(400, "invalid_request");
  return text;
}

/** Server surveys PreSurvey/PostSurvey optional items (contracts 2.15.0 and 2.21.0). */
function validateSurveyItems(body: Record<string, unknown>) {
  const guess = body.registration_guess;
  if (guess != null && guess !== "full" && guess !== "partial" && guess !== "none") throw new MockError(400, "invalid_request");
  const own = body.ownership;
  if (own != null && !likert(own)) throw new MockError(400, "invalid_request");
  validateReasonItems(body);
}

/**
 * Server surveys._check_reason_items (contract 2.21.0): ai_pct a strict 0–100 integer, coauthor 1–5,
 * reason_tags 1–7 unique known codes, reason_other (1–200 code points after trimReasonOther) iff "other".
 */
function validateReasonItems(body: Record<string, unknown>) {
  const bad = () => new MockError(400, "invalid_request");
  const pct = body.ai_pct;
  if (pct != null && !(typeof pct === "number" && Number.isInteger(pct) && pct >= 0 && pct <= 100)) throw bad();
  if (body.coauthor != null && !likert(body.coauthor)) throw bad();
  const tags = body.reason_tags;
  if (tags != null) {
    if (!Array.isArray(tags) || tags.length < 1 || tags.length > REASON_TAGS.length) throw bad();
    if (!tags.every((t) => (REASON_TAGS as readonly unknown[]).includes(t)) || new Set(tags).size !== tags.length) throw bad();
  }
  const other = body.reason_other;
  if (other != null && typeof other !== "string") throw bad();
  if ((Array.isArray(tags) && tags.includes("other")) !== (other != null)) throw bad();
  if (typeof other === "string") {
    const n = Array.from(trimReasonOther(other)).length;
    if (n < 1 || n > REASON_OTHER_MAX_CHARS) throw bad();
  }
}

/** Server PreSurvey: `reason` may be empty only with reason_tags (contract 2.21.0). A missing reason is not checked here. */
function validatePreReason(body: Record<string, unknown>) {
  const tags = body.reason_tags;
  if (body.reason === "" && !(Array.isArray(tags) && tags.length > 0)) throw new MockError(400, "invalid_request");
}

/** The contract 2.21.0 items, in the server's field order, null = not sent; reason_other trimmed. */
function reasonItems(body: Record<string, unknown>): Record<string, unknown> {
  return {
    ai_pct: body.ai_pct ?? null,
    coauthor: body.coauthor ?? null,
    reason_tags: body.reason_tags ?? null,
    reason_other: typeof body.reason_other === "string" ? trimReasonOther(body.reason_other) : null,
  };
}

/** Server surveys.survey_pre: the PRE survey JSON as stored (server field order, unsent items left out). */
function storedPre(s: MockSession, body: Record<string, unknown>): Record<string, unknown> {
  const data = dropUnsent({
    self_pct: body.self_pct,
    reason: body.reason,
    author_claim: body.author_claim ?? null,
    registration_guess: body.registration_guess ?? null,
    ownership: body.ownership ?? null,
    ...reasonItems(body),
  });
  if (s.seed?.protocol !== "keyword-chapter-v2" || body.author_claim == null) delete data.author_claim;
  for (const name of Object.keys(data)) if (data[name] === undefined) delete data[name];
  return data;
}

/** Server surveys.SelfQuadrant (contract 2.16.0): the SDK OwnershipCell strings. */
const SELF_QUADRANTS: readonly unknown[] = ["aligned_high", "over_attribution", "under_attribution", "aligned_low"];
const OPTIONAL_ITEMS = ["registration_guess", "ownership"] as const;
const POST_ONLY_ITEMS = ["solo_difference", "self_quadrant"] as const;
const REASON_ITEMS = ["ai_pct", "coauthor", "reason_tags", "reason_other"] as const;
/** Server surveys.CHANGE_TRACKED: items with a PRE → POST <name>_changed_computed flag. */
const CHANGE_TRACKED = [...OPTIONAL_ITEMS, "ai_pct", "coauthor"] as const;

/** Server surveys._drop_unsent: optional items are stored only when sent. */
function dropUnsent(payload: Record<string, unknown>): Record<string, unknown> {
  for (const name of [...OPTIONAL_ITEMS, ...POST_ONLY_ITEMS, ...REASON_ITEMS]) if (payload[name] == null) delete payload[name];
  return payload;
}

/** Server surveys.survey_post: the POST survey JSON as stored (same fields, same computed flags). */
function storedPost(s: MockSession, body: Record<string, unknown>): Record<string, unknown> {
  const v2 = s.seed?.protocol === "keyword-chapter-v2";
  const data = dropUnsent({
    changed: body.changed,
    author_claim: body.author_claim ?? null,
    new_pct: body.new_pct,
    reason: body.reason,
    liked: body.liked,
    disliked: body.disliked,
    results_shown_at: body.results_shown_at ?? null,
    post_opened_at: body.post_opened_at ?? null,
    registration_guess: body.registration_guess ?? null,
    ownership: body.ownership ?? null,
    solo_difference: body.solo_difference ?? null,
    self_quadrant: body.self_quadrant ?? null,
    ...reasonItems(body),
  });
  const pre = s.pre ?? {};
  if (v2) data.author_claim_changed_computed = (pre.author_claim ?? null) !== body.author_claim;
  else delete data.author_claim;
  data.changed_computed = typeof pre.self_pct === "number" && body.new_pct !== pre.self_pct;
  if (usesIndependentSurveys(s.resultsUiVersion)) delete data.changed;
  else if (usesServerComputedChange(s.resultsUiVersion)) data.changed = data.changed_computed;
  for (const name of CHANGE_TRACKED) {
    if (name in data && pre[name] != null) data[`${name}_changed_computed`] = data[name] !== pre[name];
  }
  return data;
}

/** A strict 1–5 integer (server Field(ge=1, le=5, strict=True)). */
const likert = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5;

/** Server events._valid_part: one part of a panel answer (part_index in [0, part_count), text a piece of the answer). */
function validPart(payload: Record<string, unknown>, req: MockReq): boolean {
  const { part_index: index, part_count: count, text } = payload;
  if (!(Number.isInteger(index) && Number.isInteger(count) && (index as number) >= 0 && (index as number) < (count as number))) return false;
  if (typeof text !== "string" || text.length === 0) return false;
  // Exactly the part at part_index of an answer of part_count parts (server events._valid_part).
  const parts = splitAnswerParts(String(req.response.proposed ?? ""));
  return count === parts.length && text === parts[index as number];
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

/** When GET review opens, per review mode (server review.REVIEW_STATUSES). */
const REVIEW_STATUSES: Record<ReturnType<typeof reviewMode>, readonly string[]> = {
  none: [], "baseline-v1": ["revealed", "post_done"], keyword: ["pre_done", "revealed", "post_done"],
};
const reviewKind = (s: MockSession) => protocolOf(s.seed)?.review_kind;

function get(sid: string): MockSession {
  const s = sessions.get(sid);
  if (!s) throw new MockError(404, "not_found");
  return s;
}

function writing(s: MockSession) {
  if (s.state.status !== "writing") throw new MockError(409, "session_closed");
}

/** Server deps.require_lease (the mock does not expire leases). */
function leaseHeld(s: MockSession, clientId: unknown) {
  if (s.state.lease_client !== clientId) throw new MockError(409, "lease_held", { lease_until: s.state.lease_until ?? "" });
}

/** Server sessions._check_doc_hash: the sent doc_sha256 must be the doc's sha256Json. */
function docHash(body: Record<string, unknown>): string {
  const actual = sha256Json(body.doc);
  if (actual !== body.doc_sha256) throw new MockError(400, "invalid_request", { expected: actual });
  return actual;
}

/** Server surveys._require_status: 409 conflict with details {status}. */
function requireStatus(s: MockSession, ...allowed: string[]) {
  if (!allowed.includes(s.state.status)) throw new MockError(409, "conflict", { status: s.state.status });
}

/** Server review.enabled_meta. */
function reviewEnabled(s: MockSession) {
  if (reviewMode(s) === "none") throw new MockError(409, "review_disabled");
}

/** Server chapters._require_chapter. */
function requireChapter(s: MockSession) {
  if (reviewKind(s) !== "chapter") throw new MockError(409, "wrong_protocol");
  if (!["pre_done", "revealed", "post_done"].includes(s.state.status)) throw new MockError(409, "conflict");
}

const now = () => new Date().toISOString();
function validateAuthorClaimValue(claim: unknown) {
  if (claim != null && claim !== "yes" && claim !== "no" && claim !== "unsure") {
    throw new MockError(400, "invalid_request");
  }
}

function requireVersionedAuthorClaim(s: MockSession, claim: unknown) {
  const required = s.seed?.protocol === "keyword-chapter-v2";
  if (required !== (claim != null)) {
    throw new MockError(400, "invalid_request");
  }
}

/** Isolated E2E fixture. There is no HTTP publication path in the SDK Mock. */
export function seedMockJudgePublication(sessionId: string, outcome: "complete" | "partial") {
  const env: Record<string, string | undefined> = process.env;
  if (env.COWRITE_COMPAT_MOCK_ARM === undefined) throw Error("isolated Mock worker required");
  const session = get(sessionId);
  if (!session.judgeArm || !session.chapterManifest || !chaptersRated(session)) {
    throw Error("only a consented Chapter fixture with completed human ratings can publish");
  }
  session.mockJudgePublication = outcome;
}

function mockJudgeResults(session: MockSession, acknowledgeUnavailable = false): JudgeResults {
  if (!session.judgeArm) return { arm: null };
  if (!["revealed", "post_done"].includes(session.state.status) ||
      resultsLockedBy(session, false).length || !session.metrics || !session.chapterManifest) {
    throw new MockError(409, "review_required");
  }
  if (session.mockFirstJudgeDisplay && !acknowledgeUnavailable) return session.mockFirstJudgeDisplay;
  let shown: Omit<Extract<JudgeResults, {status: "available"}>, "display_sha256"> |
    {arm: "A"; status: "facts_only"} | {arm: "B"; status: "unavailable"};
  if (session.judgeArm === "A") shown = {arm: "A", status: "facts_only"};
  else if (acknowledgeUnavailable || !session.mockJudgePublication) shown = {arm: "B", status: "unavailable"};
  else {
    const score: JudgeScoreView = {status: "succeeded", ratings: {content: "3", structure: "3", expression: "3", word: "3"}};
    const remaining: JudgeScoreView = session.mockJudgePublication === "partial" ? {status: "failed", ratings: null} : score;
    shown = {arm: "B", status: "available",
      presentation: usesBarDotsJudge(session.resultsUiVersion) ? "bar-dots-v1" : "ordinal-v2", is_demo: true,
      chapters: session.chapterResponses.map(({chapter_id}) => ({chapter_id, calls: [score, remaining, remaining, remaining]}))};
  }
  const factsHash = sha256Json({
    metrics: session.metrics,
    manifest_sha256: sha256Json(session.chapterManifest),
    evidence_sha256: session.chapterEvidenceHash,
    results_ui_version: session.resultsUiVersion,
    chapter_responses: [...session.chapterResponses].sort((a, b) => a.chapter_id.localeCompare(b.chapter_id)),
  });
  return { ...shown, display_sha256: sha256Json({ ...shown, facts_sha256: factsHash }) };
}

function route(method: string, path: string, body: Record<string, unknown>, environment: "local" | "pilot" | "study", studyVariants: readonly string[]): unknown {
  const pilotAllowed = environment === "local" || (environment === "pilot" && !!process.env.NEXT_PUBLIC_PREVIEW);
  const judgeBuild = process.env.NEXT_PUBLIC_JUDGE_DISCLOSURE === "1";
  // Same split as the server's _judge_session_allowed: the v6 A/B also in the study, the ordinal UI not,
  // and the v7 wait (contract 2.28.0) only in local (never the pilot, preview or not). The study also
  // needs the server's worker queue (JUDGE_ENQUEUE_ENABLED, off by default), which the mock does not
  // model, so the mock keeps the study at the server default: refused.
  const judgeV6Enabled = judgeBuild && (pilotAllowed || environment === "study");
  const judgeV7Enabled = judgeBuild && environment === "local";
  const judgeOrdinalEnabled = judgeBuild && pilotAllowed;
  const invalidRule = (rule: string) => new MockError(400, "invalid_request", {rule});
  const [pathname, query] = path.split("?", 2);
  path = pathname;
  const parts = path.split("/").filter(Boolean); // e.g. ["sessions", sid, "events"]
  if (method === "GET" && path === "/me") return { member_id: "member1" };
  if (method === "GET" && path === "/models") return MOCK_MODELS;
  if (method === "GET" && path === "/sessions/judge-consent") return { enabled: judgeV6Enabled, chapter_v6: true }; // v6 starts in every environment since 2.25.0 (the study too)

  if (method === "GET" && path === "/participant/consent") return participantState(query);
  if (method === "PUT" && path === "/participant/consent") return putConsent(body);
  if (method === "PUT" && path === "/participant/onboarding") return putOnboarding(body, environment, studyVariants);

  if (method === "POST" && path === "/sessions") {
    // Request shape first (server: pydantic CreateSessionRequest, checked before the handler runs).
    if (typeof body.variant !== "string") throw new MockError(400, "invalid_request");
    if (typeof body.topic !== "string" || !body.topic.trim() || Array.from(body.topic).length > 100) throw new MockError(400, "invalid_request");
    if (body.keyword_seed != null && !validKeywordSeed(body.keyword_seed, true)) throw new MockError(400, "invalid_request");
    if (!validStudyVersions(body)) throw new MockError(400, "invalid_request");
    const seed = body.keyword_seed as KeywordSeed | undefined;
    const version = body.results_ui_version;
    if (version != null && (typeof version !== "string" || version.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(version))) {
      throw new MockError(400, "invalid_request");
    }
    const consent = body.judge_disclosure_consent;
    if (consent !== undefined && typeof consent !== "boolean") throw new MockError(400, "invalid_request");
    // Client build info (contract 2.27.0): optional, exact formats when sent.
    if (body.build_git_sha != null && (typeof body.build_git_sha !== "string" || !/^[0-9a-f]{40}$/.test(body.build_git_sha))) throw new MockError(400, "invalid_request");
    if (body.variant_tree_sha256 != null && (typeof body.variant_tree_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(body.variant_tree_sha256))) throw new MockError(400, "invalid_request");
    // STUDY_VARIANTS (contract 2.25.0): the study starts only the listed variants, before every creation rule.
    if (environment === "study" && !studyVariants.includes(body.variant)) throw new MockError(403, "variant_not_allowed", { variant: body.variant });
    if (body.keyword_seed != null && body.review_enabled !== true) throw new MockError(400, "invalid_request");
    if (!creationAllowed(body)) throw new MockError(400, "invalid_request");
    if ([MAIN_REPLAY_UI_VERSION, MAIN_JUDGE_UI_VERSION, DEFAULTED_POST_UI_VERSION, AB_JUDGE_UI_VERSION].some(ui => version === ui))
      throw invalidRule("retired_chapter_ui");
    const modern = usesPilotChapterUI(version);
    if (modern && (body.variant !== "junhyun-review" || seed?.protocol !== "keyword-chapter-v2"))
      throw invalidRule("chapter_ui_environment");
    if (modern !== (body.rubric_version === INVERSE_OWNERSHIP_RUBRIC) ||
        (protocolOf(seed)?.review_kind === "chapter" && body.rubric_version != null &&
          body.rubric_version !== LEGACY_CHAPTER_RUBRIC && body.rubric_version !== INVERSE_OWNERSHIP_RUBRIC))
      throw invalidRule("chapter_rubric");
    if ((consent === true) !== (version === JUDGE_RESULTS_UI_VERSION || usesBarDotsJudge(version)))
      throw invalidRule("judge_consent");
    if (consent && (!(usesJudgeWait(version) ? judgeV7Enabled : usesBarDotsJudge(version) ? judgeV6Enabled : judgeOrdinalEnabled) || body.variant !== "junhyun-review" || seed?.protocol !== "keyword-chapter-v2"))
      throw invalidRule("judge_disabled");
    if (version == null && seed?.protocol === "keyword-chapter-v2") throw new MockError(400, "invalid_request");
    const scope = usesBarDotsJudge(version) ? "pilot-ab" : String(version);
    if (consent && !judgeArms.has(scope)) judgeArms.set(scope, Math.random() < 0.5 ? "A" : "B");
    const sid = crypto.randomUUID();
    sessions.set(sid, {
      reviewEnabled: body.review_enabled === true,
      ...(consent ? { judgeArm: judgeArms.get(scope) } : {}),
      // Stored in META for every session that sends it (Chapter v2 study META, or the 2.15.0 study versions).
      ...(typeof version === "string" ? { resultsUiVersion: version } : {}),
      ...(typeof body.rubric_version === "string" ? { rubricVersion: body.rubric_version } : {}),
      seed: seed?.protocol === "keyword-chapter-v2" ? { ...seed, study_role: "free" } : seed ?? null,
      adoptionResponses: [],
      chapterResponses: [],
      baseline: null,
      responses: [],
      state: {
        session_id: sid,
        variant: String(body.variant),
        topic: String(body.topic),
        ...(body.submit_min_chars === 180 ? { submit_min_chars: 180 as const } : {}),
        ...(body.submit_min_chars === 400 ? { submit_min_chars: 400 as const, submit_max_chars: 700 as const } : {}),
        ...(body.submit_min_chars === 120 && body.submit_max_chars === 700 ? { submit_min_chars: 120 as const, submit_max_chars: 700 as const } : {}),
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
      displays: new Map(),
    });
    return { session_id: sid, status: "writing", last_seq: 0, buttons_sha256: "mock" };
  }

  // Server order for /display: the body and summary rules (400) before the session (404, 409).
  const display = method === "POST" && parts.length === 3 && parts[2] === "display" ? displayBody(body) : null;
  // POST /judge-preparation takes {} (server: extra fields are 400 before the session is read).
  if (method === "POST" && parts.length === 3 && parts[2] === "judge-preparation" && Object.keys(body).length) throw new MockError(400, "invalid_request");
  const s = get(parts[1]);
  const action = parts.slice(2).join("/");
  const st = s.state;

  switch (`${method} ${action}`) {
    case "GET judge-results":
      return mockJudgeResults(s);
    case "POST judge-preparation": {
      // Server app/judge_disclosure.py judge_preparation: protocol, status and gate, then settle.
      if (!isJudgeWaitSession(s)) throw new MockError(409, "wrong_protocol");
      if (st.status === "revealed" || st.status === "post_done") return { status: "done" };
      const locked_by = st.status === "pre_done" ? resultsLockedBy(s, false) : ["chapter_review"];
      if (locked_by.length) throw new MockError(409, "review_required", { locked_by });
      if (settleMockJudgeJob(s) !== "waiting") return { status: "done" };
      const job = s.judgeJob!;
      return { status: "waiting", deadline_at: job.deadlineAt, progress_percent: judgeProgressPercent(job.validated.size, job.chapters) };
    }
    case "POST judge-exposure": {
      if (Object.keys(body).length !== 2 || typeof body.display_sha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(body.display_sha256) ||
        typeof body.status !== "string" || !["facts_only", "available", "unavailable"].includes(body.status)) {
        throw new MockError(400, "invalid_request");
      }
      // Match the server: a late publication does not change the unavailable view's digest.
      const shown = mockJudgeResults(s, body.status === "unavailable");
      if (!shown.arm || shown.status !== body.status || shown.display_sha256 !== body.display_sha256) {
        throw new MockError(409, "judge_result_invalid");
      }
      if (s.judgeExposure) {
        if (s.judgeExposure.status !== shown.status || s.judgeExposure.display_sha256 !== shown.display_sha256) {
          throw new MockError(409, "judge_result_invalid");
        }
        return { confirmed_at: s.judgeExposure.confirmed_at };
      }
      requireStatus(s, "revealed");
      const confirmed_at = now();
      s.mockFirstJudgeDisplay = shown;
      s.judgeExposure = { status: shown.status, display_sha256: shown.display_sha256, confirmed_at };
      return { confirmed_at };
    }
    case "GET baseline":
      return { enabled: reviewMode(s) !== "none", baseline: s.baseline, ...(s.seed ? {seed: s.seed} : {}),
        ...(s.judgeArm ? {judge_disclosure_active: true} : {}) };
    case "POST baseline": {
      // Server order: review enabled, writing, protocol, lease, doc hash, frozen, seq, content.
      reviewEnabled(s);
      writing(s);
      if (reviewMode(s) !== "baseline-v1") throw new MockError(409, "conflict");
      leaseHeld(s, body.client_id);
      docHash(body);
      const next = { seq: Number(body.seq), doc: body.doc, doc_sha256: String(body.doc_sha256), intent: String(body.intent).trim(), created_at: now() };
      if (s.baseline) {
        if (s.baseline.seq !== next.seq || s.baseline.doc_sha256 !== next.doc_sha256 || s.baseline.intent !== next.intent) throw new MockError(409, "baseline_frozen");
        return s.baseline;
      }
      if (next.seq !== st.last_seq) throw new MockError(409, "unsynced_events");
      if (!next.intent || !docChars(body.doc as DocNode)) throw new MockError(400, "invalid_request");
      if (s.reqs.size) throw new MockError(409, "baseline_conflict");
      s.baseline = next;
      return next;
    }
    case "GET chapters": {
      requireChapter(s);
      return {rubric_version:storedChapterRubric(s.resultsUiVersion, s.rubricVersion),manifest:s.chapterManifest??null,manifest_sha256:s.chapterManifest?sha256Json(s.chapterManifest):null,
        evidence_sha256:s.chapterEvidenceHash??null,evidence_schema:s.chapterManifest?(s.chapterEvidenceSchema??"chapter-evidence-v1"):null,evidence_verified:false,responses:s.chapterResponses,
        complete:chaptersRated(s),
        revealed:st.status!=="pre_done",
        // Server chapters.chapter_state: the accepted manifest while nothing is frozen at pre_done.
        proposed_manifest:!s.chapterManifest&&st.status==="pre_done"?chapterManifest(s.finalDoc,st.last_seq):null,
        segmentation_server_checked:!!s.chapterManifest};
    }
    case "POST chapters": {
      requireChapter(s);
      if(st.status!=="pre_done")throw new MockError(409,"conflict");
      const evidenceSchema=body.evidence_schema??"chapter-evidence-v1";
      if(!["chapter-evidence-v1","chapter-evidence-v2"].includes(String(evidenceSchema)))throw new MockError(400,"invalid_request");
      const expected=chapterManifest(s.finalDoc,st.last_seq);
      const coverage=body.coverage as {events_expected?:number;events_accounted?:number;ai_requests_expected?:number;ai_requests_accounted?:number;missing_ids?:unknown[]}|undefined;
      // Same order as the server: manifest, then requests still processing, then coverage.
      if(!coverage || !Array.isArray(coverage.missing_ids) || coverage.missing_ids.length
        || typeof body.evidence_sha256!=="string" || !/^[a-f0-9]{64}$/.test(body.evidence_sha256)
        || sha256Json(expected)!==sha256Json(body.manifest))throw new MockError(400,"invalid_manifest");
      const chapterReqs=writingReqs(s);
      if(hasProcessingChapterRequests(chapterReqs))throw new MockError(409,"ai_in_progress");
      if(coverage.events_expected!==st.last_seq || coverage.events_accounted!==st.last_seq
        || coverage.ai_requests_expected!==chapterReqs.length || coverage.ai_requests_accounted!==chapterReqs.length)throw new MockError(400,"incomplete_coverage");
      if(s.chapterManifest && (sha256Json(s.chapterManifest)!==sha256Json(body.manifest)
        || (s.chapterEvidenceSchema??"chapter-evidence-v1")!==evidenceSchema || s.chapterEvidenceHash!==body.evidence_sha256 || sha256Json(s.chapterCoverage)!==sha256Json(coverage)))throw new MockError(409,"manifest_conflict");
      // -judge-ab-v7 (contract 2.28.0): the JOB comes with the first freeze only, like the server's transaction.
      if(!s.chapterManifest && isJudgeWaitSession(s))s.judgeJob={state:"queued",deadlineAt:new Date(Date.now()+judgeDeadlineSec*1000).toISOString(),chapters:expected.chapters.length,validated:new Set()};
      s.chapterManifest=expected;s.chapterEvidenceHash=body.evidence_sha256;s.chapterEvidenceSchema=evidenceSchema as import("./chapter-analysis").ChapterEvidenceSchema;s.chapterCoverage=coverage;
      return {rubric_version:storedChapterRubric(s.resultsUiVersion, s.rubricVersion),manifest:expected,manifest_sha256:sha256Json(expected),evidence_sha256:s.chapterEvidenceHash,evidence_schema:s.chapterEvidenceSchema,
        evidence_verified:false,responses:s.chapterResponses,complete:chaptersRated(s),revealed:false,
        proposed_manifest:null,segmentation_server_checked:true};
    }
    case "POST chapter-reviews": {
      const rating=body as unknown as ChapterResponse;
      // Server order: body validation, protocol and status, manifest, then the chapter id.
      if(Object.keys(body).length!==6 || !validRubricAnswer(rating) || typeof rating.chapter_id!=="string"
        || typeof rating.manifest_sha256!=="string" || ![LEGACY_CHAPTER_RUBRIC, INVERSE_OWNERSHIP_RUBRIC].includes(rating.rubric_version))throw new MockError(400,"invalid_request");
      requireChapter(s);
      if(st.status!=="pre_done")throw new MockError(409,"conflict");
      // No manifest yet, or a different one, is 409 manifest_missing.
      if(!s.chapterManifest||rating.manifest_sha256!==sha256Json(s.chapterManifest))throw new MockError(409,"manifest_missing");
      if(!s.chapterManifest.chapters.some(x=>x.chapter_id===rating.chapter_id))throw new MockError(400,"invalid_chapter");
      if (rating.rubric_version !== storedChapterRubric(s.resultsUiVersion, s.rubricVersion)) throw new MockError(400,"invalid_request");
      rating.reason=rating.reason.trim();
      const previous=s.chapterResponses.find(r=>r.chapter_id===rating.chapter_id);
      if(previous&&sha256Json(previous)!==sha256Json(rating))throw new MockError(409,"review_conflict");
      if(!previous)s.chapterResponses.push(rating);return {ok:true,response:rating};
    }
    case "GET review":
      reviewEnabled(s);
      if (!REVIEW_STATUSES[reviewMode(s)].includes(st.status)) throw new MockError(409, "conflict");
      return { ...(reviewKind(s) === "adoption" ? {adoption: adoptionState(s)} : {}), baseline: s.baseline, responses: s.responses, analysis_status: "not_connected", final_seq: st.last_seq, final_doc_sha256: sha256Json(s.finalDoc) };
    case "POST adoption-review": {
      // Server order: body validation, review enabled, protocol and status, then the target.
      if (!validAdoption(body)) throw new MockError(400, "invalid_request");
      reviewEnabled(s);
      if (reviewKind(s) !== "adoption" || st.status !== "pre_done") throw new MockError(409, "conflict");
      if (!adoptionState(s).targets.some((t) => t.seq === body.seq && t.event_id === body.event_id && t.end_seq === body.end_seq)) throw new MockError(400, "invalid_request");
      const old = s.adoptionResponses.find((r) => r.seq === body.seq);
      if (old && sha256Json(old) !== sha256Json(body)) throw new MockError(409, "review_conflict");
      if (!old) s.adoptionResponses.push(body);
      return {ok: true};
    }
    case "POST review": {
      if (body.change_assessment !== undefined && !isChangeAssessment(body.change_assessment)) throw new MockError(400, "invalid_request");
      if (!s.reviewEnabled || st.status !== "revealed") throw new MockError(409, "conflict");
      const ev = s.events.find((e) => e.seq === body.seq && e.event_id === body.event_id);
      if (!ev || !s.baseline || ev.seq <= s.baseline.seq || !TEXT_REVISION.has(ev.type)) throw new MockError(400, "invalid_request");
      const old = s.responses.find((r) => r.seq === body.seq && r.comparison === body.comparison);
      if (old && JSON.stringify(old) !== JSON.stringify(body)) throw new MockError(409, "review_conflict");
      if (!old) s.responses.push(body as unknown as ReviewResponse);
      return { ok: true, response: body };
    }
    case "GET ":
      return {
        ...st, active_suggestion: activeSuggestion(s), can_reopen: st.status === "submitted", results_locked_by: sessionLockedBy(s),
        ...(new URLSearchParams(query).get("include_results_ui_version") === "true" && s.resultsUiVersion
          ? { results_ui_version: s.resultsUiVersion } : {}),
      };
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
      // The same projection as the server and the export audit (ai-record.ts), from a stored-row shape.
      return {
        requests: [...s.reqs.entries()].map(([id, r]) => aiRecordFromExportRow({
          SK: `S#${parts[1]}#AI#${id}#REQ`, model_id: "mock", button_id: r.button_id, stage: r.stage,
          output: r.output, status: r.status, base_seq: r.base_seq, started_at: r.started_at,
          selection: JSON.stringify({ text: r.context }), response: JSON.stringify(r.response),
          ...(r.instruction !== undefined ? { instruction: r.instruction } : {}),
          ...(r.phase ? { phase: r.phase } : {}),
        })),
      };
    case "POST lease":
      writing(s);
      st.lease_client = String(body.client_id);
      st.lease_until = new Date(Date.now() + 60_000).toISOString();
      return { lease_until: st.lease_until };
    case "POST events": {
      // Like the server's request validation: an unknown type rejects the whole batch.
      if ((body.events as CowriteEvent[]).some((ev) => !(EVENT_TYPES as readonly string[]).includes(ev.type) && !CUSTOM_EVENT_TYPE.test(ev.type))) {
        throw new MockError(400, "invalid_request");
      }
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
      // Server ai._request_review: after PRE only review buttons answer; others keep session_closed.
      if (st.status !== "writing") return reviewAnswer(s, body);
      writing(s);
      if (baselineMissing(s)) throw new MockError(409, "baseline_required");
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
      if (button.phase === "review") throw new MockError(409, "conflict", { status: "writing" });
      const instruction = instructionOf(button, body);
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
        instruction !== undefined
          ? button.output === "panel" ? mockInstructionPanel(instruction) : mockInstructionRewrite(selection, instruction)
          : button.output === "panel"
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
        ...(instruction !== undefined ? { instruction } : {}),
      });
      return response;
    }
    case "POST submit": {
      // Server order (sessions.submit): doc hash, then a retry of the same submit, then the
      // document check, length, baseline, lease and unsynced events.
      const docSha = docHash(body);
      if (st.status !== "writing") {
        if (st.final_doc_sha256 === docSha) return { status: "submitted" };
        throw new MockError(409, "conflict");
      }
      if(protocolOf(s.seed)?.document_check) {
        try { chapterManifest(body.doc,st.last_seq); }
        catch { throw new MockError(400,"invalid_request"); }
      }
      {
        const chars = docChars(body.doc as DocNode);
        const { min: low, max: high } = submitRange(st);
        if (chars < low || chars > high) {
          throw new MockError(400, "invalid_request", { chars, min: low, max: high });
        }
      }
      if (baselineMissing(s)) throw new MockError(409, "baseline_required");
      leaseHeld(s, body.client_id);
      if (Number(body.final_seq) !== st.last_seq) throw new MockError(409, "unsynced_events", { last_seq: st.last_seq });
      for (const r of s.reqs.values()) if (r.status === "pending") r.status = "abandoned";
      s.finalDoc = body.doc;
      st.final_seq = st.last_seq;
      st.final_doc_sha256 = docSha;
      st.status = "submitted";
      return { status: "submitted" };
    }
    case "POST survey/pre":
      validateAuthorClaimValue(body.author_claim);
      validateSurveyItems(body);
      validatePreReason(body);
      // POST only (the server's PreSurvey forbids extra fields).
      if (body.solo_difference !== undefined || body.self_quadrant !== undefined) throw new MockError(400, "invalid_request");
      requireStatus(s, "submitted");
      if (usesIndependentSurveys(s.resultsUiVersion) &&
          (!Number.isInteger(body.self_pct) || Number(body.self_pct) < 0 || Number(body.self_pct) > 100 ||
           Number(body.self_pct) % 5 || typeof body.reason !== "string" || !body.reason.trim())) throw new MockError(400, "invalid_request");
      requireVersionedAuthorClaim(s, body.author_claim);
      s.pre = storedPre(s, body);
      st.status = "pre_done";
      st.pre_submitted_at = now();
      return { status: "pre_done" };
    case "GET metrics":
      // Same order as the server: status first, then the reveal gate.
      requireStatus(s, "pre_done", "revealed", "post_done");
      {
        const locked_by = resultsLockedBy(s, true);
        if (locked_by.length) throw new MockError(409, "review_required", { locked_by });
      }
      // -judge-ab-v7 at pre_done: wait for the JOB (server judge_job.require_judge_ready, contract 2.28.0).
      if (st.status === "pre_done" && isJudgeWaitSession(s) && settleMockJudgeJob(s) === "waiting") throw new MockError(409, "judge_preparing");
      if (!s.metrics) {
        s.metrics = computeMetrics(s.finalDoc, s.events, writingReqs(s).map((r) => r.status));
        st.metrics_first_served_at = now();
        if (st.status === "pre_done") st.status = "revealed";
      }
      return s.metrics;
    case "POST survey/post":
      validateAuthorClaimValue(body.author_claim);
      validateSurveyItems(body);
      if (body.solo_difference != null && !likert(body.solo_difference)) throw new MockError(400, "invalid_request");
      if (body.self_quadrant != null && !SELF_QUADRANTS.includes(body.self_quadrant)) throw new MockError(400, "invalid_request");
      requireStatus(s, "revealed");
      if (usesIndependentSurveys(s.resultsUiVersion)) {
        if ("changed" in body || !Number.isInteger(body.new_pct) || Number(body.new_pct) < 0 || Number(body.new_pct) > 100 ||
            Number(body.new_pct) % 5 || typeof body.reason !== "string" || !body.reason.trim()) throw new MockError(400, "invalid_request");
      } else if (body.changed == null) throw new MockError(400, "invalid_request");
      if (s.judgeArm && !s.judgeExposure) throw new MockError(409, "judge_exposure_required");
      if (usesIndependentSurveys(s.resultsUiVersion) && !s.pre) throw new MockError(409, "conflict");
      requireVersionedAuthorClaim(s, body.author_claim);
      console.log("[cowrite mock] POST survey", body);
      s.post = storedPost(s, body);
      st.status = "post_done";
      st.post_submitted_at = now();
      return { status: "post_done" };
    case "GET survey/pre":
      // Server surveys.get_survey_pre (contract 2.21.0): status first, read-only.
      if (usesIndependentSurveys(s.resultsUiVersion)) requireStatus(s, "post_done");
      else requireStatus(s, "pre_done", "revealed", "post_done");
      if (!s.pre) throw new MockError(404, "not_found");
      return structuredClone(s.pre);
    case "GET survey/post":
      // Server surveys.get_survey_post (contract 2.16.0): status first, read-only.
      requireStatus(s, "post_done");
      if (!s.post) throw new MockError(404, "not_found");
      return structuredClone(s.post);
    case "POST display":
      return recordDisplay(s, display!);
    case "GET survey/comparison":
    case "POST survey/comparison-view": {
      if (!usesIndependentSurveys(s.resultsUiVersion)) throw new MockError(404, "not_found");
      requireStatus(s, "post_done");
      if (!s.pre || !s.post) throw new MockError(409, "conflict");
      if (method === "POST") {
        s.comparisonSeenAt ??= now();
        return { first_viewed_at: s.comparisonSeenAt };
      }
      const { self_pct, author_claim, reason } = s.pre;
      const { new_pct, changed_computed } = s.post;
      return structuredClone({
        pre: { self_pct, author_claim, reason },
        post: { new_pct, changed_computed, author_claim: s.post.author_claim, reason: s.post.reason },
        difference_pp: Number(new_pct) - Number(self_pct),
      });
    }
  }
  throw new MockError(404, "not_found");
}

/** Statuses in which each display may be recorded (server display.DISPLAY_STATUSES, contract 2.27.0). */
const DISPLAY_STATUSES: Record<DisplayKind, readonly string[]> = {
  results_shown: ["revealed", "post_done"],
  post_opened: ["revealed", "post_done"],
  comparison_shown: ["post_done"],
};
const DISPLAY_FIELDS = new Set(["kind", "results_ui_version", "summary", "summary_sha256", "build_git_sha", "variant_tree_sha256", "sdk_tree_sha256"]);

interface DisplayBody {
  kind: DisplayKind;
  version: string;
  summary: Record<string, unknown> | null;
  summarySha: string | null;
}

/** A number the server's RFC 8785 canonicalization refuses: an integer beyond ±(2^53 − 1). */
function hasUnsafeInteger(value: unknown): boolean {
  if (typeof value === "number") return Number.isInteger(value) && !Number.isSafeInteger(value);
  if (Array.isArray(value)) return value.some(hasUnsafeInteger);
  if (value && typeof value === "object") return Object.values(value).some(hasUnsafeInteger);
  return false;
}

/**
 * Server display.DisplayRequest and display._summary (contract 2.27.0), checked before the session
 * is read: shape (400 invalid_request), then the summary rules (400 with details.rule, in the
 * server's order and with its details).
 */
function displayBody(body: Record<string, unknown>): DisplayBody {
  const { kind, results_ui_version: version, summary, summary_sha256: clientSha } = body;
  const optional = (v: unknown, re: RegExp) => v == null || (typeof v === "string" && re.test(v));
  if (Object.keys(body).some((k) => !DISPLAY_FIELDS.has(k)) ||
      typeof kind !== "string" || !DISPLAY_KINDS.includes(kind as DisplayKind) ||
      typeof version !== "string" || version.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(version) ||
      (summary != null && (typeof summary !== "object" || Array.isArray(summary))) ||
      !optional(clientSha, /^[0-9a-f]{64}$/) ||
      !optional(body.build_git_sha, /^[0-9a-f]{40}$/) ||
      !optional(body.variant_tree_sha256, /^[0-9a-f]{64}$/) ||
      !optional(body.sdk_tree_sha256, /^.{1,100}$/su)) throw new MockError(400, "invalid_request");
  const rule = (name: string, details: Record<string, unknown> = {}) => new MockError(400, "invalid_request", { rule: name, ...details });
  if (summary == null) {
    if (clientSha != null) throw rule("summary_sha256_without_summary");
    return { kind: kind as DisplayKind, version, summary: null, summarySha: null };
  }
  if (kind !== "results_shown") throw rule("summary_not_allowed", { kind });
  if (hasUnsafeInteger(summary)) throw rule("summary_not_canonical");
  const bytes = canonicalBytes(summary);
  if (bytes > DISPLAY_SUMMARY_MAX_BYTES) throw rule("summary_too_large", { max_bytes: DISPLAY_SUMMARY_MAX_BYTES, bytes });
  const summarySha = sha256Json(summary);
  if (clientSha != null && clientSha !== summarySha) throw rule("summary_sha256_mismatch", { summary_sha256: summarySha });
  return { kind: kind as DisplayKind, version, summary: summary as Record<string, unknown>, summarySha };
}

/**
 * Server POST /sessions/{sid}/display after the body checks: status (409 conflict with
 * details.status and details.kind), then first write wins per kind. A repeat returns the stored
 * first record with `repeat: true`; `differs` says whether its summary or results UI version
 * differs (nothing is overwritten; the mock keeps no repeat bookkeeping, which only the export reads).
 */
function recordDisplay(s: MockSession, body: DisplayBody): DisplayRecord & { repeat: boolean; differs: boolean } {
  const { kind, version, summary, summarySha } = body;
  if (!DISPLAY_STATUSES[kind].includes(s.state.status)) throw new MockError(409, "conflict", { status: s.state.status, kind });
  const stored = s.displays.get(kind);
  if (stored) {
    return { ...structuredClone(stored), repeat: true, differs: stored.summary_sha256 !== summarySha || stored.results_ui_version !== version };
  }
  const record: DisplayRecord = {
    kind,
    shown_at: now(),
    results_ui_version: version,
    summary: summary == null ? null : structuredClone(summary),
    summary_sha256: summarySha,
  };
  s.displays.set(record.kind, record);
  console.log("[cowrite mock] display", record);
  return { ...structuredClone(record), repeat: false, differs: false };
}

/** Server ai._request_review: a review button after PRE (pre_done or revealed), topic only. */
function reviewAnswer(s: MockSession, body: Record<string, unknown>): unknown {
  const st = s.state;
  const id = String(body.request_id);
  const existing = s.reqs.get(id);
  if (existing) return existing.response;
  const button = BUTTONS.find((b) => b.id === body.button_id);
  if (!button || button.phase !== "review") writing(s);
  requireStatus(s, "pre_done", "revealed");
  if ([body.document, body.selection, body.selection_sha256, body.instruction].some((v) => v != null)) {
    throw new MockError(400, "invalid_request");
  }
  if (Number(body.base_seq) !== st.last_seq) throw new MockError(400, "invalid_request", { last_seq: st.last_seq, base_seq: body.base_seq });
  if (body.model !== undefined && body.model !== null && !MOCK_MODELS.models.some((m) => m.id === body.model)) {
    throw new MockError(400, "invalid_request");
  }
  // Mock only: the "model" each new AI request named (null = none), for the E2E picker test.
  const seen = globalThis as { __cowriteMockAiModels?: (string | null)[] };
  (seen.__cowriteMockAiModels ??= []).push(typeof body.model === "string" ? body.model : null);
  const proposed = mockReviewPanel(st.topic);
  const response = {
    suggestion_id: id,
    button_id: button!.id,
    stage: button!.stage,
    output: "panel",
    original: "",
    proposed,
    proposed_sha256: sha256Text(proposed),
    base_seq: st.last_seq,
  };
  s.reqs.set(id, {
    status: "panel",
    stage: button!.stage,
    started_at: now(),
    context: "",
    button_id: button!.id,
    base_seq: st.last_seq,
    proposed_sha256: response.proposed_sha256,
    output: "panel",
    response,
    phase: "review",
  });
  return response;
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
    const req = s.reqs.get(String(ev.payload.suggestion_id ?? ""));
    if (req?.status !== "panel") conflict();
    else if (("part_index" in ev.payload || "part_count" in ev.payload) && !validPart(ev.payload, req)) conflict();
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
export async function mockRequest(method: string, path: string, body: unknown, environment: "local" | "pilot" | "study" = "local", studyVariants: readonly string[] = []): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 120)); // feel like a network call
  try {
    return structuredClone(route(method, path, (body ?? {}) as Record<string, unknown>, environment, studyVariants));
  } catch (e) {
    if (e instanceof MockError) throw { status: e.status, code: e.code, details: e.details };
    throw e;
  }
}

/** Like the server's chapter_state: every chapter rated against the frozen manifest's hash. */
function chaptersRated(s: MockSession): boolean {
  return chapterComplete(s.chapterManifest, s.chapterManifest ? sha256Json(s.chapterManifest) : null, s.chapterResponses);
}

/** Same rule as server app/reveal.py results_locked_by. persist=false never freezes the targets. */
function resultsLockedBy(s: MockSession, persist: boolean): ResultsLock[] {
  const kind = reviewKind(s);
  if (!kind) return [];
  const done = kind === "chapter" ? chaptersRated(s) : adoptionState(s, persist).complete;
  return done ? [] : [RESULTS_LOCK[kind]];
}

/** GET /sessions/{sid}: only at pre_done; [] once revealed; null before PRE. */
function sessionLockedBy(s: MockSession): ResultsLock[] | null {
  if (s.state.status === "pre_done") return resultsLockedBy(s, false);
  return ["revealed", "post_done"].includes(s.state.status) ? [] : null;
}

function adoptionState(s: MockSession, persist = true) {
  const episode = protocolOf(s.seed)?.selection_policy === "accepted-episode-v2";
  const targets = s.adoptionTargets ?? adoptionTargets(s.events, episode ? writingReqs(s) : undefined, s.state.last_seq);
  if (persist && s.state.status !== "writing") s.adoptionTargets = targets;
  return {seed:s.seed, targets, responses:s.adoptionResponses, selection_policy:episode ? "accepted-episode-v2" : "accepted-even-v1",
    complete:targets.every((t) => s.adoptionResponses.some((r) => r.seq === t.seq && r.event_id === t.event_id && r.end_seq === t.end_seq)),
    revealed:["revealed","post_done"].includes(s.state.status)};
}
