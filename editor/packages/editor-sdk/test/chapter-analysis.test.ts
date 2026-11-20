import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Fragment, Slice } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import { chapterEvidence, chapterManifest, chapterRequestSourceHash } from "../src/chapter-analysis";
import { eventContentHash, sha256Text, sha256Json } from "../src/hash";
import { editorSchema, INITIAL_DOC } from "../src/schema";
import type { AiRecord, CowriteEvent } from "../src/types";

const schema=editorSchema();
const request = (id: string, base_seq: number, status="rejected"): AiRecord => ({
  suggestion_id:id, button_id:"continue", stage:"sentence", output:"continue", status,
  base_seq, started_at:"2026-01-01T00:00:00Z", resolved_seq:null, context:"", suggestion:null,
});
function fixture() {
  let doc=schema.nodeFromJSON(INITIAL_DOC);
  const events: CowriteEvent[]=[];
  function event(type: CowriteEvent["type"], step?: ReplaceStep, suggestion_id?: string) {
    const base={event_id:`e${events.length+1}`,session_id:"fixture",seq:events.length+1,
      ts:"2026-01-01T00:00:00Z",type,
      payload:{...(step?{steps:[step.toJSON()],chars:{inserted:Math.max(0,step.slice.content.size),deleted:Math.max(0,step.to-step.from)}}:{}),
        ...(suggestion_id?{suggestion_id}:{})},
    };
    const content_sha256=eventContentHash(base);
    events.push({...base,content_sha256});
    if (step) {
      const applied=step.apply(doc);
      if (applied.failed || !applied.doc) throw Error(applied.failed ?? "step failed");
      doc=applied.doc;
    }
  }
  function insert(text:string, pos:number, aiId?:string) {
    const marks=aiId?[schema.marks.prov.create({origin:"ai",suggestion_id:aiId,stage:"sentence",edited:false,after_ai:false})]:[];
    const step=new ReplaceStep(pos,pos,new Slice(Fragment.from(schema.text(text,marks)),0,0));
    event(aiId?"ai_accept":"human_input",step,aiId);
  }
  function remove(from:number,to:number) {event("human_input",new ReplaceStep(from,to,Slice.empty));}
  return {insert,remove,event,events,doc:()=>doc.toJSON()};
}

describe("document-grounded Chapter analysis",()=>{
  it("partitions every code point exactly once and handles emoji vs ProseMirror UTF-16 positions",()=>{
    const doc={type:"doc",content:[
      {type:"paragraph",content:[{type:"text",text:"인간과 AI가 협업합니다. 😄"}]},
      {type:"paragraph",content:[{type:"text",text:"두 번째 문단입니다. 문장을 고칩니다."}]},
    ]};
    const result=chapterManifest(doc,3);
    expect(result.covered_cp).toBe([..."인간과 AI가 협업합니다. 😄"].length+[..."두 번째 문단입니다. 문장을 고칩니다."].length);
    expect(result.chapters.every(c=>c.text.length>0)).toBe(true);
    expect(result.chapters.flatMap(c=>c.spans).some(s=>s.to_pm-s.from_pm>s.end_cp-s.start_cp)).toBe(true);
  });

  it("retains rejected AI requests even with no accepted suggestion",()=>{
    const f=fixture();f.insert("사람이 작성한 글입니다. 이것도 사람이 수정합니다.",1);
    f.event("ai_reject",undefined,"reject-1");
    const out=chapterEvidence(f.events,[request("reject-1",1)],f.doc(),f.events.length);
    expect(out.coverage).toEqual({events_expected:2,events_accounted:2,ai_requests_expected:1,ai_requests_accounted:1,missing_ids:[]});
    expect(out.ledger.find(e=>e.evidence_id==="R:reject-1")?.level).toBe("global");
    expect(out.manifest.chapters.length).toBeGreaterThan(0);
  });

  it("separates initial AI acceptance from final AI text survival",()=>{
    const f=fixture();f.insert("사람의 첫 주장. ",1);const start=1+"사람의 첫 주장. ".length;
    f.insert("AI 제안 문장.",start,"s1");
    f.remove(start,start+"AI 제안 문장.".length);
    const out=chapterEvidence(f.events,[request("s1",1,"accepted")],f.doc(),f.events.length);
    const acceptance=out.ledger.find(e=>e.event_type==="ai_accept")!;
    expect(acceptance.inserted_survives).toBe(false);
    expect(acceptance.level).toBe("unattributed");
    expect(out.manifest.chapters.every(c=>!out.final_ai_chars_by_chapter[c.chapter_id].s1)).toBe(true);
  });

  it("finds directly surviving AI-origin text without inferring ownership",()=>{
    const f=fixture();f.insert("사람의 첫 주장. ",1);
    f.insert("AI 제안 문장.",1+"사람의 첫 주장. ".length,"s1");
    const out=chapterEvidence(f.events,[request("s1",1,"accepted")],f.doc(),f.events.length);
    const a=out.ledger.find(e=>e.event_type==="ai_accept")!;
    expect(a.level).toBe("direct");
    expect(a.chapter_ids.length).toBeGreaterThan(0);
    expect(Object.values(out.final_ai_chars_by_chapter).reduce((n,c)=>n+(c.s1??0),0)).toBe([..."AI 제안 문장."].length);
  });


  it("does not revive a deleted acceptance because another acceptance of the same suggestion survives",()=>{
    const f=fixture();
    const before="인간이 처음부터 작성한 서론입니다. ".repeat(9);
    const middle="인간이 이어서 작성한 본론입니다. ".repeat(9);
    const after="인간이 마지막으로 작성한 결론입니다. ".repeat(9);
    const firstText="첫 번째 AI 수락입니다. ";
    const secondText="두 번째 AI 수락입니다. ";
    f.insert(before+middle+after,1);
    const firstPos=1+before.length;
    f.insert(firstText,firstPos,"s-repeat");
    const secondPos=firstPos+firstText.length+middle.length;
    f.insert(secondText,secondPos,"s-repeat");
    f.remove(firstPos,firstPos+firstText.length);

    const out=chapterEvidence(f.events,[request("s-repeat",1,"accepted")],f.doc(),f.events.length);
    const acceptances=out.ledger.filter(e=>e.event_type==="ai_accept");
    expect(acceptances).toHaveLength(2);
    expect(acceptances[0]).toMatchObject({inserted_survives:false,level:"unattributed",chapter_ids:[]});
    expect(acceptances[1].inserted_survives).toBe(true);
    expect(acceptances[1].level).toBe("direct");
    expect(acceptances[1].chapter_ids.length).toBeGreaterThan(0);
    expect(Object.values(out.final_ai_chars_by_chapter).reduce((n, ch)=>n+(ch["s-repeat"]??0),0)).toBe([...secondText].length);
    expect(out.coverage.missing_ids).toEqual([]);
  });

  it("attributes repeated acceptance events to their own chapters, not every marked chapter",()=>{
    const f=fixture();
    const before="인간이 처음부터 작성한 서론입니다. ".repeat(9);
    const middle="인간이 이어서 작성한 본론입니다. ".repeat(9);
    const after="인간이 마지막으로 작성한 결론입니다. ".repeat(9);
    const firstText="첫 번째 AI 수락입니다. ";
    const secondText="두 번째 AI 수락입니다. ";
    f.insert(before+middle+after,1);
    const firstPos=1+before.length;
    f.insert(firstText,firstPos,"s-repeat");
    const secondPos=firstPos+firstText.length+middle.length;
    f.insert(secondText,secondPos,"s-repeat");

    const out=chapterEvidence(f.events,[request("s-repeat",1,"accepted")],f.doc(),f.events.length);
    const acceptances=out.ledger.filter(e=>e.event_type==="ai_accept");
    expect(acceptances).toHaveLength(2);
    expect(acceptances[0]).toMatchObject({inserted_survives:true,level:"direct"});
    expect(acceptances[1]).toMatchObject({inserted_survives:true,level:"direct"});
    expect(acceptances[0].chapter_ids.length).toBeGreaterThan(0);
    expect(acceptances[1].chapter_ids.length).toBeGreaterThan(0);
    expect(acceptances[0].chapter_ids).not.toEqual(acceptances[1].chapter_ids);
    expect(acceptances[0].chapter_ids.some(id=>acceptances[1].chapter_ids.includes(id))).toBe(false);
    expect(Object.values(out.final_ai_chars_by_chapter).reduce((n,ch)=>n+(ch["s-repeat"]??0),0)).toBe([...firstText+secondText].length);
  });

  it("rejects event gaps, invalid event hashes, and unexplained AI acceptances",()=>{
    const f=fixture();f.insert("사람이 문장을 작성했습니다.",1);
    expect(()=>chapterEvidence(f.events,[],f.doc(),2)).toThrow("final_seq");
    const altered=[{...f.events[0],content_sha256:"incorrect"}];
    expect(()=>chapterEvidence(altered,[],f.doc(),1)).toThrow("event hash mismatch");
    const g=fixture();g.insert("AI 제안 문장.",1,"s1");
    expect(()=>chapterEvidence(g.events,[],g.doc(),1)).toThrow("lacks AI request");
  });
});

it("distinguishes modified candidate intervals, global requests and operational events",()=>{
  const f=fixture();f.insert("처음 쓴 문장을 고칩니다.",1);
  f.remove(3,5);f.event("focus");
  const out=chapterEvidence(f.events,[request("global",0)],f.doc(),f.events.length);
  expect(out.ledger.find(e=>e.evidence_id==="E:e1")?.level).toBe("candidate");
  expect(out.ledger.find(e=>e.evidence_id==="E:e2")?.level).toBe("unattributed");
  expect(out.ledger.find(e=>e.evidence_id==="E:e3")?.level).toBe("operational");
  expect(out.ledger.find(e=>e.evidence_id==="R:global")?.level).toBe("global");
  expect(out.ledger.find(e=>e.evidence_id==="E:e2")?.text_before).toBe("처음 쓴 문장을 고칩니다.");
});

it("preserves recorded request model and candidate fingerprints; never guesses unknown models",()=>{
  const f=fixture();f.insert("참가자가 쓴 문장.",1);
  const req=request("m",0);
  req.model_id="recorded-model-id";
  req.suggestion={suggestion_id:"m",button_id:"continue",stage:"sentence",output:"continue",original:"",proposed:"후보",proposed_sha256:sha256Text("후보"),base_seq:0,candidates:[{text:"후보",sha256:sha256Text("후보")}]};
  const out=chapterEvidence(f.events,[req,request("unknown",0)],f.doc(),1);
  expect(out.ledger.find(e=>e.evidence_id==="R:m")).toMatchObject({model_id:"recorded-model-id",candidate_sha256s:[sha256Text("후보")]});
  expect(out.ledger.find(e=>e.evidence_id==="R:unknown")?.model_id).toBeNull();
  req.suggestion.candidates![0].text="tampered";
  expect(()=>chapterEvidence(f.events,[req],f.doc(),1)).toThrow("candidate hash mismatch");
});

it("rejects omitted rejected-request records, duplicate requests and unsupported inline content",()=>{
  const f=fixture();f.insert("사람의 문장.",1);f.event("ai_reject",undefined,"rejected");
  expect(()=>chapterEvidence(f.events,[],f.doc(),2)).toThrow("lacks AI request");
  expect(()=>chapterEvidence(f.events,[request("rejected",1),request("rejected",1)],f.doc(),2)).toThrow("duplicate AI request");
  expect(()=>chapterManifest({type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"글"},{type:"hardBreak"}]}]},0)).toThrow("hardBreak");
});


it("binds frozen evidence to original event metadata even if a tampered event is rehashed",()=>{
  const f=fixture();f.insert("글과 출처를 보존합니다.",1);
  const original=chapterEvidence(f.events,[],f.doc(),1);
  const edited={...f.events[0],ts:"different timestamp"};
  edited.content_sha256=eventContentHash(edited);
  const changed=chapterEvidence([edited],[],f.doc(),1);
  expect(original.manifest_sha256).toBe(changed.manifest_sha256);
  expect(original.ledger[0].source_sha256).not.toBe(changed.ledger[0].source_sha256);
});


it("immutable request hash excludes mutable status",()=>{
  expect(chapterRequestSourceHash(request("stable",0,"pending"))).toBe(chapterRequestSourceHash(request("stable",0,"abandoned")));
});
it("immutable request hash ignores unknown future API fields",()=>{
  const original=request("stable",0);
  const extended={...original,future_field:{status:"later"},usage:{tokens:42}};
  expect(chapterRequestSourceHash(extended)).toBe(chapterRequestSourceHash(original));
  expect(chapterRequestSourceHash({...original,context:"different input"})).not.toBe(chapterRequestSourceHash(original));
});
it("v2 whole evidence stays stable when status or unknown response fields change",()=>{
  const f=fixture();f.insert("사람이 쓴 글입니다.",1);
  const original=request("stable",0,"pending");
  const first=chapterEvidence(f.events,[original],f.doc(),1);
  const later=chapterEvidence(f.events,[{...original,status:"abandoned",extra:"future"} as AiRecord],f.doc(),1);
  expect(first.schema).toBe("chapter-evidence-v2");
  expect(sha256Json(later)).toBe(sha256Json(first));
});
it("explicit v1 evidence reproduces the preserved legacy digest",()=>{
  const text="과거 기록을 그대로 보존합니다.";
  const doc=schema.nodeFromJSON({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]}).toJSON();
  const event={event_id:"legacy1",session_id:"s",seq:1,ts:"fixed",type:"human_input" as const,
    payload:{steps:[{stepType:"replace",from:1,to:1,slice:{content:[{type:"text",text}]}}],chars:{inserted:text.length,deleted:0}}};
  const evidence=chapterEvidence([{...event,content_sha256:eventContentHash(event)}],[],doc,1,"chapter-evidence-v1");
  expect(evidence.schema).toBe("chapter-evidence-v1");
  expect(sha256Json(evidence)).toBe("526f228430ad12be3e6b9c4aefe2fd3e8530845bf291866c3be4ab4d38bbadf2");
});

/**
 * Golden digests for a fixed multi-event session (accept, edit, undo, paste, reject, focus,
 * a multi-paragraph final document). Captured before chapterEvidence was split into
 * traceInsertions + linkEvidence; any change to the evidence bytes fails here.
 */
function goldenSession() {
  const f=fixture();
  const human="사람이 처음 쓴 문장입니다. 두 번째 생각을 이어서 적습니다. ".repeat(9);
  f.insert(human,1);
  const acceptAt=1+[...human].length;
  const ai="AI가 제안한 문장을 받아들였습니다. ";
  f.insert(ai,acceptAt,"g-accept");
  f.remove(acceptAt+2,acceptAt+4);
  const undoStep=new ReplaceStep(acceptAt+2,acceptAt+2,new Slice(Fragment.from(schema.text("제안",[schema.marks.prov.create({origin:"ai",suggestion_id:"g-accept",stage:"sentence",edited:false,after_ai:false})])),0,0));
  f.event("undo",undoStep);
  const pasted="붙여 넣은 사람의 문장입니다. ";
  f.event("paste_internal",new ReplaceStep(3,3,new Slice(Fragment.from(schema.text(pasted)),0,0)));
  f.event("ai_reject",undefined,"g-reject");
  f.event("focus");
  return f;
}
it("chapterEvidence keeps golden v1 and v2 digests for a multi-event session",()=>{
  const f=goldenSession();
  const reqs=[request("g-accept",1,"accepted"),request("g-reject",4)];
  reqs[1].context="문맥";
  const v2=chapterEvidence(f.events,reqs,f.doc(),f.events.length);
  const v1=chapterEvidence(f.events,reqs,f.doc(),f.events.length,"chapter-evidence-v1");
  expect(v2.manifest.chapters).toHaveLength(3);
  expect(v2.ledger.map(e=>[e.evidence_id,e.level,e.chapter_ids.join(",")])).toEqual([
    ["E:e1","candidate","C01,C02,C03"],["R:g-accept","candidate","C03"],["E:e2","candidate","C03"],
    ["E:e3","unattributed",""],["E:e4","direct","C03"],["R:g-reject","unattributed",""],
    ["E:e5","direct","C01"],["E:e6","unattributed",""],["E:e7","operational",""],
  ]);
  expect(sha256Json(v2)).toBe("970f465443d5c66288d5b4ed3f520cd0ede66b81c4e1475b1c60664b65f858b8");
  expect(sha256Json(v1)).toBe("38514bfea511380956b6b75037df078bccfaf78c435b2ea4618acdefb5c31f98");
});

/**
 * Shared segmentation fixture (written by test/gen-chapter-segmentation-cases.ts). The server's
 * Python port (app/chapter_segment.py) must give the same manifests from its byte-identical copy.
 */
describe("chapter segmentation parity fixture",()=>{
  const sdkCopy=readFileSync(new URL("./fixtures/chapter-segmentation-cases.json",import.meta.url));
  const serverCopy=readFileSync(new URL("../../../../server/backend/tests/fixtures/chapter-segmentation-cases.json",import.meta.url));
  const cases=JSON.parse(sdkCopy.toString("utf8")) as {name:string;doc:unknown;final_seq:number;expected_manifest:unknown}[];
  it("server copy is byte-identical",()=>{
    expect(sha256Text(serverCopy.toString("utf8"))).toBe(sha256Text(sdkCopy.toString("utf8")));
    expect(cases.length).toBeGreaterThanOrEqual(15);
  });
  it.each(cases.map(c=>[c.name,c] as const))("%s matches chapterManifest",(_name,c)=>{
    expect(chapterManifest(c.doc,c.final_seq)).toEqual(c.expected_manifest);
  });
});
