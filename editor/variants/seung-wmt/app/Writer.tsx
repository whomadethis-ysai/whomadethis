"use client";

import {
  EditorContent,
  ModelPicker,
  SyncStatus,
  api,
  useCowriteEditor,
  type Button,
  type SessionState,
} from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { variantHooks } from "./hooks";
import TopBar from "./TopBar";

export const SUBMIT_MIN = 120;
export const SUBMIT_MAX = 200;
const SCALE = 220; // meter scale, so 200 is not the very end

/** What each default button does, in the user's words. Unknown buttons show only their label. */
/**
 * Small line icons (inline SVG, no icon font or emoji). One per default button; buttons a variant adds
 * fall back to their stage's icon.
 */
const ICON: Record<string, React.ReactNode> = {
  // outline: light bulb
  outline: <path d="M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.6v.2h3v-.2c0-.6.3-1.2.9-1.6A4 4 0 0 0 8 2.5ZM6.5 13.5h3" />,
  // storyline: reorder (up and down arrows)
  storyline: <path d="M5 13V3M2.75 5.25 5 3l2.25 2.25M11 3v10M8.75 10.75 11 13l2.25-2.25" />,
  // expand: pen
  expand: <path d="M3 12.5 10.5 5l1.5 1.5-7.5 7.5H3v-1.5ZM9.5 6l1.5 1.5" />,
  // logic: connected nodes
  logic: (
    <>
      <circle cx="4" cy="4" r="1.75" />
      <circle cx="4" cy="12" r="1.75" />
      <circle cx="12" cy="8" r="1.75" />
      <path d="M4 5.75v4.5M5.6 4.8l4.8 2.4" />
    </>
  ),
  // vocab: letter with a swap arrow
  vocab: <path d="M2 12.5 5 3.5l3 9M3 9.5h4M10 8.5h4M12.5 7 14 8.5 12.5 10" />,
  // stage fallbacks
  idea: <path d="M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.6v.2h3v-.2c0-.6.3-1.2.9-1.6A4 4 0 0 0 8 2.5ZM6.5 13.5h3" />,
  structure: <path d="M3 4h10M3 8h6M3 12h8" />,
  sentence: <path d="M3 12.5 10.5 5l1.5 1.5-7.5 7.5H3v-1.5ZM9.5 6l1.5 1.5" />,
  revision: <path d="m3.5 8.5 3 3 6-7" />,
};

function ToolIcon({ id, stage }: { id: string; stage: string }) {
  return (
    <span className="tool-icon" aria-hidden="true">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        {ICON[id] ?? ICON[stage] ?? ICON.revision}
      </svg>
    </span>
  );
}

const BUTTON_HINT: Record<string, string> = {
  outline: "주제로 글의 뼈대를 받아요",
  storyline: "문장 순서와 흐름을 바꿔요",
  expand: "짧은 메모를 문장으로 풀어요",
  logic: "어색한 논리를 고쳐요",
  vocab: "뜻은 두고 단어만 바꿔요",
};

function submitBlockedReason(count: number): string | null {
  if (count < SUBMIT_MIN) return `${SUBMIT_MIN - count}자 더 쓰면 제출할 수 있어요.`;
  if (count > SUBMIT_MAX) return `${count - SUBMIT_MAX}자를 줄이면 제출할 수 있어요.`;
  return null;
}

export default function Writer({
  sessionId,
  memberId,
  onSubmitted,
  onClosed,
  onLogout,
}: {
  sessionId: string;
  memberId: string;
  onSubmitted: () => void;
  onClosed: (session: SessionState) => void;
  onLogout: () => void;
}) {
  const cw = useCowriteEditor({ sessionId, hooks: variantHooks });
  const [buttons, setButtons] = useState<Button[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  useEffect(() => {
    api
      .getButtons(sessionId)
      .then(setButtons)
      .catch(() => setButtons([]));
  }, [sessionId]);

  useEffect(() => {
    if (cw.load.status === "closed") onClosed(cw.load.session);
  }, [cw.load, onClosed]);

  if (cw.load.status === "loading" || cw.load.status === "closed") {
    return <p className="loading">글을 불러오는 중이에요.</p>;
  }
  if (cw.load.status === "error") {
    return (
      <main className="page">
        <h1>글을 열지 못했어요</h1>
        <p className="error">{cw.load.message}</p>
        <p className="lead">새로고침하거나, 다른 글로 다시 시작해 주세요.</p>
      </main>
    );
  }

  const session = cw.load.session;
  const state = cw.sync.state;
  const writable = state === "synced" || state === "pending" || state === "offline";
  const waiting = cw.ai.status === "requesting";
  const reviewing = cw.ai.status === "reviewing";
  const busy = cw.ai.status !== "idle" || cw.submitting;
  const topicButtons = buttons.filter((b) => b.input !== "selection");
  const selectionButtons = buttons.filter((b) => b.input === "selection");

  const count = cw.charCount;
  const submitReason =
    submitBlockedReason(count) ??
    (state === "offline"
      ? "연결이 돌아오면 제출할 수 있어요."
      : !writable
        ? "지금은 제출할 수 없어요."
        : busy
          ? "AI 제안을 먼저 마무리해 주세요."
          : null);

  async function submit() {
    setSubmitError(null);
    const result = await cw.submit();
    if (result.ok) onSubmitted();
    else setSubmitError(result.message);
  }

  const ask = (b: Button) => {
    setPendingId(b.id);
    void cw.requestAI(b);
  };

  const disabledFor = (b: Button): string | null => {
    if (!writable || state === "offline") return "연결이 돌아오면 쓸 수 있어요.";
    if (cw.aiBlocked) return cw.aiBlocked;
    if (busy) return null; // another request or review is in progress; keep the normal hint
    if (b.input === "selection" && !cw.selectionText) return "고칠 부분을 먼저 선택하세요.";
    return null;
  };

  const toolProps = { cw, busy, pendingId: waiting ? pendingId : null, disabledFor, ask };

  return (
    <>
      <a className="skip-link" href="#editor">
        본문으로 건너뛰기
      </a>
      <TopBar memberId={memberId} onLogout={onLogout}>
        <SyncStatus sync={cw.sync} localSeq={cw.localSeq} />
      </TopBar>

      <div className="workspace">
        <main className="sheet" aria-label="글쓰기">
          <div className="sheet-inner">
            <h1 className="sheet-title">{session.topic}</h1>
            {state === "offline" && (
              <p className="notice-line" data-tone="alert">
                연결이 끊겼어요. 쓴 내용은 이 브라우저에 보관하고 다시 보내는 중이에요.
              </p>
            )}
            {state === "readonly" && (
              <p className="notice-line">
                다른 탭에서 이 글을 쓰고 있어요. 그 탭을 닫으면 잠시 뒤 여기서 이어 쓸 수 있어요.
              </p>
            )}
            {state === "conflict" && (
              <p className="notice-line" data-tone="alert">
                {cw.sync.error ?? "기록에 문제가 생겨 편집을 멈췄어요."} 새 글로 다시 시작할 수 있어요.
              </p>
            )}
            {waiting && (
              <p className="notice-line" data-tone="ai" role="status">
                AI 제안을 기다리는 동안 글이 잠시 잠겨요.
              </p>
            )}

            <div
              id="editor"
              className="editor-box"
              data-state={waiting ? "waiting" : reviewing ? "reviewing" : "idle"}
            >
              {count === 0 && !busy && (
                <p className="placeholder" aria-hidden="true">
                  여기에 글을 쓰세요. 120~200자를 쓰면 제출할 수 있어요.
                </p>
              )}
              <EditorContent editor={cw.editor} />
            </div>

            <p className="hint notice" role="status" aria-live="polite">
              {cw.notice ?? ""}
            </p>

          </div>
          <div className="sheet-footer">
            <div className="sheet-footer-inner">
              <Meter count={count} />
              <div className="submit">
                {submitError ? (
                  <span className="error" role="alert">
                    {submitError}
                  </span>
                ) : (
                  submitReason && (
                    <span id="submit-reason" className="hint">
                      {submitReason}
                    </span>
                  )
                )}
                <button
                  className="cw-btn cw-btn-primary"
                  onClick={submit}
                  disabled={!!submitReason}
                  aria-describedby={submitReason ? "submit-reason" : undefined}
                >
                  {cw.submitting ? "제출하는 중" : "제출하기"}
                </button>
              </div>
            </div>
          </div>
        </main>

        <aside className="tools" aria-label="AI 도구">
          <p className="tools-title">
            <span className="ai-mark" aria-hidden="true" />
            AI 도구
          </p>
          <ModelPicker cw={cw} />
          {topicButtons.length > 0 && <ToolGroup title="주제로 시작" buttons={topicButtons} {...toolProps} />}
          {selectionButtons.length > 0 && (
            <ToolGroup title="선택한 글 고치기" buttons={selectionButtons} {...toolProps} />
          )}
          {cw.outlines.length > 0 && (
            <section className="tool-group" aria-label="받은 개요">
              <h2 className="tool-heading">받은 개요</h2>
              {cw.outlines.map((o) => (
                <div key={o.suggestion_id} className="outline">
                  <p className="outline-text">{o.proposed}</p>
                  <button
                    className="cw-btn"
                    onClick={() => cw.insertOutline(o.suggestion_id)}
                    disabled={busy || !writable}
                  >
                    커서 위치에 넣기
                  </button>
                </div>
              ))}
            </section>
          )}
        </aside>
      </div>
    </>
  );
}

function Meter({ count }: { count: number }) {
  const ok = count >= SUBMIT_MIN && count <= SUBMIT_MAX;
  const over = count > SUBMIT_MAX;
  return (
    <div className="meter" data-ok={ok || undefined} data-over={over || undefined}>
      <p className="meter-text">
        <strong>{count}</strong> / 120–200자
      </p>
      <div
        className="meter-bar"
        role="meter"
        aria-label="글자 수"
        aria-valuemin={0}
        aria-valuemax={SUBMIT_MAX}
        aria-valuenow={Math.min(count, SUBMIT_MAX)}
        aria-valuetext={`${count}자`}
      >
        <span className="meter-fill" style={{ width: `${(Math.min(count, SCALE) / SCALE) * 100}%` }} />
        <span className="meter-mark" style={{ left: `${(SUBMIT_MIN / SCALE) * 100}%` }} aria-hidden="true" />
        <span className="meter-mark" style={{ left: `${(SUBMIT_MAX / SCALE) * 100}%` }} aria-hidden="true" />
      </div>
    </div>
  );
}

function ToolGroup({
  title,
  buttons,
  cw,
  busy,
  pendingId,
  disabledFor,
  ask,
}: {
  title: string;
  buttons: Button[];
  cw: ReturnType<typeof useCowriteEditor>;
  busy: boolean;
  pendingId: string | null;
  disabledFor: (b: Button) => string | null;
  ask: (b: Button) => void;
}) {
  return (
    <section className="tool-group" aria-label={title}>
      <h2 className="tool-heading">{title}</h2>
      {buttons.map((b) => {
        const reason = disabledFor(b);
        const pending = pendingId === b.id;
        const error = cw.ai.status === "idle" && cw.ai.buttonId === b.id ? cw.ai.error : undefined;
        const hintId = `tool-${b.id}-hint`;
        return (
          <div key={b.id}>
            <button
              className="tool"
              data-tool={b.id}
              onClick={() => ask(b)}
              disabled={busy || !!reason}
              aria-busy={pending || undefined}
              aria-describedby={hintId}
            >
              <ToolIcon id={b.id} stage={b.stage} />
              <span className="tool-label">{b.label}</span>
              <span id={hintId} className="tool-hint">
                {pending ? "제안을 받는 중" : (reason ?? BUTTON_HINT[b.id] ?? "")}
              </span>
            </button>
            {error && (
              <div className="tool-error" role="alert">
                <span className="error">{error}</span>
                <button className="cw-btn" onClick={() => ask(b)} disabled={busy || !!reason}>
                  다시 요청
                </button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
