"use client";

import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/VStack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { ApiError, MOCK_MODE, login } from "@whomade/editor-sdk";
import { useState } from "react";
import { ColumnPage, Header, PageTitle } from "./ui";

const LOCAL = (process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost").includes("localhost");

export default function Login({ onLogin }: { onLogin: (memberId: string) => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { memberId } = await login(token);
      onLogin(memberId);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? "토큰이 맞지 않아요. 받은 토큰을 다시 확인해 주세요."
          : "서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.",
      );
    } finally {
      setBusy(false);
    }
  }

  const hint = MOCK_MODE
    ? "mock 모드: 영문·숫자로 된 아무 토큰이나 들어갈 수 있어요(예: test)."
    : LOCAL
      ? "로컬 테스트용 토큰: dev-member1 ~ dev-member4, dev-lead"
      : undefined;

  return (
    <>
      <Header />
      <ColumnPage>
        <PageTitle eyebrow="CoWrite" title="토큰으로 들어가기" lead="팀장에게 받은 토큰을 넣어 주세요. 이 브라우저가 기억해요." />
        <form onSubmit={submit} noValidate>
          <VStack gap={4} align="start">
            <TextInput
              label="토큰"
              value={token}
              onChange={(v) => {
                setToken(v);
                setError(null);
              }}
              description={hint}
              autoComplete="off"
              hasAutoFocus
              width="100%"
              size="lg"
              status={error ? { type: "error", message: error } : undefined}
            />
            <Button
              label={busy ? "확인하는 중" : "들어가기"}
              variant="primary"
              type="submit"
              size="lg"
              isLoading={busy}
              isDisabled={!token.trim()}
            />
          </VStack>
        </form>
      </ColumnPage>
    </>
  );
}
