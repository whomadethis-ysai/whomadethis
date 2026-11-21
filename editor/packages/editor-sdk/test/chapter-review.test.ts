import {describe,expect,it,vi} from "vitest";
import {CHAPTER_OPTIONS,CHAPTER_RUBRIC} from "../src/chapter-review";
import {chapterManifest} from "../src/chapter-analysis";
import {mockSubmit} from "./mock-submit";

describe("chapter-contribution-v1 is not adoption-v1",()=>{
  it("has four distinct independent dimensions and missingness codes",()=>{
    expect(CHAPTER_RUBRIC.map(x=>x.id)).toEqual(["content","structure","expression","word"]);
    expect(CHAPTER_OPTIONS.map(x=>x.value)).toEqual(["1","2","3","4","5","uncertain","not_applicable"]);
  });
  it("does not split one sentence artificially to meet a 3-chapter minimum",()=>{
    const doc={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"가".repeat(560)}]}]};
    expect(chapterManifest(doc,0).chapters).toHaveLength(1);
  });
  it("targets three or more units when the long draft actually has boundaries",()=>{
    const doc={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:("문장 "+"가".repeat(125)+". ").repeat(4)}]}]};
    const manifest=chapterManifest(doc,0);
    expect(manifest.chapters.length).toBeGreaterThanOrEqual(3);
    expect(manifest.covered_cp).toBeGreaterThanOrEqual(400);
  });
});

it.each(["keyword-chapter-v1","keyword-chapter-v2"])("mock %s freeze rejects processing AI and succeeds after requests settle",async(protocol)=>{
  const {mockRequest}=await import("../src/mock");
  const chapterModule=await import("../src/chapter-review");
  expect(chapterModule.hasProcessingChapterRequests([{status:"processing"}])).toBe(true);
  expect(chapterModule.hasProcessingChapterRequests([{status:"abandoned"}])).toBe(false);
  const created=await mockRequest("POST","/sessions",{
    variant:"junhyun-review",review_enabled:true,submit_min_chars:400,submit_max_chars:700,
    ...(protocol==="keyword-chapter-v2"?{results_ui_version:"results-test-v1"}:{}),
    keyword_seed:{protocol,question:"질문",keywords:["키워드"],intent:"의도",...(protocol==="keyword-chapter-v2"?{study_role:"free"}:{})},topic:"주제",
  }) as {session_id:string};
  const url=`/sessions/${created.session_id}`;
  const doc={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"가".repeat(400)}]}]};
  await mockSubmit(url,doc);
  await mockRequest("POST",`${url}/survey/pre`,{self_pct:50,reason:"이유",...(protocol==="keyword-chapter-v2"?{author_claim:"yes"}:{})});
  const body={manifest:chapterManifest(doc,0),evidence_schema:"chapter-evidence-v2",evidence_sha256:"a".repeat(64),
    coverage:{events_expected:0,events_accounted:0,ai_requests_expected:0,ai_requests_accounted:0,missing_ids:[]}};
  const spy=vi.spyOn(chapterModule,"hasProcessingChapterRequests").mockReturnValue(true);
  try { await expect(mockRequest("POST",`${url}/chapters`,body)).rejects.toMatchObject({status:409,code:"ai_in_progress"}); }
  finally { spy.mockRestore(); }
  await expect(mockRequest("POST",`${url}/chapters`,body)).resolves.toMatchObject({evidence_schema:"chapter-evidence-v2"});
  await expect(mockRequest("GET",`${url}/metrics`,null)).rejects.toMatchObject({status:409,code:"review_required"});
  for(const chapter of body.manifest.chapters){
    await mockRequest("POST",`${url}/chapter-reviews`,{
      chapter_id:chapter.chapter_id,manifest_sha256:(await mockRequest("GET",`${url}/chapters`,null) as {manifest_sha256:string}).manifest_sha256,
      rubric_version:"chapter-contribution-v1",ratings:{content:"3",structure:"3",expression:"3",word:"3"},ownership:3,reason:"기록을 확인했습니다",
    });
  }
  await mockRequest("GET",`${url}/metrics`,null);
  const post={changed:false,new_pct:50,reason:"확인",liked:"",disliked:""};
  if(protocol==="keyword-chapter-v2")await expect(mockRequest("POST",`${url}/survey/post`,post)).rejects.toMatchObject({status:400,code:"invalid_request"});
  await expect(mockRequest("POST",`${url}/survey/post`,{...post,...(protocol==="keyword-chapter-v2"?{author_claim:"no"}:{})})).resolves.toMatchObject({status:"post_done"});

});

it("mock answers freeze and review errors in the server's order and codes",async()=>{
  const {mockRequest}=await import("../src/mock");
  const chapterModule=await import("../src/chapter-review");
  const created=await mockRequest("POST","/sessions",{
    variant:"junhyun-review",review_enabled:true,submit_min_chars:400,submit_max_chars:700,
    keyword_seed:{protocol:"keyword-chapter-v1",question:"질문",keywords:["키워드"],intent:"의도"},topic:"주제",
  }) as {session_id:string};
  const url=`/sessions/${created.session_id}`;
  const doc={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"가".repeat(400)}]}]};
  await mockSubmit(url,doc);
  await mockRequest("POST",`${url}/survey/pre`,{self_pct:50,reason:"이유"});
  const manifest=chapterManifest(doc,0);
  // A review before any freeze: 409 manifest_missing (server chapters.py), not a generic conflict.
  await expect(mockRequest("POST",`${url}/chapter-reviews`,{chapter_id:manifest.chapters[0].chapter_id,ratings:{content:"3",structure:"3",expression:"3",word:"3"},ownership:3,
    reason:"이유",rubric_version:"chapter-contribution-v1",manifest_sha256:"b".repeat(64)})).rejects.toMatchObject({status:409,code:"manifest_missing"});
  const good={manifest,evidence_schema:"chapter-evidence-v2",evidence_sha256:"a".repeat(64),
    coverage:{events_expected:0,events_accounted:0,ai_requests_expected:0,ai_requests_accounted:0,missing_ids:[]}};
  const spy=vi.spyOn(chapterModule,"hasProcessingChapterRequests").mockReturnValue(true);
  try {
    // A wrong manifest is reported first, even while a request is still processing.
    await expect(mockRequest("POST",`${url}/chapters`,{...good,evidence_sha256:"x"})).rejects.toMatchObject({status:400,code:"invalid_manifest"});
    await expect(mockRequest("POST",`${url}/chapters`,good)).rejects.toMatchObject({status:409,code:"ai_in_progress"});
  } finally { spy.mockRestore(); }
  await expect(mockRequest("POST",`${url}/chapters`,{...good,coverage:{...good.coverage,events_accounted:1}})).rejects.toMatchObject({status:400,code:"incomplete_coverage"});
});

it("mock GET chapters proposes the server's manifest until frozen, like chapters.chapter_state",async()=>{
  const {mockRequest}=await import("../src/mock");
  const created=await mockRequest("POST","/sessions",{
    variant:"junhyun-review",review_enabled:true,submit_min_chars:400,submit_max_chars:700,
    keyword_seed:{protocol:"keyword-chapter-v1",question:"질문",keywords:["키워드"],intent:"의도"},topic:"주제",
  }) as {session_id:string};
  const url=`/sessions/${created.session_id}`;
  const doc={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"가".repeat(200)+". "+"나".repeat(250)}]}]};
  await mockSubmit(url,doc);
  await mockRequest("POST",`${url}/survey/pre`,{self_pct:50,reason:"이유"});
  const manifest=chapterManifest(doc,0);
  await expect(mockRequest("GET",`${url}/chapters`)).resolves.toMatchObject({manifest:null,proposed_manifest:manifest,segmentation_server_checked:false});
  const frozen=await mockRequest("POST",`${url}/chapters`,{manifest,evidence_schema:"chapter-evidence-v2",evidence_sha256:"a".repeat(64),
    coverage:{events_expected:0,events_accounted:0,ai_requests_expected:0,ai_requests_accounted:0,missing_ids:[]}});
  expect(frozen).toMatchObject({proposed_manifest:null,segmentation_server_checked:true});
  await expect(mockRequest("GET",`${url}/chapters`)).resolves.toMatchObject({manifest,proposed_manifest:null,segmentation_server_checked:true});
});
