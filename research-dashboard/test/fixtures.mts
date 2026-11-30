import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSession, writeManifest } from "../../editor/packages/editor-sdk/test/chapter-export-fixture.ts";
import { eventContentHash, sha256Json, sha256Text } from "../../editor/packages/editor-sdk/src/hash.ts";
import { commonEnds } from "../../editor/packages/editor-sdk/src/common-ends.ts";
import { HUMAN } from "../../editor/packages/editor-sdk/src/prov.ts";
import { applySteps } from "../../editor/packages/editor-sdk/src/replay.ts";
import { INITIAL_DOC, editorSchema } from "../../editor/packages/editor-sdk/src/schema.ts";
import type { CowriteEvent } from "../../editor/packages/editor-sdk/src/types.ts";
import { MODEL_DEFAULTS, DIMENSIONS, approvedInstructions, sealJudgment, type Judgment } from "../../editor/packages/editor-sdk/src/offline/judge-contract.ts";
import { packetsFromVerifiedFiles, readVerifiedExport } from "../../editor/packages/editor-sdk/tools/chapter-packet-export.ts";

export const anchorFor = (root: string) => createHash("sha256").update(readFileSync(join(root,"manifest.json"))).digest("hex");
const save = (folder: string, file: string, value: unknown) => writeFileSync(join(folder,file), JSON.stringify(value)+"\n");
const read = (folder: string, file: string) => JSON.parse(readFileSync(join(folder,file),"utf8"));
const prompt = approvedInstructions(readFileSync(new URL("../../editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md",import.meta.url),"utf8"));
const ui = "junhyun-review-replay-judge-ordinal-v2";
const roles = ["free","ai_ideas_human_writes","human_ideas_ai_writes"];
const response = (n: number) => ["1","2","3","4","5","uncertain","not_applicable"][n % 7] as Judgment["ratings"]["content"];

export function fixture(kind: "rich" | "empty" | "failed" = "rich", executionMode: "mock" | "bedrock" = "mock", mixedCohorts: boolean | "v6" = false) {
  const root = mkdtempSync(join(tmpdir(),"research-dashboard-"));
  if (kind === "failed") writeSession(root,{sid:"bad-replay",member:"u00",breakReplay:true});
  if (kind === "rich") {
    for (let i = 0; i < 8; i++) {
      const member = `u0${i === 7 ? 1 : i+1}`;
      const sid = `synthetic-0${i+1}`;
      const folder = join(root,member,sid);
      const complete = i !== 6;
      const arm = i === 7 || i % 2 === 0 ? "A" : "B";
      const v6 = mixedCohorts === "v6" && (i >= 2 && i <= 5 || i === 7);
      const ab = mixedCohorts && (i >= 2 && i <= 5 || mixedCohorts === "v6" && (i === 0 || i === 7));
      const role = roles[i === 7 ? 0 : i % roles.length];
      writeSession(root,{sid,member,protocol:"keyword-chapter-v2",status:complete ? "post_done" : "pre_done",ratings:complete ? "all" : "first"});
      const seed = {...read(folder,"seed.json"),study_role:role};
      save(folder,"seed.json",seed);
      const guidance = "합성 안내", footer = "합성 버전", rolePrompt = "합성 역할 안내";
      const meta = {...read(folder,"meta.json"),created_at:`2026-10-0${i+1}T00:00:00Z`,experiment_id:"synthetic-judge-study",
        study_role:role,keyword_seed:JSON.stringify(seed),
        rubric_version:ab ? "chapter-contribution-ownership-inverse-v2" : "chapter-contribution-v1",
        results_ui_version:v6 ? "junhyun-review-pilot-chapter-judge-ab-v6" : ab ? "junhyun-review-pilot-chapter-judge-ab-v5" : ui,role_assignment_id:`fixture-${member}`,
        role_assignment_policy_version:"fixture-v1",role_guidance_version:"fixture-v1",role_guidance:guidance,role_guidance_footer:footer,
        role_guidance_sha256:sha256Text(guidance+"\n"+footer),role_prompt_version:"fixture-v1",role_prompt:rolePrompt,
        role_prompt_sha256:sha256Text(rolePrompt),judge_arm:arm,
        judge_disclosure_scope:ab ? "chapter-judge-disclosure-ab-v4#pilot#main" : "fixture-preview",
        judge_disclosure_version:ab ? "chapter-judge-disclosure-ab-v4" : "chapter-judge-disclosure-v3"};
      save(folder,"meta.json",meta);
      const pre={self_pct:(v6 ? 40 : 42)+i*5,author_claim:i < 3 ? "unsure" : "yes",reason:"초안의 핵심 아이디어를 내가 결정했다고 느꼈다."};
      const post={new_pct:pre.self_pct+(v6 ? (arm === "A" ? 0 : 5) : arm === "A" ? -2+i : 6+i),author_claim:i===0 ? "no" : "yes",
        reason:"수정 내역을 확인한 뒤 표현 단계의 결정을 다시 생각했다.",results_shown_at:"2026-10-08T09:00:00Z"};
      save(folder,"surveys.json",{pre,...(complete ? {post:{...post,author_claim_changed_computed:pre.author_claim!==post.author_claim}} : {})});
      const frozen=read(folder,"chapter_manifest.json");
      const reviews=read(folder,"chapter_reviews.json").map((row,j)=>{
        const body={...JSON.parse(row.response),reason:"합성 참가자의 글뭉치 판단 이유입니다.",ownership:1+(i+j)%5,
          ...(ab ? {rubric_version:"chapter-contribution-ownership-inverse-v2"} : {}),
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
          return {...base,status:"succeeded",judgment:sealJudgment({ratings,rationale},packet,`${executionMode}:${model.model_id}:${model.region}`,repeat as 1|2)};
        }));
        return {chapter_id:chapter.chapter_id,calls};
      });
      const projection={schema:"chapter-judge-projection-v1",mode:executionMode,run_id:"dashboard-fixture",
        manifest_sha256:frozen.manifest_sha256,evidence_sha256:frozen.evidence_sha256,final_doc_sha256:meta.final_doc_sha256,
        prompt_sha256:prompt.prompt_sha256,rubric_sha256:prompt.rubric_sha256,chapters};
      const shown=meta.judge_arm === "A" ? {arm:"A",status:"facts_only"} : index === 6 ? {arm:"B",status:"unavailable"} : {arm:"B",status:"available",presentation:meta.results_ui_version === ui ? "ordinal-v2" : "bar-dots-v1",is_demo:executionMode==="mock",
        chapters:chapters.map(c=>({chapter_id:c.chapter_id,calls:c.calls.map(call=>({status:call.status,ratings:call.judgment?.ratings ?? null}))}))};
      const facts_sha256=sha256Json({metrics:read(folder,"metrics.json"),manifest_sha256:frozen.manifest_sha256,
        evidence_sha256:frozen.evidence_sha256,results_ui_version:meta.results_ui_version,
        chapter_responses:read(folder,"chapter_reviews.json").map(row=>JSON.parse(row.response)).sort((a,b)=>a.chapter_id.localeCompare(b.chapter_id))});
      save(folder,"judge_disclosure.json",{RESULT:{projection:JSON.stringify(projection),projection_sha256:sha256Json(projection),published_at:index === 6 ? "2026-10-08T10:00:00Z" : "2026-10-08T08:55:00Z",run_id:projection.run_id,source_sha256:"f".repeat(64)},
        EXPOSURE:{arm:shown.arm,status:shown.status,display_sha256:sha256Json({...shown,facts_sha256}),confirmed_at:"2026-10-08T09:00:00Z"}});
    }
  }
  writeManifest(root);
  return {root,anchor:anchorFor(root),dispose:()=>rmSync(root,{recursive:true,force:true})};
}

const B6_PROMPT_SHA256 = "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7";
/**
 * Republish the projections of the named sessions (`member/sid`) as B6 (judge-b6-pnoexample-2x2) runs:
 * `method` and the P-noexample prompt hash, as judgePublication writes them. The sealed judgments are
 * unchanged because B6 seals on the V1 packet with V1 EV: ids. `prompt` overrides the prompt hash
 * (e.g. the V1 one) to build a mismatched pair; `method` overrides the method key (null leaves it out = V1).
 */
export function republishAsB6(root: string, sessions: string[], opts: {prompt?: string; method?: string | null} = {}) {
  for (const session of sessions) {
    const folder = join(root, ...session.split("/"));
    const disclosure = read(folder,"judge_disclosure.json");
    const projection = {...JSON.parse(disclosure.RESULT.projection), method:opts.method ?? "judge-b6-pnoexample-2x2",
      prompt_sha256:opts.prompt ?? B6_PROMPT_SHA256};
    if (opts.method === null) delete projection.method;
    disclosure.RESULT = {...disclosure.RESULT, projection:JSON.stringify(projection), projection_sha256:sha256Json(projection)};
    save(folder,"judge_disclosure.json",disclosure);
  }
  writeManifest(root);
  return anchorFor(root);
}
export const V1_PROMPT_SHA256 = prompt.prompt_sha256;

// Make the human rubric conflict while retaining the independently sealed Bedrock projection.
export function changeFixtureRubric(root: string, oneChapter = false) {
  const folder = join(root, ...(oneChapter ? ["u01","synthetic-01"] : ["u04","synthetic-04"]));
  if (oneChapter) {
    const chapters = read(folder,"chapter_reviews.json");
    const answer = {...JSON.parse(chapters[0].response),rubric_version:"chapter-contribution-v1"};
    chapters[0] = {...chapters[0],response:JSON.stringify(answer),response_sha256:sha256Json(answer)};
    save(folder,"chapter_reviews.json",chapters);
    // Rebind the synthetic facts-only receipt to the synthetic answers.
    const meta = read(folder,"meta.json");
    const frozen = read(folder,"chapter_manifest.json");
    const facts_sha256 = sha256Json({metrics:read(folder,"metrics.json"),manifest_sha256:frozen.manifest_sha256,
      evidence_sha256:frozen.evidence_sha256,results_ui_version:meta.results_ui_version,
      chapter_responses:chapters.map(row=>JSON.parse(row.response)).sort((a,b)=>a.chapter_id.localeCompare(b.chapter_id))});
    const disclosure = read(folder,"judge_disclosure.json");
    disclosure.EXPOSURE.display_sha256 = sha256Json({arm:"A",status:"facts_only",facts_sha256});
    save(folder,"judge_disclosure.json",disclosure);
  } else {
    save(folder,"meta.json",{...read(folder,"meta.json"),rubric_version:"chapter-contribution-v1"});
  }
  writeManifest(root);
}

export function changeRepeatAssignment(root: string) {
  const folder = join(root,"u01","synthetic-08");
  const meta = read(folder,"meta.json");
  if (meta.judge_arm !== "A") throw Error("Expected the original A assignment");
  save(folder,"meta.json",{...meta,judge_arm:"B"});
  writeManifest(root);
}

export function copyrightFixture(completeOnly = false) {
  const root = mkdtempSync(join(tmpdir(),"dashboard-copyright-"));
  const schema = editorSchema();
  for (const [sid,variant,version,status,outcome] of [
    ["old-v4","rubric-copyright","v4","post_done","complete"],
    ["new-v5","rubric-copyright","v5","post_done","complete"],
    ["new-preview","seungwoo-rubric-copyright","v5","post_done","complete"],
    ["missing","seungwoo-rubric-copyright","v5","post_done","missing"],
    ["invalid","seungwoo-rubric-copyright","v5","post_done","invalid"],
    ["unfinished","seungwoo-rubric-copyright","v5","pre_done","unfinished"],
    ["corrupt","seungwoo-rubric-copyright","v5","post_done","corrupt"],
  ]) {
    if (completeOnly && outcome !== "complete") continue;
    const member = "synthetic-author";
    const folder = join(root,member,sid);
    mkdirSync(join(folder,"snapshots"),{recursive:true});
    let doc = schema.nodeFromJSON(INITIAL_DOC);
    const events: CowriteEvent[] = [];
    const edit = (type:CowriteEvent["type"],from:number,to:number,text:string,aid?:string, stage="revision") => {
      const attrs = aid ? {...HUMAN,origin:"ai",suggestion_id:aid,stage} : HUMAN;
      const step = {stepType:"replace",from,to,...(text ? {slice:{content:[{type:"text",text,marks:[{type:"prov",attrs}]}]}} : {})};
      const base = {event_id:sid+"-"+events.length,session_id:sid,seq:events.length+1,ts:"2026-11-23T00:00:00Z",type,
        payload:{steps:[step],chars:{inserted:text.length,deleted:to-from},...(aid ? {suggestion_id:aid,base_seq:events.length} : {})}};
      events.push({...base,content_sha256:eventContentHash(base)});
      const applied=applySteps(doc,schema,[step]);
      if (applied.error) throw Error(applied.error);
      doc=applied.doc;
    };
    const original = "철수는 학교에 갔다. 비가 왔다.";
    const polished = "철수는 아침 일찍 학교에 갔다. 먹구름이 몰려 비가 쏟아졌었다. 비가 왔다.";
    const card = "반딧불이 밤하늘에서 춤을 췄다.";
    const solo = "철수는 학교에 갔다. 빗소리를 들었다.";
    edit("human_input",1,1,original);
    const {pre,suf}=commonEnds(original,polished);
    edit("ai_accept",1+pre,1+original.length-suf,polished.slice(pre,polished.length-suf),"polish");
    edit("human_input",doc.content.size-1,doc.content.size-1," ");
    edit("outline_copy",doc.content.size-1,doc.content.size-1,card,"card","idea");
    edit("human_input",doc.content.size-card.length-1,doc.content.size-card.length-1+"반딧불이 ".length,"");
    const row = (id:string,proposed:string,original:string,output:string,status:string,fields:Record<string,unknown>) => ({
      SK:`S#${sid}#AI#${id}#REQ`,model_id:"mock",button_id:id,stage:output==="replace"?"revision":"idea",
      base_seq:0,started_at:"2026-11-23T00:00:00Z",status,output,selection:JSON.stringify({text:original}),
      response:JSON.stringify({suggestion_id:id,button_id:id,output,original,proposed,proposed_sha256:sha256Text(proposed)}),
      ...fields,
    });
    const requests = [
      row("polish",polished,original,"replace","accepted",{instruction:"살 붙여줘"}),
      row("card",card,"","panel","panel",{instruction:"밤 풍경 묘사"}),
      ...(outcome === "missing" ? [] : [row("solo",solo,"","panel","panel",{phase:"review",
        instructions_filter:"quote-strip-v1",instructions_count:2,instructions_quoted:1,instructions_dropped:0,instructions_stripped_chars:7,
        form_probe:"form-probe-v1",form_probe_status:"ok",form_probe_form:"이야기",form_probe_pov:"3인칭"})]),
    ];
    const modern = variant === "seungwoo-rubric-copyright";
    const preSurvey = {self_pct:70,reason:modern ? "" : "직접 골랐다",registration_guess:"full",ownership:4,
      ...(modern ? {ai_pct:45,coauthor:3,reason_tags:outcome==="invalid" ? ["other","other"] : ["other","edited_ai"],reason_other:"문장 비교"} : {})};
    const post = {new_pct:60,reason:"",registration_guess:"partial",ownership:3,solo_difference:5,
      ...(modern ? {ai_pct:20,coauthor:4,reason_tags:["wrote_most"],ai_pct_changed_computed:true,pct_sum:80} : {})};
    save(folder,"meta.json",{member_id:member,session_id:sid,variant,status,topic:"학교",
      created_at:"2026-11-23T00:00:00Z",analysis_version:"copyright-analysis-"+version,
      task_version:"creative-free-v1",rubric_version:"kr-guide-2025-06-rubric-2026-11-14",
      results_ui_version:version==="v4" ? "rubric-copyright-results-v6" : "rubric-copyright-results-v7",
      final_seq:events.length, final_doc_sha256:outcome==="corrupt" ? "0".repeat(64) : sha256Json(doc.toJSON())});
    save(folder,`snapshots/${events.length}.json`,doc.toJSON());
    save(folder,"surveys.json",{...(outcome==="missing" ? {} : {pre:preSurvey}),...(outcome==="unfinished"?{}:{post})});
    for (const [file,rows] of [["ai.jsonl",requests],["events.jsonl",events]] as const)
      writeFileSync(join(folder,file),rows.map(row=>JSON.stringify(row)+"\n").join(""));
  }
  writeManifest(root);
  return {root,anchor:anchorFor(root),dispose:()=>rmSync(root,{recursive:true,force:true})};
}
