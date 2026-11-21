"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { VARIANT, createSession, SEED_QUESTION } from "@whomade/editor-sdk";
import { useId, useState } from "react";
import { Header } from "./ui";
import { FieldState } from "./FieldState";
import { LEGACY_RESULTS_UI_VERSION, PILOT_REPLAY_AVAILABLE, RESULTS_UI_VERSION } from "./results-ui-version";
import { JUDGE_RESULTS_UI_VERSION } from "./judge-ui-version";

const READY_STATUS = { type: "success" } as const;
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
  const [busy, setBusy] = useState(false);
  const [chapterPilot,setChapterPilot]=useState(false);
  const [judgeConsent,setJudgeConsent]=useState(false);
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
    if (!topic.trim() || tooLong || !seedValid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { sessionId } = await createSession({ variant: VARIANT, topic: topic.trim(), reviewEnabled: true,
  ...(chapterPilot ? {submitMinChars:400 as const,submitMaxChars:700 as const,resultsUiVersion:judgeConsent ? JUDGE_RESULTS_UI_VERSION : PILOT_REPLAY_AVAILABLE ? RESULTS_UI_VERSION : LEGACY_RESULTS_UI_VERSION,
    ...(judgeConsent ? {judgeDisclosureConsent:true as const} : {})} : {submitMinChars:180 as const}),
  keywordSeed: {protocol: chapterPilot ? "keyword-chapter-v2" : "keyword-adoption-v2", question: SEED_QUESTION, keywords: words, intent: intent.trim()} });
      onStart(sessionId);
    } catch {
      setError("글을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Header memberId={memberId} onLogout={onLogout} />
      <main className="mt-page jr-topic">
        <Card padding={8} elevation="low">
          <form onSubmit={start} noValidate>
            <VStack gap={6}>
              <VStack gap={2}>
                <Text type="label" color="secondary">
                  새 글
                </Text>
                <Heading level={1}>무엇에 대해 쓸까요?</Heading>
                <Text as="p" color="secondary">
                  오늘의 질문을 읽고, 그 질문에 답하는 글의 주제를 자유롭게 정해 주세요.
                </Text>
              </VStack>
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
                <CheckboxInput label="글뭉치 평가 파일럿 v2" value={chapterPilot} onChange={setChapterPilot} />
                <p className="mt-hint">{chapterPilot ? "선택한 글뭉치 파일럿의 목표는 400–700자예요." : "선택한 일반 글쓰기의 목표는 180–200자예요."} 일반 글쓰기는 제안 채택을, 파일럿은 완성 글의 각 부분을 평가해요.</p>
                {chapterPilot && <p>글뭉치 파일럿에서는 쓰기를 시작할 때 세 작성 조건 중 하나가 무작위로 배정돼요. AI 후보는 자유롭게 선택·거절·수정할 수 있어요.</p>}
              </section>
              {error && <p role="alert">{error}</p>}
              <div className="jr-topic-actions">
                <Button
                  label={busy ? "준비하는 중" : "쓰기 시작"}
                  variant="primary"
                  type="submit"
                  size="lg"
                  isLoading={busy}
                  isDisabled={!topicValid || !seedValid}
                  aria-describedby={missingFields.length > 0 ? startHintId : undefined}
                />
                {missingFields.length > 0 && (
                  <p id={startHintId} className="mt-hint jr-field-help jr-topic-start-hint" role="status">
                    쓰기를 시작하려면 입력을 확인해 주세요. {missingFields.join(", ")}
                  </p>
                )}
              </div>
              {chapterPilot && PILOT_REPLAY_AVAILABLE && process.env.NEXT_PUBLIC_JUDGE_DISCLOSURE === "1" && <>
                <p>글뭉치 기록으로 AI 영향도를 평가합니다. 무작위 배정에 따라 이 평가를 볼 수도 있습니다.</p>
                <CheckboxInput
                label="기계 평가 공개 연구에 참여합니다"
                value={judgeConsent} onChange={setJudgeConsent} /></>}
            </VStack>
          </form>
        </Card>
      </main>
    </>
  );
}
