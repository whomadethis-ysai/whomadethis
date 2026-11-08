"use client";

import { VARIANT, createSession } from "@whomade/editor-sdk";
import { useState } from "react";
import TopBar from "./TopBar";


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

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!topic.trim()) return;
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
      <TopBar memberId={memberId} onLogout={onLogout} />
      <main className="page">
        <p className="eyebrow">새 글</p>
        <h1>무엇에 대해 쓸까요?</h1>
        <p className="lead">120자에서 200자 사이의 짧은 글을 써요. 주제는 한 줄이면 충분해요.</p>
        <form className="field" onSubmit={start} noValidate>
          <label className="cw-label" htmlFor="topic">
            주제
          </label>
          <div className="inline-form">
            <input
              id="topic"
              className="cw-input"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              maxLength={100}
              placeholder="예: 지난 주말에 있었던 일"
              autoComplete="off"
              aria-describedby={error ? "topic-error" : undefined}
              autoFocus
            />
            <button className="cw-btn cw-btn-primary" disabled={busy || !topic.trim()}>
              {busy ? "준비하는 중" : "쓰기 시작"}
            </button>
          </div>
          {error && (
            <p id="topic-error" className="error" role="alert">
              {error}
            </p>
          )}
        </form>
      </main>
    </>
  );
}
