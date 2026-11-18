"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Table, TableBody, TableCell, TableHeaderCell, TableRow } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ProvenanceLegend,
  ProvenanceText,
  VerificationBadge,
  api,
  editorSchema,
  markOnce,
  replay,
  provenanceCounts,
  survey,
  type AiRecord,
  type CowriteEvent,
  type Metrics,
  type Stage,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";
import { HighlightedDoc, PromptCounts, SourceSummary, Timeline, buttonLabels } from "./Hallmark";
import { buildTimeline, docParagraphs } from "./provenance";
import { variantHooks } from "./hooks";
import { ColumnPage, Header, Loading } from "./ui";

const STAGE_LABEL: Record<Stage, string> = {
  idea: "아이디어",
  structure: "구조",
  sentence: "문장",
  revision: "다듬기",
};

export default function Results({ sessionId, onReassess }: { sessionId: string; onReassess: () => void }) {
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState(false);
  const [own, setOwn] = useState<Record<string, unknown> | null>(null);
  const [final, setFinal] = useState<{ doc: unknown; events: CowriteEvent[] } | null>(null);
  const [records, setRecords] = useState<AiRecord[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(false);
    survey
      .getMetrics(sessionId)
      .then(setM)
      .catch(() => setError(true));
  }, [sessionId]);

  useEffect(load, [load]);

  // The final document and every recorded event: HaLLMark views and the variant's own metrics (hooks.ts).
  useEffect(() => {
    api
      .getDoc(sessionId, true)
      .then((d) => {
        const doc = replay(d.events, editorSchema(), d.doc, d.snapshot_seq).doc.toJSON();
        setFinal({ doc, events: d.events });
        if (variantHooks.computeMetrics) setOwn(variantHooks.computeMetrics(doc, d.events));
      })
      .catch(() => setOwn(null));
    api
      .listAI(sessionId)
      .then(setRecords)
      .catch(() => undefined);
    api
      .getButtons(sessionId)
      .then((b) => setLabels(buttonLabels(b)))
      .catch(() => undefined);
  }, [sessionId]);

  // First time the results are shown in this tab (SPEC 7.8 results_shown_at).
  useEffect(() => {
    if (m) markOnce(`cowrite:shown:${sessionId}`);
  }, [m, sessionId]);

  if (error) {
    return (
      <>
        <Header />
        <ColumnPage>
          <Banner
            status="error"
            title="결과를 불러오지 못했어요."
            endContent={<Button label="다시 불러오기" size="sm" onClick={load} />}
          />
        </ColumnPage>
      </>
    );
  }
  if (!m) return <Loading label="결과를 계산하는 중이에요." />;

  const s = m.ai_suggestions;
  const pct = m.text_source.human_pct;
  const rows: [string, string, string?][] = [
    ["텍스트 출처 비율", pct === null ? "계산할 어절이 없어요" : `${pct}%`, "사람 어절과, AI 글을 고친 어절의 절반을 센 비율"],
    ["최종본에 남은 글자", `사람 ${m.residual.human_chars}, AI ${m.residual.ai_chars}`, "공백 제외"],
    [
      "AI 제안",
      `요청 ${s.requested}, 수락 ${s.accepted}, 거절 ${s.rejected}${
        s.accept_rate === null ? "" : `, 수락률 ${Math.round(s.accept_rate * 100)}%`
      }`,
    ],
    ["직접 입력한 글자", `${m.direct_edit.inserted_chars}`, `지운 글자 ${m.direct_edit.deleted_chars}`],
    ["되돌리기", `${m.history.undo_chars}글자`, `다시 하기 ${m.history.redo_chars}글자`],
    ["AI 글을 고친 글자", `${m.post_ai_edit.ai_chars_edited}`, `AI 글 옆에 직접 쓴 글자 ${m.post_ai_edit.human_chars_after_ai}`],
    [
      "단계별 AI 글자",
      (Object.keys(STAGE_LABEL) as Stage[]).map((k) => `${STAGE_LABEL[k]} ${m.by_stage.ai_chars[k] ?? 0}`).join(", "),
    ],
    ["프롬프트 카드", `받은 답 ${m.by_stage.panel_responses}`, `본문에 넣은 횟수 ${m.by_stage.outline_copies}`],
    ["AI 영향으로 표시한 글자", `${m.self_label.ai_influenced_chars}`, "내가 쓴 글 중 직접 표시한 글자(공백 제외)"],
  ];

  return (
    <>
      <Header />
      <ColumnPage>
        <VStack gap={3}>
          {/* Title and notice are fixed by SPEC 6 — do not change the wording. */}
          <HStack gap={3} align="center" wrap="wrap">
            <Heading level={1}>텍스트 출처 비율 (임시 지표)</Heading>
            <VerificationBadge state={m.verification} />
          </HStack>
          <Text as="p" color="secondary">
            글자의 출처만 센 값입니다. 아이디어나 판단 같은 기여는 반영되지 않으며, 검증된 기여도 측정이 아닙니다.
          </Text>
          {m.verification === "verified" && (
            <Text as="p" type="supporting" color="secondary">
              검증은 기록의 정확성을 확인한 것이며 기여도의 타당성을 뜻하지 않습니다.
            </Text>
          )}
        </VStack>

        <Card padding={6} elevation="low">
          <section aria-label="어절별 출처">
            <VStack gap={5}>
              <ProvenanceLegend />
              <ProvenanceText words={m.text_source.words} />
            </VStack>
          </section>
        </Card>

        <Card padding={2} elevation="low">
          <Table density="balanced" dividers="rows">
            <TableBody>
              {rows.map(([label, value, note]) => (
                <TableRow key={label}>
                  <TableHeaderCell scope="row">{label}</TableHeaderCell>
                  <TableCell>
                    <VStack gap={0.5}>
                      <Text>{value}</Text>
                      {note && (
                        <Text type="supporting" color="secondary">
                          {note}
                        </Text>
                      )}
                    </VStack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        {final && (
          <Card padding={6} elevation="low">
            <section aria-label="HaLLMark 기록">
              <VStack gap={5}>
                <Heading level={2}>HaLLMark 기록</Heading>
                <Text as="p" color="secondary">
                  글을 쓰는 동안 보던 기록이에요. 주황색은 AI가 쓴 글, 초록색은 내가 AI 영향으로 표시한 글이에요.
                </Text>
                {(hover ?? pinned) && (
                  <style>{`.hm-doc [data-link="${hover ?? pinned}"] { outline: 2px solid var(--hm-link); outline-offset: 1px; }`}</style>
                )}
                <HighlightedDoc paragraphs={docParagraphs(final.doc)} />
                <div className="hm-result-grid">
                  <SourceSummary counts={provenanceCounts(final.doc)} />
                  <PromptCounts records={records} />
                </div>
                <Timeline
                  items={buildTimeline(final.events, records)}
                  labels={labels}
                  active={hover ?? pinned}
                  pinned={pinned}
                  onHover={setHover}
                  onPin={setPinned}
                />
              </VStack>
            </section>
          </Card>
        )}

        {own && (
          <Card padding={6} elevation="low">
            <section aria-label="변형 자체 지표">
              <VStack gap={3}>
                <Heading level={2}>변형 자체 지표</Heading>
                <CodeBlock code={JSON.stringify(own, null, 2)} language="json" isWrapped container="section" width="100%" />
              </VStack>
            </section>
          </Card>
        )}

        <HStack>
          <Button
            label="재평가하기"
            variant="primary"
            size="lg"
            onClick={() => {
              markOnce(`cowrite:post_opened:${sessionId}`);
              onReassess();
            }}
          />
        </HStack>
      </ColumnPage>
    </>
  );
}
