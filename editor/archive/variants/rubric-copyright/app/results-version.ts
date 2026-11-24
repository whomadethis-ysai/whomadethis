"use client";

import { api } from "@whomade/editor-sdk";
import { useEffect, useState } from "react";

/** Number of a stored `rubric-copyright-results-vN`, or null for anything else. */
export function resultsVersion(resultsUiVersion: string | undefined): number | null {
  const n = /^rubric-copyright-results-v(\d+)$/.exec(resultsUiVersion ?? "")?.[1];
  return n === undefined ? null : Number(n);
}

/**
 * The results UI version stored with the session: undefined until known (or when it could not
 * be read, so a note that depends on it says nothing rather than something that may not match),
 * null when it is not a numbered version.
 */
export function useResultsVersion(sessionId: string): number | null | undefined {
  const [version, setVersion] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api
      .getSession(sessionId, { includeResultsUiVersion: true })
      .then((s) => live && setVersion(resultsVersion(s.results_ui_version)))
      .catch(() => {
        /* Not known: leave undefined. */
      });
    return () => {
      live = false;
    };
  }, [sessionId]);
  return version;
}
