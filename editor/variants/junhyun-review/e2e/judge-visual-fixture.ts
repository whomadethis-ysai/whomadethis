import type { ChapterRatingValue } from "@whomade/editor-sdk";

type AxisCase = { axis: string; self: ChapterRatingValue; machine: readonly ChapterRatingValue[] };

export const judgeVisualCases = [
  [
    {axis:"핵심 내용", self:"2", machine:["4","4","4","4"]},
    {axis:"전개·구성", self:"3", machine:["3","3","3","3"]},
    {axis:"표현", self:"3", machine:["2","2","4","4"]},
    {axis:"단어 선택", self:"4", machine:["1","2","3","5"]},
  ],
  [
    {axis:"핵심 내용", self:"4", machine:["3","4","4","5"]},
    {axis:"전개·구성", self:"3", machine:["2","uncertain","4","not_applicable"]},
    {axis:"표현", self:"uncertain", machine:["2","3","4","5"]},
    {axis:"단어 선택", self:"not_applicable", machine:["5","4","3","2"]},
  ],
] as const satisfies readonly (readonly AxisCase[])[];
