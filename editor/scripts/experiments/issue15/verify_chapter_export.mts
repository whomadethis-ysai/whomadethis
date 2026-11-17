/** Independent audit of frozen Chapter evidence from exported, immutable source records.
 * Usage: pnpm exec tsx scripts/experiments/issue15/verify_chapter_export.mts EXPORT_ROOT
 * Fails closed on any mismatch. Does not assert cognitive/semantic attribution validity.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chapterEvidence } from "../../../packages/editor-sdk/src/chapter-analysis";
import { sha256Json } from "../../../packages/editor-sdk/src/hash";
import type { AiRecord, CowriteEvent } from "../../../packages/editor-sdk/src/types";

const root=process.argv[2];
if(!root)throw Error("usage: tsx verify_chapter_export.mts EXPORT_ROOT");
const asJson=(f:string)=>JSON.parse(readFileSync(f,"utf8")) as unknown;
const asRows=(f:string)=>readFileSync(f,"utf8").split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x) as Record<string,unknown>);
const files=(asJson(join(root,"manifest.json")) as {files:Record<string,string>}).files;
for(const [path,hash] of Object.entries(files)){
  if(createHash("sha256").update(readFileSync(join(root,path))).digest("hex")!==hash)
    throw Error(`export file hash mismatch: ${path}`);
}
let verified=0,skipped=0;
for(const member of readdirSync(root)){
  if(!statSync(join(root,member)).isDirectory())continue;
  for(const sid of readdirSync(join(root,member))){
    if(!statSync(join(root,member,sid)).isDirectory())continue;
    const dir=join(root,member,sid),mfile=join(dir,"chapter_manifest.json");
    const seedFile=join(dir,"seed.json");
    const seed=existsSync(seedFile) ? asJson(seedFile) as {protocol?:string;study_role?:string} : null;
    const chapter=seed?.protocol==="keyword-chapter-v1" || seed?.protocol==="keyword-chapter-v2";
    const v2=seed?.protocol==="keyword-chapter-v2";
    const status=(asJson(join(dir,"meta.json")) as {status:string}).status;
    if(!existsSync(mfile)){
      if(chapter && ["revealed","post_done"].includes(status)) throw Error(`${sid}: missing Chapter manifest`);
      continue;
    }
    const frozen=asJson(mfile) as {manifest?:unknown;manifest_sha256?:string;evidence_sha256?:string;coverage?:unknown}|null;
    if(!frozen){
      if(chapter && ["revealed","post_done"].includes(status)) throw Error(`${sid}: missing Chapter manifest`);
      skipped++;continue;
    }
    const meta=asJson(join(dir,"meta.json")) as {final_seq:number;final_doc_sha256:string;status:string};
    if(v2){
      if(!["free","ai_ideas_human_writes","human_ideas_ai_writes"].includes(seed?.study_role??""))
        throw Error(`${sid}: invalid or missing study role`);
      const surveys=asJson(join(dir,"surveys.json")) as {pre?:{author_claim?:string};post?:{author_claim?:string;author_claim_changed_computed?:boolean}};
      const valid=(v:string|undefined)=>["yes","no","unsure"].includes(v??"");
      if(["pre_done","revealed","post_done"].includes(meta.status) && !valid(surveys.pre?.author_claim))
        throw Error(`${sid}: missing v2 PRE authorship claim`);
      if(meta.status==="post_done"){
        if(!valid(surveys.post?.author_claim) || surveys.post?.author_claim_changed_computed!==(surveys.pre?.author_claim!==surveys.post?.author_claim))
          throw Error(`${sid}: missing or inconsistent v2 POST authorship claim`);
      }
    }
    const ev=asRows(join(dir,"events.jsonl")) as unknown as CowriteEvent[];
    const ai=asRows(join(dir,"ai.jsonl"))
      .filter(r=>typeof r.SK==="string" && r.SK.endsWith("#REQ"))
      .map((r):AiRecord=>({
        suggestion_id:String(r.SK).split("#")[3],button_id:String(r.button_id??""),stage:r.stage as AiRecord["stage"],
        output:(r.output??"replace") as AiRecord["output"],status:String(r.status),base_seq:Number(r.base_seq),
        started_at:String(r.started_at??""),resolved_seq:r.resolved_seq==null?null:Number(r.resolved_seq),
        context:r.selection ? (JSON.parse(String(r.selection)) as {text:string}|null)?.text??"" : "",
        model_id:typeof r.model_id==="string"?r.model_id:null,
        suggestion:r.response?JSON.parse(String(r.response)):null,
      }));
    const doc=asJson(join(dir,"snapshots",`${meta.final_seq}.json`));
    const output=chapterEvidence(ev,ai,doc,meta.final_seq);
    if(output.manifest.final_doc_sha256!==meta.final_doc_sha256 || sha256Json(output.manifest)!==frozen.manifest_sha256
       || sha256Json(output)!==frozen.evidence_sha256 || sha256Json(output.manifest)!==sha256Json(frozen.manifest)
       || sha256Json(output.coverage)!==sha256Json(frozen.coverage))
       throw Error(`${sid}: frozen Chapter evidence mismatch (audit FAILED)`);
    const ratings=asJson(join(dir,"chapter_reviews.json")) as Array<{chapter_id:string;manifest_sha256:string}>;
    const expected=new Set(output.manifest.chapters.map(c=>c.chapter_id));
    for(const x of ratings){
      if(!expected.has(x.chapter_id)||x.manifest_sha256!==frozen.manifest_sha256)
        throw Error(`${sid}: invalid Chapter response in export`);
    }
    if(new Set(ratings.map(x=>x.chapter_id)).size!==ratings.length)
      throw Error(`${sid}: duplicate Chapter response`);
    if(["revealed","post_done"].includes(meta.status) && ratings.length!==expected.size)
      throw Error(`${sid}: incomplete Chapter ratings on a revealed session`);
    verified++;
  }
}
if(verified===0)throw Error("No submitted Chapter sessions were found; not claiming audit PASS");
console.log(JSON.stringify({audit:"chapter-review-export-v1",verified,skipped,status:"PASS"}));
