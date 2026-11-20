/**
 * Chapter audit of a whole export folder, in the old {verified, skipped, status} shape that
 * chapter-pilot.spec.ts reads. Each session is audited by @whomade/editor-sdk/audit (the same
 * code verify-sessions runs), so one failed session never stops the others: every failure is
 * listed in the error. Never updates server records.
 */
import { auditChapterSession, CHAPTER_PROTOCOL, exportedProtocol, type ProtocolAudit } from "../src/audit";
import { manifestMismatches, sessionDirs, sessionReader } from "../../../scripts/export-dir.mts";

export function auditChapterSessions(root: string): { sid: string; audit: ProtocolAudit }[] {
  const bad = manifestMismatches(root);
  if (bad.length) throw Error(`export checksum mismatch: ${bad.join(", ")}`);
  return sessionDirs(root).flatMap(({ sid, dir }) => {
    const read = sessionReader(dir);
    if (exportedProtocol(read) !== CHAPTER_PROTOCOL) return [];
    return [{ sid, audit: auditChapterSession(read, JSON.parse(read("meta.json")!)) }];
  });
}

export function auditChapterExport(root: string) {
  const results = auditChapterSessions(root);
  const failed = results.filter((r) => r.audit.status === "failed");
  if (failed.length) throw Error(failed.map((r) => `${r.sid}: ${r.audit.reason}`).join("; "));
  const verified = results.filter((r) => r.audit.status === "verified").length;
  const skipped = results.filter((r) => r.audit.status === "skipped").length;
  if (!verified) throw Error("No frozen Chapter session was audited");
  return { verified, skipped, status: "PASS" };
}
