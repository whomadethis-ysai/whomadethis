"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { VARIANT, createSession } from "@whomade/editor-sdk";
import { useState } from "react";
import { Header } from "./ui";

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
  const [busy, setBusy] = useState(false);
  const tooLong = topic.length > 100;

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!topic.trim() || tooLong || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { sessionId } = await createSession({ variant: VARIANT, topic: topic.trim(), reviewEnabled: true });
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
      <main className="mt-page">
        <Card padding={8} elevation="low">
          <form onSubmit={start} noValidate>
            <VStack gap={6}>
              <VStack gap={2}>
                <Text type="label" color="secondary">
                  새 글
                </Text>
                <Heading level={1}>무엇에 대해 쓸까요?</Heading>
                <Text as="p" color="secondary">
                  먼저 AI 없이 초안을 쓰고 확정한 뒤, AI와 수정해요. 최종 글은 120~200자로 제출해요.
                </Text>
              </VStack>
              <TextInput
                label="주제"
                value={topic}
                onChange={(v) => setTopic(v)}
                placeholder="예: 지난 주말에 있었던 일"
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
        </Card>
      </main>
    </>
  );
}
