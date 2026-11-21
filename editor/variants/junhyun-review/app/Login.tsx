"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { ApiError, MOCK_MODE, login } from "@whomade/editor-sdk";
import { useState } from "react";
import { Header } from "./ui";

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
      : "팀장에게 받은 토큰을 넣어 주세요.";

  return (
    <>
      <Header />
      <main className="mt-page jr-login">
        <Card padding={8} elevation="low">
          <form onSubmit={submit} noValidate>
            <VStack gap={6}>
              <VStack gap={2}>
                <Text type="label" color="secondary">
                  연구용 글쓰기 에디터
                </Text>
                <Heading level={1}>토큰으로 들어가기</Heading>
                <Text as="p" color="secondary">
                  받은 토큰은 참여자에게 발급된 접속 코드예요.
                </Text>
              </VStack>
              <div>
                <TextInput
                  label="토큰"
                  value={token}
                  onChange={(v) => {
                    setToken(v);
                    setError(null);
                  }}
                  aria-describedby="login-token-help"
                  size="lg"
                  autoComplete="off"
                  hasAutoFocus
                  hasClear
                  status={error ? { type: "error", message: error } : undefined}
                />
                <p id="login-token-help" className="mt-hint jr-field-help">{hint}</p>
              </div>
              <div>
                <Button
                  label={busy ? "확인하는 중" : "들어가기"}
                  variant="primary"
                  type="submit"
                  size="lg"
                  isLoading={busy}
                  isDisabled={!token.trim()}
                />
                {!token.trim() && <p className="mt-hint jr-field-help">토큰을 입력하면 들어갈 수 있어요.</p>}
              </div>
            </VStack>
          </form>
        </Card>
      </main>
    </>
  );
}
