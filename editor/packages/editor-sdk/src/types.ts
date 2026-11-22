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
  submit_max_chars?: 699 | 700;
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
 * The POST survey as the server stored it (GET /sessions/{sid}/survey/post, contract 2.16.0).
 * Optional items are present only when they were sent; computed flags come from the server.
 */
export interface StoredPostSurvey {
  changed: boolean;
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
