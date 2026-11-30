"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, onUnauthorized } from "./api";
import {
  VARIANT,
  cleanupOldQueues,
  getCurrentSessionId,
  logout,
  restoreLogin,
  setCurrentSessionId,
} from "./session";
import type { SessionState } from "./types";

/**
 * The research flow (SPEC 6), shared by every variant so the order can't be changed by a screen:
 * login → topic → write → pre (self-assessment) → results → post (re-assessment) → done.
 * Which screen is shown is decided by the server's session state, so a refresh lands on the same
 * screen (?sid= in the URL, or this variant's stored current session).
 *
 * Going back (SPEC 6.1) is allowed in two places only: POST → results (both after the reveal), and
 * PRE → writing before PRE is saved (`api.reopen`, when the server allows it; off in the study).
 * The browser's back button does the same there and nothing elsewhere: it never leaves the app
 * from a session screen.
 */
export type Screen =
  | { name: "booting" }
  | { name: "login" }
  | { name: "topic" }
  | { name: "write" | "pre" | "results" | "post" | "done"; sid: string };

export type FlowView = "write" | "pre" | "results" | "post" | "done";

function viewFor(status: SessionState["status"]): FlowView {
  switch (status) {
    case "writing":
      return "write";
    case "submitted":
      return "pre";
    case "pre_done":
    case "revealed":
      return "results"; // POST opens only from the results screen
    case "post_done":
      return "done";
  }
}

function sidFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("sid");
}

function setSidInUrl(sid: string | null) {
  const url = new URL(window.location.href);
  if (sid) url.searchParams.set("sid", sid);
  else url.searchParams.delete("sid");
  // Keep the state: it marks the back-button guard entry.
  window.history.replaceState(window.history.state, "", url);
}

const GUARD = "cowrite-back-guard";
const POST_VIEW = "cowrite-post-view";

function rememberPost(sid: string | null) {
  window.history.replaceState({ ...window.history.state, [POST_VIEW]: sid }, "", window.location.href);
}
const SESSION_SCREENS: ReadonlySet<Screen["name"]> = new Set(["write", "pre", "results", "post", "done"]);

/**
 * Use in the variant's page (every variant must; `pnpm check` checks it):
 *
 *   const flow = useResearchFlow();
 *   switch (flow.screen.name) { case "login": ...; case "write": ... }
 *
 * Screen changes go only through the returned functions, which keep the SPEC 6 order
 * (no jumping to results before the self-assessment).
 */
export function useResearchFlow(resumePostFor?: (version: string | undefined) => boolean) {
  const [memberId, setMemberId] = useState<string | null | undefined>(undefined);
  const [sid, setSid] = useState<string | null>(null);
  const [view, setView] = useState<FlowView | null>(null);
  const [canReopen, setCanReopen] = useState(false);
  const [resultsUiVersion, setResultsUiVersion] = useState<string>();

  useEffect(() => {
    restoreLogin().then((m) => {
      setMemberId(m);
      const s = sidFromUrl() ?? getCurrentSessionId();
      setSid(s);
      cleanupOldQueues(s);
    });
    return onUnauthorized(() => setMemberId(null));
  }, []);

  const reset = useCallback(() => {
    setCurrentSessionId(null);
    setSidInUrl(null);
    setSid(null);
    setView(null);
    setResultsUiVersion(undefined);
  }, []);

  const refresh = useCallback(
    async (id: string) => {
      try {
        const fromPost = resumePostFor && window.history.state?.[POST_VIEW] === id;
        const s = await api.getSession(id, resumePostFor ? { includeResultsUiVersion: true } : undefined);
        // Another variant's session is never opened here; fall back to this variant's own one.
        if (s.variant !== VARIANT) {
          setSidInUrl(null);
          const own = getCurrentSessionId();
          setSid(own && own !== id ? own : null);
          setView(null);
          return;
        }
        setResultsUiVersion(s.results_ui_version);
        setView(s.status === "revealed" && fromPost && resumePostFor(s.results_ui_version) ? "post" : viewFor(s.status));
        setCanReopen(s.can_reopen === true);
        setSidInUrl(id);
        if (s.status === "post_done") setCurrentSessionId(null);
      } catch (e) {
        // A session of another build (main vs preview, server SPEC 5.2) is not opened here; like
        // another variant's session, drop it from the URL and keep this build's own session.
        if (e instanceof ApiError && e.code === "channel_mismatch") {
          setSidInUrl(null);
          const own = getCurrentSessionId();
          setSid(own && own !== id ? own : null);
          setView(null);
          return;
        }
        reset();
      }
    },
    [reset, resumePostFor],
  );

  useEffect(() => {
    if (memberId && sid) void refresh(sid);
  }, [memberId, sid, refresh]);

  let screen: Screen;
  if (memberId === undefined) screen = { name: "booting" };
  else if (memberId === null) screen = { name: "login" };
  else if (!sid) screen = { name: "topic" };
  else if (!view) screen = { name: "booting" };
  else screen = { name: view, sid };

  const back = useCallback(
    async (via: "button" | "browser") => {
      if (!sid) return;
      if (view === "post") {
        if (resumePostFor) rememberPost(null);
        setView("results");
      } else if (view === "pre") {
        // Right after submit the answer to "may PRE go back?" can still be on its way: ask.
        if (!canReopen && !(await api.getSession(sid)).can_reopen) return;
        try {
          await api.reopen(sid, via);
        } finally {
          await refresh(sid); // the server's state decides the screen, also when reopen failed
        }
      }
    },
    [sid, view, canReopen, refresh, resumePostFor],
  );
  const allowed = (view === "post" || (view === "pre" && canReopen)) && !!sid;

  // Browser back on a session screen: run `back` where allowed, otherwise stay. A guard history
  // entry on top of the page's own one catches the press without leaving the app.
  const backRef = useRef(back);
  backRef.current = back;
  const inSession = SESSION_SCREENS.has(screen.name);
  useEffect(() => {
    if (!inSession) return;
    if (window.history.state?.[GUARD] !== true) {
      window.history.pushState({ [GUARD]: true }, "", window.location.href);
    }
    const onPop = () => {
      window.history.pushState({ [GUARD]: true }, "", window.location.href);
      void backRef.current("browser").catch(() => undefined);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [inSession]);

  // Browser back from the topic screen to an entry that names a session (?sid=, the screen
  // "새 글 쓰기" left): reopen that session, so Back returns to its done screen like it does from
  // a page the participant navigated to (rehearsal 2026-12-01).
  const onTopic = screen.name === "topic";
  useEffect(() => {
    if (!onTopic) return;
    const onPop = () => {
      const s = sidFromUrl();
      if (!s) return;
      setCurrentSessionId(s);
      setSid(s);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [onTopic]);

  return {
    screen,
    resultsUiVersion,
    memberId: memberId ?? null,
    signedIn: setMemberId,
    signOut: () => {
      logout();
      setMemberId(null);
    },
    started: (id: string) => {
      setSid(id);
      setView("write");
      setSidInUrl(id);
    },
    /** Writing submitted → self-assessment (PRE). Asks the server whether PRE may go back. */
    submitted: () => {
      setView("pre");
      setCanReopen(false);
      if (sid) void api.getSession(sid).then((s) => setCanReopen(s.can_reopen === true), () => undefined);
    },
    /** PRE saved → results. */
    preDone: () => setView("results"),
    /** Results opens POST. Opted-in stimuli can restore that same tab after a reload. */
    reassess: () => {
      if (resumePostFor && sid) rememberPost(sid);
      setView("post");
    },
    /** POST saved → ask the server (lands on "done"). */
    postDone: () => (sid ? refresh(sid) : undefined),
    /** The writer found the session already closed: go where the server state says. */
    closedTo: (s: SessionState) => setView(viewFor(s.status)),
    /**
     * "새 글 쓰기": forget the current session and go to the topic screen, as a new browser history
     * entry: Back returns to the session just finished (its ?sid= entry below).
     */
    newWriting: () => {
      if (sid) {
        const url = new URL(window.location.href);
        url.searchParams.delete("sid");
        window.history.pushState({}, "", url);
      }
      reset();
    },
    /**
     * The screen's back button, or null where going back is not allowed: POST → results, and
     * PRE → writing (`api.reopen`; rejects if the server refused, then shows the server's screen).
     * The browser's back button does the same.
     */
    back: allowed ? () => back("button") : null,
  };
}
