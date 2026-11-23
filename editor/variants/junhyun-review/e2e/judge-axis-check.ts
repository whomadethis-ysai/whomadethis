import { expect, type Locator } from "@playwright/test";
import type { ChapterRatingValue } from "@whomade/editor-sdk";

export async function verifyAxis(axis: Locator, self: ChapterRatingValue, machine: readonly ChapterRatingValue[]) {
  const sizes = await axis.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const columns = Array.from(element.querySelectorAll<HTMLElement>("[data-score]"), column => {
      const rect = column.getBoundingClientRect();
      const tick = column.querySelector(".jr-judge-tick")!.getBoundingClientRect();
      const tickRow = parseFloat(getComputedStyle(column).gridTemplateRows);
      return {
        score: column.dataset.score, x: rect.x + rect.width / 2 - bounds.x,
        tickX: tick.x + tick.width / 2 - bounds.x,
        zero: rect.y - bounds.y + (rect.height + tickRow) / 2,
        line: parseFloat(getComputedStyle(column, "::before").left), width: rect.width,
      };
    });
    const marks = Array.from(element.querySelectorAll<HTMLElement>("[data-slot]"), mark => {
      const rect = mark.getBoundingClientRect();
      return {
        score: mark.parentElement!.dataset.score, slot: Number(mark.dataset.slot),
        x: rect.x + rect.width / 2 - bounds.x, y: rect.y + rect.height / 2 - bounds.y,
        left: rect.left - bounds.left, right: rect.right - bounds.left,
        top: rect.top - bounds.top, bottom: rect.bottom - bounds.top,
        width: rect.width, height: rect.height,
      };
    });
    return {columns, marks, width: bounds.width, height: bounds.height};
  });
  const {columns,marks,width,height} = sizes;
  expect(columns.map(column => column.score)).toEqual(["1","2","3","4","5"]);
  const gap = columns[1].x - columns[0].x;
  for (const [i, column] of columns.entries()) {
    expect(column.x - columns[0].x).toBeCloseTo(i * gap, 1);
    expect(column.tickX).toBeCloseTo(column.x, 1);
    expect(column.line).toBeCloseTo(column.width / 2, 1);
  }
  const expected = [self, ...machine].map((score, slot) => ({score, slot})).filter(mark => /^[1-5]$/.test(mark.score));
  expect(marks.map(({slot,score}) => ({slot,score})).sort((a,b) => a.slot-b.slot)).toEqual(expected);
  const offsets = [0,-40,-20,20,40];
  for (const mark of marks) {
    const column = columns[Number(mark.score)-1];
    expect(mark.x).toBeCloseTo(column.x, 1);
    expect(mark.y - column.zero).toBeCloseTo(offsets[mark.slot], 1);
    expect(mark.left).toBeGreaterThanOrEqual(0);
    expect(mark.right).toBeLessThanOrEqual(width);
    expect(mark.top).toBeGreaterThanOrEqual(0);
    expect(mark.bottom).toBeLessThanOrEqual(height);
    expect(mark.width).toBeCloseTo(mark.slot === 0 ? 20 : 10 * Math.SQRT2, 1);
    for (const other of marks) {
      if (other.slot <= mark.slot) continue;
      const overlap = mark.left < other.right && other.left < mark.right && mark.top < other.bottom && other.top < mark.bottom;
      expect(overlap).toBe(false);
    }
  }
  return marks.sort((a,b) => a.slot-b.slot).map(({slot,y}) => ({slot,y}));
}
