"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { CHAPTER_RUBRIC, judgeScoreDifference, type ChapterResponse, type JudgeResults } from "@whomade/editor-sdk";

const model = { nova: "Nova 2 Lite", deepseek: "DeepSeek V3.2" };
const status = { missing: "미완료", timeout: "시간 초과", failed: "호출 실패", invalid_response: "검증 오류", succeeded: "완료" };
const rating = (value: string) => value === "uncertain" ? "판단 불가" : value === "not_applicable" ? "해당 없음" : value;

export function JudgeResultsPanel({ result, ratings, onRetry }: {
  result: Extract<JudgeResults, { arm: "B" }>;
  ratings: ChapterResponse[];
  onRetry(): void;
}) {
  return <Card padding={6} elevation="low">
    <section aria-label="독립 기계 평가">
      <Heading level={2}>독립 기계 평가</Heading>
      <p>AI 영향에 대한 모델의 판단입니다. 점수는 객관적 저자성을 뜻하지 않습니다.</p>
      {result.status === "unavailable" ? <>
        <p role="status">공개할 수 있는 평가 기록이 아직 없습니다.</p>
        <Button label="평가 다시 확인" onClick={onRetry} />
      </> : <>
        {result.mode === "mock" && <p role="status">로컬 테스트용 응답입니다.</p>}
        {result.chapters.map(chapter => {
          const self = ratings.find(answer => answer.chapter_id === chapter.chapter_id);
          return <Collapsible key={chapter.chapter_id} trigger={`글뭉치 ${chapter.chapter_id} 평가`}>
            {CHAPTER_RUBRIC.map(axis => {
              const scores = chapter.calls.map(call => call.judgment?.ratings[axis.id]);
              const differences = [judgeScoreDifference(scores[0], scores[1]), judgeScoreDifference(scores[2], scores[3])];
              const between = scores.slice(0, 2).flatMap(a => scores.slice(2).map(b => judgeScoreDifference(a, b)))
                .filter((n): n is number => n !== null);
              return <section key={axis.id}>
                <Heading level={3}>{axis.label}</Heading>
                <p>내 평가 {self ? rating(self.ratings[axis.id]) : "미기록"}</p>
                <ul>{chapter.calls.map(call => {
                  const why = call.judgment?.rationale[axis.id];
                  return <li key={`${call.model_key}-${call.repeat_index}`}>
                    <strong>{model[call.model_key]} {call.repeat_index}</strong>
                    {call.judgment ? <>
                      <p>{rating(call.judgment.ratings[axis.id])} · {why?.explanation}</p>
                      {why?.quote && <blockquote style={{overflowWrap:"anywhere"}}>{why.quote} ({why.evidence_id})</blockquote>}
                    </> : <p>{status[call.status]}</p>}
                  </li>;
                })}</ul>
                <p>반복 점수 차이(1회 − 2회) Nova {differences[0] ?? "비교 불가"}, DeepSeek {differences[1] ?? "비교 불가"}</p>
                <p>모델 간 점수 차이(Nova − DeepSeek) {between.length ? between.join(", ") : "비교 불가"}</p>
              </section>;
            })}
          </Collapsible>;
        })}
      </>}
    </section>
  </Card>;
}
