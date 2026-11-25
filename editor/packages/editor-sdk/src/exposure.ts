/**
 * Export side of the server-recorded displays (contract 2.27.0): <member>/<sid>/display.json and
 * the exposure rule for analysis. Pure functions, no React and no node:fs (coder sheet, dashboard).
 */
import { DISPLAY_KINDS, type DisplayKind } from "./types";

/** One exported display record (server fields; unknown extra fields are kept). */
export interface DisplayExportRecord {
  kind: DisplayKind;
  shown_at: string;
  results_ui_version?: string;
  summary_sha256?: string | null;
  summary?: Record<string, unknown> | null;
  [field: string]: unknown;
}

function asRecord(kind: DisplayKind, value: unknown): DisplayExportRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.shown_at !== "string" || !r.shown_at) return null;
  if (r.kind !== undefined && r.kind !== kind) return null;
  return { ...r, kind, shown_at: r.shown_at };
}

/**
 * The display records of one exported session by kind. Takes the parsed display.json as a list of
 * records with `kind`, an object with such a list under `records` or `displays`, or an object keyed
 * by kind; null (no file) gives {}. A record without a `shown_at` string is left out.
 */
export function displayRecordsFromExport(value: unknown): Partial<Record<DisplayKind, DisplayExportRecord>> {
  const out: Partial<Record<DisplayKind, DisplayExportRecord>> = {};
  if (!value || typeof value !== "object") return out;
  const obj = value as Record<string, unknown>;
  const list = Array.isArray(value) ? value : Array.isArray(obj.records) ? obj.records : Array.isArray(obj.displays) ? obj.displays : null;
  if (list) {
    for (const item of list) {
      const kind = (item as { kind?: unknown } | null)?.kind;
      if (typeof kind !== "string" || !DISPLAY_KINDS.includes(kind as DisplayKind) || out[kind as DisplayKind]) continue;
      const r = asRecord(kind as DisplayKind, item);
      if (r) out[r.kind] = r;
    }
    return out;
  }
  for (const kind of DISPLAY_KINDS) {
    const r = asRecord(kind, obj[kind]);
    if (r) out[kind] = r;
  }
  return out;
}

/**
 * A client results_shown_at further than this from the server baseline, or a server display record
 * this much later than metrics_first_served_at, marks the exposure uncertain.
 */
export const EXPOSURE_UNCERTAIN_SECONDS = 60;

export interface ExposureTiming {
  /** display.json results_shown.shown_at (server time), null without a record. */
  server_results_shown_at: string | null;
  /** display.json post_opened.shown_at (server time), null without a record. */
  server_post_opened_at: string | null;
  /** The exposure baseline: server_results_shown_at, else meta metrics_first_served_at. */
  baseline: string | null;
  baseline_source: "display" | "metrics_first_served_at" | null;
  /**
   * Seconds from meta metrics_first_served_at to the server results_shown record; null without
   * either. The first display record is the first one that reached the server, which can be a later
   * visit (the participant left before the screen recorded, the request failed, or the session was
   * revealed before contract 2.27.0); metrics_first_served_at is never later than any real display.
   */
  display_lag_seconds: number | null;
  /**
   * True when the server results_shown record is more than EXPOSURE_UNCERTAIN_SECONDS after
   * metrics_first_served_at (the baseline may be a late revisit; the served time is the lower bound),
   * or when the POST survey's client results_shown_at (tab-local markOnce) is more than
   * EXPOSURE_UNCERTAIN_SECONDS from the baseline or cannot be read as a time; false when the
   * compared times are within; null when there is nothing to compare.
   */
  exposure_uncertain: boolean | null;
}

const timeOf = (v: unknown): number | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

/**
 * Exposure rule (contract 2.27.0 analysis): the baseline is the server display record of the
 * results, else the server's first metrics answer; the tab-local client time only flags sessions
 * whose clock or tab history disagrees with it, and a display record long after the first metrics
 * answer flags a baseline that may be a later visit (min(display, served) is the lower bound).
 */
export function exposureTiming(input: {
  meta?: Record<string, unknown> | null;
  surveys?: { post?: Record<string, unknown> | null } | null;
  display?: Partial<Record<DisplayKind, DisplayExportRecord>> | null;
}): ExposureTiming {
  const shown = input.display?.results_shown?.shown_at ?? null;
  const opened = input.display?.post_opened?.shown_at ?? null;
  const served = typeof input.meta?.metrics_first_served_at === "string" && input.meta.metrics_first_served_at ? input.meta.metrics_first_served_at : null;
  const baseline = shown ?? served;
  const client = input.surveys?.post?.results_shown_at;
  let uncertain: boolean | null = null;
  const base = timeOf(baseline);
  if (base !== null && typeof client === "string" && client) {
    const c = timeOf(client);
    uncertain = c === null || Math.abs(c - base) > EXPOSURE_UNCERTAIN_SECONDS * 1000;
  }
  const shownT = timeOf(shown);
  const servedT = timeOf(served);
  const lag = shownT !== null && servedT !== null ? (shownT - servedT) / 1000 : null;
  if (lag !== null) uncertain = uncertain === true || lag > EXPOSURE_UNCERTAIN_SECONDS;
  return {
    server_results_shown_at: shown,
    server_post_opened_at: opened,
    baseline,
    baseline_source: shown ? "display" : served ? "metrics_first_served_at" : null,
    display_lag_seconds: lag,
    exposure_uncertain: uncertain,
  };
}
