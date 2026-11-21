import { describe, expect, it } from "vitest";
import { Transform } from "@tiptap/pm/transform";
import { buildChapterReplay } from "../src/chapter-replay";
import { chapterManifest } from "../src/chapter-analysis";
import { editorSchema, INITIAL_DOC } from "../src/schema";
import type { AiRecord, CowriteEvent } from "../src/types";

describe("Chapter replay",()=>{
  it("keeps other unedited AI words blue after a single-word human edit",()=>{
    const schema=editorSchema();
    const human=schema.marks.prov.create({origin:"human"});
    const ai=schema.marks.prov.create({origin:"ai",suggestion_id:"ai-1",stage:"sentence"});
    let doc=schema.nodeFromJSON(INITIAL_DOC);
    const events:CowriteEvent[]=[];
    function change(type:"human_input"|"ai_accept", tr:Transform, chosen=false){
      doc=tr.doc;
      events.push({event_id:`e-${events.length+1}`,session_id:"s",seq:events.length+1,
        ts:"2026-11-21T00:00:00Z",type,
        payload:{steps:tr.steps.map(s=>s.toJSON()),...(chosen?{suggestion_id:"ai-1",candidate_index:0}:{})},
        content_sha256:"synthetic"});
    }
    change("human_input",new Transform(doc).insert(1,schema.text("사람 ",[human])));
    const suggested="AI는 새로운 생각을 제시한다.";
    change("ai_accept",new Transform(doc).insert(doc.content.size-1,schema.text(suggested,[ai])),true);
    const offset=doc.textContent.indexOf("새로운");
    expect(offset).toBeGreaterThan(0);
    change("human_input",new Transform(doc).replaceWith(1+offset,1+offset+"새로운".length,schema.text("다른",[human])));
    const req:AiRecord={suggestion_id:"ai-1",model_id:"mock",button_id:"continue",stage:"sentence",
      output:"continue",status:"accepted",base_seq:1,started_at:"2026-11-21T00:00:00Z",resolved_seq:2,context:"",
      suggestion:{suggestion_id:"ai-1",button_id:"continue",stage:"sentence",output:"continue",
        original:"",proposed:suggested,proposed_sha256:"synthetic",base_seq:1,candidates:[{text:suggested,sha256:"synthetic"}]}};
    const manifest=chapterManifest(doc.toJSON(),events.length);
    const turns=buildChapterReplay(events,INITIAL_DOC,[req],manifest)[manifest.chapters[0].chapter_id];
    expect(turns.map(t=>t.kind)).toEqual(["human","ai","human"]);
    expect(turns.at(-1)?.text).toBe(doc.textContent);
    const last=turns.at(-1)!;
    expect(last.parts.filter(x=>x.ai).map(x=>x.text).join("")).toContain("생각을");
    expect(last.parts.filter(x=>x.ai).map(x=>x.text).join("")).not.toContain("다른");
    expect(last.parts.filter(x=>!x.ai).map(x=>x.text).join("")).toContain("다른");
  });
});
