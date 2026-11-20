"use client";

import Review from "./Review";
import AdoptionReview from "./AdoptionReview";
import ChapterReview from "./ChapterReview";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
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
  protocolOf,
  replay,
  survey,
  useRevealGate,
  type Metrics,
  type Stage,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";
import { variantHooks } from "./hooks";
import { Header } from "./ui";

const STAGE_LABEL: Record<Stage, string> = {
  idea: "아이디어",
  structure: "구조",
  sentence: "문장",
  revision: "다듬기",
};

function OfficialResults({ sessionId, onReassess, seeded = false, chapter = false }: { sessionId: string; onReassess: () => void; seeded?: boolean; chapter?:boolean }) {
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState(false);
  const [own, setOwn] = useState<Record<string, unknown> | null>(null);

  const load = useCallback(() => {
    setError(false);
    survey
      .getMetrics(sessionId)
      .then(setM)
      .catch(() => setError(true));
  }, [sessionId]);

  useEffect(load, [load]);

  // The variant's own metrics (hooks.ts), from the final document and every recorded event.
  useEffect(() => {
    const compute = variantHooks.computeMetrics;
    if (!compute) return;
    api
      .getDoc(sessionId, true)
      .then((d) => setOwn(compute(replay(d.events, editorSchema(), d.doc, d.snapshot_seq).doc.toJSON(), d.events)))
      .catch(() => setOwn(null));
  }, [sessionId]);

  // First time the results are shown in this tab (SPEC 7.8 results_shown_at).
  useEffect(() => {
    if (m) markOnce(`cowrite:shown:${sessionId}`);
  }, [m, sessionId]);

  if (error) {
    return (
      <>
        <Header />
        <main className="mt-results">
          <Banner
            status="error"
            title="결과를 불러오지 못했어요."
            endContent={<Button label="다시 불러오기" size="sm" onClick={load} />}
          />
        </main>
      </>
    );
  }
  if (!m) return <p className="mt-loading">결과를 계산하는 중이에요.</p>;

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
    ["개요", `받은 개요 ${m.by_stage.panel_responses}`, `본문에 넣은 횟수 ${m.by_stage.outline_copies}`],
  ];

  return (
    <>
      <Header />
      <main className="mt-results">
        <VStack gap={3}>
          {/* Title and notice are fixed by SPEC 6 — do not change the wording. */}
          <div className="mt-results-title">
            <Heading level={1}>텍스트 출처 비율 (임시 지표)</Heading>
            <VerificationBadge state={m.verification} />
          </div>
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
                    {value}
                    {note && <small>{note}</small>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        {own && (
          <Card padding={6} elevation="low">
            <section aria-label="변형 자체 지표">
              <VStack gap={3}>
                <Heading level={2}>변형 자체 지표</Heading>
                <pre className="mt-hint" style={{ whiteSpace: "pre-wrap" }}>
                  {JSON.stringify(own, null, 2)}
                </pre>
              </VStack>
            </section>
          </Card>
        )}

        {chapter ? <ChapterReview sessionId={sessionId} /> : seeded ? <AdoptionReview sessionId={sessionId} /> : <Review sessionId={sessionId} />}

        <div>
          <Button
            label="재평가하기"
            variant="primary"
            size="lg"
            onClick={() => {
              markOnce(`cowrite:post_opened:${sessionId}`);
              onReassess();
            }}
          />
        </div>
      </main>
    </>
  );
}

export default function Results(props: {sessionId:string; onReassess:()=>void}) {
  // The server says which review still locks the results (SDK useRevealGate, results_locked_by).
  const gate = useRevealGate(props.sessionId);
  // Which review this session has: shown before results even once every rating is saved,
  // so the writer opens the results with the review screen's button.
  const [kind, setKind] = useState<"adoption" | "chapter" | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    let live=true;
    api.getBaseline(props.sessionId)
      .then((base) => {if(live) setKind(protocolOf(base.seed)?.review_kind ?? null);})
      .catch(() => {if(live) setFailed(true);});
    return () => {live=false;};
  },[props.sessionId]);
  if(failed || gate.state === "error") return <p role="alert">평가 준비를 불러오지 못했어요. 새로고침해 주세요.</p>;
  if(kind === undefined || gate.state === "loading") return <p role="status">평가 준비를 불러오는 중이에요.</p>;
  const reveal = async () => {
    const next = await gate.refresh();
    if (next.state === "open") setOpened(true);
    return next.state === "open";
  };
  const lock = gate.lockedBy[0];
  const review = lock === "chapter_review" ? "chapter" : lock === "adoption_review" ? "adoption" : !gate.revealed && !opened ? kind : null;
  if(review === "chapter") return <><Header/><main className="mt-results"><ChapterReview sessionId={props.sessionId} onReveal={reveal}/></main></>;
  if(review === "adoption") return <><Header/><main className="mt-results"><AdoptionReview sessionId={props.sessionId} onReveal={reveal}/></main></>;
  return <OfficialResults {...props} seeded={kind !== null} chapter={kind === "chapter"}/>;
}
