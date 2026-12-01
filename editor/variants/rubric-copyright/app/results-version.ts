"use client";

import { api } from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";

/** sessionStorage mark: ③ showed the AI solo draft in this tab (Results → POST, #124). */
export const soloSeenKey = (sessionId: string) => `cowrite:solo_seen:${sessionId}`;
/** sessionStorage mark: the participant pressed ③'s "읽어봤어요" (rehearsal 2026-12-01; screen only, not recorded). */
export const soloReadKey = (sessionId: string) => `cowrite:solo_read:${sessionId}`;

/**
 * A stored results UI version on rubric-copyright's scale, or null for anything else.
 * `rubric-copyright-results-vN` is N (v1–v8: the earlier rubric-copyright screens, v9: this one).
 * `seungwoo-rubric-copyright-results-vN` (the preview this variant was made from) counts as
 * v(5+N): its v1 is a copy of rubric-copyright v6 (same solo prompt with {{instructions}},
 * {{text_chars}} and {{form}}).
 */
export function resultsVersion(resultsUiVersion: string | undefined): number | null {
  const preview = /^seungwoo-rubric-copyright-results-v(\d+)$/.exec(resultsUiVersion ?? "")?.[1];
  if (preview !== undefined) return 5 + Number(preview);
  const n = /^rubric-copyright-results-v(\d+)$/.exec(resultsUiVersion ?? "")?.[1];
  return n === undefined ? null : Number(n);
}

/** True for a session of the seungwoo-rubric-copyright preview (its SDK, not its version, tells the prov rule). */
export function isPreviewVersion(resultsUiVersion: string | undefined): boolean {
  return /^seungwoo-rubric-copyright-results-v\d+$/.test(resultsUiVersion ?? "");
}

export type SessionVersion = {
  /** The stored results_ui_version as is (undefined when the session has none). */
  raw: string | undefined;
  /** resultsVersion(raw). */
  version: number | null;
  topic: string;
};

/**
 * True when the session follows the earlier rubric-copyright rules (results v1–v8, or a session
 * stored without a results version, which is older still). Those sessions keep the survey items
 * and results of their own screen when they are resumed here (lead decision 2026-11-25): the PRE
 * and POST of archive/variants/rubric-copyright (no ai_pct, coauthor or reason_tags; a written
 * reason; the sentence before the guess) and no PRE readback on the results (the root AGENTS.md
 * 7.5 exception is for results v9 and the preview only). Preview sessions follow this screen.
 */
export function usesEarlierRules(info: SessionVersion): boolean {
  if (isPreviewVersion(info.raw)) return false;
  return info.version === null || info.version < 9;
}

export type SessionVersionState = { status: "loading" } | { status: "error" } | { status: "done"; info: SessionVersion };

/** The stored results UI version and topic, with an error state and a retry (for screens that must wait for it). */
export function useSessionVersionState(sessionId: string): { state: SessionVersionState; retry: () => void } {
  const [state, setState] = useState<SessionVersionState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    api
      .getSession(sessionId, { includeResultsUiVersion: true })
      .then((s) => {
        if (live)
          setState({
            status: "done",
            info: { raw: s.results_ui_version, version: resultsVersion(s.results_ui_version), topic: s.topic },
          });
      })
      .catch(() => {
        if (live) setState({ status: "error" });
      });
    return () => {
      live = false;
    };
  }, [sessionId, attempt]);
  return { state, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

/**
 * The results UI version and topic stored with the session: undefined until known (or when they
 * could not be read, so a note that depends on them says nothing rather than something that may
 * not match this session).
 */
export function useSessionVersion(sessionId: string): SessionVersion | undefined {
  const { state } = useSessionVersionState(sessionId);
  return state.status === "done" ? state.info : undefined;
}
