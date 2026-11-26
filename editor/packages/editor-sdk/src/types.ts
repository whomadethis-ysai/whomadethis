export type Stage = "idea" | "structure" | "sentence" | "revision";

/** Every SDK event type (same set as the server's EVENT_TYPES; test/fixtures/event-types.json). */
export const EVENT_TYPES = [
  "human_input",
  "undo",
  "redo",
  "paste_internal",
  "paste_blocked",
  "drop_blocked",
  "blur",
  "focus",
  "ai_accept",
  "ai_reject",
  "ai_stale",
  "ai_error",
  "ai_reopen",
  "outline_copy",
  "label_mark",
  "client_recovery",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
/** Variant-defined events `x_<name>` (logEvent); the server accepts the same pattern. */
export const CUSTOM_EVENT_TYPE = /^x_[a-z0-9_]{1,40}$/;

/** Events that change the document (SPEC 7.2). */
export const DOC_CHANGING: ReadonlySet<string> = new Set([
  "human_input",
  "undo",
  "redo",
  "paste_internal",
  "ai_accept",
  "outline_copy",
  "label_mark",
]);

/** One recorded event (shared contract, SPEC 7.2). */
export interface CowriteEvent {
  event_id: string;
  session_id: string;
  seq: number;
  ts: string;
  type: EventType | `x_${string}`;
  payload: Record<string, unknown>;
  content_sha256: string;
}

export interface Button {
  id: string;
  label: string;
  stage: Stage;
  input: "selection" | "topic" | "document";
  /** continue: candidates that continue the text at the cursor (CoAuthor-style, Tab key). */
  output: "replace" | "panel" | "continue";
  /** output continue only: how many candidates to ask for (1–5). */
  candidates?: number;
  /**
   * The participant writes the request (contract 2.15.0): every AI request of this button
   * must carry `instruction` (1–500 characters). Panel (free prompt) or replace ("다듬기").
   */
  instruction?: boolean;
  /**
   * `"review"` (contract 2.15.0): the button answers only after PRE (status pre_done or
   * revealed), with the topic only; e.g. an AI solo draft for the results screen. Absent =
   * a writing button. `useCowriteEditor().requestAI` ignores review buttons; use `reviewAI`.
   */
  phase?: "review";
}

/** One continue candidate; `text` is exactly what gets inserted (may start with a space). */
export interface Candidate {
  text: string;
  sha256: string;
}

export interface Suggestion {
  suggestion_id: string;
  button_id: string;
  stage: Stage;
  output: "replace" | "panel" | "continue";
  original: string;
  proposed: string;
  proposed_sha256: string;
  base_seq: number;
  /** output continue: the candidates (proposed_sha256 is then the hash of the whole set). */
  candidates?: Candidate[];
}

/** One AI request of a session (GET /sessions/{sid}/ai), oldest first. */
export interface AiRecord {
  suggestion_id: string;
  /** Persisted request model identifier; absent/null means unknown, never inferred. */
  model_id?: string | null;
  button_id: string;
  stage: Stage;
  output: "replace" | "panel" | "continue";
  /** processing, pending, accepted, rejected, dismissed, empty, stale, panel, failed, ... */
  status: string;
  base_seq: number;
  started_at: string;
  resolved_seq: number | null;
  /** Selected text sent with the request ("" for topic/document buttons). */
  context: string;
  /** The answer, once there is one. */
  suggestion: Suggestion | null;
  /** Instruction buttons only (contract 2.15.0): the participant's request, trimmed. Absent otherwise. */
  instruction?: string;
  /** Review buttons only (contract 2.15.0): asked after PRE, never part of the writing. Absent otherwise. */
  phase?: "review";
}

/** One model the writer may pick (GET /models, pilot only). */
export interface ModelOption {
  id: string;
  label: string;
  provider: string;
  /** AWS region the model runs in, e.g. "ap-northeast-2". */
  region: string;
  /** Clearly pricier than the default model (contract 2.7.0; absent from older servers). */
  expensive?: boolean;
}

/** GET /models: empty `models` and null `default` when the picker is off. */
export interface ModelList {
  models: ModelOption[];
  default: string | null;
}

export type SessionStatus = "writing" | "submitted" | "pre_done" | "revealed" | "post_done";

export interface SessionState {
  session_id: string;
  variant: string;
  topic: string;
  /** Optional persisted writing policy; absent means the original 120-200 range. */
  submit_min_chars?: 120 | 180 | 400;
  submit_max_chars?: 700;
  /** Persisted results display version, when explicitly requested. */
  results_ui_version?: string;
  final_seq?: number;
  final_doc_sha256?: string;
  status: SessionStatus;
  last_seq: number;
  lease_client: string | null;
  lease_until: string | null;
  buttons_sha256: string;
  active_suggestion: {
    suggestion_id: string;
    status: string;
    button_id: string;
    base_seq: number;
    proposed_sha256: string | null;
  } | null;
  replay_status: "unverified" | "verified" | "failed";
  integrity_flags: string[];
  pre_submitted_at: string | null;
  metrics_first_served_at: string | null;
  post_submitted_at: string | null;
  /** How many times the writer went back from the self-assessment to writing (server SPEC 5.3). */
  reopen_count: number;
  /** `submitted` and this environment allows going back to writing (off in the study). */
  can_reopen: boolean;
  /**
   * Reviews that still keep the results closed (contract 2.11.0; GET metrics answers 409
   * review_required with the same list in details.locked_by). Computed at `pre_done`; [] once
   * revealed; null while writing or submitted. Advisory: GET metrics is the enforcing check.
   */
  results_locked_by?: ResultsLock[] | null;
}

/** A review that keeps the results closed, one per protocol review kind (protocols.ts RESULTS_LOCK). */
export type ResultsLock = "adoption_review" | "chapter_review";

export type WordOrigin = "human" | "ai" | "ai_edited";

/** Server metrics (SPEC 7.6). */
export interface Metrics {
  formula_version: string;
  label: string;
  verification: "unverified" | "verified" | "failed";
  text_source: {
    human_pct: number | null;
    words_total: number;
    words: { text: string; origin: WordOrigin; stage?: Stage }[];
  };
  residual: { human_chars: number; ai_chars: number };
  direct_edit: { inserted_chars: number; deleted_chars: number };
  history: { undo_chars: number; redo_chars: number };
  paste: { internal_chars: number };
  post_ai_edit: { ai_chars_edited: number; human_chars_after_ai: number };
  /** The writer's own labels: human-written characters marked "AI-influenced". */
  self_label: { ai_influenced_chars: number };
  ai_suggestions: {
    requested: number;
    accepted: number;
    rejected: number;
    /** Continue (CoAuthor) candidate sets closed without choosing one. */
    dismissed: number;
    /** Continue requests that produced no usable candidate. */
    empty: number;
    stale: number;
    failed: number;
    abandoned: number;
    panel: number;
    accept_rate: number | null;
  };
  by_stage: {
    ai_chars: Record<Stage, number>;
    panel_responses: number;
    outline_copies: number;
  };
}

/** PRE/POST optional item (contract 2.15.0): the writer's guess of copyright registration. */
export type RegistrationGuess = "full" | "partial" | "none";

/**
 * POST-only item (contract 2.16.0, rubric-copyright): the four-cell grid cell the participant picks
 * for their own text. The same strings as `OwnershipCell` (copyright-analysis.ts).
 */
export type SelfQuadrant = "aligned_high" | "over_attribution" | "under_attribution" | "aligned_low";

/**
 * PRE/POST reason as multiple choice (contract 2.21.0, seungwoo-rubric-copyright and rubric-copyright results v9): stable codes
 * (server surveys.ReasonTag). With at least one tag the free-text `reason` may be empty, also in PRE.
 * `other` needs `reason_other` (1–200 code points after `trimReasonOther`); without `other` it must not be sent.
 */
export type ReasonTag =
  | "idea_topic"
  | "wrote_most"
  | "selected_arranged"
  | "edited_ai"
  | "directed_by_prompts"
  | "ai_wrote_most"
  | "other";
/** All reason codes in the server's order (server surveys.REASON_TAGS). */
export const REASON_TAGS: readonly ReasonTag[] = [
  "idea_topic",
  "wrote_most",
  "selected_arranged",
  "edited_ai",
  "directed_by_prompts",
  "ai_wrote_most",
  "other",
];
/** Longest `reason_other` (code points, after trimming); server surveys.REASON_OTHER_MAX. */
export const REASON_OTHER_MAX_CHARS = 200;
/**
 * The characters trimmed from both ends of `reason_other` (server surveys.REASON_OTHER_TRIM): an
 * explicit set, because JS `String.trim()` and Python `str.strip()` disagree (U+FEFF is JS-only,
 * U+001C–U+001F and U+0085 Python-only). Their union.
 */
const REASON_OTHER_TRIM = /^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$/gu;
/** `reason_other` as the server checks and stores it: trimmed with the server's set. */
export function trimReasonOther(text: string): string {
  return text.replace(REASON_OTHER_TRIM, "");
}

/**
 * Optional PRE/POST items (contract 2.21.0), stored only when sent: `ai_pct` "AI의 기여도는 몇 %라고
 * 생각하나요?" (0–100 integer), `coauthor` "이 글을 발표할 때 AI를 공동 저자로 표기해야 한다" (1–5),
 * `reason_tags` (1–7 unique codes) and `reason_other` (only with `other`).
 */
export interface ReasonItems {
  ai_pct?: number;
  coauthor?: number;
  reason_tags?: ReasonTag[];
  reason_other?: string;
}

/**
 * The PRE survey as the server stored it (GET /sessions/{sid}/survey/pre, contract 2.21.0): the
 * caller's own session once PRE is saved (`pre_done`, `revealed`, `post_done`). Optional items are
 * present only when they were sent; `reason_other` is stored trimmed.
 */
export interface StoredPreSurvey extends ReasonItems {
  self_pct: number;
  reason: string;
  author_claim?: "yes" | "no" | "unsure";
  registration_guess?: RegistrationGuess;
  ownership?: number;
  [other: string]: unknown;
}

/**
 * The POST survey as the server stored it (GET /sessions/{sid}/survey/post, contract 2.16.0).
 * Optional items are present only when they were sent; computed flags come from the server.
 */
export type StoredIndependentPostSurvey = StoredPostSurveyFields & { changed?: never };

export interface SurveyComparison {
  pre: Pick<StoredPreSurvey, "self_pct" | "author_claim" | "reason">;
  post: Pick<StoredPostSurvey, "new_pct" | "author_claim" | "reason" | "changed_computed">;
  difference_pp: number;
}

export interface StoredPostSurvey extends StoredPostSurveyFields {
  changed: boolean;
}

interface StoredPostSurveyFields extends ReasonItems {
  new_pct: number;
  reason: string;
  liked: string;
  disliked: string;
  results_shown_at: string | null;
  post_opened_at: string | null;
  changed_computed: boolean;
  author_claim?: "yes" | "no" | "unsure";
  registration_guess?: RegistrationGuess;
  ownership?: number;
  solo_difference?: number;
  self_quadrant?: SelfQuadrant;
  /** PRE → POST change flags exist only when both surveys have the item (contract 2.21.0 adds ai_pct, coauthor). */
  ai_pct_changed_computed?: boolean;
  coauthor_changed_computed?: boolean;
  [computed: string]: unknown;
}

export type SyncState = "synced" | "pending" | "offline" | "readonly" | "conflict";

/** Optional per-variant behaviour (SPEC 5.2). */
export interface VariantHooks {
  /** Change the AI text before it is shown. The original and processed text are recorded as x_postprocess. */
  postprocess?(proposed: string, ctx: { buttonId: string; stage: Stage; original: string }): string;
  /** Extra metrics shown next to the server's on the results screen ("변형 자체 지표"). */
  computeMetrics?(doc: unknown, events: CowriteEvent[]): { formula_version: string; [k: string]: unknown };
}

/** Submittable length (SPEC 7.1): characters of the text, spaces in, paragraph breaks out (like `charCount`). The server checks the same range. */
export const SUBMIT_MIN_CHARS = 120;
export const SUBMIT_MAX_CHARS = 200;

/**
 * The two writing methods a participant chooses between after consent (contract 2.26.0):
 * rubric-copyright (conversation) and junhyun-review (continuation). The order here is not the
 * display order: screens shuffle it 50:50 and send what they showed as `display_order`.
 * In the study each shown method must also be in STUDY_VARIANTS (403 variant_not_allowed).
 */
export const ONBOARDING_VARIANTS = ["rubric-copyright", "junhyun-review"] as const;
export type OnboardingVariant = (typeof ONBOARDING_VARIANTS)[number];

/** PUT /participant/consent body (contract 2.26.0). Declining is not sent: nothing is recorded. */
export interface ConsentRequest {
  /** Version id of the shown consent text, `^[a-z0-9]+(-[a-z0-9]+)*$`, at most 64 characters. */
  consent_version: string;
  /** sha256Text of the shown consent text, 64 lowercase hex. */
  consent_text_sha256: string;
  agreed: true;
}

/** One stored consent (one per member and consent_version). `agreed_at` is server time, first write kept. */
export interface ConsentRecord {
  consent_version: string;
  consent_text_sha256: string;
  agreed_at: string;
}

/** PUT /participant/onboarding body (contract 2.26.0). Needs a stored consent of `consent_version`. */
export interface OnboardingRequest {
  consent_version: string;
  /** The two writing methods in the order shown (exactly the two study variants). */
  display_order: string[];
  /** One of `display_order`. */
  chosen_variant: string;
  /**
   * Optional client times, ISO 8601 with seconds and an offset (e.g. `new Date().toISOString()`);
   * anything else is 400. The server adds its own `received_at`.
   */
  shown_at?: string;
  chosen_at?: string;
}

/** The stored onboarding choice (first write wins). */
export interface OnboardingRecord {
  consent_version: string;
  display_order: string[];
  chosen_variant: string;
  shown_at?: string | null;
  chosen_at?: string | null;
  received_at: string;
}

/** GET /participant/consent: the caller's own records, null when absent. */
export interface ParticipantConsentState {
  consent: ConsentRecord | null;
  onboarding: OnboardingRecord | null;
}

/**
 * Server-recorded screen displays (contract 2.27.0, POST /sessions/{sid}/display): the results
 * screen first shown with its values, the POST survey first opened, the Chapter v6 comparison
 * first shown. The server keeps the first record per session and kind with its own time.
 */
export const DISPLAY_KINDS = ["results_shown", "post_opened", "comparison_shown"] as const;
export type DisplayKind = (typeof DISPLAY_KINDS)[number];

/** Canonical JSON (RFC 8785) size limit of a results_shown `summary`, in UTF-8 bytes. */
export const DISPLAY_SUMMARY_MAX_BYTES = 8192;

export interface DisplayRequest {
  kind: DisplayKind;
  /** The session's results UI version (lowercase letters/digits with hyphens, ≤64). */
  results_ui_version: string;
  /** results_shown only: the values the screen actually showed (no prompts, no document text). */
  summary?: Record<string, unknown>;
  /** sha256 of the canonical summary; when sent, the server checks it against its own. */
  summary_sha256?: string;
  /**
   * The client build that rendered the screen (same formats as POST /sessions): kept on the first
   * record and with each repeat, since a screen reopened after a redeploy is another build.
   */
  build_git_sha?: string;
  variant_tree_sha256?: string;
  sdk_tree_sha256?: string;
}

export interface DisplayRecord {
  kind: DisplayKind;
  results_ui_version: string;
  /** Server time of the first record of this kind (never the client clock). */
  shown_at: string;
  /** sha256 of the canonical JSON of the first summary; null when none was sent. */
  summary_sha256: string | null;
  summary?: Record<string, unknown> | null;
  /** True when an earlier record of this kind was already stored (this one is returned instead). */
  repeat?: boolean;
  /** True on a repeat whose summary (or results UI version) differs from the stored first one, which is kept. */
  differs?: boolean;
}
