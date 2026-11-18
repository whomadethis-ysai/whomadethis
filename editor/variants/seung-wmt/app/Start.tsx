"use client";

import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/VStack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VARIANT, createSession } from "@whomade/editor-sdk";
import { useState } from "react";
import { ColumnPage, Header, PageTitle } from "./ui";

export default function Start({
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
  const [busy, setBusy] = useState(false);
  const tooLong = topic.length > 100;

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!topic.trim() || tooLong || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { sessionId } = await createSession({ variant: VARIANT, topic: topic.trim() });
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
      <ColumnPage>
        <PageTitle eyebrow="새 글" title="무엇에 대해 쓸까요?" lead="120자에서 200자 사이의 짧은 글을 써요. 주제는 한 줄이면 충분해요." />
        <form onSubmit={start} noValidate>
          <VStack gap={4} align="start">
            <TextInput
              label="주제"
              value={topic}
              onChange={(v) => setTopic(v)}
              placeholder="예: 지난 주말에 있었던 일"
              autoComplete="off"
              hasAutoFocus
              width="100%"
              size="lg"
              status={
                error
                  ? { type: "error", message: error }
                  : tooLong
                    ? { type: "error", message: `주제는 100자까지 쓸 수 있어요. (지금 ${topic.length}자)` }
                    : undefined
              }
            />
            <Button
              label={busy ? "준비하는 중" : "쓰기 시작"}
              variant="primary"
              type="submit"
              size="lg"
              isLoading={busy}
              isDisabled={!topic.trim() || tooLong}
            />
          </VStack>
        </form>
      </ColumnPage>
    </>
  );
}
