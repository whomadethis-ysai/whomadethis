import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSession, writeManifest } from "../../editor/packages/editor-sdk/test/chapter-export-fixture.ts";
import { sha256Json, sha256Text } from "../../editor/packages/editor-sdk/src/hash.ts";
import { MODEL_DEFAULTS, DIMENSIONS, approvedInstructions, sealJudgment, type Judgment } from "../../editor/packages/editor-sdk/src/offline/judge-contract.ts";
import { packetsFromVerifiedFiles, readVerifiedExport } from "../../editor/packages/editor-sdk/tools/chapter-packet-export.ts";

export const anchorFor = (root: string) => createHash("sha256").update(readFileSync(join(root,"manifest.json"))).digest("hex");
const save = (folder: string, file: string, value: unknown) => writeFileSync(join(folder,file), JSON.stringify(value)+"\n");
const read = (folder: string, file: string) => JSON.parse(readFileSync(join(folder,file),"utf8"));
const prompt = approvedInstructions(readFileSync(new URL("../../editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md",import.meta.url),"utf8"));
const ui = "junhyun-review-replay-judge-ordinal-v2";
const roles = ["free","ai_ideas_human_writes","human_ideas_ai_writes"];
const response = (n: number) => ["1","2","3","4","5","uncertain","not_applicable"][n % 7] as Judgment["ratings"]["content"];

export function fixture(kind: "rich" | "empty" | "failed" = "rich") {
  const root = mkdtempSync(join(tmpdir(),"research-dashboard-"));
  if (kind === "failed") writeSession(root,{sid:"bad-replay",member:"u00",breakReplay:true});
  if (kind === "rich") {
    for (let i = 0; i < 8; i++) {
      const member = `u0${i === 7 ? 1 : i+1}`;
      const sid = `synthetic-0${i+1}`;
      const folder = join(root,member,sid);
      const complete = i !== 6;
      const arm = i === 7 || i % 2 === 0 ? "A" : "B";
      const role = roles[i === 7 ? 0 : i % roles.length];
      writeSession(root,{sid,member,protocol:"keyword-chapter-v2",status:complete ? "post_done" : "pre_done",ratings:complete ? "all" : "first"});
      const seed = {...read(folder,"seed.json"),study_role:role};
      save(folder,"seed.json",seed);
      const guidance = "합성 안내", footer = "합성 버전", rolePrompt = "합성 역할 안내";
      const meta = {...read(folder,"meta.json"),created_at:`2026-10-0${i+1}T00:00:00Z`,experiment_id:"synthetic-judge-study",
        study_role:role,keyword_seed:JSON.stringify(seed),results_ui_version:ui,role_assignment_id:`fixture-${member}`,
        role_assignment_policy_version:"fixture-v1",role_guidance_version:"fixture-v1",role_guidance:guidance,role_guidance_footer:footer,
        role_guidance_sha256:sha256Text(guidance+"\n"+footer),role_prompt_version:"fixture-v1",role_prompt:rolePrompt,
        role_prompt_sha256:sha256Text(rolePrompt),judge_arm:arm,judge_disclosure_scope:"fixture-preview",judge_disclosure_version:"chapter-judge-disclosure-v1"};
      save(folder,"meta.json",meta);
      const pre={self_pct:42+i*5,author_claim:i < 3 ? "unsure" : "yes",reason:"초안의 핵심 아이디어를 내가 결정했다고 느꼈다."};
      const post={new_pct:pre.self_pct+(arm === "A" ? -2+i : 6+i),author_claim:i===0 ? "no" : "yes",
        reason:"수정 내역을 확인한 뒤 표현 단계의 결정을 다시 생각했다.",results_shown_at:"2026-10-08T09:00:00Z"};
      save(folder,"surveys.json",{pre,...(complete ? {post:{...post,author_claim_changed_computed:pre.author_claim!==post.author_claim}} : {})});
      const frozen=read(folder,"chapter_manifest.json");
      const reviews=read(folder,"chapter_reviews.json").map((row,j)=>{
        const body={...JSON.parse(row.response),reason:"합성 참가자의 글뭉치 판단 이유입니다.",ownership:1+(i+j)%5,
          ratings:Object.fromEntries(DIMENSIONS.map((axis,index)=>[axis,response(i+j+index)]))};
        return {...row,response:JSON.stringify(body),response_sha256:sha256Json(body)};
      });
      save(folder,"chapter_reviews.json",reviews);
      const metrics={residual:{human_chars:frozen.manifest.covered_cp,ai_chars:0}};
      save(folder,"metrics.json",metrics);
      save(folder,"judge_disclosure.json",{});
    }
    writeManifest(root);
    const files=readVerifiedExport(root,anchorFor(root));
    for (const built of packetsFromVerifiedFiles(files,anchorFor(root))) {
      const folder=join(root,built.audit.source_directory);
      const meta=read(folder,"meta.json");
      if(meta.status !== "post_done")continue;
      const frozen=read(folder,"chapter_manifest.json");
      const index=Number(meta.session_id.slice(-1));
      const chapters=frozen.manifest.chapters.map((chapter,j)=>{
        const packet=built.packets[j];
        const evidence=packet.evidence.find(e=>["direct","candidate","global"].includes(e.level) && e.text.trim());
        if(!evidence)throw Error("수치 판단에 필요한 fixture 증거가 없습니다.");
        const calls=MODEL_DEFAULTS.flatMap((model,m)=>[1,2].map((repeat:number)=>{
          const base={model_key:model.key,repeat_index:repeat,model_id:model.model_id,region:model.region,packet_sha256:packet.packet_sha256,
            attempt_id:`attempt-${index}-${j}-${m}-${repeat}`,independent_call_id:`call-${index}-${j}-${m}-${repeat}`};
          if(index === 4 && repeat === 2 && m === 1)return {...base,status:"invalid_response",judgment:null};
          if(index === 5 && repeat === 2 && m === 0)return {model_key:model.key,repeat_index:repeat,status:"missing",judgment:null};
          const ratings=Object.fromEntries(DIMENSIONS.map((axis,k)=>[axis,response(index+j+repeat+m+k)])) as Judgment["ratings"];
          const rationale=Object.fromEntries(DIMENSIONS.map(axis=>{
            const numeric=/^[1-5]$/.test(ratings[axis]);
            return [axis,{evidence_id:numeric ? evidence.id : null,quote:numeric ? evidence.text.slice(0,16) : null,explanation:"합성 예제에서 인용 근거와 평가 차원을 확인합니다."}];
          })) as Judgment["rationale"];
          return {...base,status:"succeeded",judgment:sealJudgment({ratings,rationale},packet,`mock:${model.model_id}:${model.region}`,repeat as 1|2)};
        }));
        return {chapter_id:chapter.chapter_id,calls};
      });
      const projection={schema:"chapter-judge-projection-v1",mode:"mock",run_id:"dashboard-fixture",
        manifest_sha256:frozen.manifest_sha256,evidence_sha256:frozen.evidence_sha256,final_doc_sha256:meta.final_doc_sha256,
        prompt_sha256:prompt.prompt_sha256,rubric_sha256:prompt.rubric_sha256,chapters};
      const shown=meta.judge_arm === "A" ? {arm:"A",status:"facts_only"} : {arm:"B",status:"available",presentation:"ordinal-v2",is_demo:true,
        chapters:chapters.map(c=>({chapter_id:c.chapter_id,calls:c.calls.map(call=>({status:call.status,ratings:call.judgment?.ratings ?? null}))}))};
      const facts_sha256=sha256Json({metrics:read(folder,"metrics.json"),manifest_sha256:frozen.manifest_sha256,
        evidence_sha256:frozen.evidence_sha256,results_ui_version:ui,
        chapter_responses:read(folder,"chapter_reviews.json").map(row=>JSON.parse(row.response)).sort((a,b)=>a.chapter_id.localeCompare(b.chapter_id))});
      save(folder,"judge_disclosure.json",{RESULT:{projection:JSON.stringify(projection),projection_sha256:sha256Json(projection)},
        EXPOSURE:{arm:shown.arm,status:shown.status,display_sha256:sha256Json({...shown,facts_sha256}),shown_at:"2026-10-08T09:00:00Z"}});
    }
  }
  writeManifest(root);
  return {root,anchor:anchorFor(root),dispose:()=>rmSync(root,{recursive:true,force:true})};
}
