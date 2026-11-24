"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { HStack } from "@astryxdesign/core/HStack";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useState, type ReactNode } from "react";
import { download } from "../lib/exports";
import { AXES, progressLabel, rounded, scores, type Axis } from "../lib/labels";
import type { ChapterTrace, SessionDetail } from "../lib/types";
import { Bullets, DataTable, Facts, Note, Panel, Para, useDash } from "./ui";

/*
 * Session detail (local mode only): the vanilla detail(), chapterTrace() and copyrightDetail().
 * The hosted page never gets here (it shows the "local only" panel instead).
 */

const AXIS_KEYS = Object.keys(AXES) as Axis[];

/** Long text that keeps its line breaks and scrolls inside a muted box. */
function TextBox({ children, live }: { children: ReactNode; live?: boolean }) {
  return (
    <Card padding={3} variant="muted">
      <div className="dash-text" aria-live={live ? "polite" : undefined}>
        {children}
      </div>
    </Card>
  );
}

function Disclosure({ title, children, isOpen = false }: { title: string; children: ReactNode; isOpen?: boolean }) {
  return (
    <Collapsible defaultIsOpen={isOpen} trigger={<Text weight="semibold">{title}</Text>}>
      <VStack gap={2} paddingBlockStart={2}>
        {children}
      </VStack>
    </Collapsible>
  );
}

function Json({ value, title }: { value: unknown; title: string }) {
  return <CodeBlock code={JSON.stringify(value, null, 2)} language="json" title={title} maxHeight={360} isWrapped size="sm" />;
}

/** Step through one chapter's accumulated edits; AI-accepted text is shown in the accent colour. */
function ChapterReplay({ trace, reason }: { trace?: ChapterTrace; reason?: string }) {
  const [index, setIndex] = useState("0");
  if (!trace || trace.failure || trace.ambiguousSeq !== null)
    return (
      <Note>
        {trace?.ambiguousSeq
          ? `Seq ${trace.ambiguousSeq}의 글뭉치 경계를 확인할 수 없습니다. 원본 편집 기록을 확인하세요.`
          : reason || "글뭉치 Replay를 확인할 수 없습니다. 원본 편집 기록을 확인하세요."}
      </Note>
    );
  const turn = trace.turns[Number(index)];
  const parts = turn?.parts.filter((part) => part.text) ?? [];
  return (
    <Disclosure title="글뭉치 누적 Replay">
      <Selector
        label="글뭉치 Replay 시점"
        value={index}
        onChange={(value) => setIndex(value ?? "0")}
        options={trace.turns.map((t, i) => ({
          value: String(i),
          label:
            t.kind === "initial" ? "초기 상태" : `${t.kind === "ai" ? "AI 수락" : "사람 편집"} · Seq ${t.start_seq}–${t.end_seq}`,
        }))}
      />
      <TextBox live>
        {parts.length
          ? parts.map((part, i) =>
              part.ai ? (
                <Text key={i} color="accent" weight="medium">
                  {part.text}
                </Text>
              ) : (
                <span key={i}>{part.text}</span>
              ),
            )
          : "초기 상태"}
      </TextBox>
    </Disclosure>
  );
}

/** Final text plus a step-through of the saved edit frames. */
function EditReplay({ s }: { s: SessionDetail }) {
  const frames = s.replay ?? [];
  const [index, setIndex] = useState(0);
  const go = (value: number) => setIndex(Math.min(Math.max(value, 0), frames.length));
  const event = frames[index - 1];
  return (
    <Panel title="최종 글과 누적 편집">
      <TextBox>{s.final}</TextBox>
      <HStack gap={2} align="center" wrap="wrap">
        <Button size="sm" label="이전" isDisabled={index === 0} onClick={() => go(index - 1)} />
        <Button size="sm" label="다음" isDisabled={index === frames.length} onClick={() => go(index + 1)} />
        <Button size="sm" label="마지막" onClick={() => go(frames.length)} />
        <Text type="supporting" color="secondary">
          {event ? `Seq ${event.seq} · ${event.type}` : "초기 상태"}
        </Text>
      </HStack>
      <TextBox live>{event ? event.text : "초기 문서"}</TextBox>
    </Panel>
  );
}

function CopyrightDetail({ s }: { s: SessionDetail }) {
  const copyright = s.copyright!;
  const { analysis, cells, comparison, soloInstructions, formProbes, coderSheets } = copyright;
  const coder = new Map(s.coder.map((row) => [row.sentence, row]));
  const unfilled = (index: number) =>
    s.coderCoverage && !s.coderCoverage.sentenceIndices.includes(index) ? "행 누락" : "미입력";
  return (
    <Panel title="공식 저작권 연구 분석">
      <Facts
        entries={[
          ["기록 당시 분석", s.analysisVersion],
          ["현재 재분석", analysis.schema],
          ["과제 · 루브릭", s.taskVersion + " · " + s.rubricVersion],
          [
            "잠정 최소–최대",
            analysis.range
              ? `${rounded(100 * analysis.range.min_ratio)}–${rounded(100 * analysis.range.max_ratio)}%`
              : "분류할 문장 없음",
          ],
          ["K4 힌트", analysis.k4.k4_candidate ? "후보" : "조건 미충족"],
        ]}
      />
      <Note>연구용 잠정 계산입니다. 코더 판정과 등록 예상은 별도로 기록합니다.</Note>
      {s.taskText ? (
        <Disclosure title="기록된 과제 문구">
          <Para>{s.taskText}</Para>
          <Note>{s.taskHash || "과제 SHA-256 미기록"}</Note>
        </Disclosure>
      ) : null}
      <DataTable
        label="문장별 잠정 분류와 코더 입력"
        headers={["문장", "잠정 분류", "수정 근거", "코더 1", "코더 2"]}
        cols={{ 0: 360, 2: 160 }}
        rows={analysis.sentences.map((row) => [
          row.text,
          row.category,
          [...row.edits, ...(row.new_in_polish ? ["ai_new_in_polish"] : [])].join(", ") || "—",
          coder.get(row.index)?.coder1 ?? unfilled(row.index),
          coder.get(row.index)?.coder2 ?? unfilled(row.index),
        ])}
      />
      <Disclosure title="공식 설문 대응과 잠정 비교">
        <Json
          title="설문 대응"
          value={{
            cells,
            comparison,
            recordedPostChanges: Object.fromEntries(
              Object.entries(s.surveys?.post ?? {}).filter(([key]) => key.endsWith("_changed_computed") || key === "pct_sum"),
            ),
          }}
        />
      </Disclosure>
      {analysis.solo ? (
        <Disclosure title="AI 단독 초안과 인용 제거 감사">
          <Para>{analysis.solo.text}</Para>
          <Json
            title="겹침과 감사"
            value={{
              overlap: analysis.solo.overlap,
              subjectiveDifference: cells.solo_difference,
              quoteFilter: soloInstructions[analysis.solo.suggestion_id] ?? "감사 기록 부재",
              formProbe: formProbes[analysis.solo.suggestion_id] ?? "감사 기록 부재",
            }}
          />
        </Disclosure>
      ) : (
        <Para>확인된 AI 단독 초안이 없습니다.</Para>
      )}
      <HStack gap={2} wrap="wrap" className="dash-no-print">
        <Button
          label="공식 코더 입력 시트"
          onClick={() => download("copyright-sheet.csv", "text/csv;charset=utf-8", coderSheets.sentences)}
        />
        <Button
          label="공식 세션 요약 CSV"
          onClick={() => download("copyright-sessions.csv", "text/csv;charset=utf-8", coderSheets.sessions)}
        />
      </HStack>
    </Panel>
  );
}

export function Detail({ s }: { s: SessionDetail }) {
  const { report } = useDash();
  const exposure = s.exposure;
  const info = (
    <Panel title={"세션 " + s.sid}>
      <Facts
        entries={[
          ["가명", s.member],
          ["실험 · 프로토콜", s.experiment + " · " + s.protocol],
          ["역할 · A/B", s.role + " · " + (s.arm || "—")],
          ["변형", s.variant],
          ["채널", s.channel],
          ["화면 버전", s.ui],
          ["데이터 검증", report.labels[s.integrity]],
          ["완료 분류", progressLabel(s.progress)],
          ["Judge 실행", scores(s.mode)],
          ["Judge 게시", s.publicationEvidence?.published_at ?? (s.publication || "해당 없음")],
          ["RQ2 결과 검증", s.judgeError || "검증 오류 없음"],
          ["RQ1 배정·영수증 검증", s.judgeEnrollmentError || s.judgeReceiptError || "검증 오류 없음"],
          ["최초 표시 SHA-256", exposure?.display_sha256 ?? "미기록"],
          ["완료", s.ready ? "POST 완료" : s.reason],
          [
            "실제 공개",
            exposure
              ? `${exposure.confirmed_at ?? exposure.exposed_at ?? exposure.shown_at ?? exposure.created_at ?? "시각 미기록"} · ${exposure.status} · ${exposure.mode}`
              : "확인된 영수증 없음",
          ],
        ]}
      />
    </Panel>
  );
  if (s.integrity !== "AVAILABLE") return info;
  const surveyRows = (
    [
      ["PRE", s.surveys?.pre?.self_pct, s.surveys?.pre],
      ["POST", s.surveys?.post?.new_pct, s.surveys?.post],
    ] as const
  ).map(([stage, pct, row]) => [
    stage,
    pct ?? "—",
    row?.ai_pct ?? "—",
    row?.coauthor ?? "—",
    row?.author_claim ?? "—",
    row?.registration_guess ?? "—",
    row?.ownership ?? "—",
    row?.reason || "—",
    row?.reason_tags?.join(", ") ?? "—",
    row?.reason_other ?? "—",
  ].map(String));
  return (
    <>
      {info}
      <EditReplay s={s} />
      <Panel title="PRE / POST">
        <DataTable
          label="PRE / POST 설문"
          headers={["단계", "자기 기여율", "AI 체감 기여율", "공동저자", "저자 주장", "등록 예상", "소유감", "이유", "선택 이유", "기타 이유"]}
          cols={{ 7: 200, 8: 130, 9: 130 }}
          rows={surveyRows}
        />
      </Panel>
      {s.copyright ? <CopyrightDetail s={s} /> : s.copyrightError ? <Para>{s.copyrightError}</Para> : null}
      <Panel title="글뭉치 평가 및 판정 근거">
        {(s.chapters ?? []).map((ch, i) => {
          const calls = s.judge?.find((row) => row.chapter_id === ch.id)?.calls ?? [];
          return (
            <Card key={ch.id} padding={3}>
              <Disclosure title={ch.id + " · 글뭉치 " + (i + 1)} isOpen={i === 0}>
                <Para>{ch.text}</Para>
                <Para>{ownershipDirection(ch.answer)}</Para>
                {ch.sha ? <Note>{"응답 SHA-256 " + ch.sha}</Note> : null}
                <ChapterReplay trace={s.chapterReplay?.[ch.id]} reason={s.projectionError} />
                <DataTable
                  label={ch.id + " 평가"}
                  headers={["평가", "내용", "구성", "표현", "단어", "근거"]}
                  cols={{ 0: 130, 5: 360 }}
                  rows={[
                    ["사람", ...AXIS_KEYS.map((axis) => scores(ch.answer?.ratings?.[axis] ?? "—")), "자기평가 원본"],
                    ...calls.map((call) => [
                      `${call.model_id ?? call.model_key} #${call.repeat_index}`,
                      ...AXIS_KEYS.map((axis) => scores(call.judgment?.ratings?.[axis] ?? call.status)),
                      call.judgment ? (
                        <Bullets
                          key="r"
                          items={Object.entries(call.judgment.rationale).map(
                            ([axis, reason]) =>
                              `${AXES[axis as Axis] ?? axis} · ${reason.explanation}${reason.quote ? ` · ${reason.evidence_id} “${reason.quote}”` : ""}`,
                          )}
                        />
                      ) : (
                        scores(call.status)
                      ),
                    ]),
                  ]}
                />
              </Disclosure>
            </Card>
          );
        })}
      </Panel>
      <Panel title="원본 기록과 감사">
        <Disclosure title="이벤트, AI 요청 및 감사 결과">
          <Json
            title="원본 기록"
            value={{ hashes: s.hashes, events: s.events, requests: s.requests, audit: s.audit, files: s.sources }}
          />
        </Disclosure>
      </Panel>
    </>
  );
}

function ownershipDirection(answer: { ownership?: string | number; rubric_version?: string; reason?: string } | null | undefined) {
  if (!answer || answer.ownership == null) return "소유감 미기록";
  const raw = Number(answer.ownership);
  if (!Number.isInteger(raw) || raw < 1 || raw > 5) return "소유감 검증 필요";
  if (!answer.rubric_version) return `소유감 원점수 ${raw} · 루브릭 방향 미기록`;
  const inverse = answer.rubric_version === "chapter-contribution-ownership-inverse-v2";
  const rawDirection = inverse ? "1=나, 5=AI" : "1=내 글 같지 않음, 5=내 글 같음";
  const normalized = inverse ? 6 - raw : raw;
  return `소유감 원점수 ${answer.ownership} (${rawDirection}) · 분석용 ${normalized} (높을수록 내 글 같음) · ${answer.rubric_version} · ${answer.reason ?? "—"}`;
}
