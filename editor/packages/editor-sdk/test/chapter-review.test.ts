import {describe,expect,it} from "vitest";
import {CHAPTER_OPTIONS,CHAPTER_RUBRIC} from "../src/chapter-review";
import {chapterManifest} from "../src/chapter-analysis";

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
