/**
 * Server-recorded screen displays (contract 2.27.0): which results the participant actually saw
 * and when, by the server's clock.
 *
 * Variants call `recordDisplay` (or `useRecordDisplay`) when the results screen first shows its
 * values (`results_shown`, with a `summary` of those values), when the POST survey screen is first
 * rendered (`post_opened`) and when the Chapter v6 comparison is first shown (`comparison_shown`).
 * The server keeps the first record per session and kind, so a reload or a second tab never moves
 * the time. A later, different summary (e.g. the values shown after the participant pressed retry)
 * is sent again: the server keeps the first record and adds the later one to its repeat
 * bookkeeping. Each request names the build that drew the screen (build_git_sha,
 * variant_tree_sha256, sdk_tree_sha256). The tab-local `markOnce` values sent with POST stay as
 * they were (compatibility).
 *
 * The export side (`displayRecordsFromExport`, `exposureTiming`) is in src/exposure.ts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, NetworkError, api } from "./api";
import { canonicalBytes, sha256Json } from "./hash";
import { BUILD_GIT_SHA, SDK_TREE_SHA256, VARIANT_TREE_SHA256 } from "./session";
import { DISPLAY_KINDS, DISPLAY_SUMMARY_MAX_BYTES, type DisplayKind, type DisplayRecord, type DisplayRequest } from "./types";

/** Same rule as the session META results_ui_version (server VERSION_PATTERN, ≤64). */
const VERSION_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Waits before the 2nd, 3rd and 4th try after a network failure or a 5xx answer. */
const RETRY_MS = [1000, 3000, 10000] as const;
/** useRecordDisplay: after a request that still failed that way, asks again this much later (at most HOOK_ROUNDS times). */
const HOOK_RETRY_MS = 30000;
const HOOK_ROUNDS = 3;

export interface DisplayInput {
  /**
   * The session's results UI version. Omitted: the stored one is read from the server
   * (GET /sessions/{sid}?include_results_ui_version=true); a session without one records nothing.
   */
  resultsUiVersion?: string;
  /** results_shown only: the values the screen showed (numbers, codes, ids; never document text). */
  summary?: Record<string, unknown>;
}

/**
 * The summary as sent: unchanged when it fits, otherwise a marker that says it was left out and
 * how large it was (never cut silently: the record shows the summary is missing and why).
 */
export function displaySummary(summary: Record<string, unknown>): Record<string, unknown> {
  const bytes = canonicalBytes(summary);
  return bytes <= DISPLAY_SUMMARY_MAX_BYTES ? summary : { summary_omitted: "too_large", canonical_bytes: bytes };
}

// One request per session, kind, version and summary in this page (React may run an effect
// twice). A failed try is forgotten, so a later call asks again; the server keeps the first
// record either way.
const started = new Map<string, Promise<Outcome>>();

interface Outcome {
  record: DisplayRecord | null;
  /** The request still failed by network or a 5xx after its retries (worth asking again later). */
  retryable: boolean;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const retryable = (e: unknown) => e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);

/** The page-level identity of a display: one request per distinct value. */
function displayKey(sid: string, kind: DisplayKind, input: DisplayInput): string {
  const summary = input.summary ? sha256Json(displaySummary(input.summary)) : "";
  return `${sid}:${kind}:${input.resultsUiVersion ?? ""}:${summary}`;
}

/** The build that draws this screen (absent fields: a dev server or plain `next build`). */
function buildInfo(): Pick<DisplayRequest, "build_git_sha" | "variant_tree_sha256" | "sdk_tree_sha256"> {
  return {
    ...(BUILD_GIT_SHA ? { build_git_sha: BUILD_GIT_SHA } : {}),
    ...(VARIANT_TREE_SHA256 ? { variant_tree_sha256: VARIANT_TREE_SHA256 } : {}),
    ...(SDK_TREE_SHA256 && SDK_TREE_SHA256.length <= 100 ? { sdk_tree_sha256: SDK_TREE_SHA256 } : {}),
  };
}

async function send(sid: string, kind: DisplayKind, input: DisplayInput): Promise<DisplayRecord | null> {
  let version = input.resultsUiVersion;
  // The version read and the POST share the retries: one lost request does not lose the record.
  for (let attempt = 0; ; attempt++) {
    try {
      if (version === undefined) version = (await api.getSession(sid, { includeResultsUiVersion: true })).results_ui_version ?? "";
      if (!version || version.length > 64 || !VERSION_RE.test(version)) {
        console.warn(`[cowrite] display ${kind} not recorded: the session has no valid results UI version`);
        return null;
      }
      const body: DisplayRequest = {
        kind,
        results_ui_version: version,
        ...(input.summary ? { summary: displaySummary(input.summary) } : {}),
        ...buildInfo(),
      };
      const record = await api.recordDisplay(sid, body);
      if (record.differs) console.info(`[cowrite] display ${kind}: counted as a later, different view; the first record is kept`);
      return record;
    } catch (e) {
      if (!retryable(e) || attempt >= RETRY_MS.length) throw e;
      await wait(RETRY_MS[attempt]);
    }
  }
}

function start(sid: string, kind: DisplayKind, input: DisplayInput): Promise<Outcome> {
  if (!DISPLAY_KINDS.includes(kind)) throw new Error(`unknown display kind ${kind}`);
  if (input.summary !== undefined && kind !== "results_shown") throw new Error("only results_shown takes a summary");
  const key = displayKey(sid, kind, input);
  const running = started.get(key);
  if (running) return running;
  const p = send(sid, kind, input).then(
    (record): Outcome => ({ record, retryable: false }),
    (e: unknown): Outcome => {
      started.delete(key);
      console.warn(`[cowrite] display ${kind} not recorded`, e instanceof ApiError ? `${e.status} ${e.code}` : e);
      return { record: null, retryable: retryable(e) };
    },
  );
  started.set(key, p);
  return p;
}

/**
 * Record a display (contract 2.27.0), once per distinct summary in this page. Never throws on a
 * request failure: a refused or failed record is logged and resolves to null (the analysis then
 * falls back to metrics_first_served_at), so the screen never waits on it or shows an error for it.
 */
export function recordDisplay(sid: string, kind: DisplayKind, input: DisplayInput = {}): Promise<DisplayRecord | null> {
  return start(sid, kind, input).then((o) => o.record);
}

/**
 * `recordDisplay` from a component: records once `input` is given (pass null until the screen
 * shows the values the summary describes), and again whenever the summary (or version) changes,
 * e.g. the values shown after a retry; the server keeps the first and counts the later ones. A
 * request that still failed by network or 5xx is asked again HOOK_RETRY_MS later while mounted.
 */
export function useRecordDisplay(sid: string, kind: DisplayKind, input: DisplayInput | null): void {
  const sent = useRef<string | null>(null);
  const mounted = useRef(true);
  const [round, setRound] = useState(0);
  const key = useMemo(() => (input ? displayKey(sid, kind, input) : null), [sid, kind, input]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!input || !key || sent.current === key) return;
    sent.current = key;
    void start(sid, kind, input).then((o) => {
      if (o.record || !o.retryable) return;
      if (sent.current === key) sent.current = null;
      if (round < HOOK_ROUNDS) setTimeout(() => mounted.current && setRound((r) => r + 1), HOOK_RETRY_MS);
    });
  }, [sid, kind, key, input, round]);
}

/** Forget this page's started records (tests only). */
export function resetDisplayRecords(): void {
  started.clear();
}
