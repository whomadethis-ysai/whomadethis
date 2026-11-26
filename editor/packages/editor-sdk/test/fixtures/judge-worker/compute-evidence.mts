import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chapterEvidence } from "../../../src/chapter-analysis";
import { sha256Json } from "../../../src/hash";
import type { CowriteEvent } from "../../../src/types";

const directory = process.argv[2];
const events: CowriteEvent[] = readFileSync(join(directory, "events.jsonl"), "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
const seq = events.at(-1)!.seq;
const document = JSON.parse(readFileSync(join(directory, "snapshots", seq + ".json"), "utf8"));
const evidence = chapterEvidence(events, [], document, seq);
process.stdout.write(JSON.stringify({ manifest:evidence.manifest, coverage:evidence.coverage,
  evidence_schema:"chapter-evidence-v2", evidence_sha256:sha256Json(evidence) }));
