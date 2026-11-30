import { ApiError, api, getToken, setToken } from "./api";
import { schemaVersion } from "./schema";
import type { Button, OnboardingVariant, ReasonTag, RegistrationGuess, SelfQuadrant, Suggestion } from "./types";

export const SDK_VERSION = "0.1.0";

/**
 * Study version ids and the shown task wording, recorded once in the session META at creation
 * (contract 2.15.0; ids are lowercase letters/digits with hyphens, ≤64; task text 1–500).
 * The results UI version is `resultsUiVersion` of `createSession`.
 */
export interface StudyVersions {
  analysisVersion?: string;
  rubricVersion?: string;
  /** The task id and the exact wording shown to the participant (both or neither). */
  task?: { version: string; text: string };
}
/** Tree hash of packages/editor-sdk, injected at build time later; "dev" locally. */
export const SDK_TREE_SHA256 = process.env.NEXT_PUBLIC_SDK_TREE_SHA256 ?? "dev";

/**
 * Client build info (contract 2.27.0), set only by the variant's `build` script
 * (scripts/build-info.mjs): the git commit the site was built from and the sha256 over the
 * variant folder's files. "" in dev servers and plain `next build`; then nothing is sent.
 */
export const BUILD_GIT_SHA = process.env.NEXT_PUBLIC_BUILD_GIT_SHA ?? "";
export const VARIANT_TREE_SHA256 = process.env.NEXT_PUBLIC_VARIANT_TREE_SHA256 ?? "";

/** This build's variant (folder name, set in the variant's next.config.ts). */
export const VARIANT = process.env.NEXT_PUBLIC_VARIANT ?? "";
/** Preview build version (/p/<variant>/<version>/), "" for the main build (/v/<variant>/). */
export const PREVIEW = process.env.NEXT_PUBLIC_PREVIEW ?? "";
// Per variant and build: every variant and every preview shares one origin, so a shared key
// would reopen a session of another variant or another build (the server refuses those).
const CURRENT_SID_KEY = PREVIEW ? `cowrite:current_sid:${VARIANT}@${PREVIEW}` : `cowrite:current_sid:${VARIANT}`;

// Issued tokens are URL-safe ASCII. Anything else (e.g. Korean typed with the IME on) cannot go
// into an Authorization header: fetch would throw and the screen would wrongly say "no connection".
const TOKEN_CHARS = /^[\x21-\x7E]+$/;

/** Check the token with the server and keep it for later requests. A token that cannot be
 * valid (empty, spaces inside, non-ASCII) is refused here as a 401, without a request. */
export async function login(token: string): Promise<{ memberId: string }> {
  const t = token.trim();
  if (!TOKEN_CHARS.test(t)) throw new ApiError(401, "unauthorized", "token has characters a token never has");
  const { member_id } = await api.me(t);
  setToken(t);
  return { memberId: member_id };
}

export function logout(): void {
  setToken(null);
  setCurrentSessionId(null);
}

/** Member id of the saved token, or null when there is none or it is no longer valid. */
export async function restoreLogin(): Promise<string | null> {
  if (!getToken()) return null;
  try {
    return (await api.me()).member_id;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) setToken(null);
    return null;
  }
}

export async function createSession(opts: { variant: string; topic: string; reviewEnabled?: boolean; keywordSeed?: import("./adoption").KeywordSeed; submitMinChars?: 120 | 180 | 400; submitMaxChars?: 700; resultsUiVersion?: string; studyVersions?: StudyVersions; judgeDisclosureConsent?: true }): Promise<{ sessionId: string }> {
  const v = opts.studyVersions;
  const created = await api.createSession({
    variant: opts.variant,
    topic: opts.topic,
    ...(opts.reviewEnabled ? { review_enabled: true } : {}),
    ...(opts.keywordSeed ? {keyword_seed: opts.keywordSeed} : {}),
    ...(opts.submitMinChars !== undefined ? { submit_min_chars: opts.submitMinChars } : {}),
    ...(opts.judgeDisclosureConsent ? { judge_disclosure_consent: true } : {}),
    ...(opts.resultsUiVersion !== undefined ? { results_ui_version: opts.resultsUiVersion } : {}),
    ...(opts.submitMaxChars !== undefined ? { submit_max_chars: opts.submitMaxChars } : {}),
    ...(v?.analysisVersion !== undefined ? { analysis_version: v.analysisVersion } : {}),
    ...(v?.rubricVersion !== undefined ? { rubric_version: v.rubricVersion } : {}),
    ...(v?.task ? { task_version: v.task.version, task_text: v.task.text } : {}),
    sdk_version: SDK_VERSION,
    sdk_tree_sha256: SDK_TREE_SHA256,
    schema_version: schemaVersion(),
    ...(BUILD_GIT_SHA ? { build_git_sha: BUILD_GIT_SHA } : {}),
    ...(VARIANT_TREE_SHA256 ? { variant_tree_sha256: VARIANT_TREE_SHA256 } : {}),
  });
  setCurrentSessionId(created.session_id);
  return { sessionId: created.session_id };
}

export function getCurrentSessionId(): string | null {
  try {
    return localStorage.getItem(CURRENT_SID_KEY);
  } catch {
    return null;
  }
}

export function setCurrentSessionId(sid: string | null): void {
  try {
    if (sid) localStorage.setItem(CURRENT_SID_KEY, sid);
    else localStorage.removeItem(CURRENT_SID_KEY);
  } catch {
    /* storage unavailable: resume by URL only */
  }
}

/** Per-tab writer id (SPEC 5.5): survives a refresh of this tab, differs between tabs. */
export function tabClientId(sid: string): string {
  const key = `cowrite:client:${sid}`;
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/**
 * A new id for this tab (kept for reloads). Used when the lease comes back after a gap, so a
 * request sent under the old id that is still on its way is refused by the server (lease_held).
 */
export function renewTabClientId(sid: string): string {
  const id = crypto.randomUUID();
  try {
    sessionStorage.setItem(`cowrite:client:${sid}`, id);
  } catch {
    /* this page keeps the new id in memory */
  }
  return id;
}

/** Remove saved queues of sessions this browser no longer needs (SPEC 5.4.1). */
export function cleanupOldQueues(keepSid: string | null): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith("cowrite:queue:") && key !== `cowrite:queue:${keepSid}`) {
        const raw = localStorage.getItem(key);
        if (!raw || raw === "[]") localStorage.removeItem(key);
      }
    }
  } catch {
    /* ignore */
  }
}

/** First time a moment was recorded in this tab (results shown, POST opened). Never overwritten. */
export function markOnce(key: string): string {
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const now = new Date().toISOString();
    sessionStorage.setItem(key, now);
    return now;
  } catch {
    return new Date().toISOString();
  }
}

export function readMark(key: string): string | undefined {
  try {
    return sessionStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export const survey = {
  submitPre: (
    sid: string,
    v: { selfPct: number; reason: string; authorClaim?: "yes" | "no" | "unsure"; registrationGuess?: RegistrationGuess; ownership?: number } & ReasonValues,
  ) =>
    api.surveyPre(sid, {
      self_pct: v.selfPct,
      reason: v.reason,
      ...(v.authorClaim ? { author_claim: v.authorClaim } : {}),
      ...surveyItems(v),
    }),
  getMetrics: (sid: string) => api.metrics(sid),
  submitPost: (
    sid: string,
    v: {
      changed: boolean;
      newPct: number;
      reason: string;
      liked: string;
      disliked: string;
      authorClaim?: "yes" | "no" | "unsure";
      registrationGuess?: RegistrationGuess;
      ownership?: number;
      /** 1–5, "두 글이 얼마나 다르다고 느끼나요?" (1 거의 같다 – 5 완전히 다르다). */
      soloDifference?: number;
      /** The four-cell grid cell the participant picks for their own text (contract 2.16.0). */
      selfQuadrant?: SelfQuadrant;
    } & ReasonValues,
  ) =>
    api.surveyPost(sid, {
      changed: v.changed,
      ...(v.authorClaim ? {author_claim:v.authorClaim}: {}),
      new_pct: v.newPct,
      reason: v.reason,
      liked: v.liked,
      disliked: v.disliked,
      results_shown_at: readMark(`cowrite:shown:${sid}`),
      post_opened_at: readMark(`cowrite:post_opened:${sid}`),
      ...surveyItems(v),
      ...(v.soloDifference != null ? { solo_difference: v.soloDifference } : {}),
      ...(v.selfQuadrant ? { self_quadrant: v.selfQuadrant } : {}),
    }),
  submitIndependentPost: (sid: string, v: {
    newPct: number; reason: string; authorClaim: "yes" | "no" | "unsure"; liked: string; disliked: string;
  }) => api.submitIndependentPost(sid, {
    new_pct: v.newPct, reason: v.reason, author_claim: v.authorClaim, liked: v.liked, disliked: v.disliked,
    results_shown_at: readMark(`cowrite:shown:${sid}`),
    post_opened_at: readMark(`cowrite:post_opened:${sid}`),
  }),
  /** The stored POST survey, once POST is saved (`post_done`; 409 conflict before). Contract 2.16.0. */
  getPost: (sid: string) => api.getSurveyPost(sid),
  /**
   * The stored PRE survey of this session, once PRE is saved (`pre_done`, `revealed`, `post_done`;
   * 409 conflict before). Contract 2.21.0. Only the variants in check-rules PRE_SHOWN_ON_RESULTS show it
   * (rubric-copyright from results v9 on, first the seungwoo-rubric-copyright preview; AGENTS.md 7.5).
   */
  getPre: (sid: string) => api.getSurveyPre(sid),
};

/** PRE/POST items of contract 2.21.0 (seungwoo-rubric-copyright, rubric-copyright results v9), camelCase; each sent only when given. */
export interface ReasonValues {
  /** 0–100 integer: "AI의 기여도는 몇 %라고 생각하나요?". */
  aiPct?: number;
  /** 1–5: "이 글을 발표할 때 AI를 공동 저자로 표기해야 한다". */
  coauthor?: number;
  /** At least one code when sent; with it `reason` may be empty. */
  reasonTags?: readonly ReasonTag[];
  /** Required with `other` in reasonTags, not sent otherwise (1–200 characters after trimming). */
  reasonOther?: string;
}

/** Optional copyright-rubric items (contracts 2.15.0 and 2.21.0): sent only when given. */
function surveyItems(v: { registrationGuess?: RegistrationGuess; ownership?: number } & ReasonValues) {
  return {
    ...(v.registrationGuess ? { registration_guess: v.registrationGuess } : {}),
    ...(v.ownership != null ? { ownership: v.ownership } : {}),
    ...(v.aiPct != null ? { ai_pct: v.aiPct } : {}),
    ...(v.coauthor != null ? { coauthor: v.coauthor } : {}),
    ...(v.reasonTags ? { reason_tags: [...v.reasonTags] } : {}),
    ...(v.reasonOther != null ? { reason_other: v.reasonOther } : {}),
  };
}

/**
 * Ask a review button (`phase: "review"`, contract 2.15.0) after PRE: the AI answers from the
 * topic only (e.g. an AI solo draft for the results screen). The server refuses it while
 * writing (409 conflict) and after POST.
 *
 * One answer per session and button: an answer the session already has (GET /ai) is returned
 * instead of asking again, and a retry after a lost response reuses the same request_id
 * (kept in this tab), so the server never stores two.
 */
export async function reviewAI(
  sid: string,
  button: Pick<Button, "id" | "phase">,
  opts: { model?: string | null } = {},
): Promise<Suggestion> {
  if (button.phase !== "review") throw new Error(`button ${button.id} is not a review button`);
  const done = (await api.listAI(sid)).find((r) => r.phase === "review" && r.button_id === button.id && r.status === "panel" && r.suggestion);
  if (done?.suggestion) return done.suggestion;
  const key = `cowrite:review_req:${sid}:${button.id}`;
  let requestId: string | null = null;
  try {
    requestId = sessionStorage.getItem(key);
  } catch {
    /* storage unavailable: a new id */
  }
  if (!requestId) {
    requestId = crypto.randomUUID();
    try {
      sessionStorage.setItem(key, requestId);
    } catch {
      /* kept in memory for this call only */
    }
  }
  const { last_seq } = await api.getSession(sid);
  try {
    return await api.requestReviewAI(sid, { request_id: requestId, client_id: tabClientId(sid), button_id: button.id, base_seq: last_seq, ...(opts.model ? { model: opts.model } : {}) });
  } catch (e) {
    // A settled failure (e.g. 502 llm_error) repeats for the same id: the next try gets a new
    // one. A lost response (NetworkError) or a request still running keeps it.
    if (e instanceof ApiError && e.code !== "ai_in_progress") {
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    }
    throw e;
  }
}
/** Recovery for study session creation. The server remains the authority on access. */
export function studyOnboardingRecovery(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null;
  if (error.code === "consent_required") return "연구 참여 안내를 확인하고 글쓰기 방식을 선택해 주세요.";
  if (error.code === "variant_not_allowed" && error.details.rule === "onboarding_variant_mismatch") {
    return "처음 선택한 글쓰기 방식으로만 참여할 수 있어요. 연구 참여 안내에서 확인해 주세요.";
  }
  return null;
}

/**
 * Public path names of the study editors under /v/ (lead decision 2026-11-30). The variant id
 * stays the folder name everywhere else. Same table as build/buttons-env.mjs (test/public-paths.test.ts).
 */
export const PUBLIC_VARIANT_PATHS: Readonly<Record<OnboardingVariant, string>> = Object.freeze({
  "junhyun-review": "continue",
  "rubric-copyright": "chat",
});

/** The shared study onboarding (editor/apps/onboarding), outside every variant. */
export const STUDY_ONBOARDING_PATH = "/onboarding/";

/**
 * The study's one-writing-at-a-time rule (contract 2.31.0): POST /sessions refused with
 * 409 session_in_progress names the participant's unfinished session. Returns the message and
 * the page that reopens it (`/v/<public name>/?sid=<id>`; null in a preview build, which only
 * serves its own variant), or null for any other error.
 */
export function studySessionInProgress(error: unknown, preview = PREVIEW): { message: string; path: string | null } | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "session_in_progress") return null;
  const message = "쓰던 글이 있어요. 그 글을 사후 평가까지 마친 뒤 새 글을 시작할 수 있어요.";
  const sid = error.details.session_id;
  const variant = error.details.variant;
  if (preview || typeof sid !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(sid) || typeof variant !== "string" ||
    !Object.hasOwn(PUBLIC_VARIANT_PATHS, variant)) return { message, path: null };
  return { message, path: `/v/${PUBLIC_VARIANT_PATHS[variant as OnboardingVariant]}/?sid=${encodeURIComponent(sid)}` };
}

/**
 * Same-origin routes: no destination = the shared onboarding, else the chosen editor's main
 * build. A preview build only guarantees its own variant is deployed and has no onboarding, so it
 * links only to itself.
 */
export function studyOnboardingPath(destination?: OnboardingVariant, current = VARIANT, preview = PREVIEW): string | null {
  if (destination === undefined) return preview ? null : STUDY_ONBOARDING_PATH;
  if (!Object.hasOwn(PUBLIC_VARIANT_PATHS, destination)) return null;
  if (preview) {
    return destination === current && /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(preview) ? `/p/${destination}/${preview}/` : null;
  }
  return `/v/${PUBLIC_VARIANT_PATHS[destination]}/`;
}
