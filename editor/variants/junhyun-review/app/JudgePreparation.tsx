"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { Spinner } from "@astryxdesign/core/Spinner";
import { VStack } from "@astryxdesign/core/VStack";
import { Text } from "@astryxdesign/core/Text";
import type { JudgeResults } from "@whomade/editor-sdk";
import { useEffect, useState, type ReactNode } from "react";
import { ColumnPage, Header } from "./ui";

type Display = Extract<JudgeResults, { arm: "A" | "B" }>;
export type Preparation =
  | { phase: "pending" | "running" | "validating" }
  | { phase: "published"; display: Display }
  | { phase: "failed" | "deadline"; display: Exclude<Display, {status: "available"}> };

type TestAdapter = (sessionId: string, signal: AbortSignal) => Promise<Preparation>;

export function judgePreparationTestAdapter(): TestAdapter | undefined {
  if (process.env.NODE_ENV !== "development" || process.env.NEXT_PUBLIC_JUDGE_PREPARATION_TEST !== "1" || typeof window === "undefined") return;
  return (window as Window & { __cowriteJudgePreparationTest?: TestAdapter }).__cowriteJudgePreparationTest;
}

export function JudgePreparation({ adapter, children, memberId, sessionId }: {
  adapter: TestAdapter;
  children: (display: Display) => ReactNode;
  memberId: string | null;
  sessionId: string;
}) {
  const [display, setDisplay] = useState<Display>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const state = await adapter(sessionId, controller.signal);
        if (controller.signal.aborted) return;
        if ("display" in state) setDisplay(state.display);
        else timer = setTimeout(() => void poll(), 1_000);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [adapter, attempt, sessionId]);

  if (display) return children(display);
  return <><Header memberId={memberId}/><ColumnPage>
    {failed ? <div role="alert"><Banner status="error" title="결과 준비 상태를 확인하지 못했어요."
      endContent={<Button label="다시 확인하기" onClick={() => {
        setFailed(false);
        setAttempt(value => value + 1);
      }}/>} /></div> : <div role="status">
      <VStack gap={4}>
        <Heading level={1}>결과를 준비하고 있어요</Heading>
        <Text>작성하신 글과 응답을 정리하고 있습니다. 준비가 끝나면 자동으로 다음 화면으로 이동합니다.</Text>
        <Spinner size="md" label="결과 준비 중"/>
      </VStack>
    </div>}
  </ColumnPage></>;
}
