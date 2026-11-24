"use client";

import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import {
  CHAPTER_RUBRIC, type ChapterRatingValue, type ChapterResponse, type JudgeResults, type JudgeScoreView,
} from "@whomade/editor-sdk";

import { axisScorePosition, judgeAxisMarkers, JUDGE_TICKS } from "./judge-axis";
const status: Record<JudgeScoreView["status"], string> = {
  missing: "미실행", timeout: "평가 실패 (시간 초과)", failed: "평가 실패",
  invalid_response: "검증 실패", succeeded: "평가 확인 불가",
};

function ratingLabel(value: ChapterRatingValue | undefined) {
  if (value === "uncertain") return "판단 불가";
  if (value === "not_applicable") return "해당 없음";
  return value ? `${value}점` : "미기록";
}

function ScoreAxis({ label, self, calls, barDots }: {
  label: string;
  self: ChapterRatingValue | undefined;
  calls: { score?: ChapterRatingValue; status: JudgeScoreView["status"] }[];
  barDots: boolean;
}) {
  const machinePosition = calls.map(call => call.status === "succeeded" ? axisScorePosition(call.score) : null);
  const counts = new Map<number, number>();
  for (const [index, position] of machinePosition.entries()) {
    const score = calls[index].score;
    if (position !== null) {
      const value = Number(score);
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  const overlaps = [...counts].filter(([, count]) => count > 1).sort(([a], [b]) => a - b);
  const overlapLabel = overlaps.map(([score, count]) => `${score}점에 ${count}회 중첩`).join(", ");
  const selfPosition = axisScorePosition(self);
  const permissible = (value: ChapterRatingValue | undefined) =>
    axisScorePosition(value) !== null || value === "uncertain" || value === "not_applicable";
  const machineLabels = calls.map((call, i) =>
    `기계 평가 ${i + 1} · ${call.status === "succeeded" && permissible(call.score) ? ratingLabel(call.score) : status[call.status]}`);
  const selfLabel = self && !permissible(self) ? "평가 확인 불가" : ratingLabel(self);
  const marks = judgeAxisMarkers(self, calls.map(call => call.score));
  const exceptions = calls.flatMap((_, i) => machinePosition[i] === null ? [machineLabels[i]] : []);
  return <div className="jr-judge-dimension">
    <Heading level={4}>{label}</Heading>
    {barDots ? <div className="jr-judge-combined" role="img"
      aria-label={`${label}, AI의 영향. 나의 평가 ${selfLabel}. ${machineLabels.join(", ")}.${overlapLabel ? ` ${overlapLabel}.` : ""}`}>
      <div className="jr-judge-combined-track" aria-hidden="true">
        {JUDGE_TICKS.map(tick => <span key={tick} className="jr-judge-combined-tick"
          style={{ left: `${axisScorePosition(tick)}%` }}>{tick}</span>)}
        {selfPosition !== null && <span className="jr-judge-bar" data-score={self}
          style={{ width: `${selfPosition}%` }} />}
        {machinePosition.map((position, i) => position === null ? null :
          <span key={i} className="jr-judge-dot" data-score={calls[i].score} style={{ left: `${position}%` }} />)}
      </div>
      {overlaps.length > 0 && <div className="jr-judge-overlaps" aria-hidden="true">
        {overlaps.map(([score, count]) => <span key={score}>{score}점 ×{count}</span>)}
      </div>}
    </div> : <div className="jr-judge-axis" role="img"
      aria-label={`${label}, AI의 영향. 나의 평가 ${selfLabel}. ${machineLabels.join(", ")}.`}>
      {JUDGE_TICKS.map(tick => <div key={tick} className="jr-judge-column" aria-hidden="true" data-score={tick}>
        <span className="jr-judge-tick">{tick}</span>
        {marks.filter(mark => mark.score === tick).map(({slot, row}) =>
          <span key={slot} className={slot === 0 ? "jr-judge-self" : "jr-judge-machine"} data-slot={slot}
            style={{ gridRow: row }} />)}
      </div>)}
    </div>}
    {self && selfPosition === null && <p className="mt-hint">나의 평가 · {selfLabel}</p>}
    {exceptions.length > 0 && <p className="mt-hint">{exceptions.join(" / ")}</p>}
  </div>;
}

export function JudgeResultsPanel({ result, ratings }: {
  result: Extract<JudgeResults, { arm: "B" }>;
  ratings: ChapterResponse[];
}) {
  const barDots = result.status === "available" && result.presentation === "bar-dots-v1";
  return <Card padding={4} elevation="low">
    <section className="jr-judge-panel" aria-label="독립 기계 평가">
      <Heading level={2}>독립 기계 평가</Heading>
      <p>각 글뭉치에 대한 나의 평가와 기계가 독립적으로 네 번 판단한 결과입니다.</p>
      {result.status === "unavailable" ?
        <p role="status">이번 결과 화면에 공개된 기계 평가 기록이 없습니다.</p>
      : <>
        {result.is_demo && <p role="status">로컬 테스트용 응답입니다.</p>}
        <ul className="jr-judge-legend" aria-label="점수 표시 범례">
          <li><span className={barDots ? "jr-judge-bar-key" : "jr-judge-self"} aria-hidden="true" />{barDots ? "초록 막대" : "빨간 원"} · 나의 평가</li>
          <li><span className={barDots ? "jr-judge-dot-key" : "jr-judge-machine"} aria-hidden="true" />{barDots ? "검은 점" : "파란 마름모"} · 기계의 독립 평가 4회</li>
        </ul>
        {result.chapters.map((chapter, i) => {
          const self = ratings.find(answer => answer.chapter_id === chapter.chapter_id);
          return <section className="jr-judge-chapter" key={chapter.chapter_id} aria-label={`글뭉치 ${i + 1} 평가 비교`}>
            <Heading level={3}>글뭉치 {i + 1}</Heading>
            <div className="jr-judge-scale"><span>낮음</span><strong>AI의 영향</strong><span>높음</span></div>
            {CHAPTER_RUBRIC.map(axis => <ScoreAxis key={axis.id} label={axis.label} self={self?.ratings[axis.id]} barDots={barDots}
              calls={chapter.calls.map(call => ({
                score: call.ratings?.[axis.id],
                status: call.status,
              }))} />)}
          </section>;
        })}
        <p>기계의 판단은 작성 기록에 대한 독립적인 해석입니다. 객관적인 정답이나 최종 저자성 판정을 뜻하지 않습니다.</p>
      </>}
    </section>
  </Card>;
}
