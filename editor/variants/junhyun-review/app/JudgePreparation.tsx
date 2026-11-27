"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { VStack } from "@astryxdesign/core/VStack";
import { Text } from "@astryxdesign/core/Text";
import { ApiError, type JudgePreparation as Preparation } from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { ColumnPage, Header } from "./ui";

export type PreparationAdapter = (sessionId: string, signal: AbortSignal) => Promise<Preparation>;

export function JudgePreparation({ adapter, memberId, sessionId, onTerminal, onBlocked, pollMs = 3_000 }: {
  adapter: PreparationAdapter;
  memberId: string | null;
  sessionId: string;
  onTerminal: () => void;
  onBlocked: (error: ApiError) => void;
  pollMs?: number;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!done) return;
    const transition = setTimeout(onTerminal, 500);
    return () => clearTimeout(transition);
  }, [done, onTerminal]);

  useEffect(() => {
    if (done) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let failures = 0;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!document.hidden && !controller.signal.aborted) timer = setTimeout(() => void poll(), delay);
    };
    async function poll() {
      if (controller.signal.aborted || document.hidden || inFlight || failures >= 3) return;
      inFlight = true;
      try {
        const state = await adapter(sessionId, controller.signal);
        if (controller.signal.aborted) return;
        if (state.status === "done") {
          controller.abort();
          setDone(true);
          return;
        }
        if (state.status !== "waiting" || typeof state.deadline_at !== "string" ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(state.deadline_at) ||
            !Number.isFinite(Date.parse(state.deadline_at)) ||
            !Number.isInteger(state.progress_percent) || state.progress_percent < 0 || state.progress_percent >= 100) {
          throw new Error("Invalid Judge preparation response");
        }
        // Older poll snapshots can arrive after a newer one. Never display less verified coverage.
        setProgress(previous => Math.max(previous ?? 0, state.progress_percent));
        failures = 0;
        schedule(pollMs);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && (
          (error.status === 409 && ["review_required", "wrong_protocol"].includes(error.code)) ||
          [401, 403, 404].includes(error.status)
        )) {
          controller.abort();
          setFailed(true);
          onBlocked(error);
          return;
        }
        failures++;
        if (failures >= 3) setFailed(true);
        else schedule(pollMs * 2 ** failures);
      } finally {
        inFlight = false;
      }
    }
    function visibilityChanged() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    document.addEventListener("visibilitychange", visibilityChanged);
    schedule(0);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [adapter, attempt, done, onBlocked, pollMs, sessionId]);

  const percent = done ? 100 : progress;
  return <><Header step={2} memberId={memberId}/><ColumnPage>
    {failed ? <div role="alert"><Banner status="error" title="결과 준비 상태를 확인하지 못했어요."
      endContent={<Button label="다시 확인하기" onClick={() => {
        setFailed(false);
        setAttempt(value => value + 1);
      }}/>} /></div> : <div role="status">
      <VStack gap={4}>
        <Heading level={1}>결과를 준비하고 있어요</Heading>
        <Text>작성하신 글과 응답을 정리하고 있습니다.</Text>
        {percent !== null && <>
          <ProgressBar label="결과 준비 진행률" value={percent} max={100} isLabelHidden
            formatValueLabel={() => `${percent}%`} />
          <Text aria-hidden="true">{percent}%</Text>
        </>}
        <Text>준비가 끝나면 자동으로 다음 화면으로 이동합니다.</Text>
      </VStack>
    </div>}
  </ColumnPage></>;
}
