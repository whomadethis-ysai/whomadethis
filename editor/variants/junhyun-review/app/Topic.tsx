"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Link } from "@astryxdesign/core/Link";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { VARIANT, api, createSession, SEED_QUESTION, INDEPENDENT_POST_UI_VERSION, INDEPENDENT_JUDGE_UI_VERSION, INVERSE_OWNERSHIP_RUBRIC, studyOnboardingPath, studyOnboardingRecovery, studySessionInProgress } from "@whomade/editor-sdk";
import { useEffect, useId, useState } from "react";
import { CardPage, Header, PageTitle } from "./ui";
import { FieldState } from "./FieldState";
import { CHAPTER_TASK, LEGACY_CHAPTER_TASK, COWRITE_RESULTS_UI_VERSION } from "./results-ui-version";

const READY_STATUS = { type: "success" } as const;
const legacyGuidance = LEGACY_CHAPTER_TASK.text.split("\n");
const INTENT_LABEL = "글에서 전하고 싶은 내용";

export default function Topic({
  memberId,
  onStart,
  onLogout,
}: {
  memberId: string;
  onStart: (sessionId: string) => void;
  onLogout: () => void;
}) {
  const [topic, setTopic] = useState("");
  const [keywords, setKeywords] = useState("");
  const [intent, setIntent] = useState("");
  const words = keywords.split(",").map((s) => s.trim()).filter(Boolean);
  const keywordsValid = words.length > 0 && words.length <= 8 && new Set(words).size === words.length && words.every((w) => w.length <= 100);
  const seedValid = keywordsValid && !!intent.trim();
  const [error, setError] = useState<string | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const onboardingPath = studyOnboardingPath();
  // Study: one writing at a time (409 session_in_progress, contract 2.31.0): link to the unfinished one.
  const [resume, setResume] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [judgeConsent, setJudgeConsent] = useState(false);
  const [capabilities, setCapabilities] = useState<Awaited<ReturnType<typeof api.judgeConsentStatus>>>();
  const [capabilitiesError, setCapabilitiesError] = useState(false);
  const [capabilitiesAttempt, setCapabilitiesAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void api.judgeConsentStatus().then((settings) => {
      if (live) setCapabilities(settings);
    }).catch(() => { if (live) setCapabilitiesError(true); });
    return () => { live = false; };
  }, [capabilitiesAttempt]);
  const v6 = capabilities?.chapter_v6 === true;
  const legacy = capabilities?.chapter_v6 === false;
  const canOfferJudgeConsent = v6 && capabilities?.enabled && process.env.NEXT_PUBLIC_JUDGE_DISCLOSURE === "1";
  const tooLong = topic.length > 100;
  const topicValid = !!topic.trim() && !tooLong;
  const intentValid = !!intent.trim();
  const startHintId = useId();
  const missingFields = [
    !topicValid && "주제",
    !keywordsValid && "키워드",
    !intentValid && INTENT_LABEL,
  ].filter(Boolean);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!capabilities || !topic.trim() || tooLong || !seedValid || busy) return;
    setBusy(true);
    setError(null);
    setOnboarding(false);
    setResume(null);
    try {
      const consented = canOfferJudgeConsent && judgeConsent;
      const { sessionId } = await createSession({
        variant: VARIANT,
        topic: topic.trim(),
        reviewEnabled: true,
        submitMinChars: 400,
        submitMaxChars: 700,
        studyVersions: v6
          ? { task: CHAPTER_TASK, rubricVersion: INVERSE_OWNERSHIP_RUBRIC }
          : { task: LEGACY_CHAPTER_TASK },
        resultsUiVersion: !v6 ? COWRITE_RESULTS_UI_VERSION
          : consented ? INDEPENDENT_JUDGE_UI_VERSION : INDEPENDENT_POST_UI_VERSION,
        ...(consented ? { judgeDisclosureConsent: true } : {}),
        keywordSeed: { protocol: "keyword-chapter-v2", question: v6 ? CHAPTER_TASK.text : SEED_QUESTION, keywords: words, intent: intent.trim() },
      });
      onStart(sessionId);
    } catch (err) {
      const busyWith = studySessionInProgress(err);
      setResume(busyWith?.path ?? null);
      const recovery = studyOnboardingRecovery(err);
      setOnboarding(!!recovery);
      setError(busyWith?.message ?? recovery ?? "글을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Header step={1} memberId={memberId} onLogout={onLogout} />
      <CardPage className={legacy ? "jr-topic jr-topic-v3" : "jr-topic"}>
          <form onSubmit={start} noValidate>
            <VStack gap={6}>
              {legacy ? <>
              <PageTitle eyebrow="새 글" title="무엇에 대해 쓸까요?"
                lead="오늘의 질문을 읽고, 그 질문에 답하는 글의 주제를 자유롭게 정해 주세요." />
              <div className="jr-question"><strong>오늘의 질문</strong><p>{SEED_QUESTION}</p></div>
              <FieldState
                label="주제"
                help="오늘의 질문에 답할 글의 제목이나 주제를 적어 주세요."
                ready={topicValid}
                error={tooLong ? "주제는 100자 이내로 입력해 주세요." : topic.length > 0 && !topic.trim() ? "공백 이외의 주제를 입력해 주세요." : undefined}
                inlineIndicator
              >
                <TextInput
                  label="주제"
                  value={topic}
                  onChange={setTopic}
                  placeholder="예: 지난 주말에 있었던 일"
                  autoComplete="off"
                  hasAutoFocus
                  isRequired
                  controlClassName="jr-topic-control"
                  status={topicValid ? READY_STATUS : undefined}
                />
              </FieldState>
              <FieldState
                label="키워드"
                help="쉼표로 구분해 중복 없이 1–8개를 적어 주세요. AI가 제안할 때 참고해요. 본문 글자 수에는 포함되지 않아요."
                ready={keywordsValid}
                error={keywords.length > 0 && !keywordsValid ? "중복 없이 1~8개, 각 100자 이내로 입력해 주세요." : undefined}
                inlineIndicator
              >
                <TextInput
                  label="키워드 (쉼표로 구분, 5개 내외)"
                  value={keywords}
                  onChange={setKeywords}
                  placeholder="예: 여행, 바다, 친구, 기차, 변화"
                  autoComplete="off"
                  isRequired
                  controlClassName="jr-topic-control"
                  status={keywordsValid ? READY_STATUS : undefined}
                  ref={(input) => { if (input) input.maxLength = 808; }}
                />
              </FieldState>
              <FieldState
                label={INTENT_LABEL}
                help="이 글에서 전달하고 싶은 생각이나 메시지를 자유롭게 적어 주세요."
                ready={intentValid}
                error={intent.length > 0 && !intentValid ? "공백 이외의 내용을 입력해 주세요." : undefined}
                inlineIndicator
              >
                <TextArea
                  label={INTENT_LABEL}
                  value={intent}
                  onChange={setIntent}
                  placeholder="예: 친구와 떠난 여행에서 작은 경험이 오래 기억에 남는 이유를 쓰고 싶어요."
                  rows={2}
                  isRequired
                  controlClassName="jr-topic-control"
                  status={intentValid ? READY_STATUS : undefined}
                  ref={(input) => { if (input) input.maxLength = 1000; }}
                />
              </FieldState>
              <section className="jr-writing-mode" aria-label="작성 방식">
                <strong>작성 방식</strong>
                <p>{legacyGuidance[0]}</p>
                <p className="mt-hint">{legacyGuidance[1]}</p>
              </section>
              </> : <>
              <PageTitle title="새 글" lead={v6 ? CHAPTER_TASK.text : undefined} />
              <TextInput label="주제" value={topic} onChange={setTopic} autoComplete="off"
                isRequired status={tooLong ? {type:"error",message:"주제는 100자 이내로 입력해 주세요."} : undefined} />
              <TextInput label="키워드 (쉼표로 구분, 5개 내외)" value={keywords} onChange={setKeywords}
                placeholder="예: 여행, 바다, 친구" autoComplete="off" isRequired
                status={keywords.length > 0 && !keywordsValid
                  ? {type:"error",message:"쉼표로 구분해 중복 없이 1–8개, 각 100자 이내로 입력해 주세요."} : undefined}
                ref={input => { if (input) input.maxLength = 808; }} />
              <TextArea label={INTENT_LABEL} value={intent} onChange={setIntent} rows={2} placeholder="예: 여행에서 용기를 낸 순간" isRequired
                ref={input => { if (input) input.maxLength = 1000; }} />
              {v6 && <p className="mt-hint jr-task-length">400–700자로 쓰고, 배정된 역할에 따라 AI와 함께 작성해요.</p>}
              </>}
              {capabilitiesError && <Banner role="alert" status="error" title="작성 과제를 불러오지 못했어요." />}
              {capabilitiesError && <Button label="다시 시도" onClick={() => {
                setCapabilitiesError(false);
                setCapabilitiesAttempt(attempt => attempt + 1);
              }} />}
              {canOfferJudgeConsent && <section className="jr-writing-mode" aria-label="선택 연구 동의">
                <p>원하면 글뭉치 기록에 기반한 독립 기계평가 공개 연구에 참여할 수 있어요. 동의한 참가자는 두 집단 중 하나에 무작위로 배정돼요. 동의하더라도 배정이나 평가 준비 상태에 따라 기계평가가 공개되지 않을 수 있어요.</p>
                <CheckboxInput
                label="기계 평가 공개에 동의합니다"
                value={judgeConsent} onChange={setJudgeConsent} /></section>}
              {error && <Banner role="alert" status="error" title={error} />}
              <div className="jr-topic-actions">
                <Button
                  label={busy ? "준비하는 중" : "쓰기 시작"}
                  variant="primary"
                  type="submit"
                  size="lg"
                  isLoading={busy}
                  isDisabled={!capabilities || !topicValid || !seedValid}
                  aria-describedby={missingFields.length > 0 ? startHintId : undefined}
                />
                {missingFields.length > 0 && (
                  <p id={startHintId} className="mt-hint jr-field-help jr-topic-start-hint" role="status">
                    쓰기를 시작하려면 입력을 확인해 주세요. {missingFields.join(", ")}
                  </p>
                )}
                {/* Study: before starting, go back and pick the other method (contract 2.31.0; rehearsal 2026-11-30). */}
                {onboardingPath && <Button label="글쓰기 방식 다시 고르기" variant="secondary" size="lg"
                  onClick={() => window.location.assign(onboardingPath)} />}
              </div>
              {resume && <Link href={resume}>쓰던 글 이어 쓰기</Link>}
            {onboarding && (onboardingPath
                ? <Link href={onboardingPath}>연구 참여 안내로 이동</Link>
                : <p role="status">이 미리보기에는 연구 참여 안내가 연결되어 있지 않아요.</p>)}
            </VStack>
          </form>
      </CardPage>
    </>
  );
}
