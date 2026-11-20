/**
 * Chapter (keyword-chapter-v1) audit: recompute the evidence from the exported events, AI
 * requests and final snapshot, and compare it with the frozen chapter_manifest.json; then
 * check the stored ratings. Never throws for a bad session: it returns status "failed" with
 * the first failing check as `reason`, so one bad session never hides the others.
 */
import { chapterEvidence, type ChapterEvidence, type ChapterEvidenceSchema } from "../chapter-analysis";
import { aiRecordFromExportRow } from "../ai-record";
import { sha256Json } from "../hash";
import type { CowriteEvent } from "../types";
import type { ExportMeta, ProtocolAudit, ReadSessionFile } from "./types";

export const CHAPTER_PROTOCOL = "keyword-chapter-v1";
const SCHEMAS: readonly string[] = ["chapter-evidence-v1", "chapter-evidence-v2"];
const PAST_GATE = ["revealed", "post_done"];

interface Frozen {
  manifest: unknown;
  manifest_sha256: string;
  evidence_sha256: string;
  coverage: unknown;
  evidence_schema?: string;
}
type RatingIdentity = { chapter_id: string; manifest_sha256: string };

const json = (text: string) => JSON.parse(text);
const rows = (text: string) => text.split(/\r?\n/).filter(Boolean).map(json);

export function auditChapterSession(read: ReadSessionFile, meta: ExportMeta): ProtocolAudit {
  const checks: ProtocolAudit["checks"] = { manifest: false, evidence_sha256: false, coverage: false, ratings: false, blob: null };
  let evidenceSchema: string | null = null;
  const result = (status: ProtocolAudit["status"], reason: string | null): ProtocolAudit => ({
    protocol: CHAPTER_PROTOCOL, status, reason, evidence_schema: evidenceSchema, checks,
  });

  const manifestText = read("chapter_manifest.json");
  const frozen = manifestText === null ? null : (json(manifestText) as Frozen | null);
  if (!frozen) {
    return PAST_GATE.includes(meta.status ?? "")
      ? result("failed", "missing frozen Chapter manifest")
      : result("skipped", null);
  }
  evidenceSchema = frozen.evidence_schema ?? "chapter-evidence-v1"; // old v1 freezes stored none
  if (!SCHEMAS.includes(evidenceSchema)) return result("failed", "unknown evidence schema");

  let evidence: ChapterEvidence;
  try {
    const need = (rel: string) => {
      const text = read(rel);
      if (text === null) throw new Error(`${rel} missing`);
      return text;
    };
    const requests = rows(need("ai.jsonl")).filter((row) => String(row.SK).endsWith("#REQ")).map(aiRecordFromExportRow);
    const finalSeq = meta.final_seq as number;
    evidence = chapterEvidence(
      rows(need("events.jsonl")) as CowriteEvent[], requests,
      json(need(`snapshots/${finalSeq}.json`)), finalSeq, evidenceSchema as ChapterEvidenceSchema,
    );
  } catch (e) {
    return result("failed", `evidence could not be recomputed: ${(e as Error).message}`);
  }
  checks.manifest = evidence.manifest.final_doc_sha256 === meta.final_doc_sha256
    && evidence.manifest_sha256 === frozen.manifest_sha256
    && sha256Json(evidence.manifest) === sha256Json(frozen.manifest);
  checks.evidence_sha256 = sha256Json(evidence) === frozen.evidence_sha256;
  checks.coverage = sha256Json(evidence.coverage) === sha256Json(frozen.coverage);

  const ratingsReason = checkRatings(read, meta, evidence, frozen, evidenceSchema as ChapterEvidenceSchema);
  checks.ratings = ratingsReason === null;

  if (!checks.manifest) return result("failed", "frozen manifest mismatch");
  if (!checks.evidence_sha256) return result("failed", "evidence_sha256 mismatch");
  if (!checks.coverage) return result("failed", "coverage mismatch");
  if (ratingsReason) return result("failed", ratingsReason);
  return result("verified", null);
}

function checkRatings(
  read: ReadSessionFile, meta: ExportMeta, evidence: ChapterEvidence, frozen: Frozen, schema: ChapterEvidenceSchema,
): string | null {
  const text = read("chapter_reviews.json");
  if (text === null) return "chapter_reviews.json missing";
  const ratings: RatingIdentity[] = [];
  for (const item of json(text) as Array<Record<string, unknown>>) {
    if (typeof item.response !== "string") {
      if (schema !== "chapter-evidence-v1") return "Chapter response metadata missing";
      ratings.push(item as unknown as RatingIdentity); // preserved historical v1 export format
      continue;
    }
    const response = json(item.response);
    if (item.response_sha256 !== sha256Json(response) || typeof item.created_at !== "string") {
      return "Chapter response metadata mismatch";
    }
    ratings.push(response as RatingIdentity);
  }
  const ids = new Set(evidence.manifest.chapters.map((chapter) => chapter.chapter_id));
  if (new Set(ratings.map((rating) => rating.chapter_id)).size !== ratings.length) return "duplicate ratings";
  for (const rating of ratings) {
    if (!ids.has(rating.chapter_id) || rating.manifest_sha256 !== frozen.manifest_sha256) return "invalid rating identity";
  }
  if (PAST_GATE.includes(meta.status ?? "") && ratings.length !== ids.size) return "incomplete ratings";
  return null;
}
