import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
import {aiRecordFromExportRow} from "../src/ai-record";
import {chapterRequestSourceHash,requestEvidence} from "../src/chapter-analysis";
import {sha256Json} from "../src/hash";
import type {AiRecord} from "../src/types";

// Shared with server tests/test_ai_record.py: raw item → export row → AiRecord (GET /ai).
const FIXTURE=JSON.parse(readFileSync(new URL("../../../../server/backend/tests/fixtures/ai_record_cases.json",import.meta.url),"utf8"));
type Case={name:string;export_row:Record<string,unknown>;expected:AiRecord;v1_source_sha256:string;v2_source_sha256:string};
const CASES:Case[]=FIXTURE.cases;

describe("aiRecordFromExportRow",()=>{
  it.each(CASES.map(c=>[c.name,c] as const))("%s",(_,c)=>{
    const record=aiRecordFromExportRow(c.export_row);
    expect(record).toEqual(c.expected);
    expect(Object.keys(record)).toEqual(Object.keys(c.expected));
    expect(sha256Json({...record,model_id:record.model_id??null})).toBe(c.v1_source_sha256);
    expect(chapterRequestSourceHash(record)).toBe(c.v2_source_sha256);
  });
  it("keeps the audit's '' for a selection without text (the server fails instead)",()=>{
    const odd=FIXTURE.selection_without_text;
    expect(aiRecordFromExportRow(odd.export_row).context).toBe(odd.audit_context);
  });
  it("mock GET /ai uses the same projection",async()=>{
    const {mockRequest}=await import("../src/mock");
    const {session_id}=await mockRequest("POST","/sessions",{topic:"주제",variant:"_template"}) as {session_id:string};
    const url=`/sessions/${session_id}`;
    await mockRequest("POST",`${url}/lease`,{client_id:"c"});
    const {buttons}=await mockRequest("GET",`${url}/buttons`) as {buttons:Array<{id:string;output:string}>};
    const button=buttons.find(b=>b.output==="replace")!;
    const answer=await mockRequest("POST",`${url}/ai`,{button_id:button.id,base_seq:0,client_id:"c",
      request_id:crypto.randomUUID(),selection:{from:1,to:3,text:"가나"},document:"가나",topic:"주제"});
    const {requests}=await mockRequest("GET",`${url}/ai`) as {requests:AiRecord[]};
    expect(requests).toHaveLength(1);
    expect(Object.keys(requests[0])).toEqual(Object.keys(CASES[0].expected));
    expect(requests[0]).toMatchObject({button_id:button.id,model_id:"mock",output:"replace",resolved_seq:null,base_seq:0});
    expect(requests[0].suggestion).toEqual(answer);
  });
});

describe("requestEvidence",()=>{
  const requests=CASES.map(c=>c.expected);
  it("an event entry has no request",()=>{
    expect(requestEvidence({kind:"event",suggestion_id:"r-accepted"},requests)).toEqual({request:null,candidates:null,proposed:null});
  });
  it("an ai_request entry gives its candidates or proposal",()=>{
    expect(requestEvidence({kind:"ai_request",suggestion_id:"r-continue"},requests)).toMatchObject({candidates:["하나.","둘."]});
    expect(requestEvidence({kind:"ai_request",suggestion_id:"r-accepted"},requests)).toMatchObject({candidates:null,proposed:"다듬은 글"});
    expect(requestEvidence({kind:"ai_request",suggestion_id:"r-panel"},requests)).toMatchObject({candidates:null,proposed:null});
    expect(requestEvidence({kind:"ai_request",suggestion_id:"missing"},requests).request).toBeNull();
  });
});
