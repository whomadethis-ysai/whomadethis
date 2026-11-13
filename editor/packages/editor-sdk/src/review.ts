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
export interface BaselineState { enabled: boolean; baseline: Baseline | null }
export interface ReviewResponse {
  seq: number;
  event_id: string;
  comparison: "previous" | "baseline";
  intent_alignment: "closer" | "same" | "further" | "new_intent" | "uncertain";
  authorship: "more" | "same" | "less" | "uncertain";
  importance: number;
  reason: string;
}
export interface ReviewState {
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
const EDITS = new Set(["human_input", "undo", "redo", "paste_internal", "ai_accept", "outline_copy"]);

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
    if (!Array.isArray(steps)) continue;
    const before = doc.textBetween(0, doc.content.size, "\n", "\n");
    const result = applySteps(doc, schema, steps);
    if (result.error) throw new Error(`수정 기록 ${ev.seq}: ${result.error}`);
    doc = result.doc;
    const after = doc.textBetween(0, doc.content.size, "\n", "\n");
    if (EDITS.has(ev.type) && before !== after) revisions.push({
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
