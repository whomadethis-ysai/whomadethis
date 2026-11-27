/**
 * Builds export folders in the layout of server/backend/scripts/export.py for audit tests:
 * <root>/<member>/<sid>/{meta.json, seed.json, events.jsonl, ai.jsonl, snapshots/<seq>.json,
 * chapter_manifest.json, chapter_reviews.json} and <root>/manifest.json.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Fragment, Slice } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import { chapterEvidence, type ChapterEvidenceSchema } from "../src/chapter-analysis";
import { eventContentHash, sha256Json, sha256Text } from "../src/hash";
import { INITIAL_DOC, editorSchema } from "../src/schema";
import type { AiRecord, CowriteEvent } from "../src/types";

export type Ratings = "all" | "none" | "first" | "duplicate" | "bad-identity" | "historical";

export interface FixtureSession {
  sid: string;
  member?: string;
  /** null: no keyword seed (plain session). */
  protocol?: string | null;
  /** null: not frozen (no CHAPTER item, chapter_manifest.json is "null"). */
  schema?: ChapterEvidenceSchema | null;
  /** Old v1 freezes stored no evidence_schema. */
  omitSchemaField?: boolean;
  status?: string;
  ratings?: Ratings;
  tamperEvidenceSha?: boolean;
  inconsistentClaim?: boolean;
  /** The stored final document hash differs: the replay fails. */
  breakReplay?: boolean;
  /** The AI request has no RES row: the AI audit fails (check S9), the replay still verifies. */
  dropAiResponse?: boolean;
}

const SENTENCES = ["가".repeat(135) + ". ", "나".repeat(135) + ". ", "다".repeat(135) + "."];

function writeJson(path: string, value: unknown, line = true) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value) + (line ? "\n" : ""));
}

export function writeSession(root: string, s: FixtureSession): void {
  const member = s.member ?? "member1";
  const dir = join(root, member, s.sid);
  const schema = editorSchema();
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  const events: CowriteEvent[] = [];
  let pos = 1;
  for (const text of SENTENCES) {
    const step = new ReplaceStep(pos, pos, new Slice(Fragment.from(schema.text(text)), 0, 0));
    const base = {
      event_id: `${s.sid}-e${events.length + 1}`, session_id: s.sid, seq: events.length + 1,
      ts: "2026-01-01T00:00:00Z", type: "human_input" as const,
      payload: { steps: [step.toJSON()], chars: { inserted: text.length, deleted: 0 } },
    };
    events.push({ ...base, content_sha256: eventContentHash(base) });
    doc = step.apply(doc).doc!;
    pos += text.length;
  }
  // One continue set, closed without choosing (dismissed), as the server stores it (AI audit, check S9).
  const candidates = ["라라라.", "마마마."].map((text) => ({ text, sha256: sha256Text(text) }));
  const setSha = sha256Text(candidates.map((c) => c.text).join("\n"));
  const answer = {
    suggestion_id: "req-1", button_id: "continue", stage: "sentence", output: "continue", original: "",
    proposed: candidates[0].text, candidates, proposed_sha256: setSha, base_seq: 3,
  };
  const rejectBase = {
    event_id: `${s.sid}-e4`, session_id: s.sid, seq: 4, ts: "2026-01-01T00:00:00Z",
    type: "ai_reject" as const, payload: { suggestion_id: "req-1", base_seq: 3, proposed_sha256: setSha },
  };
  events.push({ ...rejectBase, content_sha256: eventContentHash(rejectBase) });
  const finalSeq = events.length;
  const finalDoc = doc.toJSON();
  const reqRow = {
    SK: `S#${s.sid}#AI#req-1#REQ`, button_id: "continue", stage: "sentence", output: "continue",
    status: "dismissed", base_seq: 3, started_at: "2026-01-01T00:00:00Z", resolved_seq: 4, attempt: 1,
    selection: JSON.stringify({ from: 1, to: 1, text: "" }), model_id: "mock",
    proposed_sha256: setSha, response: JSON.stringify(answer),
  };
  const resRow = { SK: `S#${s.sid}#AI#req-1#RES#1`, raw: "[]", model_id: "mock", latency_ms: 0, created_at: "2026-01-01T00:00:01Z" };
  const status = s.status ?? "post_done";
  const protocol = s.protocol === undefined ? "keyword-chapter-v1" : s.protocol;
  const meta: Record<string, unknown> = {
    member_id: member, session_id: s.sid, status, final_seq: finalSeq, last_seq: finalSeq,
    final_doc_sha256: s.breakReplay ? "0".repeat(64) : sha256Json(finalDoc),
  };
  if (protocol) {
    const seed = { protocol, question: "질문", keywords: ["변화"], intent: "의도",
      ...(protocol === "keyword-chapter-v2" ? { study_role: "free" } : {}) };
    meta.review_enabled = true;
    meta.keyword_seed = JSON.stringify(seed);
    writeJson(join(dir, "seed.json"), seed);
  }
  writeJson(join(dir, "meta.json"), meta);
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e) + "\n").join(""));
  writeFileSync(join(dir, "ai.jsonl"), JSON.stringify(reqRow) + "\n" + (s.dropAiResponse ? "" : JSON.stringify(resRow) + "\n"));
  writeJson(join(dir, "snapshots", `${finalSeq}.json`), finalDoc);
  if (protocol === "keyword-chapter-v2") {
    writeJson(join(dir, "surveys.json"), {
      pre: { author_claim: "yes" },
      post: { author_claim: "no", author_claim_changed_computed: !s.inconsistentClaim },
    });
  } else if (protocol !== "keyword-chapter-v1") return;

  const evidenceSchema = s.schema === undefined ? "chapter-evidence-v2" : s.schema;
  if (!evidenceSchema) {
    writeJson(join(dir, "chapter_manifest.json"), null);
    writeJson(join(dir, "chapter_reviews.json"), []);
    return;
  }
  const evidence = chapterEvidence(events, [aiRecord(reqRow)], finalDoc, finalSeq, evidenceSchema);
  const frozen: Record<string, unknown> = {
    manifest: evidence.manifest,
    manifest_sha256: evidence.manifest_sha256,
    evidence_sha256: s.tamperEvidenceSha ? "f".repeat(64) : sha256Json(evidence),
    coverage: evidence.coverage,
  };
  if (!s.omitSchemaField) frozen.evidence_schema = evidenceSchema;
  writeJson(join(dir, "chapter_manifest.json"), frozen);

  const ids = evidence.manifest.chapters.map((c) => c.chapter_id);
  const response = (chapter_id: string, manifest_sha256 = evidence.manifest_sha256) => ({
    chapter_id, manifest_sha256, rubric_version: "chapter-contribution-v1",
    ratings: { content: "3", structure: "uncertain", expression: "2", word: "not_applicable" },
    ownership: 4, reason: "근거",
  });
  const stored = (body: ReturnType<typeof response>) => ({
    response: JSON.stringify(body), response_sha256: sha256Json(body), created_at: "2026-01-01T00:00:00.000Z",
  });
  const ratings = s.ratings ?? "all";
  const rows =
    ratings === "none" ? []
    : ratings === "first" ? [stored(response(ids[0]))]
    : ratings === "duplicate" ? [...ids, ids[0]].map((id) => stored(response(id)))
    : ratings === "bad-identity" ? ids.map((id, i) => stored(response(id, i ? evidence.manifest_sha256 : "e".repeat(64))))
    : ratings === "historical" ? ids.map((id) => response(id))
    : ids.map((id) => stored(response(id)));
  writeJson(join(dir, "chapter_reviews.json"), rows);
}

function aiRecord(row: Record<string, unknown>): AiRecord {
  // Same projection as src/ai-record.ts; kept local so fixtures never depend on the code under test.
  const selection = JSON.parse(row.selection as string);
  return {
    suggestion_id: (row.SK as string).split("#")[3], model_id: row.model_id as string,
    button_id: row.button_id as string, stage: row.stage as AiRecord["stage"],
    output: row.output as AiRecord["output"], status: row.status as string,
    base_seq: Number(row.base_seq), started_at: row.started_at as string,
    resolved_seq: Number(row.resolved_seq), context: selection.text,
    suggestion: row.response ? JSON.parse(row.response as string) : null,
  };
}

/** Writes <root>/manifest.json over every file under root, like export.py. */
export function writeManifest(root: string): void {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (relative(root, path) !== "manifest.json") {
        files[relative(root, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
      }
    }
  };
  walk(root);
  // Per-session event counts (export.py "sessions"): the lines of each events.jsonl.
  const sessions = Object.fromEntries(Object.keys(files).sort()
    .filter((path) => path.split("/").length === 3 && path.endsWith("/events.jsonl"))
    .map((path) => [path.slice(0, -"/events.jsonl".length),
      { event_count: readFileSync(join(root, path), "utf8").split("\n").filter(Boolean).length }]));
  writeJson(join(root, "manifest.json"), { files: Object.fromEntries(Object.entries(files).sort()), sessions });
}

export function writeExport(root: string, sessions: FixtureSession[]): string {
  for (const s of sessions) writeSession(root, s);
  writeManifest(root);
  return root;
}
