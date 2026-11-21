/**
 * AiRecord from an exported AI REQ row (ai.jsonl, server store.load_ai_item field names:
 * SK, selection and response as JSON strings). Mirrors server routes/ai.py ai_record, so an
 * audit rebuilds exactly what GET /sessions/{sid}/ai returned. Chapter evidence v1 hashes the
 * whole record. Both sides are pinned by server/backend/tests/fixtures/ai_record_cases.json.
 */
import type { AiRecord } from "./types";

export function aiRecordFromExportRow(row: Record<string, unknown>): AiRecord {
  const text = (name: string) => row[name] as string;
  const selection = row.selection ? JSON.parse(text("selection")) : null;
  return {
    suggestion_id: text("SK").split("#")[3],
    model_id: row.model_id != null ? text("model_id") : null,
    button_id: text("button_id"),
    stage: row.stage as AiRecord["stage"],
    // `||` like the server's `or`: a missing (legacy) or empty output is "replace".
    output: ((row.output as string | undefined) || "replace") as AiRecord["output"],
    status: text("status"),
    base_seq: Number(row.base_seq),
    started_at: text("started_at"),
    resolved_seq: row.resolved_seq == null ? null : Number(row.resolved_seq),
    // A stored selection always has text (the server requires it). Without it the server
    // fails (KeyError) while the audit keeps "" (pinned as it is by the fixture).
    context: selection ? selection.text ?? "" : "",
    suggestion: row.response ? JSON.parse(text("response")) : null,
    // Instruction buttons only (contract 2.15.0); absent otherwise, like the server.
    ...(row.instruction != null ? { instruction: text("instruction") } : {}),
    // Review buttons only (contract 2.15.0): requests made after PRE (AI solo draft).
    ...(row.phase === "review" ? { phase: "review" as const } : {}),
  };
}
