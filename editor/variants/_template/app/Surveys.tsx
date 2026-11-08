"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import { ApiError, PercentField, survey } from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { Header } from "./ui";

function errorText(e: unknown): string {
  return e instanceof ApiError ? "저장하지 못했어요. 다시 눌러 주세요." : "서버에 연결하지 못했어요. 다시 눌러 주세요.";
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
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = [pct === null && "기여도", !reason.trim() && "이유"].filter(Boolean) as string[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPre(sessionId, { selfPct: pct, reason: reason.trim() });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurveyPage
      eyebrow="자기평가"
      title="이 글에서 내 기여도는 몇 %라고 생각하나요?"
      lead="결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요."
    >
      <form onSubmit={submit} noValidate>
        <VStack gap={6}>
          {/* SDK slider: starts with no value (no anchor), keep it as is. */}
          <PercentField label="내 기여도" value={pct} onChange={setPct} />
          <TextArea label="왜 그렇게 생각했나요?" value={reason} onChange={(v) => setReason(v)} rows={4} maxLength={1000} isRequired />
          <Footer busy={busy} label="결과 보기" missing={missing} missingId="pre-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

export function PostSurvey({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [changed, setChanged] = useState<boolean | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [liked, setLiked] = useState("");
  const [disliked, setDisliked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draftKey = `cowrite:post_draft:${sessionId}`;
  const missing = [changed === null && "생각이 바뀌었는지", pct === null && "지금 생각하는 기여도", !reason.trim() && "이유"].filter(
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
      }
    } catch {
      /* ignore */
    }
  }, [draftKey]);
  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ changed, pct, reason, liked, disliked }));
    } catch {
      /* ignore */
    }
  }, [draftKey, changed, pct, reason, liked, disliked]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || changed === null || pct === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPost(sessionId, {
        changed,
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

  return (
    <SurveyPage eyebrow="다시 평가" title="결과를 본 뒤의 생각을 알려 주세요">
      <form onSubmit={submit} noValidate>
        <VStack gap={6}>
          <RadioList
            label="처음 고른 기여도에서 생각이 바뀌었나요?"
            value={changed === null ? "" : changed ? "yes" : "no"}
            onChange={(v) => setChanged(v === "yes")}
            orientation="horizontal"
          >
            <RadioListItem value="yes" label="바뀌었어요" />
            <RadioListItem value="no" label="그대로예요" />
          </RadioList>
          <PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} />
          <TextArea label="그렇게 생각한 이유" value={reason} onChange={(v) => setReason(v)} rows={3} maxLength={1000} isRequired />
          <TextArea label="이 에디터에서 좋았던 점" value={liked} onChange={(v) => setLiked(v)} rows={3} maxLength={1000} isOptional />
          <TextArea label="불편했던 점" value={disliked} onChange={(v) => setDisliked(v)} rows={3} maxLength={1000} isOptional />
          <Footer busy={busy} label="제출하기" missing={missing} missingId="post-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}
