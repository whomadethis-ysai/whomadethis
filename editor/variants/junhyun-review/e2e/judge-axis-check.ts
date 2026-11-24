import { expect, type Locator } from "@playwright/test";
import type { ChapterRatingValue } from "@whomade/editor-sdk";

export async function verifyAxis(axis: Locator, self: ChapterRatingValue, machine: readonly ChapterRatingValue[]) {
  const valid = (value: unknown) => Number.isFinite(Number(value)) && Number(value) >= 1 && Number(value) <= 5;
  const dots = machine.filter(valid);
  const overlaps = [...new Set(dots)].filter(score => dots.filter(value => value === score).length > 1);
  const result = await axis.evaluate(element => {
    const track = element.querySelector(".jr-judge-combined-track")!.getBoundingClientRect();
    // End-point dots intentionally straddle the track. Their enclosing dimension reserves
    // the inline margin that keeps the full dot visible on both mobile and desktop.
    const dimension = element.closest(".jr-judge-dimension")!.getBoundingClientRect();
    const left = Math.max(0, dimension.left);
    const right = Math.min(window.innerWidth, dimension.right);
    const marks = Array.from(element.querySelectorAll<HTMLElement>(".jr-judge-dot"), dot => {
      const rect = dot.getBoundingClientRect();
      return {score:dot.dataset.score, x:(rect.x + rect.width / 2 - track.x) / track.width, y:rect.y, inside:
        rect.x >= left && rect.right <= right};
    });
    return {marks, self:element.querySelector<HTMLElement>(".jr-judge-bar")?.dataset.score,
      labels:Array.from(element.querySelectorAll(".jr-judge-overlaps span"), span => span.textContent)};
  });
  expect(result.self).toBe(valid(self) ? self : undefined);
  expect(result.marks.map(mark => mark.score)).toEqual(dots);
  for (const mark of result.marks) {
    expect(mark.x).toBeCloseTo((Number(mark.score) - 1) / 4);
    expect(mark.y).toBeCloseTo(result.marks[0].y);
    expect(mark.inside).toBe(true);
  }
  expect(result.labels).toEqual(overlaps.sort((a,b) => Number(a)-Number(b)).map(score =>
    `${score}점 ×${dots.filter(value => value === score).length}`));
  return {scores: dots, labels:result.labels};
}
