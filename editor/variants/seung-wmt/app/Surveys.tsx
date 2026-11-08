"use client";

import { ApiError, PercentField, survey } from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import TopBar from "./TopBar";

function errorText(e: unknown): string {
  return e instanceof ApiError ? "저장하지 못했어요. 다시 눌러 주세요." : "서버에 연결하지 못했어요. 다시 눌러 주세요.";
}

function Missing({ id, items }: { id: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <span id={id} className="hint">
      아직 남은 항목: {items.join(", ")}
    </span>
  );
}

export function PreSurvey({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = [pct === null && "기여도", !reason.trim() && "이유"].filter(Boolean) as string[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPre(sessionId, { selfPct: pct, reason: reason.trim() });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TopBar />
      <main className="page">
        <p className="eyebrow">자기평가</p>
        <h1>이 글에서 내 기여도는 몇 %라고 생각하나요?</h1>
        <p className="lead">결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요.</p>
        <form className="stack" onSubmit={submit} noValidate>
          <PercentField label="내 기여도" value={pct} onChange={setPct} />
          <div className="field">
            <label className="cw-label" htmlFor="pre-reason">
              왜 그렇게 생각했나요?<span className="required">필수</span>
            </label>
            <textarea
              id="pre-reason"
              className="cw-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              aria-required="true"
            />
          </div>
          <div className="actions">
            <button
              className="cw-btn cw-btn-primary"
              disabled={busy || missing.length > 0}
              aria-describedby={missing.length ? "pre-missing" : undefined}
            >
              {busy ? "저장하는 중" : "결과 보기"}
            </button>
            <Missing id="pre-missing" items={missing} />
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </form>
      </main>
    </>
  );
}

export function PostSurvey({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [changed, setChanged] = useState<boolean | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [liked, setLiked] = useState("");
  const [disliked, setDisliked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draftKey = `cowrite:post_draft:${sessionId}`;
  const missing = [changed === null && "생각이 바뀌었는지", pct === null && "지금 생각하는 기여도", !reason.trim() && "이유"].filter(
    Boolean,
  ) as string[];

  // Keep unsent answers through a refresh (SPEC 6).
  useEffect(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(draftKey) ?? "null");
      if (d) {
        setChanged(d.changed);
        setPct(d.pct);
        setReason(d.reason);
        setLiked(d.liked);
        setDisliked(d.disliked);
      }
    } catch {
      /* ignore */
    }
  }, [draftKey]);
  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ changed, pct, reason, liked, disliked }));
    } catch {
      /* ignore */
    }
  }, [draftKey, changed, pct, reason, liked, disliked]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || changed === null || pct === null) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPost(sessionId, {
        changed,
        newPct: pct,
        reason: reason.trim(),
        liked: liked.trim(),
        disliked: disliked.trim(),
      });
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TopBar />
      <main className="page">
        <p className="eyebrow">다시 평가</p>
        <h1>결과를 본 뒤의 생각을 알려 주세요</h1>
        <form className="stack" onSubmit={submit} noValidate>
          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="cw-label">처음 고른 기여도에서 생각이 바뀌었나요?</legend>
            <div className="choice">
              <label>
                <input type="radio" name="changed" checked={changed === true} onChange={() => setChanged(true)} />
                바뀌었어요
              </label>
              <label>
                <input type="radio" name="changed" checked={changed === false} onChange={() => setChanged(false)} />
                그대로예요
              </label>
            </div>
          </fieldset>
          <PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} />
          <Text id="post-reason" label="그렇게 생각한 이유" value={reason} onChange={setReason} required />
          <Text id="post-liked" label="이 에디터에서 좋았던 점" value={liked} onChange={setLiked} />
          <Text id="post-disliked" label="불편했던 점" value={disliked} onChange={setDisliked} />
          <div className="actions">
            <button
              className="cw-btn cw-btn-primary"
              disabled={busy || missing.length > 0}
              aria-describedby={missing.length ? "post-missing" : undefined}
            >
              {busy ? "저장하는 중" : "제출하기"}
            </button>
            <Missing id="post-missing" items={missing} />
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </form>
      </main>
    </>
  );
}

function Text({
  id,
  label,
  value,
  onChange,
  required,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <div className="field">
      <label className="cw-label" htmlFor={id}>
        {label}
        {required ? <span className="required">필수</span> : <span className="required">선택</span>}
      </label>
      <textarea
        id={id}
        className="cw-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={1000}
        aria-required={required || undefined}
      />
    </div>
  );
}
