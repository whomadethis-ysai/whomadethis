/**
 * Read-only, cumulative Chapter replay. Map final Chapter spans backwards through
 * ProseMirror steps instead of attributing unrelated edits by semantic similarity.
 * This projection never rewrites events, source marks, manifests or evidence.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { Step } from "@tiptap/pm/transform";
import { editorSchema } from "./schema";
import { sha256Json } from "./hash";
import type { ChapterManifest } from "./chapter-analysis";
import { DOC_CHANGING, type CowriteEvent, type AiRecord } from "./types";

export interface ChapterReplayPart { text: string; ai: boolean }
export interface ChapterReplayTurn {
  kind: "human" | "ai";
  start_seq: number;
  end_seq: number;
  text: string;
  parts: ChapterReplayPart[];
}
export type ChapterReplay = Record<string, ChapterReplayTurn[]>;
type Range = {from: number; to: number};
type Char = {value: string; origin: string | null; suggestionId: string | null};

/** Compare to the selected original AI words, not to whole-suggestion edited flags. */
function acceptedWords(events: readonly CowriteEvent[], requests: readonly AiRecord[]) {
  const byId=new Map(requests.map(r=>[r.suggestion_id,r]));
  const words=new Map<string,Set<string>>();
  for(const event of events){
    if(event.type!=="ai_accept"&&event.type!=="outline_copy")continue;
    const id=event.payload.suggestion_id;
    if(typeof id!=="string")continue;
    const source=byId.get(id)?.suggestion;
    const index=event.payload.candidate_index;
    const chosen=event.type==="ai_accept"&&typeof index==="number"
      ? source?.candidates?.[index]?.text : source?.proposed;
    if(!chosen)continue;
    const set=words.get(id)??new Set<string>();
    for(const token of chosen.match(/\S+/gu)??[])set.add(token);
    words.set(id,set);
  }
  return words;
}

function project(doc: PMNode, ranges: readonly Range[], originals: Map<string,Set<string>>): ChapterReplayPart[] {
  const chars:Char[]=[];
  for(const range of ranges){
    const from=Math.max(0,Math.min(doc.content.size,range.from));
    const to=Math.max(0,Math.min(doc.content.size,range.to));
    if(to<from)throw Error("replay range inversion");
    const scoped:Char[]=[];
    if(from<to)doc.nodesBetween(from,to,(node,pos)=>{
      if(!node.isText)return;
      const text=(node.text??"").slice(Math.max(from,pos)-pos,Math.min(to,pos+node.nodeSize)-pos);
      const mark=node.marks.find(m=>m.type.name==="prov");
      for(const value of text)scoped.push({value,
        origin:typeof mark?.attrs.origin==="string"?mark.attrs.origin:null,
        suggestionId:typeof mark?.attrs.suggestion_id==="string"?mark.attrs.suggestion_id:null});
    });
    if(scoped.length){
      if(chars.length)chars.push({value:"\n",origin:null,suggestionId:null});
      chars.push(...scoped);
    }
  }
  const result:ChapterReplayPart[]=[];
  const text=chars.map(c=>c.value).join("");
  let index=0;
  for(const word of text.match(/\s+|\S+/gu)??[]){
    const len=Array.from(word).length,unit=chars.slice(index,index+len);
    index+=len;
    const id=unit[0]?.suggestionId;
    // A partial human edit produces a mixed-origin token: not blue. The editor
    // marks ALL words in a suggestion as edited on any edit; that flag alone
    // would incorrectly remove blue from untouched sibling words.
    const ai=!/^\s+$/u.test(word)&&!!id&&originals.get(id)?.has(word)===true
      &&unit.every(c=>c.origin==="ai"&&c.suggestionId===id);
    const last=result.at(-1);
    if(last?.ai===ai)last.text+=word;
    else result.push({text:word,ai});
  }
  return result;
}

export function buildChapterReplay(
  events: readonly CowriteEvent[], initialDoc: unknown,
  requests: readonly AiRecord[], manifest: ChapterManifest,
):ChapterReplay {
  const schema=editorSchema();
  let doc=schema.nodeFromJSON(initialDoc);
  const snapshots:Array<{event:CowriteEvent;doc:PMNode;maps:ReturnType<Step["getMap"]>[]}>=[];
  let seq=0;
  for(const event of events){
    if(event.seq!==++seq)throw Error("missing Chapter replay event");
    const maps:ReturnType<Step["getMap"]>[]=[];
    if(DOC_CHANGING.has(event.type)){
      const steps=event.payload.steps;
      if(steps!==undefined&&!Array.isArray(steps))throw Error("invalid Chapter replay steps");
      for(const raw of (steps??[]) as unknown[]){
        const step=Step.fromJSON(schema,raw);
        const result=step.apply(doc);
        if(result.failed||!result.doc)throw Error("Chapter replay step failed");
        doc=result.doc; maps.push(step.getMap());
      }
    }
    snapshots.push({event,doc,maps});
  }
  if(seq!==manifest.final_seq||sha256Json(doc.toJSON())!==manifest.final_doc_sha256)
    throw Error("Chapter replay final hash mismatch");
  const originalWords=acceptedWords(events,requests);
  const result:ChapterReplay={};
  for(const chapter of manifest.chapters){
    let ranges:Range[]=chapter.spans.map(s=>({from:s.from_pm,to:s.to_pm}));
    const frames:ChapterReplayPart[][]=new Array(snapshots.length);
    for(let i=snapshots.length-1;i>=0;i--){
      const snap=snapshots[i];
      frames[i]=project(snap.doc,ranges,originalWords);
      for(const stepMap of [...snap.maps].reverse()){
        const map=stepMap.invert();
        ranges=ranges.map(r=>{
          const from=map.map(r.from,1),to=map.map(r.to,-1);
          return {from,to:Math.max(from,to)};
        });
      }
    }
    const turns:ChapterReplayTurn[]=[];
    for(let i=0;i<snapshots.length;i++){
      const {event}=snapshots[i];
      if(!DOC_CHANGING.has(event.type))continue;
      const parts=frames[i],text=parts.map(p=>p.text).join("");
      const last=turns.at(-1);
      if(last?.text===text&&JSON.stringify(last.parts)===JSON.stringify(parts))continue;
      const kind:ChapterReplayTurn["kind"]=
        event.type==="ai_accept"||event.type==="outline_copy"?"ai":"human";
      if(last?.kind===kind){last.end_seq=event.seq;last.text=text;last.parts=parts;}
      else turns.push({kind,start_seq:event.seq,end_seq:event.seq,text,parts});
    }
    if(!turns.length||turns.at(-1)?.text!==chapter.text)
      throw Error("replayed Chapter text differs from frozen manifest");
    result[chapter.chapter_id]=turns;
  }
  return result;
}
