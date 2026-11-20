/**
 * Writes test/fixtures/chapter-segmentation-cases.json from the TS chapterManifest and copies it
 * byte-identically to server/backend/tests/fixtures/. The Python port (server
 * app/chapter_segment.py) must reproduce every expected_manifest.
 *
 * Run from editor/ after changing chapterManifest:
 *   pnpm exec tsx packages/editor-sdk/test/gen-chapter-segmentation-cases.ts
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chapterManifest } from "../src/chapter-analysis";
import { editorSchema } from "../src/schema";

type Run = string | {text: string; ai?: string};
const prov = (ai?: string) => ({type: "prov", attrs: {origin: ai ? "ai" : "human", suggestion_id: ai ?? null, stage: ai ? "sentence" : null, edited: false, after_ai: false}});
/** One paragraph per entry; a paragraph is a list of text runs (an empty list is an empty paragraph). */
function doc(paragraphs: Run[][]) {
  const raw = {type: "doc", content: paragraphs.map((runs) => runs.length
    ? {type: "paragraph", content: runs.map((r) => typeof r === "string"
      ? {type: "text", text: r, marks: [prov()]}
      : {type: "text", text: r.text, marks: [prov(r.ai)]})}
    : {type: "paragraph"})};
  // Store the editor's own JSON form, which is what the server keeps as the final document.
  return editorSchema().nodeFromJSON(raw).toJSON();
}
const p = (...runs: Run[]) => runs;
/** n code points of filler without sentence punctuation. */
const fill = (n: number, ch = "가") => ch.repeat(n);
/** A sentence of exactly n code points ending with ". " (n >= 3). */
const sentence = (n: number, ch = "가") => fill(n - 2, ch) + ". ";

const cases: {name: string; doc: unknown; final_seq: number}[] = [
  // Target count = round-half-up(total / 130), clamped 1..5.
  {name: "455cp-3.5-rounds-up-to-4", doc: doc([p(sentence(91) + sentence(91) + sentence(91) + sentence(91) + fill(91))]), final_seq: 7},
  {name: "585cp-4.5-rounds-up-to-5-not-bankers", doc: doc([p(sentence(117).repeat(4) + fill(117, "나"))]), final_seq: 12},
  {name: "325cp-2.5-rounds-up-to-3-not-bankers", doc: doc([p(sentence(65) + sentence(65) + sentence(65) + sentence(65) + fill(65))]), final_seq: 3},
  {name: "195cp-1.5-rounds-up-to-2", doc: doc([p(sentence(65) + sentence(65) + fill(65))]), final_seq: 1},
  {name: "65cp-0.5-clamps-to-1", doc: doc([p(sentence(30) + fill(35))]), final_seq: 0},
  {name: "64cp-below-half-still-1", doc: doc([p(fill(64))]), final_seq: 2},
  {name: "over-5-targets-clamps-to-5", doc: doc([p(sentence(100).repeat(9))]), final_seq: 9},
  {name: "single-paragraph-without-punctuation", doc: doc([p(fill(400, "다"))]), final_seq: 4},
  {name: "korean-fullwidth-punctuation-and-closing-quotes",
    doc: doc([p(`그는 "${fill(80)}。” ` + `${fill(80, "나")}！’ ` + `${fill(80, "다")}？) ` + `${fill(80, "라")}] ` + fill(60, "마"))]), final_seq: 5},
  {name: "ellipsis-and-mixed-runs", doc: doc([p(`${fill(70)}... ${fill(70, "나")}?! ${fill(70, "다")}!!! ${fill(70, "라")}.`)]), final_seq: 6},
  {name: "punctuation-at-end-of-string", doc: doc([p(sentence(150) + fill(148, "나") + "?")]), final_seq: 2},
  {name: "nbsp-ideographic-space-bom-split-like-js",
    doc: doc([p(`${fill(70)}. ${fill(70, "나")}.　${fill(70, "다")}.﻿${fill(70, "라")}. ${fill(70, "마")}. 끝`)]), final_seq: 3},
  {name: "bom-after-period-splits-like-js", doc: doc([p(`${fill(100)}.\ufeff${fill(100, "나")}`)]), final_seq: 1},
  {name: "info-separators-and-nel-do-not-split-like-js",
    doc: doc([p(`${fill(90)}.\u001c${fill(90, "나")}.\u001f${fill(90, "다")}.\u0085${fill(90, "라")}`)]), final_seq: 3},
  {name: "ascii-whitespace-runs-tab-vt-ff", doc: doc([p(`${fill(85)}.\t\t${fill(85, "나")}.\u000b${fill(85, "다")}.\u000c ${fill(85, "라")}`)]), final_seq: 1},
  {name: "emoji-and-astral-utf16-offsets",
    doc: doc([p(`${"😄".repeat(60)}. ${"𝒜".repeat(60)}! ${"가😄".repeat(40)}`), p("👩‍👩‍👧 가족. " + fill(120, "나"))]), final_seq: 8},
  {name: "empty-paragraphs-between-text", doc: doc([p(), p(sentence(140) + fill(100)), p(), p(), p(sentence(120, "나") + fill(60, "다")), p()]), final_seq: 4},
  {name: "paragraph-count-reaches-target-whole-paragraphs",
    doc: doc([p(sentence(100) + sentence(50)), p(fill(140, "나")), p(fill(20, "다") + ". " + fill(100, "다"))]), final_seq: 3},
  {name: "fewer-atoms-than-target", doc: doc([p(fill(300) + ". " + fill(200, "나"))]), final_seq: 2},
  // Candidate groups under 30cp take the 2000 penalty inside the DP.
  {name: "short-sentence-atoms-under-30cp",
    doc: doc([p(sentence(10) + sentence(120, "나") + sentence(10, "다") + sentence(120, "라") + sentence(10, "마"))]), final_seq: 5},
  // [80][160] and [160][80] cost the same; strict < keeps the first split found.
  {name: "exact-dp-tie-keeps-first-split", doc: doc([p(sentence(80) + sentence(80, "나") + sentence(80, "다"))]), final_seq: 2},
  {name: "near-tie-unequal-sentences", doc: doc([p(sentence(60) + sentence(70, "나") + sentence(60, "다") + sentence(70, "라"))]), final_seq: 2},
  {name: "multiple-text-runs-and-ai-marks-in-one-paragraph",
    doc: doc([p(sentence(60), {text: sentence(70, "나"), ai: "s1"}, fill(40, "다")), p({text: fill(100, "라") + "!", ai: "s2"}, " 끝.")]), final_seq: 11},
  {name: "four-paragraphs-five-target-uses-sentences",
    doc: doc([p(sentence(160)), p(sentence(160, "나")), p(sentence(160, "다")), p(sentence(160, "라") + fill(20, "마"))]), final_seq: 6},
];

const out = cases.map((c) => ({name: c.name, doc: c.doc, final_seq: c.final_seq, expected_manifest: chapterManifest(c.doc, c.final_seq)}));
const text = JSON.stringify(out, null, 1) + "\n";
const here = dirname(fileURLToPath(import.meta.url));
const sdkCopy = join(here, "fixtures", "chapter-segmentation-cases.json");
const serverCopy = join(here, "..", "..", "..", "..", "server", "backend", "tests", "fixtures", "chapter-segmentation-cases.json");
writeFileSync(sdkCopy, text);
writeFileSync(serverCopy, text);
for (const c of out) console.log(c.name, c.expected_manifest.chapters.length, c.expected_manifest.chapters.map((ch) => ch.length_cp).join("/"));
