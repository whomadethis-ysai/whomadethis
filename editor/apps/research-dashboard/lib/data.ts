/*
 * Where the data comes from. Same two modes and rules as research-dashboard/public/app.mjs:
 *   local   the lead's PC: research-dashboard/server.mts answers /api/report and /api/session.
 *   hosted  the pilot site: the shared aggregate snapshot from /api/v1/research/dashboard,
 *           behind the editor's login token. No participant or session data, and only the
 *           cohort and the research area can be switched.
 * The mode is read from <meta name="dashboard-mode">, which the build writes (app/layout.tsx).
 */
import type { Report, SessionDetail, Snapshot } from "./types";

export type Mode = "local" | "hosted";

export function readMode(): Mode {
  if (typeof document === "undefined") return process.env.NEXT_PUBLIC_DASH_MODE === "hosted" ? "hosted" : "local";
  return document.querySelector<HTMLMetaElement>('meta[name="dashboard-mode"]')?.content === "hosted" ? "hosted" : "local";
}

export function readBuild() {
  if (typeof document === "undefined") return "";
  return document.querySelector<HTMLMetaElement>('meta[name="dashboard-build"]')?.content ?? "";
}

export const SNAPSHOT_API = "/api/v1/research/dashboard";
export const SNAPSHOT_SCHEMA = "research-dashboard-share-v1";
// Same key as the editor SDK, so a teammate who is logged in to a variant is not asked again.
const TOKEN_KEY = "cowrite:token";

export type GateState = "token" | "unauthorized" | "forbidden" | "denied" | "empty" | "unavailable" | "network" | "format";

export class GateError extends Error {
  constructor(readonly state: GateState) {
    super(state);
  }
}

let snapshot: Snapshot | null = null;
let memoryToken: string | null = null;
// Set by "다른 토큰으로 열기": from then on this tab uses the typed token and leaves the
// stored editor login alone, so variant pages do not start recording as another account.
let tabOnly = false;

export const currentSnapshot = () => snapshot;
export const isTabOnly = () => tabOnly;

function readToken() {
  if (tabOnly) return memoryToken;
  try {
    return localStorage.getItem(TOKEN_KEY) || memoryToken;
  } catch {
    return memoryToken;
  }
}

export function writeToken(token: string, another = false) {
  memoryToken = token;
  // A new token means a new account: the snapshot is fetched again with it.
  snapshot = null;
  if (another) tabOnly = true;
  if (tabOnly) return;
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage blocked: the token lasts until the tab closes */
  }
}

async function fetchSnapshot(): Promise<Snapshot> {
  const token = readToken();
  if (!token) throw new GateError("token");
  // A header value must be visible ASCII; anything else cannot be a token.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new GateError("unauthorized");
  let response: Response;
  try {
    response = await fetch(SNAPSHOT_API, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
  } catch {
    throw new GateError("network");
  }
  if (response.status === 401) throw new GateError("unauthorized");
  if (response.status === 403) {
    const code = await response.json().then(
      (body: { error?: { code?: string } } | null) => body?.error?.code,
      () => null,
    );
    throw new GateError(code === "research_forbidden" ? "forbidden" : "denied");
  }
  if (response.status === 404) throw new GateError("empty");
  if (!response.ok) throw new GateError("unavailable");
  const body = (await response.json().catch(() => null)) as Snapshot | null;
  if (
    body?.schema !== SNAPSHOT_SCHEMA ||
    body.tier !== "aggregate" ||
    !body.labels ||
    !body.reports ||
    !Object.hasOwn(body.reports, body.default_stratum)
  )
    throw new GateError("format");
  return body;
}

async function checkResponse<T>(response: Response): Promise<T> {
  if (!response.ok) throw Error(String(response.status));
  return response.json() as Promise<T>;
}

/** The report for the current filters, and the session for the detail page (local mode only). */
export async function load(mode: Mode, target: string, query: URLSearchParams): Promise<[Report, SessionDetail | null]> {
  if (mode === "local")
    return Promise.all([
      fetch("/api/report?" + query).then((r) => checkResponse<Report>(r)),
      target === "detail"
        ? fetch("/api/session?key=" + encodeURIComponent(query.get("key") ?? "")).then((r) => checkResponse<SessionDetail>(r))
        : null,
    ]);
  snapshot ??= await fetchSnapshot();
  const wanted = query.get("stratum") ?? "";
  const stratum = wanted && Object.hasOwn(snapshot.reports, wanted) ? wanted : snapshot.default_stratum;
  return [{ ...snapshot.reports[stratum], labels: snapshot.labels }, null];
}
