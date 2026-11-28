"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { FieldStatus } from "@astryxdesign/core/FieldStatus";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Text } from "@astryxdesign/core/Text";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import { ApiError, PercentField, api, survey, useRecordDisplay, usesIndependentSurveys, usesServerComputedChange } from "@whomade/editor-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { CardPage, Header, PageTitle, Loading } from "./ui";
import { FieldState } from "./FieldState";

function errorText(e: unknown): string {
  return e instanceof ApiError ? "저장하지 못했어요. 다시 눌러 주세요." : "서버에 연결하지 못했어요. 다시 눌러 주세요.";
}

function percentError(value: number | null): string | undefined {
  return value !== null && (!Number.isFinite(value) || value < 0 || value > 100) ? "기여도는 0~100 사이의 값이에요." : undefined;
}

type AuthorClaim = "yes" | "no" | "unsure";
type SurveyProps = { memberId: string | null; sessionId: string; onDone: () => void; onBack?: () => Promise<void> };

function SurveyBack({ label, onBack, disabled }: { label: string; onBack: () => Promise<void>; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function goBack() {
    setBusy(true);
    setFailed(false);
    try {
      await onBack();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <VStack gap={2} align="start">
    <Button label={`← ${label}`} variant="ghost" size="sm" isDisabled={disabled} isLoading={busy} onClick={() => void goBack()} />
    {failed && <FieldStatus type="error" message="돌아가지 못했어요. 다시 눌러 주세요." variant="detached" />}
  </VStack>;
}

function useSurveyMode(sessionId: string) {
  const [mode, setMode] = useState<{ claim: boolean; independent: boolean; computedChange: boolean }>();
  const [error,setError]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let live=true;
    setError(false);
    Promise.all([api.getBaseline(sessionId), api.getSession(sessionId, { includeResultsUiVersion: true })])
      .then(([baseline, session]) => {
        if (live) setMode({
          claim: baseline.seed?.protocol === "keyword-chapter-v2",
          independent: usesIndependentSurveys(session.results_ui_version),
          computedChange: usesServerComputedChange(session.results_ui_version),
        });
      })
      .catch(()=>{if(live)setError(true);});
    return ()=>{live=false};
  },[sessionId,attempt]);
  return {mode,error,retry:()=>setAttempt(value=>value+1)};
}
function ClaimQuestion({value,onChange}:{value:AuthorClaim|null;onChange:(v:AuthorClaim)=>void}) {
  return <FieldState label="저자 주장" ready={value !== null} help="이 글의 저자로 자신을 소개할 의향이 있는지 묻는 질문이에요."><RadioList label="다른 사람에게 이 글의 저자로 자신을 밝히겠습니까?"
    value={value??""} onChange={v=>onChange(v as AuthorClaim)} orientation="vertical">
    <RadioListItem value="yes" label="예" />
    <RadioListItem value="no" label="아니요" />
    <RadioListItem value="unsure" label="잘 모르겠어요" />
  </RadioList></FieldState>;
}

function SurveyPage({ memberId, step, title, lead, back, children }: { memberId: string | null; step: 2 | 4; title: string; lead?: string; back?: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      <Header step={step} memberId={memberId} />
      <CardPage className="jr-survey">
          <VStack gap={6}>
            {back}
            <PageTitle title={title} lead={lead} />
            {children}
          </VStack>
      </CardPage>
    </>
  );
}

function SurveyLoad({memberId,step,failed,retry}:{memberId:string|null;step:2|4;failed:boolean;retry:()=>void}) {
  return <><Header step={step} memberId={memberId}/>{failed
    ? <CardPage><Banner status="error" title="평가 질문을 불러오지 못했어요."
        endContent={<Button label="다시 불러오기" onClick={retry}/>}/></CardPage>
    : <Loading label="평가 질문을 불러오는 중이에요." />}</>;
}

function Footer({ busy, label, missing, missingId, error }: { busy: boolean; label: string; missing: string[]; missingId: string; error: string | null }) {
  return (
    <VStack gap={3}>
      <p className="mt-hint" role="status">{busy ? "서버에 저장하는 중이에요." : "준비됨은 입력 검사 결과예요. 제출 후 서버가 확인해야 저장돼요."}</p>
      {missing.length > 0 && (
        <HStack gap={2} align="start">
          <Icon icon="warning" size="sm" color="warning" />
          <Text id={missingId} weight="medium">아직 남은 항목: {missing.join(", ")}</Text>
        </HStack>
      )}
      <HStack gap={3} align="center" wrap="wrap">
        <Button
          label={label}
          variant="primary"
          type="submit"
          size="lg"
          isLoading={busy}
          isDisabled={busy || missing.length > 0}
          aria-describedby={missing.length ? missingId : undefined}
        />
      </HStack>
      {error && <FieldStatus type="error" message={error} variant="detached" />}
    </VStack>
  );
}

export function PreSurvey({ memberId, sessionId, onDone, onBack }: SurveyProps) {
  const {mode,error:claimLoadError,retry}=useSurveyMode(sessionId);
  const claimEnabled = mode?.claim;
  const [claim,setClaim]=useState<AuthorClaim|null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending=useRef(false);
  const missing = [(pct === null || percentError(pct)) && "기여도", !reason.trim() && "이유",
    claimEnabled && claim === null && "저자 주장"].filter(Boolean) as string[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null || pending.current) return;
    pending.current=true;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPre(sessionId, { selfPct: pct, reason: reason.trim(), ...(claimEnabled && claim ? {authorClaim:claim}: {}) });
      onDone();
    } catch (err) {
      const actual=await api.getSession(sessionId).catch(()=>null);
      if(actual && ["pre_done","revealed","post_done"].includes(actual.status))onDone();
      else setError(errorText(err));
    } finally {
      pending.current=false;
      setBusy(false);
    }
  }

  if(!mode)return <SurveyLoad step={2} memberId={memberId} failed={claimLoadError} retry={retry}/>;

  return (
    <SurveyPage
      memberId={memberId}
      step={2}
      title="이 글에서 내 기여도는 몇 %라고 생각하나요?"
      lead="결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요."
      back={onBack && <SurveyBack label="글 다시 고치기" onBack={onBack} disabled={busy} />}
    >
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <VStack gap={6}>
          <fieldset disabled={busy} className="jr-survey-fields">
          <legend className="jr-survey-group">필수 응답 {missing.length === 0 && <Badge variant="success" icon={<Icon icon="check" size="sm" />} label="응답 입력 완료" />}</legend>
          {/* SDK slider: starts with no value (no anchor), keep it as is. */}
          <FieldState label="내 기여도" help="이 글에 자신이 얼마나 기여했다고 느끼는지 표시해 주세요. 정해진 답은 없어요." ready={pct !== null && !percentError(pct)} error={percentError(pct)}><PercentField label="내 기여도" value={pct} onChange={setPct} step={mode.independent ? 5 : 1} firstKey={mode.independent ? "min" : "hint"} /></FieldState>
          {claimEnabled && <ClaimQuestion value={claim} onChange={setClaim} />}
          <FieldState label="왜 그렇게 생각했나요?" help={claimEnabled ? "위에서 선택한 기여도 비율을 고른 이유를 적어 주세요." : "내 기여도 비율을 그렇게 판단한 이유를 적어 주세요."} ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}><TextArea label="왜 그렇게 생각했나요?" value={reason} onChange={(v) => setReason(v)} rows={4} maxLength={1000} isRequired /></FieldState>
          </fieldset>
          <Footer busy={busy} label="결과 보기" missing={missing} missingId="pre-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

/** post_opened and comparison_shown carry no summary; the SDK reads the session's results UI version (contract 2.27.0). */
const NO_SUMMARY = {};

export function PostSurvey(props: SurveyProps) {
  // The server's record of the first time POST was opened (the button's markOnce stays as it was).
  useRecordDisplay(props.sessionId, "post_opened", NO_SUMMARY);
  const {mode,error,retry} = useSurveyMode(props.sessionId);
  if (!mode) return <SurveyLoad step={4} memberId={props.memberId} failed={error} retry={retry} />;
  return <PostSurveyForm {...props} claimEnabled={mode.claim} independent={mode.independent} computedChange={mode.computedChange} />;
}

function PostSurveyForm({ memberId, sessionId, onDone, onBack, claimEnabled, independent, computedChange }:
  SurveyProps & { claimEnabled: boolean; independent: boolean; computedChange: boolean }) {
  const [claim,setClaim]=useState<AuthorClaim|null>(null);
  const [reportedChange, setChanged] = useState<boolean | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [liked, setLiked] = useState("");
  const [disliked, setDisliked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending=useRef(false);
  const [restored,setRestored]=useState(false);
  const saved=useRef(false);
  // Old v5 drafts included prefilled answers even if the participant had not acted.
  const draftKey = `cowrite:post_draft:${sessionId}${computedChange ? ":independent" : ""}`;
  // The existing changed field tracks the contribution percentage. Author claim
  // keeps its separate server-computed flag, and reasons are always stored as text.
  const changed = reportedChange;
  const missing = [!computedChange && changed === null && "생각이 바뀌었는지", (pct === null || percentError(pct)) && "지금 생각하는 기여도", !reason.trim() && "이유",
    claimEnabled && claim === null && "저자 주장"].filter(
    Boolean,
  ) as string[];

  // Keep unsent answers through a refresh (SPEC 6).
  useEffect(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(draftKey) ?? "null");
      if (d) {
        if (typeof d.changed === "boolean") setChanged(d.changed);
        if (typeof d.pct === "number" && Number.isInteger(d.pct) && !percentError(d.pct) &&
            (!independent || d.pct % 5 === 0)) setPct(d.pct);
        if (typeof d.reason === "string") setReason(d.reason);
        if (typeof d.liked === "string") setLiked(d.liked);
        if (typeof d.disliked === "string") setDisliked(d.disliked);
        if (d.claim === null || ["yes", "no", "unsure"].includes(d.claim)) setClaim(d.claim);
      }
    } catch {
      /* ignore */
    }
    setRestored(true);
  }, [draftKey, independent]);
  useEffect(() => {
    if(!restored||saved.current)return;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ changed: reportedChange, pct, reason, liked, disliked, claim }));
    } catch {
      /* ignore */
    }
  }, [draftKey, reportedChange, pct, reason, liked, disliked, claim, restored]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null || pending.current) return;
    pending.current=true;
    setBusy(true);
    setError(null);
    function confirm(){
      saved.current=true;
      try {sessionStorage.removeItem(draftKey);} catch {/* storage can be unavailable */}
      onDone();
    }
    try {
      const response = { newPct: pct, reason: reason.trim(), liked: liked.trim(), disliked: disliked.trim() };
      if (independent && claim) await survey.submitIndependentPost(sessionId, {...response, authorClaim: claim});
      else await survey.submitPost(sessionId, {
        ...response, changed: changed ?? false,
        ...(claimEnabled && claim ? { authorClaim: claim } : {}),
      });
      confirm();
    } catch (err) {
      const actual=await api.getSession(sessionId).catch(()=>null);
      if(actual?.status==="post_done")confirm();
      else setError(errorText(err));
    } finally {
      pending.current=false;
      setBusy(false);
    }
  }

  if(!restored)return <>
    <Header step={4} memberId={memberId} />
    <Loading label="작성 중인 평가를 불러오는 중이에요." />
  </>;

  return (
    <SurveyPage memberId={memberId} step={4} title={computedChange ? "결과를 확인한 지금, 자신의 기여도를 다시 평가해 주세요." : "결과를 본 뒤의 생각을 알려 주세요"}
      back={onBack && <SurveyBack label="결과 다시 보기" onBack={onBack} disabled={busy} />}>
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <VStack gap={6}>
          <fieldset disabled={busy} className="jr-survey-fields">
          <legend className="jr-survey-group">필수 응답 {missing.length === 0 && <Badge variant="success" icon={<Icon icon="check" size="sm" />} label="응답 입력 완료" />}</legend>
          {!computedChange && <FieldState label="생각이 바뀌었는지" ready={changed !== null}><RadioList
            label="처음 고른 기여도에서 생각이 바뀌었나요?"
            value={changed === null ? "" : changed ? "yes" : "no"}
            onChange={(v) => setChanged(v === "yes")}
            orientation="vertical"
          >
            <RadioListItem value="yes" label="바뀌었어요" />
            <RadioListItem value="no" label="그대로예요" />
          </RadioList></FieldState>}
          <FieldState label="지금 생각하는 내 기여도" help="결과를 읽은 뒤 지금 느끼는 기여도를 선택해 주세요." ready={pct !== null && !percentError(pct)} error={percentError(pct)}><PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} step={independent ? 5 : 1} firstKey={independent ? "min" : "hint"} /></FieldState>
          {claimEnabled && <ClaimQuestion value={claim} onChange={setClaim} />}
          <FieldState label="그렇게 생각한 이유" help={claimEnabled ? "결과를 본 뒤 선택한 기여도 비율을 고른 이유를 적어 주세요." : "결과를 본 뒤 내 기여도 비율을 그렇게 판단한 이유를 적어 주세요."} ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}><TextArea label="그렇게 생각한 이유" value={reason} onChange={(v) => setReason(v)} rows={3} maxLength={1000} isRequired /></FieldState>
          </fieldset>
          <fieldset disabled={busy} className="jr-survey-fields jr-survey-optional">
          <legend className="jr-survey-group">사용 의견 (선택)</legend>
          <TextArea label="이 에디터에서 좋았던 점" value={liked} onChange={(v) => setLiked(v)} rows={3} maxLength={1000} isOptional />
          <TextArea label="불편했던 점" value={disliked} onChange={(v) => setDisliked(v)} rows={3} maxLength={1000} isOptional />
          </fieldset>
          <Footer busy={busy} label="제출하기" missing={missing} missingId="post-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

/** This component is mounted on the completed screen for the independent survey version. */
export function SurveyComparison({ sessionId }: { sessionId: string }) {
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof api.surveyComparison>>>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load() {
    setBusy(true);
    setFailed(false);
    try {
      setAnswer(await api.surveyComparison(sessionId));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const [receiptFailed, setReceiptFailed] = useState(false);
  const recordView = useCallback(async () => {
    setReceiptFailed(false);
    try { await api.markSurveyComparison(sessionId); }
    catch { setReceiptFailed(true); }
  }, [sessionId]);
  useEffect(() => {
    if (answer) void recordView();
  }, [answer, recordView]);
  // Also the server display record of the first time the comparison was shown (contract 2.27.0);
  // survey_comparison_first_viewed_at above stays as it is.
  useRecordDisplay(sessionId, "comparison_shown", answer ? NO_SUMMARY : null);
  const before = answer?.pre;
  const after = answer?.post;
  const delta = answer?.difference_pp;
  const claims = {yes:"예", no:"아니요", unsure:"잘 모르겠어요"};
  if (!after || !before || delta === undefined) return <>
    <Button label="작성 전후 평가 비교 보기" variant="secondary" isLoading={busy} isDisabled={busy} onClick={() => void load()} />
    {failed && <Banner status="error" role="alert" title="평가 비교를 불러오지 못했어요. 다시 눌러 주세요." />}
  </>;
  return <section aria-label="PRE·POST 비교">
    {receiptFailed && <Banner status="error" role="alert" title="평가 비교를 본 기록을 저장하지 못했어요." />}
    {receiptFailed && <Button label="열람 기록 다시 저장" onClick={() => void recordView()} />}
    <dl className="jr-saved-answers">
      <div><dt>사전 기여도</dt><dd>{before.self_pct}%</dd></div>
      <div><dt>사후 기여도</dt><dd>{after.new_pct}%</dd></div>
      <div><dt>기여도 차이</dt><dd>{delta > 0 ? "+" : ""}{delta}%p</dd></div>
      <div><dt>사전 저자 주장</dt><dd>{before.author_claim ? claims[before.author_claim] : "미기록"}</dd></div>
      <div><dt>사후 저자 주장</dt><dd>{after.author_claim ? claims[after.author_claim] : "미기록"}</dd></div>
      <div><dt>사전 판단 이유</dt><dd>{before.reason}</dd></div>
      <div><dt>사후 판단 이유</dt><dd>{after.reason}</dd></div>
    </dl>
  </section>;
}
