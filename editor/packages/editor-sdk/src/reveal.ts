"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { ResultsLock, SessionState } from "./types";

/**
 * The results reveal gate as the client sees it (server app/reveal.py, contract 2.11.0).
 * `locked`: a review in `lockedBy` must be finished first (or PRE is not saved yet, lockedBy []).
 * `open`: nothing keeps the results closed; `revealed` says whether they were already shown.
 * Advisory only: GET metrics is the enforcing check and answers 409 review_required.
 */
export interface RevealGate {
  state: "loading" | "locked" | "open" | "error";
  lockedBy: ResultsLock[];
  revealed: boolean;
  resultsUiVersion?: string;
}

export function revealGateOf(session: Pick<SessionState, "status" | "results_locked_by">): Omit<RevealGate, "state"> & { state: "locked" | "open" } {
  const revealed = session.status === "revealed" || session.status === "post_done";
  const lockedBy = revealed ? [] : (session.results_locked_by ?? []);
  const before = session.status === "writing" || session.status === "submitted";
  return { state: before || lockedBy.length ? "locked" : "open", lockedBy, revealed };
}

const LOADING: RevealGate = { state: "loading", lockedBy: [], revealed: false };

/**
 * Reads GET /sessions/{sid} once, and again on `refresh()` (call it after the last review save).
 * `refresh()` resolves with the new gate, so a screen can move on only when it opened. If the
 * first read fails the state is `error`; a later failed refresh keeps the last gate and rejects.
 */
export function useRevealGate(sessionId: string, { includeResultsUiVersion = false } = {}): RevealGate & { refresh: () => Promise<RevealGate> } {
  const [gate, setGate] = useState<RevealGate>(LOADING);
  const current = useRef(sessionId);
  current.current = sessionId;

  const refresh = useCallback(async (): Promise<RevealGate> => {
    const sid = sessionId;
    const session = await api.getSession(sid, includeResultsUiVersion ? { includeResultsUiVersion } : undefined);
    const next: RevealGate = revealGateOf(session);
    if (includeResultsUiVersion && session.results_ui_version !== undefined) next.resultsUiVersion = session.results_ui_version;
    if (current.current === sid) setGate(next);
    return next;
  }, [includeResultsUiVersion, sessionId]);

  useEffect(() => {
    setGate(LOADING);
    refresh().catch(() => {
      if (current.current === sessionId) setGate({ state: "error", lockedBy: [], revealed: false });
    });
  }, [refresh, sessionId]);

  return { ...gate, refresh };
}
