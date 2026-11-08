import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { Step } from "@tiptap/pm/transform";
import { INITIAL_DOC } from "./schema";
import { DOC_CHANGING, type CowriteEvent } from "./types";

export interface ReplayResult {
  doc: PMNode;
  /** seq of the first event whose steps could not be applied, or null. */
  failedSeq: number | null;
  error: string | null;
}

/**
 * Apply the steps of document-changing events in seq order (SPEC 5.9).
 * `start` is the document at `startSeq` (a snapshot), or the initial document.
 */
export function replay(
  events: readonly CowriteEvent[],
  schema: Schema,
  start: unknown = INITIAL_DOC,
  startSeq = 0,
): ReplayResult {
  let doc = schema.nodeFromJSON(start);
  let expected = startSeq + 1;
  for (const ev of [...events].sort((a, b) => a.seq - b.seq)) {
    if (ev.seq <= startSeq) continue;
    if (ev.seq !== expected) {
      return { doc, failedSeq: expected, error: `missing seq ${expected}` };
    }
    expected += 1;
    if (!DOC_CHANGING.has(ev.type)) continue;
    const steps = (ev.payload.steps as unknown[]) ?? [];
    for (const json of steps) {
      let result;
      try {
        result = Step.fromJSON(schema, json).apply(doc);
      } catch (e) {
        return { doc, failedSeq: ev.seq, error: e instanceof Error ? e.message : String(e) };
      }
      if (result.failed || !result.doc) {
        return { doc, failedSeq: ev.seq, error: result.failed ?? "step failed" };
      }
      doc = result.doc;
    }
  }
  return { doc, failedSeq: null, error: null };
}

/** Apply one event's steps to a document. Used by verify-sessions. */
export function applySteps(
  doc: PMNode,
  schema: Schema,
  steps: readonly unknown[],
): { doc: PMNode; error: string | null } {
  let current = doc;
  for (const json of steps) {
    try {
      const result = Step.fromJSON(schema, json).apply(current);
      if (result.failed || !result.doc) return { doc: current, error: result.failed ?? "step failed" };
      current = result.doc;
    } catch (e) {
      return { doc: current, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { doc: current, error: null };
}
