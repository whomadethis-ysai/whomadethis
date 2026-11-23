"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import { ApiError, PercentField, api, survey, usesPreDefaultsOnPost, type StoredPreSurvey } from "@whomade/editor-sdk";
import { useEffect, useRef, useState } from "react";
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
    <Button label={label} variant="ghost" size="sm" isDisabled={disabled} isLoading={busy} onClick={() => void goBack()} />
    {failed && <p className="mt-error" role="alert">돌아가지 못했어요. 다시 눌러 주세요.</p>}
  </VStack>;
}

function useAuthorClaimMode(sessionId:string): {enabled:boolean|null;error:boolean;retry:()=>void} {
  const [enabled,setEnabled]=useState<boolean|null>(null);
  const [error,setError]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let live=true;
    setError(false);
    api.getBaseline(sessionId).then(b=>{if(live)setEnabled(b.seed?.protocol==="keyword-chapter-v2");})
      .catch(()=>{if(live)setError(true);});
    return ()=>{live=false};
  },[sessionId,attempt]);
  return {enabled,error,retry:()=>setAttempt(value=>value+1)};
}
function ClaimQuestion({value,onChange}:{value:AuthorClaim|null;onChange:(v:AuthorClaim)=>void}) {
  return <FieldState label="저자 주장" ready={value !== null} help="이 글의 저자로 자신을 소개할 의향이 있는지 묻는 질문이에요."><RadioList label="다른 사람에게 이 글의 저자로 자신을 밝히겠습니까?"
    value={value??""} onChange={v=>onChange(v as AuthorClaim)} orientation="vertical">
    <RadioListItem value="yes" label="예" />
    <RadioListItem value="no" label="아니요" />
    <RadioListItem value="unsure" label="잘 모르겠어요" />
  </RadioList></FieldState>;
}

function SurveyPage({ memberId, eyebrow, title, lead, back, children }: { memberId: string | null; eyebrow: string; title: string; lead?: string; back?: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      <Header memberId={memberId} />
      <CardPage className="jr-survey">
          <VStack gap={6}>
            {back}
            <PageTitle eyebrow={eyebrow} title={title} lead={lead} />
            {children}
          </VStack>
      </CardPage>
    </>
  );
}

function SurveyLoad({memberId,failed,retry}:{memberId:string|null;failed:boolean;retry:()=>void}) {
  return <><Header memberId={memberId}/>{failed
    ? <CardPage><Banner status="error" title="평가 질문을 불러오지 못했어요."
        endContent={<Button label="다시 불러오기" onClick={retry}/>}/></CardPage>
    : <Loading label="평가 질문을 불러오는 중이에요." />}</>;
}

function Footer({ busy, label, missing, missingId, error }: { busy: boolean; label: string; missing: string[]; missingId: string; error: string | null }) {
  return (
    <VStack gap={3}>
      <p className="mt-hint" role="status">{busy ? "서버에 저장하는 중이에요." : "준비됨은 입력 검사 결과예요. 제출 후 서버가 확인해야 저장돼요."}</p>
      <div className="mt-form-actions">
        <Button
          label={label}
          variant="primary"
          type="submit"
          size="lg"
          isLoading={busy}
          isDisabled={busy || missing.length > 0}
          aria-describedby={missing.length ? missingId : undefined}
        />
        {missing.length > 0 && (
          <span id={missingId} className="mt-hint">
            아직 남은 항목: {missing.join(", ")}
          </span>
        )}
      </div>
      {error && (
        <Banner role="alert" status="error" title={error} />
      )}
    </VStack>
  );
}

export function PreSurvey({ memberId, sessionId, onDone, onBack }: SurveyProps) {
  const {enabled:claimEnabled,error:claimLoadError,retry}=useAuthorClaimMode(sessionId);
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

  if(claimEnabled===null)return <SurveyLoad memberId={memberId} failed={claimLoadError} retry={retry}/>;

  return (
    <SurveyPage
      memberId={memberId}
      eyebrow="자기평가"
      title="이 글에서 내 기여도는 몇 %라고 생각하나요?"
      lead="결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요."
      back={onBack && <SurveyBack label="글 다시 고치기" onBack={onBack} disabled={busy} />}
    >
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <VStack gap={6}>
          <fieldset disabled={busy} className="jr-survey-fields">
          <legend className="jr-survey-group">필수 응답 {missing.length === 0 && <Badge variant="success" label="완료" />}</legend>
          {/* SDK slider: starts with no value (no anchor), keep it as is. */}
          <FieldState label="내 기여도" help="이 글에 자신이 얼마나 기여했다고 느끼는지 표시해 주세요. 정해진 답은 없어요." ready={pct !== null && !percentError(pct)} error={percentError(pct)}><PercentField label="내 기여도" value={pct} onChange={setPct} /></FieldState>
          {claimEnabled && <ClaimQuestion value={claim} onChange={setClaim} />}
          <FieldState label="왜 그렇게 생각했나요?" help={claimEnabled ? "위에서 선택한 기여도 비율을 고른 이유를 적어 주세요." : "내 기여도 비율을 그렇게 판단한 이유를 적어 주세요."} ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}><TextArea label="왜 그렇게 생각했나요?" value={reason} onChange={(v) => setReason(v)} rows={4} maxLength={1000} isRequired /></FieldState>
          </fieldset>
          <Footer busy={busy} label="결과 보기" missing={missing} missingId="pre-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

export function PostSurvey(props: SurveyProps) {
  const { memberId, sessionId } = props;
  const [pre, setPre] = useState<StoredPreSurvey | null>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setFailed(false);
    void api.getSession(sessionId, { includeResultsUiVersion: true })
      .then(session => usesPreDefaultsOnPost(session.results_ui_version) ? survey.getPre(sessionId) : null)
      .then(answer => { if (current) setPre(answer); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [sessionId, attempt]);
  if (pre === undefined) return <SurveyLoad memberId={memberId} failed={failed} retry={() => setAttempt(n => n + 1)} />;
  return <PostSurveyForm {...props} pre={pre} />;
}

function InheritedAnswer({ inherited, children }: { inherited: boolean; children: React.ReactNode }) {
  return <div data-pre-default={inherited || undefined} className="jr-pre-answer">
    {inherited && <span className="jr-pre-answer-note">사전 응답</span>}
    {children}
  </div>;
}

function PostSurveyForm({ memberId, sessionId, onDone, onBack, pre }: SurveyProps & { pre: StoredPreSurvey | null }) {
  const {enabled:claimEnabled,error:claimLoadError,retry}=useAuthorClaimMode(sessionId);
  const [claim,setClaim]=useState<AuthorClaim|null>(pre?.author_claim ?? null);
  const [reportedChange, setChanged] = useState<boolean | null>(null);
  const [pct, setPct] = useState<number | null>(pre?.self_pct ?? null);
  const [reason, setReason] = useState(pre?.reason ?? "");
  const [liked, setLiked] = useState("");
  const [disliked, setDisliked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending=useRef(false);
  const [restored,setRestored]=useState(false);
  const saved=useRef(false);
  const draftKey = `cowrite:post_draft:${sessionId}`;
  // The existing changed field tracks the contribution percentage. Author claim
  // keeps its separate server-computed flag, and reasons are always stored as text.
  const changed = pre ? pct !== pre.self_pct : reportedChange;
  const missing = [changed === null && "생각이 바뀌었는지", (pct === null || percentError(pct)) && "지금 생각하는 기여도", !reason.trim() && "이유",
    claimEnabled && claim === null && "저자 주장"].filter(
    Boolean,
  ) as string[];

  // Keep unsent answers through a refresh (SPEC 6).
  useEffect(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(draftKey) ?? "null");
      if (d) {
        if (typeof d.changed === "boolean") setChanged(d.changed);
        if (d.pct === null || typeof d.pct === "number") setPct(d.pct);
        if (typeof d.reason === "string") setReason(d.reason);
        if (typeof d.liked === "string") setLiked(d.liked);
        if (typeof d.disliked === "string") setDisliked(d.disliked);
        if (d.claim === null || ["yes", "no", "unsure"].includes(d.claim)) setClaim(d.claim);
      }
    } catch {
      /* ignore */
    }
    setRestored(true);
  }, [draftKey]);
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
    if (missing.length || changed === null || pct === null || pending.current) return;
    pending.current=true;
    setBusy(true);
    setError(null);
    function confirm(){
      saved.current=true;
      try {sessionStorage.removeItem(draftKey);} catch {/* storage can be unavailable */}
      onDone();
    }
    try {
      await survey.submitPost(sessionId, {
        changed,
        ...(claimEnabled && claim ? {authorClaim:claim}: {}),
        newPct: pct,
        reason: reason.trim(),
        liked: liked.trim(),
        disliked: disliked.trim(),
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

  if(claimEnabled===null || !restored)return <SurveyLoad memberId={memberId} failed={claimLoadError} retry={retry}/>;

  return (
    <SurveyPage memberId={memberId} eyebrow="다시 평가" title="결과를 본 뒤의 생각을 알려 주세요"
      back={onBack && <SurveyBack label="결과 다시 보기" onBack={onBack} disabled={busy} />}>
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <VStack gap={6}>
          <fieldset disabled={busy} className="jr-survey-fields">
          <legend className="jr-survey-group">필수 응답 {missing.length === 0 && <Badge variant="success" label="완료" />}</legend>
          {pre && <p className="mt-hint">회색은 사전 응답이에요. 바꾸고 싶은 답만 수정하세요.</p>}
          {!pre && <FieldState label="생각이 바뀌었는지" ready={changed !== null}><RadioList
            label="처음 고른 기여도에서 생각이 바뀌었나요?"
            value={changed === null ? "" : changed ? "yes" : "no"}
            onChange={(v) => setChanged(v === "yes")}
            orientation="vertical"
          >
            <RadioListItem value="yes" label="바뀌었어요" />
            <RadioListItem value="no" label="그대로예요" />
          </RadioList></FieldState>}
          <InheritedAnswer inherited={!!pre && pct === pre.self_pct}><FieldState label="지금 생각하는 내 기여도" help="결과를 읽은 뒤 지금 느끼는 기여도를 선택해 주세요." ready={pct !== null && !percentError(pct)} error={percentError(pct)}><PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} /></FieldState></InheritedAnswer>
          {claimEnabled && <InheritedAnswer inherited={!!pre && claim !== null && claim === pre.author_claim}><ClaimQuestion value={claim} onChange={setClaim} /></InheritedAnswer>}
          <InheritedAnswer inherited={!!pre && reason.trim() === pre.reason}><FieldState label="그렇게 생각한 이유" help={claimEnabled ? "결과를 본 뒤 선택한 기여도 비율을 고른 이유를 적어 주세요." : "결과를 본 뒤 내 기여도 비율을 그렇게 판단한 이유를 적어 주세요."} ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}><TextArea label="그렇게 생각한 이유" value={reason} onChange={(v) => setReason(v)} rows={3} maxLength={1000} isRequired /></FieldState></InheritedAnswer>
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
