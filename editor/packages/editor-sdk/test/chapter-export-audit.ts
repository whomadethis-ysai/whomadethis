/** Independent replay audit for local exported fixtures. Never updates server records. */
import {createHash} from "node:crypto";
import {existsSync,readdirSync,readFileSync,statSync} from "node:fs";
import {join} from "node:path";
import {chapterEvidence,type ChapterEvidenceSchema} from "../src/chapter-analysis";
import {sha256Json} from "../src/hash";
import type {AiRecord,CowriteEvent} from "../src/types";

export function auditChapterExport(root:string){
  const json=(file:string)=>JSON.parse(readFileSync(file,"utf8"));
  const rows=(file:string)=>readFileSync(file,"utf8").split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
  for(const [path,hash] of Object.entries(json(join(root,"manifest.json")).files)){
    if(createHash("sha256").update(readFileSync(join(root,path))).digest("hex")!==hash)throw Error(`export checksum mismatch: ${path}`);
  }
  let verified=0,skipped=0;
  for(const member of readdirSync(root)){
    if(!statSync(join(root,member)).isDirectory())continue;
    for(const sid of readdirSync(join(root,member))){
      const dir=join(root,member,sid);
      if(!statSync(dir).isDirectory())continue;
      const meta=json(join(dir,"meta.json"));
      const seed=existsSync(join(dir,"seed.json"))?json(join(dir,"seed.json")):null;
      if(!["keyword-chapter-v1","keyword-chapter-v2"].includes(seed?.protocol))continue;
      if(seed.protocol==="keyword-chapter-v2"){
        if(!["free","ai_ideas_human_writes","human_ideas_ai_writes"].includes(seed.study_role))throw Error(`${sid}: invalid study role`);
        const surveys=json(join(dir,"surveys.json"));
        const valid=(claim:unknown)=>["yes","no","unsure"].includes(String(claim));
        if(["pre_done","revealed","post_done"].includes(meta.status)&&!valid(surveys.pre?.author_claim))throw Error(`${sid}: missing v2 PRE claim`);
        if(meta.status==="post_done"&&(!valid(surveys.post?.author_claim)||surveys.post.author_claim_changed_computed!==(surveys.pre.author_claim!==surveys.post.author_claim)))throw Error(`${sid}: inconsistent v2 POST claim`);
      }
      const manifestFile=join(dir,"chapter_manifest.json");
      const frozen=existsSync(manifestFile)?json(manifestFile):null;
      if(!frozen){
        if(["revealed","post_done"].includes(meta.status))throw Error(`${sid}: missing frozen Chapter manifest`);
        skipped++;continue;
      }
      const schema:ChapterEvidenceSchema=frozen.evidence_schema??"chapter-evidence-v1";
      if(!["chapter-evidence-v1","chapter-evidence-v2"].includes(schema))throw Error(`${sid}: unknown evidence schema`);
      const requests:AiRecord[]=rows(join(dir,"ai.jsonl")).filter(row=>row.SK.endsWith("#REQ")).map(row=>({
        suggestion_id:row.SK.split("#")[3],button_id:row.button_id,stage:row.stage,output:row.output??"replace",
        status:row.status,base_seq:Number(row.base_seq),started_at:row.started_at,resolved_seq:row.resolved_seq==null?null:Number(row.resolved_seq),
        context:row.selection?JSON.parse(row.selection)?.text??"":"",model_id:row.model_id??null,
        suggestion:row.response?JSON.parse(row.response):null,
      }));
      const evidence=chapterEvidence(rows(join(dir,"events.jsonl")) as CowriteEvent[],requests,
        json(join(dir,"snapshots",`${meta.final_seq}.json`)),meta.final_seq,schema);
      if(evidence.manifest.final_doc_sha256!==meta.final_doc_sha256
        || evidence.manifest_sha256!==frozen.manifest_sha256
        || sha256Json(evidence.manifest)!==sha256Json(frozen.manifest)
        || sha256Json(evidence)!==frozen.evidence_sha256
        || sha256Json(evidence.coverage)!==sha256Json(frozen.coverage))throw Error(`${sid}: frozen evidence mismatch`);
      const ratings=rowsFromRatings(json(join(dir,"chapter_reviews.json")),schema);
      const ids=new Set(evidence.manifest.chapters.map(chapter=>chapter.chapter_id));
      if(new Set(ratings.map(rating=>rating.chapter_id)).size!==ratings.length)throw Error(`${sid}: duplicate ratings`);
      for(const rating of ratings){
        if(!ids.has(rating.chapter_id)||rating.manifest_sha256!==frozen.manifest_sha256)throw Error(`${sid}: invalid rating identity`);
      }
      if(["revealed","post_done"].includes(meta.status)&&ratings.length!==ids.size)throw Error(`${sid}: incomplete ratings`);
      verified++;
    }
  }
  if(!verified)throw Error("No frozen Chapter session was audited");
  return {verified,skipped,status:"PASS"};
}
function rowsFromRatings(items:Array<Record<string,unknown>>,schema:ChapterEvidenceSchema){
  return items.map(item=>{
    if(typeof item.response!=="string"){
      if(schema!=="chapter-evidence-v1")throw Error("Chapter response metadata missing");
      return item as {chapter_id:string;manifest_sha256:string}; // preserved historical v1 export format
    }
    const response=JSON.parse(item.response);
    if(item.response_sha256!==sha256Json(response)||typeof item.created_at!=="string")throw Error("Chapter response metadata mismatch");
    return response as {chapter_id:string;manifest_sha256:string};
  });
}
