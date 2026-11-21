/** Offline integration audit for PR #16. Runs against *real* installed TipTap SDK. */
import {readFileSync} from "node:fs";
import {chapterEvidence} from "../../../packages/editor-sdk/src/chapter-analysis";
import type {AiRecord, CowriteEvent} from "../../../packages/editor-sdk/src/types";

interface Fixture {
  session_id: string;
  condition: string;
  final_doc: unknown;
  final_doc_sha256: string;
  events: CowriteEvent[];
  requests: Array<{suggestion_id:string;request_id:string;base_seq:number;mode:string}>;
}
const source=process.argv[2];
if (!source) throw new Error("usage: pnpm exec tsx scripts/experiments/issue15/validate_chapters.mts <data/sessions.jsonl>");
const sessions:Fixture[]=readFileSync(source,"utf8").split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s) as Fixture);
if (!sessions.length) throw new Error("fixture contains no sessions");
const distribution:Record<string,number>={};
let eventCount=0,requestCount=0;
for (const session of sessions) {
  const requests:AiRecord[]=session.requests.map(r=>({
    suggestion_id:r.suggestion_id, button_id:"continue", stage:"sentence", output:"continue",
    status:r.mode==="reject"?"rejected":"accepted", base_seq:r.base_seq,
    started_at:"",resolved_seq:null,context:"",suggestion:null,
  }));
  const result=chapterEvidence(session.events,requests,session.final_doc,session.events.length);
  if (result.manifest.final_doc_sha256!==session.final_doc_sha256) throw new Error(`${session.session_id}: final hash mismatch`);
  if (result.coverage.missing_ids.length || result.coverage.events_accounted!==session.events.length || result.coverage.ai_requests_accounted!==requests.length)
    throw new Error(`${session.session_id}: incomplete ledger`);
  eventCount+=session.events.length;
  requestCount+=requests.length;
  const key=`${session.condition}:${result.manifest.chapters.length}`;
  distribution[key]=(distribution[key]??0)+1;
}
console.log(JSON.stringify({audit:"chapter-evidence-v1",sessions:sessions.length,events:eventCount,ai_requests:requestCount,missing:0,chapter_distribution:distribution},null,2));
