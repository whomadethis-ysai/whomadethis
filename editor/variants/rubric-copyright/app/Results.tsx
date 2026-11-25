"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Table, TableBody, TableCell, TableHeaderCell, TableRow } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import {
  ProvenanceLegend,
  ProvenanceText,
  VerificationBadge,
  api,
  editorSchema,
  markOnce,
  replay,
  survey,
  type Metrics,
  type Stage,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";
import { variantHooks } from "./hooks";
import ExpectationCompare, { type PreState } from "./Compare";
import { CopyrightDetails, VerdictSummary, loadCopyrightAnalysis, type AnalysisState } from "./Copyright";
import SoloComparison from "./Solo";
import { isPreviewVersion, usesEarlierRules, useSessionVersionState, type SessionVersion } from "./results-version";
import { ColumnPage, Header, Loading, StepProgress } from "./ui";

/**
 * How the word marks count "AI 글을 사람이 고침" depends on the SDK the session was written with.
 * Sessions from results v8 on (this screen is v9) are built with the narrower prov rule (only AI
 * characters deleted, typed over or written between count); earlier rubric-copyright sessions
 * marked every sentence put in from the same AI answer once anything was typed next to one of
 * them, and keep the note that says so. Preview (seungwoo-rubric-copyright) sessions changed rule
 * inside one results version (only their SDK tells), so they get no note.
 */
const PROV_NOTE_NEW =
  'AI 글자를 직접 지우거나 고치거나 그 사이에 글을 넣은 경우만 "AI 글을 사람이 고침"으로 셉니다. 문장마다 따로 본 출처는 아래 "저작권 등록 기준으로 본 내 글"의 문장 표에 있어요.';
const PROV_NOTE_OLD =
  '이 표시는 같은 AI 답에서 넣은 문장 옆에 직접 쓰면, 그 답에서 넣은 문장을 모두 "AI 글을 사람이 고침"으로 셉니다. 문장마다 따로 본 출처는 아래 "저작권 등록 기준으로 본 내 글"의 문장 표에 있어요.';

function provNoteFor(info: SessionVersion | undefined): string | null {
  if (info === undefined || isPreviewVersion(info.raw)) return null;
  return info.version !== null && info.version >= 8 ? PROV_NOTE_NEW : PROV_NOTE_OLD;
}

const STAGE_LABEL: Record<Stage, string> = {
  idea: "아이디어",
  structure: "구조",
  sentence: "문장",
  revision: "다듬기",
};

/*
 * ④ and ⑤ are Collapsibles, whose trigger is a <button>: a heading inside it would be invalid and
 * lose its role. So each section also has an h2 for screen readers (same words as the trigger), which
 * keeps them at the level of ② and ③ in the heading outline and names the region.
 */
function FoldHeading({ id, children }: { id: string; children: string }) {
  return (
    <VisuallyHidden>
      <Heading level={2} id={id}>
        {children}
      </Heading>
    </VisuallyHidden>
  );
}

function FoldTitle({ children }: { children: string }) {
  return (
    <Text size="lg" weight="semibold">
      {children}
    </Text>
  );
}

export default function Results({ sessionId, onReassess, memberId }: { memberId: string | null; sessionId: string; onReassess: () => void }) {
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState(false);
  const [own, setOwn] = useState<Record<string, unknown> | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisState>({ status: "loading" });
  const [pre, setPre] = useState<PreState>({ status: "loading" });
  const { state: versionState, retry: retryVersion } = useSessionVersionState(sessionId);
  const info = versionState.status === "done" ? versionState.info : undefined;
  const provNote = provNoteFor(info);
  /**
   * ② shows the PRE answers only for results v9 and the preview (the root AGENTS.md 7.5 exception).
   * Sessions of the earlier screens (results v1–v8) keep their rule: no PRE on the results, so ② is
   * left out and PRE is never read. Until the version is known nothing is read either.
   */
  const showPre = info !== undefined && !usesEarlierRules(info);

  // The SDK copyright analysis, loaded once for ① and ④.
  const loadAnalysis = useCallback(() => {
    setAnalysis({ status: "loading" });
    loadCopyrightAnalysis(sessionId)
      .then((a) => setAnalysis({ status: "done", a }))
      .catch(() => setAnalysis({ status: "error" }));
  }, [sessionId]);
  useEffect(loadAnalysis, [loadAnalysis]);

  // ② My own PRE answers, read back from the server (contract 2.21.0; PRE_SHOWN_ON_RESULTS variants only, AGENTS.md 7.5).
  const loadPre = useCallback(() => {
    if (!showPre) return;
    setPre({ status: "loading" });
    survey
      .getPre(sessionId)
      .then((p) => setPre({ status: "done", pre: p }))
      .catch(() => setPre({ status: "error" }));
  }, [sessionId, showPre]);
  useEffect(loadPre, [loadPre]);
  // ② appears once the version is known (or, if it could not be read, offers to read it again).
  const preShown: PreState = versionState.status === "error" ? { status: "error" } : pre;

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
        <Header memberId={memberId} />
        <ColumnPage>
          <StepProgress step={3} />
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
    ["AI 답", `받은 AI 답 ${m.by_stage.panel_responses}`, `본문에 넣은 문장 ${m.by_stage.outline_copies}`],
  ];

  /*
   * Results v1 order (lead decision 5): ① 결과, ② 내 예상과 비교, ③ AI 단독 초안 비교, ④ 왜 이렇게
   * 나왔나요? (open at first: the SDK fixed results and the sentence-level details), ⑤ 작성 기록 (open
   * at first: the SDK metric table), then 후속 평가하기 (preview v5: was 재평가하기).
   */
  return (
    <>
      <Header memberId={memberId} />
      <ColumnPage>
        <StepProgress step={3} />
        <VerdictSummary state={analysis} onRetry={loadAnalysis} />

        {(versionState.status === "error" || showPre) && (
          <ExpectationCompare
            pre={preShown}
            analysis={analysis}
            humanPct={pct}
            verification={m.verification}
            onRetryPre={versionState.status === "error" ? retryVersion : loadPre}
            onRetryAnalysis={loadAnalysis}
          />
        )}

        <SoloComparison sessionId={sessionId} />

        <Card padding={6} elevation="low">
          <section aria-labelledby="why-title">
            <FoldHeading id="why-title">왜 이렇게 나왔나요?</FoldHeading>
            <Collapsible trigger={<FoldTitle>왜 이렇게 나왔나요?</FoldTitle>} defaultIsOpen>
              <VStack gap={6} className="mt-fold">
                <VStack gap={3}>
                  {/* Title and notice are fixed by SPEC 6 — do not change the wording. */}
                  <HStack gap={3} align="center" wrap="wrap">
                    <Heading level={3}>텍스트 출처 비율 (임시 지표)</Heading>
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

                <Card variant="muted" padding={4}>
                  <section aria-label="어절별 출처">
                    <VStack gap={5}>
                      <ProvenanceLegend />
                      <ProvenanceText words={m.text_source.words} />
                      {provNote && (
                        <Text as="p" type="supporting" color="secondary">
                          {provNote}
                        </Text>
                      )}
                    </VStack>
                  </section>
                </Card>

                <Divider />
                <CopyrightDetails state={analysis} onRetry={loadAnalysis} />
              </VStack>
            </Collapsible>
          </section>
        </Card>

        <Card padding={6} elevation="low">
          <section aria-labelledby="log-title">
            <FoldHeading id="log-title">작성 기록</FoldHeading>
            <Collapsible trigger={<FoldTitle>작성 기록</FoldTitle>} defaultIsOpen>
              <VStack gap={6} className="mt-fold">
                <Table density="balanced" dividers="rows" aria-label="기록 지표">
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

                {own && (
                  <section aria-label="변형 자체 지표">
                    <VStack gap={3}>
                      <Heading level={3}>변형 자체 지표</Heading>
                      <CodeBlock code={JSON.stringify(own, null, 2)} language="json" isWrapped container="section" width="100%" />
                    </VStack>
                  </section>
                )}
              </VStack>
            </Collapsible>
          </section>
        </Card>

        <HStack>
          <Button
            label="후속 평가하기"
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
