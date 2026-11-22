/** Draft review contracts and deterministic version reconstruction. No LLM scores are fabricated. */
import { applySteps } from "./replay";
import { editorSchema } from "./schema";
import { eventContentHash, sha256Json } from "./hash";
import { DOC_CHANGING, type CowriteEvent } from "./types";

export interface Baseline {
  seq: number;
  doc: unknown;
  doc_sha256: string;
  intent: string;
  created_at: string;
}
export interface BaselineState { judge_disclosure_active?: true; enabled: boolean; baseline: Baseline | null; seed?: import("./adoption").KeywordSeed; role_guidance?: { text: string; footer: string } }
export interface ReviewResponse {
  seq: number;
  event_id: string;
  comparison: "previous" | "baseline";
  intent_alignment: "closer" | "same" | "further" | "new_intent" | "uncertain";
  authorship: "more" | "same" | "less" | "uncertain";
  importance: number;
  reason: string;
  /** Optional only for legacy responses. Never infer missing ratings. */
  change_assessment?: ChangeAssessment;
}
export interface ReviewState {
  adoption?: import("./adoption").AdoptionState;
  baseline: Baseline | null;
  responses: ReviewResponse[];
  analysis_status: "not_connected";
  final_seq: number;
  final_doc_sha256: string;
}
export interface Revision {
  seq: number;
  eventId: string;
  type: string;
  ts: string;
  before: string;
  after: string;
  suggestionId: string | null;
}
/** Events a change review may point at. label_mark is mark-only, not a text revision (server review.TEXT_REVISION). */
export const TEXT_REVISION: ReadonlySet<string> = new Set(["human_input", "undo", "redo", "paste_internal", "ai_accept", "outline_copy"]);

/** Replays all events, including mark-only steps, and refuses incomplete or corrupt history. */
export function revisionHistory(baseline: Baseline, events: CowriteEvent[], expected?: {seq: number; docSha256: string}): Revision[] {
  const schema = editorSchema();
  let doc = schema.nodeFromJSON(baseline.doc);
  if (sha256Json(doc.toJSON()) !== baseline.doc_sha256) throw new Error("초안 해시가 일치하지 않아요.");
  let seq = baseline.seq;
  const revisions: Revision[] = [];
  for (const ev of events) {
    if (ev.seq <= baseline.seq) continue;
    if (ev.seq !== ++seq) throw new Error(`수정 기록 ${seq}이 빠졌어요.`);
    if (eventContentHash(ev) !== ev.content_sha256) throw new Error(`수정 기록 ${ev.seq} 해시가 일치하지 않아요.`);
    if (!DOC_CHANGING.has(ev.type)) continue;
    const steps = ev.payload.steps;
    // Same rule as replay/verify-sessions: no steps = nothing to apply; steps that are not a list = corrupt.
    if (steps === undefined) continue;
    if (!Array.isArray(steps)) throw new Error(`수정 기록 ${ev.seq}의 형식이 올바르지 않아요.`);
    const before = doc.textBetween(0, doc.content.size, "\n", "\n");
    const result = applySteps(doc, schema, steps);
    if (result.error) throw new Error(`수정 기록 ${ev.seq}: ${result.error}`);
    doc = result.doc;
    const after = doc.textBetween(0, doc.content.size, "\n", "\n");
    if (TEXT_REVISION.has(ev.type) && before !== after) revisions.push({
      seq: ev.seq, eventId: ev.event_id, type: ev.type, ts: ev.ts, before, after,
      suggestionId: typeof ev.payload.suggestion_id === "string" ? ev.payload.suggestion_id : null,
    });
  }
  if (expected && (seq !== expected.seq || sha256Json(doc.toJSON()) !== expected.docSha256)) {
    throw new Error("최종 문서와 수정 이력이 일치하지 않아요.");
  }
  return revisions;
}

/** Simple common-prefix/suffix text diff; this makes no claim about semantic importance. */
export function textDiff(before: string, after: string) {
  const a = Array.from(before), b = Array.from(after);
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  while (suffix < Math.min(a.length, b.length) - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
  return {
    prefix: a.slice(0, prefix).join(""),
    removed: a.slice(prefix, a.length - suffix).join(""),
    inserted: b.slice(prefix, b.length - suffix).join(""),
    suffix: suffix ? a.slice(-suffix).join("") : "",
  };
}

export const REVIEW_DIMENSIONS = ["논조", "구성·배치", "주장·스토리라인", "핵심문장·위치", "특징적 단어·어구", "핵심 의도·입장"] as const;

/** Shared author/model protocol. Ordinal change magnitude, never authorship %. */
export const REVIEW_RUBRIC_VERSION = "change-v1" as const;
export const REVIEW_RUBRIC = [
  { id: "tone", label: "논조", question: "태도·어조·확신의 강도가 얼마나 달라졌나요?" },
  { id: "structure", label: "구성·배치", question: "문단과 큰 내용 덩어리의 순서·관계가 얼마나 달라졌나요?" },
  { id: "claim", label: "주장·스토리라인", question: "중심 주장·논거·서사 전개가 얼마나 달라졌나요?" },
  { id: "key_sentence", label: "핵심문장·위치", question: "핵심 메시지를 담은 문장과 그 배치가 얼마나 달라졌나요?" },
  { id: "expression", label: "특징적 단어·어구", question: "특징적인 어휘·반복 표현·문장 표현이 얼마나 달라졌나요?" },
  { id: "intent", label: "핵심 의도·입장", question: "초안에 명시한 목적·입장이 텍스트에서 얼마나 달라졌나요?" },
] as const;
export type ReviewDimension = typeof REVIEW_RUBRIC[number]["id"];
export type ChangeRating = "0" | "1" | "2" | "3" | "uncertain" | "not_applicable";
export const CHANGE_OPTIONS: ReadonlyArray<{value: ChangeRating; label: string}> = [
  {value: "0", label: "0 — 유지: 이 항목의 변화 없음"},
  {value: "1", label: "1 — 국소 변화: 일부만 바뀌고 전체 성격 유지"},
  {value: "2", label: "2 — 상당한 변화: 여러 부분 또는 핵심 부분 변경, 일부 유지"},
  {value: "3", label: "3 — 전반적 변화: 이 항목의 지배적 성격 교체"},
  {value: "uncertain", label: "판단 불가: 근거 부족·모호함"},
  {value: "not_applicable", label: "해당 없음: 비교할 요소 자체가 없음"},
];
export interface ChangeAssessment {
  rubric_version: typeof REVIEW_RUBRIC_VERSION;
  ratings: Record<ReviewDimension, ChangeRating>;
}
export function isChangeAssessment(value: unknown): value is ChangeAssessment {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join() !== "ratings,rubric_version" || v.rubric_version !== REVIEW_RUBRIC_VERSION || !v.ratings || typeof v.ratings !== "object") return false;
  const ratings = v.ratings as Record<string, unknown>;
  return Object.keys(ratings).length === REVIEW_RUBRIC.length && REVIEW_RUBRIC.every(({id}) =>
    Object.hasOwn(ratings, id) && CHANGE_OPTIONS.some((o) => o.value === ratings[id]));
}
