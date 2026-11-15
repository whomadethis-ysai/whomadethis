import {describe, it, expect} from "vitest";
import {adoptionTargets, validAdoption, validKeywordSeed} from "./adoption";
import type {CowriteEvent} from "./types";

describe("adoption protocol", () => {
  it("samples acceptances evenly with endpoints and excludes no-ops", () => {
    const events=Array.from({length:11},(_,i)=>({session_id:"s",ts:"2026-11-13T00:00:00Z",content_sha256:"hash",seq:i+1,event_id:String(i+1),type:"ai_accept",payload:{steps:[{}],chars:{inserted:1}}} as CowriteEvent));
    expect(adoptionTargets(events).map(t=>t.seq)).toEqual([1,3,6,8,11]);
    expect(adoptionTargets([])).toEqual([]);
    expect(adoptionTargets([{...events[0],type:"human_input"},{...events[0],payload:{steps:[]}}])).toEqual([]);
  });
  it("keeps four ordinal ratings separate from ownership and missingness", () => {
    const body={seq:1,event_id:"e",rubric_version:"adoption-v1",ratings:{content:"1",structure:"5",expression:"uncertain",word:"not_applicable"},ownership:3,reason:"내 뜻"};
    expect(validAdoption(body)).toBe(true);
    for(const ownership of [0,6,true,1.5]) expect(validAdoption({...body,ownership})).toBe(false);
    expect(validAdoption({...body,ratings:{...body.ratings,content:1}})).toBe(false);
    expect(validAdoption({...body,reason:" "})).toBe(false);
    expect(validAdoption({...body,extra:1})).toBe(false);
  });
  it("requires a versioned seed and distinct nonblank keywords", () => {
    const seed={protocol:"keyword-adoption-v1",question:"경험?",keywords:["바다","변화"],intent:"작은 순간"};
    expect(validKeywordSeed(seed)).toBe(true);
    for(const keywords of [[],["a"," a "],[" "],Array(9).fill("a")]) expect(validKeywordSeed({...seed,keywords})).toBe(false);
  });
});

it("ends episodes at the next recorded request base, or submission, including deleted proposals", () => {
  const ev=(seq:number):CowriteEvent => ({seq,event_id:String(seq),session_id:"s",ts:"t",content_sha256:"h",type:"ai_accept",payload:{steps:[{}],chars:{inserted:3}}});
  const events=[ev(2),{...ev(4),type:"human_input" as const,payload:{steps:[{}],chars:{inserted:0,deleted:3}}},ev(8)];
  expect(adoptionTargets(events,[{base_seq:0},{base_seq:5},{base_seq:6}],12).map(t=>t.end_seq)).toEqual([5,12]);
  expect(adoptionTargets(events).every(t=>t.end_seq===undefined)).toBe(true);
  expect(adoptionTargets(events,[{base_seq:2}],12)[0].end_seq).toBe(2);
});

it("ignores a request past finalSeq instead of throwing (the server flags it)", () => {
  const ev=(seq:number):CowriteEvent => ({seq,event_id:String(seq),session_id:"s",ts:"t",content_sha256:"h",type:"ai_accept",payload:{steps:[{}],chars:{inserted:3}}});
  expect(adoptionTargets([ev(2)],[{base_seq:9}],5)[0].end_seq).toBe(5);
  expect(adoptionTargets([ev(2)],[{base_seq:3},{base_seq:9}],5)[0].end_seq).toBe(3);
});
