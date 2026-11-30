"use client";

import { Link } from "@astryxdesign/core/Link";
import { Button } from "@astryxdesign/core/Button";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { COPYRIGHT_STUDY_VERSIONS, COPYRIGHT_TASK, VARIANT, createSession, studyOnboardingPath, studyOnboardingRecovery, studySessionInProgress } from "@whomade/editor-sdk";
import { useState } from "react";
import { CardPage, Header, PageTitle, StepProgress } from "./ui";

/**
 * Version of this variant's results screen (copyright section + AI solo draft), kept in the session META.
 * v9 is the official rubric-copyright made from the seungwoo-rubric-copyright preview (its results v1,
 * preview v5): the new PRE/POST items, PRE shown on the results screen, results ①–⑤. Sessions of
 * the earlier rubric-copyright screens keep v1–v8 and the preview's keep
 * seungwoo-rubric-copyright-results-v1, so the three stay apart in the data.
 */
export const RESULTS_UI_VERSION = "rubric-copyright-results-v9";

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
  const [error, setError] = useState<string | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const onboardingPath = studyOnboardingPath();
  // Study: one writing at a time (409 session_in_progress, contract 2.31.0): link to the unfinished one.
  const [resume, setResume] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tooLong = topic.length > 100;

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!topic.trim() || tooLong || busy) return;
    setBusy(true);
    setError(null);
    setOnboarding(false);
    setResume(null);
    try {
      const { sessionId } = await createSession({
        variant: VARIANT,
        topic: topic.trim(),
        resultsUiVersion: RESULTS_UI_VERSION,
        // Longer stories than the default 120–200 (stored, so earlier sessions keep 120–200).
        submitMinChars: 120,
        submitMaxChars: 700,
        // Analysis and rubric versions, the task id and the exact task wording shown below (E1/E3).
        studyVersions: COPYRIGHT_STUDY_VERSIONS,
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
      <Header memberId={memberId} onLogout={onLogout} />
      <CardPage>
        <form onSubmit={start} noValidate>
          <VStack gap={6}>
            <StepProgress step={1} />
            <PageTitle eyebrow="새 글" title="무엇에 대해 쓸까요?" lead={COPYRIGHT_TASK.text} />
            <Text as="p" type="supporting" color="secondary">
              120자에서 700자 사이로 써요. 주제는 한 줄이면 충분해요.
            </Text>
            <TextInput
              label="주제"
              value={topic}
              onChange={(v) => setTopic(v)}
              placeholder="예: 비 오는 날 만난 고양이"
              autoComplete="off"
              hasAutoFocus
              status={
                error
                  ? { type: "error", message: error }
                  : tooLong
                    ? { type: "error", message: `주제는 100자까지 쓸 수 있어요. (지금 ${topic.length}자)` }
                    : undefined
              }
            />
            {resume && <Link href={resume}>쓰던 글 이어 쓰기</Link>}
            {onboarding && (onboardingPath
                ? <Link href={onboardingPath}>연구 참여 안내로 이동</Link>
                : <p role="status">이 미리보기에는 연구 참여 안내가 연결되어 있지 않아요.</p>)}
            <Button
              label={busy ? "준비하는 중" : "쓰기 시작"}
              variant="primary"
              type="submit"
              size="lg"
              isLoading={busy}
              isDisabled={!topic.trim() || tooLong}
            />
            {/* Study: before starting, go back and pick the other method (contract 2.31.0; rehearsal 2026-11-30). */}
            {onboardingPath && <Button label="글쓰기 방식 다시 고르기" variant="secondary" size="lg"
              onClick={() => window.location.assign(onboardingPath)} />}
          </VStack>
        </form>
      </CardPage>
    </>
  );
}
