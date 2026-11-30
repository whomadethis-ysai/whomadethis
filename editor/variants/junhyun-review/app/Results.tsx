"use client";

import type { PreparationAdapter } from "./JudgePreparation";
import { JudgeResultsPanel } from "./JudgeResults";
import type { JudgeResults, ChapterResponse } from "@whomade/editor-sdk";
import Review from "./Review";
import AdoptionReview from "./AdoptionReview";
import ChapterReview from "./ChapterReview";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Table, TableBody, TableCell, TableHeaderCell, TableRow } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ApiError,
  ProvenanceLegend,
  ProvenanceText,
  VerificationBadge,
  api,
  editorSchema,
  INDEPENDENT_JUDGE_UI_VERSION_V7,
  markOnce,
  protocolOf,
  replay,
  survey,
  useRecordDisplay,
  useRevealGate,
  type DisplayInput,
  type Metrics,
  type Stage,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { variantHooks } from "./hooks";
import { ColumnPage, Header, Loading, useScrollToTop } from "./ui";

const STAGE_LABEL: Record<Stage, string> = {
  idea: "아이디어",
  structure: "구조",
  sentence: "문장",
  revision: "다듬기",
};

const numberFormat = new Intl.NumberFormat("ko-KR");
const acceptanceLabel = "처리한 AI 제안 중 수락 비율";

function hasNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function withUnit(value: number | null | undefined, unit: string) {
  return hasNumber(value) ? `${numberFormat.format(value)}${unit}` : "값 없음";
}

function ResultsOverview({ metrics, rate }: { metrics: Metrics; rate: string | null }) {
  const { text_source: source, residual, ai_suggestions: suggestions } = metrics;
  const human = residual.human_chars;
  const ai = residual.ai_chars;
  const maxChars = hasNumber(human) && hasNumber(ai) ? Math.max(human, ai) : 0;
  const { requested, accepted, rejected, dismissed } = suggestions;
  const decisions = hasNumber(accepted) && hasNumber(rejected) && hasNumber(dismissed)
    ? accepted + rejected + dismissed
    : null;
  const canChartRate = rate !== null && decisions !== null && decisions > 0 && hasNumber(requested) && requested > 0;

  return (
    <section aria-labelledby="results-overview">
      <VStack gap={3}>
        <Heading level={2} id="results-overview">한눈에 보는 결과</Heading>
        <div className="jr-results-kpis">
          <Card padding={4} elevation="low">
            <VStack gap={2}>
              <Heading level={3}>텍스트 출처 비율</Heading>
              <p className="jr-kpi-number">
                {hasNumber(source.human_pct) ? withUnit(source.human_pct, "%") : "계산한 값 없음"}
              </p>
              <p className="mt-hint">글의 텍스트 출처를 계산한 임시 지표입니다. 창작 기여도나 저자성을 뜻하지 않습니다.</p>
            </VStack>
          </Card>

          <Card padding={4} elevation="low">
            <VStack gap={2}>
              <Heading level={3}>최종본에 남은 글자</Heading>
              <div className="jr-result-source-bars" role="group" aria-label="사람·AI 출처 글자 비교">
                {[{ label: "사람 출처", value: human, className: "jr-result-series" },
                  { label: "AI 출처", value: ai, className: "jr-result-series jr-result-ai" }].map(({ label, value, className }) => (
                  <div className={className} key={label}>
                    <p className="jr-result-stat"><span>{label}</span><strong>{withUnit(value, "자")}</strong></p>
                    {maxChars > 0 && <ProgressBar label={`${label} 글자 수`} isLabelHidden value={value} max={maxChars}
                      formatValueLabel={(count, max) => `${withUnit(count, "자")} / 공통 눈금 최대 ${withUnit(max, "자")}`}/>}
                  </div>
                ))}
              </div>
              <p className="mt-hint">위의 텍스트 출처 비율은 어절 기준이며, 이 막대는 공백을 제외한 글자 수 기준입니다. 계산 방식이 달라 비율이 일치하지 않을 수 있습니다.</p>
            </VStack>
          </Card>

          <Card padding={4} elevation="low">
            <VStack gap={2}>
              <Heading level={3}>AI 제안</Heading>
              <p className="jr-result-counts"><span>요청 <strong>{withUnit(requested, "건")}</strong></span>
                <span>수락 <strong>{withUnit(accepted, "건")}</strong></span></p>
              <div className="jr-result-series jr-result-ai">
                <p className="jr-result-stat"><span>{acceptanceLabel}</span>{canChartRate && <strong>{rate}</strong>}</p>
                {canChartRate ? (
                  <>
                    <ProgressBar label={acceptanceLabel} isLabelHidden value={accepted} max={decisions}
                      formatValueLabel={(count, max) => `수락 ${withUnit(count, "건")} / 결정 ${withUnit(max, "건")}, ${rate}`}/>
                    <p className="mt-hint">수락 {withUnit(accepted, "건")} / 결정 {withUnit(decisions, "건")}</p>
                  </>
                ) : (
                  <p className="jr-result-missing">
                    {requested === 0 ? "계산할 요청 없음" : decisions === 0 ? "계산할 결정 기록 없음" : "수락률 값 없음"}
                  </p>
                )}
              </div>
              <p className="mt-hint">
                수락·거절·닫기로 결정된 제안 중 수락한 비율입니다. 전체 요청 수를 기준으로 계산한 값은 아닙니다.
              </p>
            </VStack>
          </Card>
        </div>
      </VStack>
    </section>
  );
}

/**
 * The numbers the official results showed (KPI cards and the summary table) and the Judge view
 * state, for the server display record (contract 2.27.0, `results_shown`). Codes and numbers only.
 */
function shownSummary(m: Metrics, rate: string | null, review: "chapter" | "adoption" | "baseline",
  judgeActive: boolean, judge: JudgeDisplay | null, judgeFailure: JudgeFailure | null): Record<string, unknown> {
  const s = m.ai_suggestions;
  return {
    metrics_formula_version: m.formula_version,
    verification: m.verification,
    human_pct: m.text_source.human_pct,
    residual_human_chars: m.residual.human_chars,
    residual_ai_chars: m.residual.ai_chars,
    ai_requested: s.requested,
    ai_accepted: s.accepted,
    ai_rejected: s.rejected,
    ai_dismissed: s.dismissed,
    accept_rate_shown: rate,
    direct_inserted_chars: m.direct_edit.inserted_chars,
    direct_deleted_chars: m.direct_edit.deleted_chars,
    undo_chars: m.history.undo_chars,
    redo_chars: m.history.redo_chars,
    ai_chars_edited: m.post_ai_edit.ai_chars_edited,
    human_chars_after_ai: m.post_ai_edit.human_chars_after_ai,
    by_stage_ai_chars: (Object.keys(STAGE_LABEL) as Stage[]).reduce<Record<string, number>>((o, k) => ({ ...o, [k]: m.by_stage.ai_chars[k] ?? 0 }), {}),
    panel_responses: m.by_stage.panel_responses,
    outline_copies: m.by_stage.outline_copies,
    review,
    judge: !judgeActive ? null : judge
      ? { arm: judge.arm, status: judge.status, display_sha256: judge.display_sha256 }
      : { failure: judgeFailure },
  };
}

type JudgeDisplay = Exclude<JudgeResults, { arm: null }>;
type JudgeReceipt = Pick<JudgeDisplay, "status" | "display_sha256">;
type JudgeFailure = "load" | "receipt" | "conflict" | "storage";

function savedJudgeReceipt(key: string): JudgeReceipt | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const receipt = JSON.parse(raw);
  if (!receipt || !["facts_only", "available", "unavailable"].includes(receipt.status)
    || typeof receipt.display_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(receipt.display_sha256)) {
    throw Error("Invalid saved Judge receipt");
  }
  return { status: receipt.status, display_sha256: receipt.display_sha256 };
}

function OfficialResults({ memberId, sessionId, onReassess, onMetricsBlocked, onRevealed,
  seeded = false, chapter = false, judgeActive = false }: ResultsProps & {
    seeded?: boolean; chapter?: boolean; judgeActive?: boolean;
    onMetricsBlocked?: (error: ApiError) => boolean; onRevealed: () => void;
  }) {
  // The results replace the chapter review on the same screen: start them at the top too.
  useScrollToTop(sessionId);
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState(false);
  const [ownError,setOwnError]=useState(false);
  const [ownAttempt,setOwnAttempt]=useState(0);
  const [own, setOwn] = useState<Record<string, unknown> | null>(null);

  const load = useCallback(() => {
    setError(false);
    survey
      .getMetrics(sessionId)
      .then(metrics => { setM(metrics); onRevealed(); })
      .catch(error => {
        if (!(error instanceof ApiError && onMetricsBlocked?.(error))) setError(true);
      });
  }, [onMetricsBlocked, onRevealed, sessionId]);

  useEffect(load, [load]);

  const [judge, setJudge] = useState<JudgeDisplay | null>(null);
  const [judgeRatings, setJudgeRatings] = useState<ChapterResponse[]>([]);
  const [judgeFailure, setJudgeFailure] = useState<JudgeFailure | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [receiptAttempt, setReceiptAttempt] = useState(0);
  const [displayConfirmed, setDisplayConfirmed] = useState(false);

  useEffect(() => {
    if (!judgeActive || !m || judge) return;
    let current = true;
    const key = `cowrite:judge-first-display:${sessionId}`;
    setJudgeFailure(null);
    async function loadJudge() {
      let saved: JudgeReceipt | null;
      try {
        saved = savedJudgeReceipt(key);
      } catch {
        if (current) setJudgeFailure("storage");
        return;
      }
      // Reloading an unavailable view must never replace it with a later publication.
      const result: JudgeResults = saved?.status === "unavailable"
        ? { arm: "B", status: saved.status, display_sha256: saved.display_sha256 }
        : saved?.status === "facts_only"
          ? { arm: "A", status: saved.status, display_sha256: saved.display_sha256 }
          : await api.getJudgeResults(sessionId);
      if (!result.arm || (saved && (result.status !== saved.status || result.display_sha256 !== saved.display_sha256))) {
        if (current) setJudgeFailure("conflict");
        return;
      }
      const ratings = result.status === "available" ? (await api.getChapters(sessionId)).responses : [];
      if (!current) return;
      try {
        // Store the selected display before making it visible. A failed write must not
        // expose a view that cannot be recovered after reload.
        const receipt: JudgeReceipt = { status: result.status, display_sha256: result.display_sha256 };
        const latest = savedJudgeReceipt(key);
        if (latest && (latest.status !== receipt.status || latest.display_sha256 !== receipt.display_sha256)) {
          setJudgeFailure("conflict");
          return;
        }
        if (!latest) localStorage.setItem(key, JSON.stringify(receipt));
      } catch {
        setJudgeFailure("storage");
        return;
      }
      setJudgeRatings(ratings);
      setJudge(result);
    }
    void loadJudge().catch(() => { if (current) setJudgeFailure("load"); });
    return () => { current = false; };
  }, [judgeActive, m, sessionId, judge, loadAttempt]);

  useEffect(() => {
    if (!judge || displayConfirmed) return;
    let current = true;
    setJudgeFailure(null);
    const receipt: JudgeReceipt = { display_sha256: judge.display_sha256, status: judge.status };
    api.confirmJudgeExposure(sessionId, receipt)
      .then(() => { if (current) setDisplayConfirmed(true); })
      .catch(error => {
        if (current) setJudgeFailure(error instanceof ApiError && error.status === 409 ? "conflict" : "receipt");
      });
    return () => { current = false; };
  }, [judge, displayConfirmed, sessionId, receiptAttempt]);

  function openPost() {
    markOnce(`cowrite:post_opened:${sessionId}`);
    onReassess();
  }

  // The variant's own metrics (hooks.ts), from the final document and every recorded event.
  useEffect(() => {
    const compute = variantHooks.computeMetrics;
    if (!compute) return;
    let live=true;
    setOwnError(false);
    api.getDoc(sessionId,true)
      .then(d=>{
        const restored=replay(d.events,editorSchema(),d.doc,d.snapshot_seq);
        if(restored.error)throw Error("replay_failed");
        if(live)setOwn(compute(restored.doc.toJSON(),d.events));
      })
      .catch(()=>{if(live)setOwnError(true);});
    return ()=>{live=false;};
  },[sessionId,ownAttempt]);

  // First time the results are shown in this tab (SPEC 7.8 results_shown_at).
  useEffect(() => {
    if (m) markOnce(`cowrite:shown:${sessionId}`);
  }, [m, sessionId]);

  // The server's record of the first time these results were shown (contract 2.27.0): with the
  // metrics loaded and, in a Judge session, once the Judge view is shown or has failed.
  const review = chapter ? "chapter" : seeded ? "adoption" : "baseline";
  const display = useMemo<DisplayInput | null>(() => {
    if (!m || (judgeActive && !judge && !judgeFailure)) return null;
    const rate = hasNumber(m.ai_suggestions.accept_rate) ? `${Math.round(m.ai_suggestions.accept_rate * 100)}%` : null;
    return { summary: shownSummary(m, rate, review, judgeActive, judge, judgeFailure) };
  }, [m, judgeActive, judge, judgeFailure, review]);
  useRecordDisplay(sessionId, "results_shown", display);

  if (error) {
    return (
      <>
        <Header step={3} memberId={memberId} />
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
  if (!m) return <><Header step={3} memberId={memberId} /><Loading label="결과를 계산하는 중이에요." /></>;

  const s = m.ai_suggestions;
  const pct = m.text_source.human_pct;
  const rate = hasNumber(s.accept_rate) ? `${Math.round(s.accept_rate * 100)}%` : null;
  const rows: [string, string, string?][] = [
    ["텍스트 출처 비율", hasNumber(pct) ? withUnit(pct, "%") : "계산한 값 없음", "전체 어절 중 사람 어절과 사람이 고친 AI 어절의 절반을 센 비율"],
    ["최종본에 남은 글자", `사람 ${withUnit(m.residual.human_chars, "자")}, AI ${withUnit(m.residual.ai_chars, "자")}`, "공백 제외"],
    [
      "AI 제안",
      `요청 ${withUnit(s.requested, "건")}, 수락 ${withUnit(s.accepted, "건")}, 거절 ${withUnit(s.rejected, "건")}${
        rate === null ? "" : `, 수락률 ${rate}`
      }`,
      rate === null ? "수락률을 계산할 수 없어요." : "수락률은 수락·거절·닫기 건수 중 수락 비율이에요.",
    ],
    ["직접 입력한 글자", `${m.direct_edit.inserted_chars}자`, `작성 중 집계한 입력 기록이에요. 지운 글자 ${m.direct_edit.deleted_chars}자.`],
    ["되돌리기", `${m.history.undo_chars}글자`, `다시 하기 ${m.history.redo_chars}글자`],
    ["AI 글을 고친 글자", `${m.post_ai_edit.ai_chars_edited}자`, `AI 글 옆에 직접 쓴 글자 ${m.post_ai_edit.human_chars_after_ai}자`],
    [
      "단계별 AI 글자",
      (Object.keys(STAGE_LABEL) as Stage[]).map((k) => `${STAGE_LABEL[k]} ${m.by_stage.ai_chars[k] ?? 0}자`).join(", "),
    ],
    ["개요", `받은 개요 ${m.by_stage.panel_responses}건`, `본문에 넣은 횟수 ${m.by_stage.outline_copies}회`],
  ];

  return (
    <>
      <Header step={3} memberId={memberId} />
      <ColumnPage>
        <p role="status" className="mt-hint">사전 평가 저장됨</p>
        <p className="jr-next-guide">결과를 끝까지 살펴본 뒤 맨 아래 <strong>후속 평가하기</strong>를 누르면 마지막 단계(4/4)로 넘어가요.</p>
        <Card padding={6} elevation="low">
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
        </Card>

        <ResultsOverview metrics={m} rate={rate}/>

        <Card padding={6} elevation="low">
          <section aria-label="어절별 출처">
            <VStack gap={5}>
              <ProvenanceLegend />
              <ProvenanceText words={m.text_source.words} />
            </VStack>
          </section>
        </Card>

        <Heading level={2}>작성 기록 요약</Heading>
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

        {ownError && <Banner status="error" title="변형 자체 지표를 불러오지 못했어요."
          endContent={<Button label="지표 다시 불러오기" onClick={()=>setOwnAttempt(value=>value+1)}/>}/>}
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

        {judge?.arm === "B" && <JudgeResultsPanel result={judge} ratings={judgeRatings} />}
        {judgeFailure === "load" && <Banner status="error" title="공개 결과를 불러오지 못했어요."
          endContent={<Button label="결과 다시 불러오기" onClick={() => setLoadAttempt(n => n + 1)} />} />}
        {judgeFailure === "receipt" && <Banner status="error" title="공개 확인 기록을 저장하지 못했어요."
          endContent={<Button label="공개 확인 다시 저장" onClick={() => setReceiptAttempt(n => n + 1)} />} />}
        {judgeFailure === "conflict" && <Banner status="error" title="최초 공개 화면과 저장된 기록을 대조할 수 없어요." />}
        {judgeFailure === "storage" && <Banner status="error" title="최초 공개 화면을 브라우저에 보존할 수 없어요." />}
        <div className="jr-results-next">
          <Button
            label="후속 평가하기"
            aria-describedby="results-reassess-hint"
            variant="primary"
            size="lg"
            isDisabled={judgeActive && !displayConfirmed}
            onClick={openPost}
          />
          <p id="results-reassess-hint" className="mt-hint">출처 결과를 확인했다면 다음 화면에서 생각을 다시 알려 주세요.</p>
        </div>
      </ColumnPage>
    </>
  );
}

type ResultsProps = {memberId: string | null; sessionId: string; onReassess: () => void};
type PreparationModule = typeof import("./JudgePreparation");
const preparationTest = process.env.NODE_ENV === "development" &&
  process.env.NEXT_PUBLIC_JUDGE_PREPARATION_TEST === "1";

export default function Results(props: ResultsProps) {
  return <SessionResults key={props.sessionId} {...props}/>;
}

function SessionResults(props: ResultsProps) {
  const {sessionId, memberId} = props;
  const gate = useRevealGate(sessionId, {includeResultsUiVersion: true});
  const [baseline, setBaseline] = useState<{ kind: "adoption" | "chapter" | null; judgeActive: boolean }>();
  const kind = baseline?.kind;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [reviewRequired, setReviewRequired] = useState<"chapter_review" | "adoption_review">();
  const judgeActive = kind === "chapter" && baseline?.judgeActive === true;
  const livePreparation = judgeActive && gate.resultsUiVersion === INDEPENDENT_JUDGE_UI_VERSION_V7;
  const waitingKey = preparationTest ? `cowrite:test-judge-wait:${sessionId}` : `cowrite:judge-wait:${sessionId}`;
  const [resumedWait, setResumedWait] = useState(() => {
    try { return sessionStorage.getItem(waitingKey) === "1"; } catch { return false; }
  });
  const [preparation, setPreparation] = useState<{
    View: PreparationModule["JudgePreparation"];
    testAdapter?: PreparationAdapter;
  }>();
  const needsModule = judgeActive && !gate.revealed && (livePreparation || preparationTest) && !preparation;
  useEffect(() => {
    if (!needsModule) return;
    let current = true;
    void (async () => {
      const { JudgePreparation: View } = await import("./JudgePreparation");
      const testAdapter = preparationTest
        ? (await import("./preparation-test")).judgePreparationTestAdapter()
        : undefined;
      if (current) setPreparation({View, testAdapter});
    })().catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [needsModule, attempt]);

  const clearWaitHint = useCallback(() => {
    try { sessionStorage.removeItem(waitingKey); } catch { /* Temporary hint only. */ }
  }, [waitingKey]);
  const rememberWait = useCallback(() => {
    try { sessionStorage.setItem(waitingKey, "1"); } catch { /* Wait stays open in this mount. */ }
  }, [waitingKey]);
  const waitCleanup = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(waitCleanup.current);
    // Keep the hint on a document reload. A client exit clears it after Strict Mode remounts.
    return () => { waitCleanup.current = setTimeout(clearWaitHint, 0); };
  }, [clearWaitHint]);
  useEffect(() => { if (gate.revealed) clearWaitHint(); }, [clearWaitHint, gate.revealed]);
  const finishWait = useCallback(() => {
    setOpened(true);
    setPrepared(true);
  }, []);
  const refreshGate = gate.refresh;
  const preparationBlocked = useCallback((error: ApiError) => {
    if (error.code === "review_required") {
      const locks = error.details.locked_by;
      setReviewRequired(Array.isArray(locks) && locks.includes("adoption_review") ? "adoption_review" : "chapter_review");
      setOpened(false);
      setResumedWait(false);
      setPrepared(false);
      clearWaitHint();
    }
    if (error.code === "review_required" || error.code === "wrong_protocol") {
      void refreshGate().catch(() => setFailed(true));
    }
  }, [clearWaitHint, refreshGate]);
  const triedWaitRecovery = useRef(false);
  const metricsBlocked = useCallback((error: ApiError) => {
    if (error.status !== 409) return false;
    if (error.code === "judge_preparing" && !triedWaitRecovery.current) {
      triedWaitRecovery.current = true;
      rememberWait();
      setOpened(true);
      setPrepared(false);
      return true;
    }
    if (error.code === "review_required") {
      preparationBlocked(error);
      return true;
    }
    return false;
  }, [preparationBlocked, rememberWait]);
  useEffect(() => {
    let current = true;
    setFailed(false);
    api.getBaseline(sessionId).then(base => {
      if (current) setBaseline({kind: protocolOf(base.seed)?.review_kind ?? null, judgeActive: base.judge_disclosure_active === true});
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [sessionId, attempt]);

  if (failed || gate.state === "error") return <><Header step={gate.revealed ? 3 : 2} memberId={memberId}/><ColumnPage><Banner status="error" title="평가 준비를 불러오지 못했어요."
    endContent={<Button label="다시 불러오기" onClick={() => {
      setAttempt(value => value + 1);
      void refreshGate().catch(() => setFailed(true));
    }}/>}/></ColumnPage></>;
  if (kind === undefined || gate.state === "loading") return <><Header step={gate.revealed ? 3 : 2} memberId={memberId}/><Loading label="평가 준비를 불러오는 중이에요." /></>;
  const adapter = preparation?.testAdapter ?? (livePreparation ? api.judgePreparation : undefined);
  const reveal = async () => {
    const next = await refreshGate();
    if (next.state === "open") {
      setReviewRequired(undefined);
      if (!next.revealed && judgeActive &&
          (next.resultsUiVersion === INDEPENDENT_JUDGE_UI_VERSION_V7 || preparationTest)) rememberWait();
      setOpened(true);
    }
    return next.state === "open";
  };
  const lock = gate.revealed ? undefined : gate.lockedBy[0] ?? reviewRequired;
  const review = lock === "chapter_review" ? "chapter" : lock === "adoption_review" ? "adoption"
    : gate.state === "open" && !gate.revealed && !opened && !(resumedWait && (needsModule || adapter)) ? kind : null;
  if (review === "chapter") return <><Header step={gate.revealed ? 3 : 2} memberId={memberId}/><ColumnPage><p role="status" className="mt-hint">사전 평가 저장됨</p><ChapterReview sessionId={sessionId} onReveal={reveal}/></ColumnPage></>;
  if (review === "adoption") return <><Header step={gate.revealed ? 3 : 2} memberId={memberId}/><ColumnPage><p role="status" className="mt-hint">사전 평가 저장됨</p><AdoptionReview sessionId={sessionId} onReveal={reveal}/></ColumnPage></>;
  if (gate.state !== "open") return <p role="status">사전 평가를 저장한 뒤 결과를 확인할 수 있어요.</p>;
  if (needsModule) return <><Header step={gate.revealed ? 3 : 2} memberId={memberId}/><Loading label="평가 준비를 불러오는 중이에요." /></>;
  if (preparation && adapter && !gate.revealed && !prepared) {
    const {View} = preparation;
    return <View adapter={adapter} memberId={memberId} sessionId={sessionId}
      onTerminal={finishWait} onBlocked={preparationBlocked} pollMs={1000}/>;
  }
  return <OfficialResults {...props} seeded={kind !== null} chapter={kind === "chapter"} judgeActive={judgeActive}
    onRevealed={clearWaitHint} onMetricsBlocked={livePreparation ? metricsBlocked : undefined}/>;
}
