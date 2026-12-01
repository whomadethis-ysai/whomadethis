/**
 * Protocol audits for exported sessions: `@whomade/editor-sdk/audit` (a separate entry so the
 * browser bundle never includes it). Keyed by the stored `keyword_seed.protocol`; a protocol
 * without an entry has no audit (null). verify-sessions runs it after the replay check.
 */
import { auditChapterSession, CHAPTER_PROTOCOL } from "./chapter";
import type { ExportMeta, ProtocolAudit, ProtocolAuditor, ReadSessionFile } from "./types";

export * from "./types";
export { auditChapterSession, CHAPTER_PROTOCOL } from "./chapter";
export { AI_AUDIT_VERSION, aiMarkedSpan, auditAiRecords, skippedAiAudit, type AiAcceptCheck, type AiAudit } from "./ai";
export {
  auditHumanInput, BURST_GAP_MS, DEFAULT_STUDY_TEST_MEMBERS, STUDY_REHEARSAL_MEMBERS, FAST_INPUT_CPS, FAST_INPUT_MIN_CHARS, FIRST_EVENT_MIN_WINDOW_MS,
  IME_FREE_HANGUL_SHARE, IME_FREE_MIN_CHARS, INPUT_AUDIT_VERSION, inputBursts, isImeFreeHangul, receivedTimesFromExport,
  SMOKE_TOPIC_PREFIX, testReasons, type InputAudit, type InputAuditContext, type InputBurst, type TestReason,
} from "./input";

export const PROTOCOL_AUDITS: Record<string, ProtocolAuditor> = {
  [CHAPTER_PROTOCOL]: auditChapterSession,
  "keyword-chapter-v2": (read, meta) => auditChapterSession(read, meta, "keyword-chapter-v2"),
};

/** The session's keyword protocol from seed.json (as the export writes it), or null. */
export function exportedProtocol(read: ReadSessionFile): string | null {
  const text = read("seed.json");
  const seed = text === null ? null : (JSON.parse(text) as { protocol?: unknown } | null);
  return typeof seed?.protocol === "string" ? seed.protocol : null;
}

/** The audit for this session, or null when its protocol has none. */
export function auditSession(read: ReadSessionFile, meta: ExportMeta): ProtocolAudit | null {
  const protocol = exportedProtocol(read);
  const audit = protocol === null ? undefined : PROTOCOL_AUDITS[protocol];
  return audit ? audit(read, meta) : null;
}

/** What a session with an audit reports when its replay already failed (nothing recomputed). */
export function replayFailedAudit(read: ReadSessionFile): ProtocolAudit | null {
  const protocol = exportedProtocol(read);
  if (protocol === null || !PROTOCOL_AUDITS[protocol]) return null;
  return {
    protocol, status: "failed", reason: "replay_failed", evidence_schema: null,
    checks: { manifest: false, evidence_sha256: false, coverage: false, ratings: false, blob: null },
  };
}
