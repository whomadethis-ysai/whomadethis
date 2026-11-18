"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import { ApiError, PercentField, api, survey } from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { Header } from "./ui";
import { FieldState } from "./FieldState";

function errorText(e: unknown): string {
  return e instanceof ApiError ? "저장하지 못했어요. 다시 눌러 주세요." : "서버에 연결하지 못했어요. 다시 눌러 주세요.";
}

function percentError(value: number | null): string | undefined {
  return value !== null && (!Number.isFinite(value) || value < 0 || value > 100) ? "기여도는 0~100 사이의 값이에요." : undefined;
}

type AuthorClaim = "yes" | "no" | "unsure";
function useAuthorClaimMode(sessionId:string): {enabled:boolean|null;error:boolean} {
  const [enabled,setEnabled]=useState<boolean|null>(null);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let live=true;
    api.getBaseline(sessionId).then(b=>{if(live)setEnabled(b.seed?.protocol==="keyword-chapter-v2");})
      .catch(()=>{if(live)setError(true);});
    return ()=>{live=false};
  },[sessionId]);
  return {enabled,error};
}
function ClaimQuestion({value,onChange}:{value:AuthorClaim|null;onChange:(v:AuthorClaim)=>void}) {
  return <FieldState label="저자 주장" ready={value !== null}><RadioList label="다른 사람에게 이 글의 저자로 자신을 밝히겠습니까?"
    value={value??""} onChange={v=>onChange(v as AuthorClaim)} orientation="horizontal">
    <RadioListItem value="yes" label="예" />
    <RadioListItem value="no" label="아니요" />
    <RadioListItem value="unsure" label="잘 모르겠어요" />
  </RadioList></FieldState>;
}

function SurveyPage({ eyebrow, title, lead, children }: { eyebrow: string; title: string; lead?: string; children: React.ReactNode }) {
  return (
    <>
      <Header />
      <main className="mt-page">
        <Card padding={8} elevation="low">
          <VStack gap={6}>
            <VStack gap={2}>
              <Text type="label" color="secondary">
                {eyebrow}
              </Text>
              <Heading level={1}>{title}</Heading>
              {lead && (
                <Text as="p" color="secondary">
                  {lead}
                </Text>
              )}
            </VStack>
            {children}
          </VStack>
        </Card>
      </main>
    </>
  );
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
          isDisabled={missing.length > 0}
          aria-describedby={missing.length ? missingId : undefined}
        />
        {missing.length > 0 && (
          <span id={missingId} className="mt-hint">
            아직 남은 항목: {missing.join(", ")}
          </span>
        )}
      </div>
      {error && (
        <p className="mt-error" role="alert">
          {error}
        </p>
      )}
    </VStack>
  );
}

export function PreSurvey({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const {enabled:claimEnabled,error:claimLoadError}=useAuthorClaimMode(sessionId);
  const [claim,setClaim]=useState<AuthorClaim|null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = [pct === null && "기여도", !reason.trim() && "이유",
    claimEnabled && claim === null && "저자 주장"].filter(Boolean) as string[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPre(sessionId, { selfPct: pct, reason: reason.trim(), ...(claimEnabled && claim ? {authorClaim:claim}: {}) });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if(claimEnabled===null) return <p role="status">{claimLoadError?"연구 프로토콜 확인 실패. 다시 불러와 주세요.":"연구 프로토콜을 확인하고 있습니다."}</p>;
  return (
    <SurveyPage
      eyebrow="자기평가"
      title="이 글에서 내 기여도는 몇 %라고 생각하나요?"
      lead="결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요."
    >
      <form onSubmit={submit} noValidate>
        <VStack gap={6}>
          {/* SDK slider: starts with no value (no anchor), keep it as is. */}
          <FieldState label="내 기여도" ready={pct !== null && !percentError(pct)} error={percentError(pct)}><PercentField label="내 기여도" value={pct} onChange={setPct} /></FieldState>
          {claimEnabled && <ClaimQuestion value={claim} onChange={setClaim} />}
          <FieldState label="왜 그렇게 생각했나요?" ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}><TextArea label="왜 그렇게 생각했나요?" value={reason} onChange={(v) => setReason(v)} rows={4} maxLength={1000} isRequired /></FieldState>
          <Footer busy={busy} label="결과 보기" missing={missing} missingId="pre-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

export function PostSurvey({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const {enabled:claimEnabled,error:claimLoadError}=useAuthorClaimMode(sessionId);
  const [claim,setClaim]=useState<AuthorClaim|null>(null);
  const [changed, setChanged] = useState<boolean | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [liked, setLiked] = useState("");
  const [disliked, setDisliked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draftKey = `cowrite:post_draft:${sessionId}`;
  const missing = [changed === null && "생각이 바뀌었는지", pct === null && "지금 생각하는 기여도", !reason.trim() && "이유",
    claimEnabled && claim === null && "저자 주장"].filter(
    Boolean,
  ) as string[];

  // Keep unsent answers through a refresh (SPEC 6).
  useEffect(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(draftKey) ?? "null");
      if (d) {
        setChanged(d.changed);
        setPct(d.pct);
        setReason(d.reason);
        setLiked(d.liked);
        setDisliked(d.disliked);
        setClaim(d.claim ?? null);
      }
    } catch {
      /* ignore */
    }
  }, [draftKey]);
  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ changed, pct, reason, liked, disliked, claim }));
    } catch {
      /* ignore */
    }
  }, [draftKey, changed, pct, reason, liked, disliked, claim]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || changed === null || pct === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPost(sessionId, {
        changed,
        ...(claimEnabled && claim ? {authorClaim:claim}: {}),
        newPct: pct,
        reason: reason.trim(),
        liked: liked.trim(),
        disliked: disliked.trim(),
      });
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if(claimEnabled===null) return <p role="status">{claimLoadError?"연구 프로토콜 확인 실패. 다시 불러와 주세요.":"연구 프로토콜을 확인하고 있습니다."}</p>;
  return (
    <SurveyPage eyebrow="다시 평가" title="결과를 본 뒤의 생각을 알려 주세요">
      <form onSubmit={submit} noValidate>
        <VStack gap={6}>
          <FieldState label="생각이 바뀌었는지" ready={changed !== null}><RadioList
            label="처음 고른 기여도에서 생각이 바뀌었나요?"
            value={changed === null ? "" : changed ? "yes" : "no"}
            onChange={(v) => setChanged(v === "yes")}
            orientation="horizontal"
          >
            <RadioListItem value="yes" label="바뀌었어요" />
            <RadioListItem value="no" label="그대로예요" />
          </RadioList></FieldState>
          <FieldState label="지금 생각하는 내 기여도" ready={pct !== null && !percentError(pct)} error={percentError(pct)}><PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} /></FieldState>
          {claimEnabled && <ClaimQuestion value={claim} onChange={setClaim} />}
          <FieldState label="그렇게 생각한 이유" ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}><TextArea label="그렇게 생각한 이유" value={reason} onChange={(v) => setReason(v)} rows={3} maxLength={1000} isRequired /></FieldState>
          <TextArea label="이 에디터에서 좋았던 점" value={liked} onChange={(v) => setLiked(v)} rows={3} maxLength={1000} isOptional />
          <TextArea label="불편했던 점" value={disliked} onChange={(v) => setDisliked(v)} rows={3} maxLength={1000} isOptional />
          <Footer busy={busy} label="제출하기" missing={missing} missingId="post-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}
