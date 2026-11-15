"use client";

import { ApiError, MOCK_MODE, login } from "@whomade/editor-sdk";
import { useState } from "react";
import TopBar from "./TopBar";

const LOCAL = (process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost").includes("localhost");

export default function Login({ onLogin }: { onLogin: (memberId: string) => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim()) return;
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

  return (
    <>
      <TopBar />
      <main className="page">
        <p className="eyebrow">CoWrite</p>
        <h1>토큰으로 들어가기</h1>
        <p className="lead">팀장에게 받은 토큰을 넣어 주세요. 이 브라우저가 기억해요.</p>
        <form className="field" onSubmit={submit} noValidate>
          <label className="cw-label" htmlFor="token">
            토큰
          </label>
          <div className="inline-form">
            <input
              id="token"
              className="cw-input"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              aria-describedby={error ? "token-error" : "token-hint"}
              aria-invalid={!!error || undefined}
              autoFocus
            />
            <button className="cw-btn cw-btn-primary" disabled={busy || !token.trim()}>
              {busy ? "확인하는 중" : "들어가기"}
            </button>
          </div>
          {error ? (
            <p id="token-error" className="error" role="alert">
              {error}
            </p>
          ) : (
            (LOCAL || MOCK_MODE) && (
              <p id="token-hint" className="hint">
                {MOCK_MODE ? "mock 모드: 영문·숫자로 된 아무 토큰이나 들어갈 수 있어요(예: test)." : "로컬 테스트용 토큰: dev-member1 ~ dev-member4, dev-lead"}
              </p>
            )
          )}
        </form>
      </main>
    </>
  );
}
