import { eventContentHash, sha256Json } from "../packages/editor-sdk/src/hash";
import { applySteps } from "../packages/editor-sdk/src/replay";
import { INITIAL_DOC, editorSchema } from "../packages/editor-sdk/src/schema";
import { DOC_CHANGING, type CowriteEvent } from "../packages/editor-sdk/src/types";

export interface ExportReplayResult {
  session_id: string;
  member_id: string;
  status: "verified" | "failed";
  first_mismatch_seq: number | null;
  checked_snapshots: number[];
  reason: string | null;
}

/** Verify the anchored export bytes with the same replay rules used by the CLI. */
export function verifyExportSession(
  meta: {final_doc_sha256?: string; final_seq?: number},
  events: readonly CowriteEvent[], snapshots: ReadonlyMap<number, unknown>,
  memberId: string, sessionId: string,
): ExportReplayResult | null {
  if (!meta.final_doc_sha256) return null; // not submitted: nothing to verify yet
  const fail = (seq: number | null, reason: string, checked: number[]): ExportReplayResult => ({
    session_id: sessionId,
    member_id: memberId,
    status: "failed",
    first_mismatch_seq: seq,
    checked_snapshots: checked,
    reason,
  });

  const schema = editorSchema();
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  const checked: number[] = [];
  const check = (seq: number): string | null => {
    const snap = snapshots.get(seq);
    if (snap === undefined) return null;
    checked.push(seq);
    return sha256Json(doc.toJSON()) === sha256Json(snap) ? null : `snapshot ${seq} hash differs`;
  };
  if (snapshots.has(0)) {
    const r = check(0);
    if (r) return fail(0, r, checked);
  }

  let expected = 1;
  const hasPostprocess = events.some((e) => e.type === "x_postprocess");
  for (const ev of events) {
    if (ev.seq !== expected) return fail(expected, `missing seq ${expected}`, checked);
    expected++;
    if (eventContentHash(ev) !== ev.content_sha256) return fail(ev.seq, "content_sha256 differs", checked);
    if (DOC_CHANGING.has(ev.type)) {
      const applied = applySteps(doc, schema, (ev.payload.steps as unknown[]) ?? []);
      if (applied.error) return fail(ev.seq, `step failed: ${applied.error}`, checked);
      doc = applied.doc;
    }
    if (ev.type === "ai_accept") {
      const p = ev.payload as { applied_sha256?: string; proposed_sha256?: string; candidate_sha256?: string };
      // Continue (CoAuthor): the applied text is the chosen candidate, not the whole set.
      const expected = p.candidate_sha256 ?? p.proposed_sha256;
      if (!hasPostprocess && p.applied_sha256 !== expected) {
        return fail(ev.seq, "applied_sha256 differs from the proposed (or chosen candidate) sha256", checked);
      }
    }
    const r = check(ev.seq);
    if (r) return fail(ev.seq, r, checked);
  }
  if (expected - 1 !== meta.final_seq) return fail(expected, `final_seq ${meta.final_seq} but events end at ${expected - 1}`, checked);
  if (sha256Json(doc.toJSON()) !== meta.final_doc_sha256) {
    return fail(meta.final_seq ?? null, "final document hash differs", checked);
  }
  return {
    session_id: sessionId,
    member_id: memberId,
    status: "verified",
    first_mismatch_seq: null,
    checked_snapshots: checked,
    reason: null,
  };
}
