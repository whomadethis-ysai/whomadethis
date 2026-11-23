"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { useState, type FormEvent } from "react";
import { isTabOnly, writeToken, type GateState } from "../lib/data";
import { Note } from "./ui";

const GATES: Record<GateState, [string, string]> = {
  token: ["연구 대시보드 열기", "파일럿 접속 토큰을 입력하세요. 토큰은 이 브라우저에만 저장됩니다."],
  unauthorized: ["토큰을 확인하세요", "토큰이 올바르지 않거나 만료되었습니다. 다시 입력하세요."],
  forbidden: ["열람 대상이 아닙니다", "이 계정은 연구 대시보드를 볼 수 없습니다. 열람이 필요하면 팀장에게 요청하세요."],
  denied: ["접근이 거부되었습니다", "이 계정으로는 열 수 없습니다. 팀장에게 문의하세요."],
  empty: ["아직 공유된 스냅샷이 없습니다", "팀장이 집계 스냅샷을 올리면 이 화면에 표시됩니다."],
  unavailable: ["스냅샷을 불러오지 못했습니다", "서버가 지금 응답하지 못합니다. 잠시 후 다시 시도하세요."],
  network: ["네트워크 오류", "서버에 연결하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요."],
  format: ["지원하지 않는 스냅샷 형식입니다", "페이지를 새로 고쳐도 같으면 팀장에게 알려 주세요."],
};

/**
 * Hosted mode: token entry and the snapshot API's error states (the vanilla gate()).
 * `onRetry` loads the page again (after a new token or for "다시 시도").
 */
export function Gate({ state, onRetry }: { state: GateState; onRetry: () => void }) {
  // The account behind the stored token is valid but not allowed here. A second account's
  // token must not replace it: the editor reads the same key.
  const another = state === "forbidden" || state === "denied";
  const [askToken, setAskToken] = useState(state === "token" || state === "unauthorized");
  const [token, setToken] = useState("");
  const [title, text] = GATES[state];
  const open = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = token.trim();
    if (!value) return;
    writeToken(value, another);
    onRetry();
  };
  return (
    <div className="dash-gate" data-gate={state} role={state === "token" ? undefined : "alert"}>
      <Card padding={6}>
        <VStack gap={4}>
          <Heading level={1}>{title}</Heading>
          <Text as="p" color="secondary">
            {text}
          </Text>
          {askToken && (another || isTabOnly()) ? (
            <Note>지금 입력하는 토큰은 이 탭에서만 쓰고 저장하지 않습니다. 에디터 로그인(변형 화면의 계정)은 바뀌지 않습니다.</Note>
          ) : null}
          {askToken ? (
            <form onSubmit={open}>
              <HStack gap={2} align="end" wrap="wrap">
                <TextInput
                  type="password"
                  label="접속 토큰"
                  htmlName="token"
                  autoComplete="off"
                  isRequired
                  hasAutoFocus
                  value={token}
                  onChange={setToken}
                  width="min(100%, 320px)"
                />
                <Button type="submit" variant="primary" label="열기" />
              </HStack>
            </form>
          ) : (
            <HStack gap={2} wrap="wrap">
              <Button label="다시 시도" onClick={onRetry} />
              {another ? <Button label="다른 토큰으로 열기" onClick={() => setAskToken(true)} /> : null}
            </HStack>
          )}
        </VStack>
      </Card>
    </div>
  );
}
