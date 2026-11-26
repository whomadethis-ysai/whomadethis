import { MOCK_MODE, mockRequest } from "./mock";
import type { AiRecord, Button, ConsentRecord, ConsentRequest, CowriteEvent, DisplayRecord, DisplayRequest, Metrics, ModelList, OnboardingRecord, OnboardingRequest, ParticipantConsentState, ReasonItems, RegistrationGuess, SelfQuadrant, SessionState, StoredPostSurvey, StoredPreSurvey, Suggestion } from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost:8010/api/v1";
export const CONTRACT_VERSION = "2.28.0";
const TOKEN_KEY = "cowrite:token";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Network failure (no HTTP response). Callers retry these. */
export class NetworkError extends Error {}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return safeStorage()?.getItem(TOKEN_KEY) ?? null;
}

export function setToken(token: string | null): void {
  const s = safeStorage();
  if (!s) return;
  if (token) s.setItem(TOKEN_KEY, token);
  else s.removeItem(TOKEN_KEY);
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Called when the server rejects the token (401), e.g. to show the login screen again. */
export function onUnauthorized(listener: Listener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function abortError(): Error {
  return typeof DOMException === "function" ? new DOMException("aborted", "AbortError") : Object.assign(new Error("aborted"), { name: "AbortError" });
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  token: string | null = getToken(),
  signal?: AbortSignal,
): Promise<T> {
  if (MOCK_MODE) {
    if (signal?.aborted) throw abortError();
    try {
      const result = (await mockRequest(method, path, body)) as T;
      if (signal?.aborted) throw abortError();
      return result;
    } catch (e) {
      const err = e as { status?: number; code?: string; details?: Record<string, unknown> };
      if (err.status === undefined) throw e;
      throw new ApiError(err.status, err.code ?? "unknown", err.code ?? "mock error", err.details ?? {});
    }
  }
  const headers: Record<string, string> = { "X-Contract-Version": CONTRACT_VERSION };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  let resp: Response;
  try {
    resp = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new NetworkError(e instanceof Error ? e.message : String(e));
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = data?.error ?? {};
    if (resp.status === 401) unauthorizedListeners.forEach((l) => l());
    throw new ApiError(resp.status, err.code ?? "unknown", err.message ?? resp.statusText, err.details ?? {});
  }
  return data as T;
}

export const api = {
  getJudgeResults: (sid: string) =>
    request<import("./judge-results").JudgeResults>("GET", `/sessions/${sid}/judge-results`),
  confirmJudgeExposure: (sid: string, body: { display_sha256: string; status: "facts_only" | "available" | "unavailable" }) =>
    request<{ confirmed_at: string }>("POST", `/sessions/${sid}/judge-exposure`, body),
  /**
   * The automatic Judge wait of a -judge-ab-v7 session (contract 2.28.0). Owner only (else 404).
   * `{status: "waiting", deadline_at, progress_percent}` while the server's Judge JOB runs, `{status: "done"}` after
   * (always done once revealed). The same for arms A and B. 409 wrong_protocol for any other
   * session, 409 review_required (`details.locked_by`) until the Chapter reviews are saved,
   * 503 retry_later on a concurrent write (send it again). `GET /metrics` answers 409
   * judge_preparing while it waits. `signal` aborts a poll (e.g. when the screen unmounts).
   */
  judgePreparation: (sid: string, signal?: AbortSignal) =>
    request<import("./judge-results").JudgePreparation>("POST", `/sessions/${sid}/judge-preparation`, {}, getToken(), signal),
  getBaseline: (sid: string) => request<import("./review").BaselineState>("GET", `/sessions/${sid}/baseline`),
  freezeBaseline: (sid: string, body: { client_id: string; seq: number; doc: unknown; doc_sha256: string; intent: string }) =>
    request<import("./review").Baseline>("POST", `/sessions/${sid}/baseline`, body),
  getReview: (sid: string) => request<import("./review").ReviewState>("GET", `/sessions/${sid}/review`),
  saveReview: (sid: string, body: import("./review").ReviewResponse) =>
    request<{ok: boolean; response: import("./review").ReviewResponse}>("POST", `/sessions/${sid}/review`, body),
  getChapters: (sid: string) => request<import("./chapter-review").ChapterState>("GET", `/sessions/${sid}/chapters`),
  freezeChapters: (sid: string, body: {manifest: import("./chapter-analysis").ChapterManifest; evidence_sha256:string;evidence_schema?:import("./chapter-analysis").ChapterEvidenceSchema;coverage:import("./chapter-analysis").ChapterEvidence["coverage"]}) =>
    request<import("./chapter-review").ChapterState>("POST", `/sessions/${sid}/chapters`, body),
  saveChapterReview: (sid: string, body: import("./chapter-review").ChapterResponse) =>
    request<{ok:boolean;response:import("./chapter-review").ChapterResponse}>("POST", `/sessions/${sid}/chapter-reviews`, body),
  saveAdoption: (sid: string, body: import("./adoption").AdoptionResponse) =>
    request<{ok: boolean}>("POST", `/sessions/${sid}/adoption-review`, body),
  /** Pilot-only model picker: the models a request may name. Empty list + null default when off. */
  listModels: () => request<ModelList>("GET", "/models"),
  me: (token?: string) => request<{ member_id: string }>("GET", "/me", undefined, token ?? getToken()),
  /**
   * The caller's own consent and onboarding records (contract 2.26.0); each null when absent.
   * Pass the version of the consent text about to be shown: the result is that version's consent
   * and its onboarding (both null until agreed). Without it, the latest consent and its onboarding.
   * Only the caller's records are ever returned.
   */
  getParticipantConsent: (consentVersion?: string) =>
    request<ParticipantConsentState>("GET", consentVersion === undefined
      ? "/participant/consent"
      : `/participant/consent?consent_version=${encodeURIComponent(consentVersion)}`),
  /**
   * Store agreement to one consent text version (contract 2.26.0). One record per member and
   * `consent_version`: sending the same version and hash again returns the stored record (first
   * `agreed_at` kept); the same version with another hash is 409 conflict. `agreed` must be true
   * (a decline is not sent and nothing is recorded). In the study only an approved text is stored
   * (`APPROVED_CONSENTS`, src/consent.ts): another version or hash is 400 invalid_request with
   * `details.rule` consent_not_approved / consent_text_mismatch.
   */
  putParticipantConsent: (body: ConsentRequest) => request<ConsentRecord>("PUT", "/participant/consent", body),
  /**
   * Store the shown order of the two writing methods and the chosen one (contract 2.26.0).
   * Needs a stored consent of `consent_version` (else 409 consent_required). First write wins:
   * the same order and choice again returns the stored record, anything else is 409 conflict.
   */
  putParticipantOnboarding: (body: OnboardingRequest) => request<OnboardingRecord>("PUT", "/participant/onboarding", body),
  createSession: (body: {
    variant: string;
    topic: string;
    review_enabled?: boolean;
    keyword_seed?: import("./adoption").KeywordSeed;
    submit_min_chars?: 120 | 180 | 400;
    submit_max_chars?: 700;
    results_ui_version?: string;
    judge_disclosure_consent?: true;
    /** Optional study version ids and the shown task wording (contract 2.15.0), stored in META. */
    analysis_version?: string;
    rubric_version?: string;
    task_version?: string;
    task_text?: string;
    sdk_version: string;
    sdk_tree_sha256: string;
    schema_version: string;
    /**
     * Client build info (contract 2.27.0), sent only by a site built with the variant's `build`
     * script: the git commit (40 lowercase hex) and the sha256 over the variant folder's files
     * (scripts/build-info.mjs). Stored in META as client_build_git_sha / variant_tree_sha256.
     */
    build_git_sha?: string;
    variant_tree_sha256?: string;
  }) =>
    request<{ session_id: string; status: string; last_seq: number; buttons_sha256: string }>(
      "POST",
      "/sessions",
      body,
    ),
  /**
   * Record that a screen was shown (contract 2.27.0), with the server's time. Owner only (else
   * 404). results_shown after the results were served (revealed, post_done), post_opened from
   * revealed on, comparison_shown at post_done; another status is 409 conflict. `summary` (only
   * with results_shown, ≤ 8 KB canonical JSON) holds the values the screen showed. The first
   * record per kind is kept: a repeat returns it (first `shown_at`), with `differs: true` when
   * its summary differs. Most screens use `recordDisplay` (src/display.ts) instead.
   */
  recordDisplay: (sid: string, body: DisplayRequest) => request<DisplayRecord>("POST", `/sessions/${sid}/display`, body),
  getSession: (sid: string, options?: { includeResultsUiVersion?: boolean }) =>
    request<SessionState>("GET", `/sessions/${sid}${options?.includeResultsUiVersion ? "?include_results_ui_version=true" : ""}`),
  /** Latest snapshot + later events; `fromStart` returns the initial document and every event. */
  getDoc: (sid: string, fromStart = false) =>
    request<{ snapshot_seq: number; doc: unknown; doc_sha256: string; events: CowriteEvent[] }>(
      "GET",
      `/sessions/${sid}/doc${fromStart ? "?from_start=true" : ""}`,
    ),
  getButtons: async (sid: string) =>
    (await request<{ buttons: Button[] }>("GET", `/sessions/${sid}/buttons`)).buttons,
  lease: (sid: string, clientId: string) =>
    request<{ lease_until: string }>("POST", `/sessions/${sid}/lease`, { client_id: clientId }),
  postEvents: (sid: string, clientId: string, baseSeq: number, events: CowriteEvent[]) =>
    request<{ last_seq: number }>("POST", `/sessions/${sid}/events`, {
      client_id: clientId,
      base_seq: baseSeq,
      events,
    }),
  postSnapshot: (
    sid: string,
    body: { client_id: string; seq: number; doc: unknown; doc_sha256: string },
  ) => request<{ ok: boolean }>("POST", `/sessions/${sid}/snapshots`, body),
  requestAI: (
    sid: string,
    body: {
      request_id: string;
      client_id: string;
      button_id: string;
      base_seq: number;
      selection?: { from: number; to: number; text: string };
      selection_sha256?: string;
      document: string;
      /** Only when the server offers models (GET /models); omitted otherwise. */
      model?: string;
      /** Instruction buttons only (required there, 1–500 characters); never sent otherwise. */
      instruction?: string;
    },
  ) => request<Suggestion>("POST", `/sessions/${sid}/ai`, body),
  /** A review button (`phase: "review"`, contract 2.15.0): only at pre_done/revealed, topic only. */
  requestReviewAI: (
    sid: string,
    body: { request_id: string; client_id: string; button_id: string; base_seq: number; model?: string },
  ) => request<Suggestion>("POST", `/sessions/${sid}/ai`, body),
  /** This session's AI requests, oldest first (prompt history). */
  listAI: async (sid: string) =>
    (await request<{ requests: AiRecord[] }>("GET", `/sessions/${sid}/ai`)).requests,
  submit: (
    sid: string,
    body: { client_id: string; final_seq: number; doc: unknown; doc_sha256: string; text: string },
  ) => request<{ status: string }>("POST", `/sessions/${sid}/submit`, body),
  /** Self-assessment back to writing (`submitted` → `writing`), before PRE is saved. */
  reopen: (sid: string, via: "button" | "browser") =>
    request<{ status: string }>("POST", `/sessions/${sid}/reopen`, { via }),
  surveyPre: (
    sid: string,
    body: {
      self_pct: number;
      reason: string;
      author_claim?: "yes" | "no" | "unsure";
      /** Optional (contract 2.15.0). */
      registration_guess?: RegistrationGuess;
      /** Optional 1–5 integer, "이 글은 내 글이다" (contract 2.15.0). */
      ownership?: number;
    } & ReasonItems,
  ) =>
    request<{ status: string }>("POST", `/sessions/${sid}/survey/pre`, body),
  /**
   * The stored PRE survey of the caller's own session (contract 2.21.0). Only once PRE is saved
   * (`pre_done`, `revealed`, `post_done`), else 409 conflict with `details.status`. Read-only.
   */
  getSurveyPre: (sid: string) => request<StoredPreSurvey>("GET", `/sessions/${sid}/survey/pre`),
  metrics: (sid: string) => request<Metrics>("GET", `/sessions/${sid}/metrics`),
  surveyPost: (
    sid: string,
    body: {
      changed: boolean;
      author_claim?: "yes" | "no" | "unsure";
      new_pct: number;
      reason: string;
      liked: string;
      disliked: string;
      results_shown_at?: string;
      post_opened_at?: string;
      registration_guess?: RegistrationGuess;
      ownership?: number;
      /** Optional 1–5 integer, POST only: "두 글이 얼마나 다르다고 느끼나요?" (contract 2.15.0). */
      solo_difference?: number;
      /** Optional, POST only: the four-cell grid cell the participant picks (contract 2.16.0). */
      self_quadrant?: SelfQuadrant;
    } & ReasonItems,
  ) => request<{ status: string }>("POST", `/sessions/${sid}/survey/post`, body),
  submitIndependentPost: (sid: string, body: {
    new_pct: number; reason: string; author_claim: "yes" | "no" | "unsure";
    liked: string; disliked: string; results_shown_at?: string; post_opened_at?: string;
  }) => request<{ status: string }>("POST", `/sessions/${sid}/survey/post`, body),
  surveyComparison: (sid: string) => request<import("./types").SurveyComparison>("GET", `/sessions/${sid}/survey/comparison`),
  markSurveyComparison: (sid: string) => request<{ first_viewed_at: string }>("POST", `/sessions/${sid}/survey/comparison-view`),
  judgeConsentStatus: () => request<{ enabled: boolean; chapter_v6: boolean }>("GET", "/sessions/judge-consent"),
  /** The stored POST survey (contract 2.16.0). Only once the session is `post_done`, else 409 conflict. */
  getSurveyPost: (sid: string) => request<StoredPostSurvey | import("./types").StoredIndependentPostSurvey>("GET", `/sessions/${sid}/survey/post`),
};

/** GET /models (pilot-only model picker). Throws like every API call; `useCowriteEditor` treats a failure as "off". */
export function listModels(): Promise<ModelList> {
  return api.listModels();
}
