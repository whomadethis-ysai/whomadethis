import { makeReport } from "./report.mts";
import { STATUS_LABELS } from "./registry.mts";
import type { Dataset } from "./dataset.mts";

// Shared snapshot for teammates (aggregate tier). The lead PC builds it from a verified
// export; the pilot API serves the stored bytes as-is. Everything here is pure: the caller
// passes the build time and the git revision.
export const SHARE_SCHEMA = "research-dashboard-share-v1";
export const SHARE_TIER = "aggregate";
export const SHARE_KEY = "research/dashboard/snapshot.json";
export const SHARE_MAX_BYTES = 8 * 1024 * 1024;
// Free text shorter than this is not searched by the leak guard: a short answer can
// coincide with registry wording, and the structural allowlist below already drops it.
const FREE_TEXT_MIN = 12;

type Report = ReturnType<typeof makeReport>;
type Area = Report["areas"][number];
type AreaChart = Area["charts"][number];

const cohortLabel = (id: string) => (JSON.parse(id) as unknown[]).filter(Boolean).join(" · ");

// RQ1 summaries keep counts and estimates only. Strings and lists (for example the
// per-participant author-claim transitions) are individual-level records and are dropped.
function numeric(value: unknown, key = ""): unknown {
  if (value === null || typeof value === "number") return value;
  if (Array.isArray(value)) {
    return key === "approximate_95_interval" && value.length === 2 && value.every(x => typeof x === "number")
      ? [...value] : undefined;
  }
  if (typeof value !== "object") return undefined;
  return Object.fromEntries(Object.entries(value).flatMap(([name, item]) => {
    const kept = numeric(item, name);
    return kept === undefined ? [] : [[name, kept]];
  }));
}

function redactChart(chart: AreaChart) {
  // A row with a reference links to one session; a row without a value is a per-session
  // note (survey reasons) or an estimate that could not be computed. Neither is shared.
  const rows = chart.rows.filter(row => row.value !== null && !row.reference)
    .map(row => ({label:row.label, value:row.value, ...(row.detail ? {detail:row.detail} : {})}));
  return {
    id:chart.id, title:chart.title, variables:chart.variables, unit:chart.unit, ...(chart.gap ? {gap:chart.gap} : {}),
    rows, withheld:chart.rows.length - rows.length, state:chart.state, denominator:chart.denominator,
    missingReason:chart.missingReason, version:chart.version,
  };
}

// Every field is named on purpose. A field added to the report later is not shared until
// it is reviewed and listed here (test/share.test.mts compares the key sets).
function redactArea(area: Area) {
  const mapping = (row: Area["mappings"][number]) =>
    ({variable:row.variable, source:row.source, schema:row.schema, field:row.field});
  return {
    id:area.id, name:area.name, question:area.question, unit:area.unit, instrumented:area.instrumented,
    missing:area.missing, why:area.why, design:area.design, approval:area.approval,
    dependencies:[...area.dependencies], designRequirements:[...area.designRequirements], next:area.next,
    interpretation:area.interpretation, source:area.source, mappings:area.mappings.map(mapping),
    charts:area.charts.map(redactChart), data:area.data, statuses:[...area.statuses], evidence:[...area.evidence],
    validation:area.validation, mappingStatus:area.mappingStatus.map(row => ({...mapping(row), state:row.state})),
  };
}

export function redactReport(report: Report) {
  const {source} = report;
  const trusted = source.integrity === "AVAILABLE";
  return {
    schema:report.schema,
    source:{
      integrity:source.integrity, anchor:trusted ? source.anchor : null,
      // A failure message can name an export path (pseudonym/session folder).
      message:trusted ? source.message : "Export 검증 상태를 팀장 PC의 로컬 대시보드에서 확인하세요.",
      synthetic:source.synthetic,
      ...(source.coder ? {coder:{
        anchor:source.coder.anchor, error:source.coder.error,
        excludedSessions:source.coder.excluded?.length ?? 0,
        excludedRows:(source.coder.excluded ?? []).reduce((sum,entry) => sum + entry.rows, 0),
      }} : {}),
    },
    strata:[...report.strata], chosen:report.chosen,
    // Only the area list is a filter in the shared page. Participant and session option
    // lists are identifiers; the other lists have no data behind them in a snapshot.
    options:{area:[...(report.options.area ?? [])]},
    areas:report.areas.map(redactArea), teamAreas:report.teamAreas.map(redactArea),
    rq1:numeric(report.rq1) as Record<string, unknown>,
    judgeError:report.judgeError,
    judgeStatuses:report.judgeStatuses.map(row => ({label:row.label, value:row.value})),
    totals:Object.fromEntries(Object.entries(report.totals).filter(([,value]) => typeof value === "number")),
  };
}

function leafStrings(value: unknown, path: string, out: {path:string; text:string}[], dynamicKeys = false) {
  if (typeof value === "string") out.push({path, text:value});
  else if (Array.isArray(value)) value.forEach((item,index) => leafStrings(item, `${path}[${index}]`, out));
  else if (value && typeof value === "object") {
    for (const [key,item] of Object.entries(value)) {
      // Keys are fixed schema names except the two maps keyed by data (cohort id, disclosure scope).
      if (dynamicKeys) out.push({path:`${path}{key}`, text:key});
      leafStrings(item, `${path}.${key}`, out, key === "reports" || key === "rq1");
    }
  }
}

// Second line of defence after the allowlist: the serialised snapshot must not contain a
// pseudonym, a session id, or a participant's own text from the dataset it was built from.
// Returns the JSON paths of the hits (never the matched value).
export function identifierLeaks(snapshot: unknown, dataset: Dataset): string[] {
  const found: {path:string; text:string}[] = [];
  leafStrings(snapshot, "$", found);
  const all = found.map(entry => entry.text).join("\n");
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const members = new Set(dataset.sessions.map(s => s.member).filter(Boolean));
  const sessionIds = new Set(dataset.sessions.map(s => s.sid).filter(id => id && !members.has(id)));
  const free = new Set<string>();
  const add = (text: unknown) => {
    if (typeof text !== "string") return;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (Array.from(trimmed).length >= FREE_TEXT_MIN) free.add(trimmed);
    }
  };
  for (const s of dataset.sessions) {
    add(s.final);
    for (const stage of ["pre","post"]) { add(s.surveys?.[stage]?.reason); add(s.surveys?.[stage]?.reason_other); }
    for (const chapter of s.chapters) { add(chapter.text); add(chapter.answer?.reason); }
    for (const request of s.requests) add(request.instruction);
    add(s.copyright?.analysis.solo?.text);
  }
  const hits: string[] = [];
  // Whole-token match: an id inside a longer word (a hash, "xu02y") is not the id.
  // A pseudonym ends at anything that is not a letter or digit, because the client-chosen
  // slugs that reach the snapshot (variant, version names, channel) join words with "-",
  // "_", "/" or ":": "u03-private-ui" names u03. A session id is a server-generated UUID
  // that is never part of such a slug, so "-" and "_" still count as token characters there.
  const token = (id: string, joiners: string) =>
    new RegExp(`(?<![A-Za-z0-9${joiners}])${escape(id)}(?![A-Za-z0-9${joiners}])`);
  for (const pattern of [...[...members].map(id => token(id, "")), ...[...sessionIds].map(id => token(id, "_-"))]) {
    if (pattern.test(all)) hits.push(...found.filter(entry => pattern.test(entry.text)).map(entry => `식별자 · ${entry.path}`));
  }
  for (const text of free) {
    if (all.includes(text)) hits.push(...found.filter(entry => entry.text.includes(text)).map(entry => `참가자 작성 문구 · ${entry.path}`));
  }
  return [...new Set(hits)];
}

export function buildSharedSnapshot(dataset: Dataset, {builtAt, gitSha}: {builtAt:string; gitSha:string}) {
  // A failed or unanchored export must not be shared silently.
  if (dataset.integrity !== "AVAILABLE" || !dataset.anchor || !/^[0-9a-f]{64}$/.test(dataset.anchor))
    throw Error(`검증된 Export만 공유할 수 있습니다 (${STATUS_LABELS[dataset.integrity] ?? dataset.integrity}): ${dataset.message}`);
  if (dataset.coder?.error) throw Error(`코더 시트 검증 실패로 공유를 중단했습니다: ${dataset.coder.error}`);
  if (typeof builtAt !== "string" || Number.isNaN(Date.parse(builtAt))) throw Error("builtAt은 ISO 8601 시각이어야 합니다.");
  if (typeof gitSha !== "string" || !gitSha) throw Error("gitSha가 필요합니다.");
  // Same cohort list and default as the local page: makeReport without filters.
  const base = makeReport(dataset);
  const reports = Object.fromEntries([...new Set([base.chosen, ...base.strata])].map(id =>
    [id, redactReport(id ? makeReport(dataset, new URLSearchParams({stratum:id})) : base)]));
  const snapshot = {
    schema:SHARE_SCHEMA, tier:SHARE_TIER, built_at:builtAt, git_sha:gitSha, export_anchor:dataset.anchor,
    synthetic:dataset.synthetic, default_stratum:base.chosen,
    strata:base.strata.map(id => ({id, label:cohortLabel(id)})),
    reports, labels:{...STATUS_LABELS},
  };
  const leaks = identifierLeaks(snapshot, dataset);
  if (leaks.length) throw Error(`공유 스냅샷에 참가자 식별 정보가 남아 공유를 중단했습니다: ${leaks.slice(0,5).join(", ")}${leaks.length > 5 ? ` 외 ${leaks.length - 5}곳` : ""}`);
  return snapshot;
}

export type SharedSnapshot = ReturnType<typeof buildSharedSnapshot>;

// The bytes that are uploaded. The server returns them unchanged, so this is the only
// place the snapshot is serialised.
export function serializeSnapshot(snapshot: SharedSnapshot, maxBytes = SHARE_MAX_BYTES) {
  const bytes = Buffer.from(JSON.stringify(snapshot) + "\n", "utf8");
  if (bytes.length > maxBytes)
    throw Error(`공유 스냅샷이 ${bytes.length}바이트로 한도 ${maxBytes}바이트를 넘습니다.`);
  return bytes;
}
