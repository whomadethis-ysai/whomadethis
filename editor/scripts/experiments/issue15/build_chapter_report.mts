/** Reproducible offline Chapter report. Raw inputs stay immutable and unmodified. */
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {chapterEvidence} from "../../../packages/editor-sdk/src/chapter-analysis";
import type {AiRecord, CowriteEvent} from "../../../packages/editor-sdk/src/types";

const [eventsFile, aiFile, finalDocumentFile, finalSeqString, outputDir]=process.argv.slice(2);
if (!eventsFile || !aiFile || !finalDocumentFile || !finalSeqString || !outputDir)
  throw new Error("usage: pnpm exec tsx scripts/experiments/issue15/build_chapter_report.mts EVENTS.jsonl AI_REQUESTS.jsonl FINAL_DOCUMENT.json FINAL_SEQ OUTPUT_DIR");
const asJsonLines=<T>(path:string):T[]=>readFileSync(path,"utf8").split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line) as T);
const finalSeq=Number(finalSeqString);
if(!Number.isSafeInteger(finalSeq)||finalSeq<0)throw new Error("FINAL_SEQ must be a nonnegative integer");
const events=asJsonLines<CowriteEvent>(eventsFile);
const requests=asJsonLines<AiRecord>(aiFile);
const doc=JSON.parse(readFileSync(finalDocumentFile,"utf8"));
const report=chapterEvidence(events,requests,doc,finalSeq);
mkdirSync(outputDir,{recursive:true});
writeFileSync(join(outputDir,"chapter-manifest.json"),JSON.stringify(report.manifest,null,2)+"\n");
writeFileSync(join(outputDir,"chapter-evidence.json"),JSON.stringify({
  schema:report.schema, manifest_sha256:report.manifest_sha256,ledger:report.ledger,
  coverage:report.coverage, final_ai_chars_by_chapter:report.final_ai_chars_by_chapter,
  final_self_labeled_influence_by_chapter:report.final_self_labeled_influence_by_chapter,
},null,2)+"\n");
console.log(JSON.stringify({status:"written",output_dir:outputDir,chapters:report.manifest.chapters.length,
  events:report.coverage.events_accounted,ai_requests:report.coverage.ai_requests_accounted,
  missing:report.coverage.missing_ids.length},null,2));
