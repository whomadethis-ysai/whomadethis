"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { VStack } from "@astryxdesign/core/VStack";
import { Text } from "@astryxdesign/core/Text";
import { useEffect, useState, type ReactNode } from "react";
import { ColumnPage, Header } from "./ui";

// Development proposal. The server's baseline waiting response has no progress field yet.
export type Preparation =
  | { status: "waiting"; deadline_at: string; progress_percent: number }
  | { status: "done" };

type TestAdapter = (sessionId: string, signal: AbortSignal) => Promise<Preparation>;

export function judgePreparationTestAdapter(): TestAdapter | undefined {
  if (process.env.NODE_ENV !== "development" || process.env.NEXT_PUBLIC_JUDGE_PREPARATION_TEST !== "1" || typeof window === "undefined") return;
  return (window as Window & { __cowriteJudgePreparationTest?: TestAdapter }).__cowriteJudgePreparationTest;
}

export function JudgePreparation({ adapter, children, memberId, sessionId, onTerminal, pollMs = 1_000 }: {
  adapter: TestAdapter;
  children: ReactNode;
  memberId: string | null;
  sessionId: string;
  onTerminal: () => void;
  pollMs?: number;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!done) return;
    const transition = setTimeout(() => {
      onTerminal();
      setReady(true);
    }, 500);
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
            !Number.isInteger(state.progress_percent) || state.progress_percent < 0 || state.progress_percent >= 100) {
          throw new Error("Invalid Judge preparation response");
        }
        // Older poll snapshots can arrive after a newer one. Never display less verified coverage.
        setProgress(previous => Math.max(previous ?? 0, state.progress_percent));
        failures = 0;
        schedule(pollMs);
      } catch {
        if (controller.signal.aborted) return;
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
  }, [adapter, attempt, done, pollMs, sessionId]);

  if (ready) return children;
  const percent = done ? 100 : progress;
  return <><Header memberId={memberId}/><ColumnPage>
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
