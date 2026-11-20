import {beforeAll,describe,expect,it} from "vitest";
import {ADOPTION_OPTIONS,ADOPTION_RUBRIC,validAdoption} from "../src/adoption";
import {CHAPTER_OPTIONS,CHAPTER_RUBRIC} from "../src/chapter-review";
import {FOUR_LEVEL_DIMENSIONS,RATING_VALUES,validRubricAnswer} from "../src/rubric";
import {chapterManifest} from "../src/chapter-analysis";
import {sha256Json} from "../src/hash";
import {mockSubmit} from "./mock-submit";

const DIMS=["content","structure","expression","word"] as const;
const ADOPTION={seq:3,event_id:"e-3",rubric_version:"adoption-v1",
  ratings:{content:"1",structure:"5",expression:"uncertain",word:"2"},ownership:4,reason:"  내가 고친 문장  "};
type Body=Record<string,unknown>&{ratings:Record<string,unknown>};
// Same cases as server tests/test_rubric.py INVALID (a float ownership cannot be told apart in JS).
const INVALID:Array<[string,(b:Body)=>Record<string,unknown>]>=[
  ["rating",b=>({...b,ratings:{...b.ratings,word:"6"}})],
  ["rating_int",b=>({...b,ratings:{...b.ratings,word:3}})],
  ["rating_missing",b=>({...b,ratings:{content:"1",structure:"1",expression:"1"}})],
  ["rating_extra",b=>({...b,ratings:{...b.ratings,tone:"1"}})],
  ["ratings_null",b=>({...b,ratings:null})],
  ["ownership_0",b=>({...b,ownership:0})],
  ["ownership_6",b=>({...b,ownership:6})],
  ["ownership_str",b=>({...b,ownership:"3"})],
  ["ownership_bool",b=>({...b,ownership:true})],
  ["ownership_frac",b=>({...b,ownership:2.5})],
  ["reason_blank",b=>({...b,reason:"   "})],
  ["reason_empty",b=>({...b,reason:""})],
  ["reason_long",b=>({...b,reason:"가".repeat(2001)})],
  ["reason_number",b=>({...b,reason:5})],
  ["extra_key",b=>({...b,note:"x"})],
  ["missing_reason",b=>{const {reason:_,...rest}=b;return rest;}],
  ["rubric_version",b=>({...b,rubric_version:"v2"})],
];
const BOUNDARY=[1,5].flatMap(ownership=>["1","5","uncertain","not_applicable"].map(value=>(
  {ownership,ratings:Object.fromEntries(DIMS.map(d=>[d,value])),reason:"가".repeat(2000)})));

describe("adoption-v1 answers (validAdoption)",()=>{
  it.each(INVALID)("rejects %s",(_,change)=>{expect(validAdoption(change(ADOPTION))).toBe(false);});
  it("accepts the boundaries, with or without end_seq",()=>{
    for(const b of BOUNDARY){
      expect(validAdoption({...ADOPTION,...b})).toBe(true);
      expect(validAdoption({...ADOPTION,...b,end_seq:3})).toBe(true);
    }
    expect(validAdoption({...ADOPTION,end_seq:2})).toBe(false);
  });
});

describe("chapter-contribution-v1 answers (mock POST chapter-reviews)",()=>{
  async function frozen(){
    const {mockRequest}=await import("../src/mock");
    const created=await mockRequest("POST","/sessions",{
      variant:"junhyun-review",review_enabled:true,submit_min_chars:400,submit_max_chars:700,
      keyword_seed:{protocol:"keyword-chapter-v1",question:"질문",keywords:["키워드"],intent:"의도"},topic:"주제",
    }) as {session_id:string};
    const url=`/sessions/${created.session_id}`;
    const doc={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"가".repeat(400)}]}]};
    await mockSubmit(url,doc);
    await mockRequest("POST",`${url}/survey/pre`,{self_pct:50,reason:"이유"});
    const manifest=chapterManifest(doc,0);
    await mockRequest("POST",`${url}/chapters`,{manifest,evidence_schema:"chapter-evidence-v2",evidence_sha256:"a".repeat(64),
      coverage:{events_expected:0,events_accounted:0,ai_requests_expected:0,ai_requests_accounted:0,missing_ids:[]}});
    const body={chapter_id:manifest.chapters[0].chapter_id,manifest_sha256:sha256Json(manifest),rubric_version:"chapter-contribution-v1",
      ratings:{content:"3",structure:"not_applicable",expression:"4",word:"1"},ownership:2,reason:" 직접 쓴 부분 "};
    return {post:(b:Record<string,unknown>)=>mockRequest("POST",`${url}/chapter-reviews`,structuredClone(b)),body};
  }
  let shared:Awaited<ReturnType<typeof frozen>>;
  beforeAll(async()=>{shared=await frozen();},30_000);
  it.each(INVALID)("rejects %s with 400 invalid_request",async(_,change)=>{
    const {post,body}=shared;
    await expect(post(change(body))).rejects.toMatchObject({status:400,code:"invalid_request"});
  });
  it("accepts the boundaries and stores the trimmed reason",async()=>{
    for(const b of BOUNDARY){
      const {post,body}=await frozen();
      await expect(post({...body,...b})).resolves.toMatchObject({ok:true});
    }
    const {post,body}=await frozen();
    await expect(post(body)).resolves.toEqual({ok:true,response:{...body,reason:"직접 쓴 부분"}});
  },60_000);
});

describe("shared rubric shape (rubric.ts)",()=>{
  const SHARED_ONLY=new Set(["extra_key","rubric_version"]); // checked by each protocol, not here
  it.each(INVALID.filter(([n])=>!SHARED_ONLY.has(n)))("validRubricAnswer rejects %s",(_,change)=>{
    expect(validRubricAnswer(change(ADOPTION))).toBe(false);
  });
  it("accepts the boundaries and ignores the protocol's own keys",()=>{
    for(const b of BOUNDARY)expect(validRubricAnswer(b)).toBe(true);
    expect(validRubricAnswer(ADOPTION)).toBe(true);
    for(const v of [null,undefined,"x",3])expect(validRubricAnswer(v)).toBe(false);
  });
  it("each protocol keeps its own wording over the same ids and values",()=>{
    expect(ADOPTION_RUBRIC.map(x=>x.id)).toEqual([...FOUR_LEVEL_DIMENSIONS]);
    expect(CHAPTER_RUBRIC.map(x=>x.id)).toEqual([...FOUR_LEVEL_DIMENSIONS]);
    expect(ADOPTION_OPTIONS.map(x=>x.value)).toEqual([...RATING_VALUES]);
    expect(CHAPTER_OPTIONS.map(x=>x.value)).toEqual([...RATING_VALUES]);
    expect(ADOPTION_OPTIONS[0].label).toBe("1 — 반영 없음");
    expect(CHAPTER_OPTIONS[0].label).toBe("1 · 영향 없음");
  });
});
