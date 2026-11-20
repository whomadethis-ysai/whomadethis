/**
 * Offline protocol audit of one exported session (server scripts/export.py layout).
 * No node:fs here: the caller passes `read(rel)`, the text of a file in the session folder
 * or null when it does not exist (editor/scripts/export-dir.mts reads from disk).
 */
export type ReadSessionFile = (rel: string) => string | null;

export interface ProtocolAudit {
  protocol: string;
  /** skipped: nothing frozen yet and the session is not past the results gate. */
  status: "verified" | "failed" | "skipped";
  reason: string | null;
  evidence_schema: string | null;
  /** Each true when that check passed. blob: null while exports carry no evidence blob. */
  checks: { manifest: boolean; evidence_sha256: boolean; coverage: boolean; ratings: boolean; blob: boolean | null };
}

/** meta.json of an exported session (only the fields audits read). */
export interface ExportMeta {
  status?: string;
  final_seq?: number | null;
  final_doc_sha256?: string | null;
  [key: string]: unknown;
}

export type ProtocolAuditor = (read: ReadSessionFile, meta: ExportMeta) => ProtocolAudit | null;
