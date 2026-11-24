/*
 * JSON shapes the page reads. They mirror what research-dashboard/server.mts returns
 * (/api/report = makeReport + labels, /api/session = sessionDetail) and the shared snapshot
 * (share.mts, research-dashboard-share-v1). Only the registry's plain types are imported, and
 * only as types: the report and dataset modules use Node APIs that must not reach the browser.
 */
import type { Approval, Design, Mapping, MappingState, Status } from "../../../../research-dashboard/registry.mts";

export type { MappingState, Status };

export interface Datum {
  label: string;
  value: number | null;
  detail?: string;
  reference?: string;
}

export interface AreaChart {
  id: string;
  title: string;
  variables: string;
  unit: string;
  gap?: Status;
  rows: Datum[];
  /** Shared snapshot only: rows left out (per-session rows and rows without a value). */
  withheld?: number;
  state: Status;
  denominator: string;
  missingReason: string;
  version: string;
}

export interface Area {
  id: string;
  name: string;
  question: string;
  unit: string;
  instrumented: string;
  missing: string;
  why: string;
  design: Design;
  approval: Approval;
  dependencies: string[];
  designRequirements: string[];
  next: string;
  interpretation: string;
  source: string;
  mappings: Mapping[];
  charts: AreaChart[];
  data: Status;
  statuses: Status[];
  evidence: string[];
  validation: Status;
  mappingStatus: (Mapping & { state: MappingState })[];
}

export interface CoderSource {
  anchor?: string | null;
  error?: string | null;
  excluded?: { session: string; rows: number; reason: string }[];
  /** Shared snapshot only (counts instead of the per-session list). */
  excludedRows?: number;
  excludedSessions?: number;
}

export interface Source {
  integrity: Status;
  anchor: string | null;
  message: string;
  synthetic: boolean;
  coder?: CoderSource | null;
}

export interface Totals {
  selected: number;
  cohort: number;
  complete: number;
  participants: number;
  allocated: number;
  judgeRepeatSessions: number;
  excluded: number;
  judgeInvalid: number;
  judgeReceiptInvalid: number;
  judgeEnrollmentInvalid: number;
  repeated: number;
  duplicates: number;
  chapters: number;
}

export interface SessionRow {
  key: string;
  participant: string;
  session: string;
  experiment: string;
  variant: string;
  protocol: string;
  role: string;
  arm: string;
  date: string;
  ui: string;
  disclosure: string;
  progress: string;
  integrity: Status;
  reason: string;
  ready: boolean;
  judgeError?: string;
  judgeReceiptError?: string;
  judgeEnrollmentError?: string;
  audit?: { status: string } | null;
  [extra: string]: unknown;
}

export interface Report {
  schema: string;
  source: Source;
  strata: string[];
  chosen: string;
  options: Record<string, string[]>;
  areas: Area[];
  teamAreas?: Area[];
  rq1: Record<string, unknown>;
  judgeError: string;
  judgeStatuses: { label: string; value: number }[];
  totals: Totals;
  /** Local mode only; the shared snapshot has no session list. */
  sessions?: SessionRow[];
  labels: Record<string, string>;
}

export interface Snapshot {
  schema: string;
  tier: string;
  built_at: string;
  git_sha: string;
  export_anchor: string;
  synthetic: boolean;
  default_stratum: string;
  strata: { id: string; label: string }[];
  reports: Record<string, Omit<Report, "labels">>;
  labels: Record<string, string>;
}

export interface JudgeCall {
  model_id?: string;
  model_key?: string;
  repeat_index?: number;
  status: string;
  judgment?: {
    ratings?: Record<string, string | number>;
    rationale: Record<string, { explanation: string; quote?: string; evidence_id?: string }>;
  } | null;
}

export interface TraceTurn {
  kind: "initial" | "ai" | "human" | string;
  start_seq?: number;
  end_seq?: number;
  parts: { text: string; ai?: boolean }[];
}

export interface ChapterTrace {
  failure?: unknown;
  ambiguousSeq: number | null;
  turns: TraceTurn[];
}

export interface SurveyRow {
  self_pct?: number;
  new_pct?: number;
  ai_pct?: number;
  coauthor?: string;
  author_claim?: string;
  registration_guess?: string;
  ownership?: string | number;
  reason?: string;
  reason_tags?: string[];
  reason_other?: string;
  [extra: string]: unknown;
}

export interface CopyrightSentence {
  index: number;
  text: string;
  category: string;
  edits: string[];
  new_in_polish?: boolean;
}

export interface SessionDetail {
  sid: string;
  member: string;
  experiment: string;
  protocol: string;
  role: string;
  arm: string;
  variant: string;
  channel: string;
  ui: string;
  integrity: Status;
  progress: string;
  mode: string;
  publication?: string;
  publicationEvidence?: { published_at?: string } | null;
  judgeError?: string;
  judgeEnrollmentError?: string;
  judgeReceiptError?: string;
  exposure?: {
    display_sha256?: string;
    confirmed_at?: string;
    exposed_at?: string;
    shown_at?: string;
    created_at?: string;
    status: string;
    mode: string;
  } | null;
  ready: boolean;
  reason: string;
  final: string;
  replay?: { seq: number; type: string; text: string }[];
  surveys?: { pre?: SurveyRow | null; post?: SurveyRow | null } | null;
  copyright?: {
    analysis: {
      schema: string;
      range?: { min_ratio: number; max_ratio: number } | null;
      k4: { k4_candidate?: boolean };
      sentences: CopyrightSentence[];
      solo?: { text: string; suggestion_id: string; overlap: unknown } | null;
      total?: number;
    };
    cells: Record<string, unknown> & { solo_difference?: unknown };
    comparison: unknown;
    soloInstructions: Record<string, unknown>;
    formProbes: Record<string, unknown>;
    coderSheets: { sentences: string; sessions: string };
  } | null;
  copyrightError?: string;
  coder: { sentence: number; coder1?: string; coder2?: string }[];
  coderCoverage?: { sentenceIndices: number[] } | null;
  analysisVersion?: string;
  taskVersion?: string;
  rubricVersion?: string;
  taskText?: string;
  taskHash?: string;
  chapters?: {
    id: string;
    text: string;
    sha?: string;
    answer?: { ownership?: string | number; rubric_version?: string; reason?: string; ratings?: Record<string, string | number> } | null;
  }[];
  chapterReplay?: Record<string, ChapterTrace> | null;
  projectionError?: string;
  judge?: { chapter_id: string; calls: JudgeCall[] }[];
  hashes?: unknown;
  events?: unknown;
  requests?: unknown;
  audit?: unknown;
  sources?: unknown;
}
