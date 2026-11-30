// Like compute-evidence.mts, but with the session's AI requests from ai.jsonl (the same
// mapping as tools/chapter-packet-source.ts), for B6 adapter fixtures that use AI.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chapterEvidence } from "../../../src/chapter-analysis";
import { sha256Json } from "../../../src/hash";
import type { AiRecord, CowriteEvent } from "../../../src/types";

const directory = process.argv[2];
const lines = (name: string) => readFileSync(join(directory, name), "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const events: CowriteEvent[] = lines("events.jsonl");
const requests: AiRecord[] = lines("ai.jsonl").filter(r => r.SK.endsWith("#REQ")).map(r => ({
  suggestion_id: r.SK.split("#")[3], button_id: r.button_id, stage: r.stage, output: r.output ?? "replace",
  status: r.status, base_seq: Number(r.base_seq), started_at: r.started_at,
  resolved_seq: r.resolved_seq == null ? null : Number(r.resolved_seq),
  context: r.selection ? JSON.parse(r.selection)?.text ?? "" : "", model_id: r.model_id ?? null,
  suggestion: r.response ? JSON.parse(r.response) : null,
}));
const seq = events.at(-1)!.seq;
const document = JSON.parse(readFileSync(join(directory, "snapshots", seq + ".json"), "utf8"));
const evidence = chapterEvidence(events, requests, document, seq);
process.stdout.write(JSON.stringify({ manifest:evidence.manifest, coverage:evidence.coverage,
  evidence_schema:"chapter-evidence-v2", evidence_sha256:sha256Json(evidence) }));
