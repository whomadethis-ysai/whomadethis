import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeAxisMarkers } from "../app/judge-axis";
import { judgeVisualCases } from "./judge-visual-fixture";

for (const [i, {self, machine}] of judgeVisualCases.flat().entries()) {
  test(`score-axis pattern ${i + 1} preserves the slot of every mark`, () => {
    const marks = judgeAxisMarkers(self, machine);
    assert.deepEqual(marks.map(mark => mark.score), [self, ...machine].filter(value => /^[1-5]$/.test(value)));
    assert.equal(new Set(marks.map(mark => mark.row)).size, marks.length);
    for (const {slot, row} of marks) assert.equal(row, [4, 2, 3, 5, 6][slot]);
  });
}

test("missing and invalid responses leave later slots in their assigned rows", () => {
  assert.deepEqual(judgeAxisMarkers("3", [undefined, undefined, "4", undefined]), [
    {slot:0, row:4, score:"3"}, {slot:3, row:5, score:"4"},
  ]);
});
