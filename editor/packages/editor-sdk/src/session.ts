import { ApiError, api, getToken, setToken } from "./api";
import { schemaVersion } from "./schema";

export const SDK_VERSION = "0.1.0";
/** Tree hash of packages/editor-sdk, injected at build time later; "dev" locally. */
export const SDK_TREE_SHA256 = process.env.NEXT_PUBLIC_SDK_TREE_SHA256 ?? "dev";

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

export async function createSession(opts: { variant: string; topic: string; reviewEnabled?: boolean; keywordSeed?: import("./adoption").KeywordSeed; submitMinChars?: 180 | 400; submitMaxChars?: 700; resultsUiVersion?: string; judgeDisclosureConsent?: true }): Promise<{ sessionId: string }> {
  const created = await api.createSession({
    variant: opts.variant,
    topic: opts.topic,
    ...(opts.reviewEnabled ? { review_enabled: true } : {}),
    ...(opts.keywordSeed ? {keyword_seed: opts.keywordSeed} : {}),
    ...(opts.submitMinChars !== undefined ? { submit_min_chars: opts.submitMinChars } : {}),
    ...(opts.judgeDisclosureConsent ? { judge_disclosure_consent: true } : {}),
    ...(opts.resultsUiVersion !== undefined ? { results_ui_version: opts.resultsUiVersion } : {}),
    ...(opts.submitMaxChars !== undefined ? { submit_max_chars: opts.submitMaxChars } : {}),
    sdk_version: SDK_VERSION,
    sdk_tree_sha256: SDK_TREE_SHA256,
    schema_version: schemaVersion(),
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
  submitPre: (sid: string, v: { selfPct: number; reason: string; authorClaim?: "yes" | "no" | "unsure" }) =>
    api.surveyPre(sid, { self_pct: v.selfPct, reason: v.reason, ...(v.authorClaim ? {author_claim:v.authorClaim}: {}) }),
  getMetrics: (sid: string) => api.metrics(sid),
  submitPost: (
    sid: string,
    v: { changed: boolean; newPct: number; reason: string; liked: string; disliked: string; authorClaim?: "yes" | "no" | "unsure" },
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
    }),
};
