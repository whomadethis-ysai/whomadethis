/**
 * Chapter (keyword-chapter-v1/v2) audit: recompute the evidence from the exported events, AI
 * requests and final snapshot, and compare it with the frozen chapter_manifest.json; then
 * check the stored ratings. Never throws for a bad session: it returns status "failed" with
 * the first failing check as `reason`, so one bad session never hides the others.
 */
import { chapterEvidence, type ChapterEvidence, type ChapterEvidenceSchema } from "../chapter-analysis";
import { STUDY_ROLES } from "../adoption";
import { aiRecordFromExportRow } from "../ai-record";
import { sha256Json, sha256Text } from "../hash";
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

export function auditChapterSession(
  read: ReadSessionFile, meta: ExportMeta, protocol: typeof CHAPTER_PROTOCOL | "keyword-chapter-v2" = CHAPTER_PROTOCOL,
): ProtocolAudit {
  const checks: ProtocolAudit["checks"] = { manifest: false, evidence_sha256: false, coverage: false, ratings: false, blob: null };
  let evidenceSchema: string | null = null;
  const result = (status: ProtocolAudit["status"], reason: string | null): ProtocolAudit => ({
    protocol, status, reason, evidence_schema: evidenceSchema, checks,
  });

  if (protocol === "keyword-chapter-v2") {
    const issue = checkAuthorship(read, meta);
    if (issue) return result("failed", issue);
  }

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

/** Sessions created at contract 2.13.0 or later always carry the Chapter v2 study metadata. */
function contractAtLeast(version: unknown, min: string): boolean {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const a = version.split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

function checkAuthorship(read: ReadSessionFile, meta: ExportMeta): string | null {
  try {
    const seed = json(read("seed.json") ?? "null");
    if (!STUDY_ROLES.some((role) => role === seed?.study_role)) return "invalid study role";
    if (meta.experiment_id !== undefined || contractAtLeast(meta.contract_version, "2.13.0")) {
      const fields = [
        "experiment_id", "role_assignment_id", "role_assignment_policy_version",
        "role_guidance_version", "role_guidance", "role_guidance_footer",
        "role_prompt_version", "role_prompt", "results_ui_version",
      ];
      if (fields.some((field) => typeof meta[field] !== "string" || !meta[field])
        || meta.study_role !== seed.study_role
        || sha256Text(`${meta.role_guidance}\n${meta.role_guidance_footer}`) !== meta.role_guidance_sha256
        || sha256Text(meta.role_prompt as string) !== meta.role_prompt_sha256) {
        return "inconsistent Chapter v2 study metadata";
      }
    }
    if (!["pre_done", ...PAST_GATE].includes(meta.status ?? "")) return null;
    const surveys = json(read("surveys.json") ?? "null");
    const valid = (claim: unknown) => ["yes", "no", "unsure"].some((value) => value === claim);
    if (!valid(surveys?.pre?.author_claim)) return "missing v2 PRE claim";
    if (meta.status === "post_done" && (!valid(surveys?.post?.author_claim)
      || surveys.post.author_claim_changed_computed !== (surveys.pre.author_claim !== surveys.post.author_claim))) {
      return "inconsistent v2 POST claim";
    }
    return null;
  } catch {
    return "invalid v2 authorship export";
  }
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
