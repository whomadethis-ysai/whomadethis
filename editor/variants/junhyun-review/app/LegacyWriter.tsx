"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  EditorContent,
  ModelPicker,
  SyncStatus,
  api,
  useCowriteEditor,
  type Button as AIButton,
  type SessionState,
} from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { variantHooks } from "./hooks";
import { Header, ToolIcon } from "./ui";

const MIN = 120;
const MAX = 200;
const SCALE = 220; // meter scale, so 200 is not the very end

/** What each default button does, in the user's words. Unknown buttons show only their label. */
const HINT: Record<string, string> = {
  outline: "주제로 글의 뼈대를 받아요",
  storyline: "문장 순서와 흐름을 바꿔요",
  expand: "짧은 메모를 문장으로 풀어요",
  logic: "어색한 논리를 고쳐요",
  vocab: "뜻은 두고 단어만 바꿔요",
};

function lengthReason(count: number): string | null {
  if (count < MIN) return `${MIN - count}자 더 쓰면 제출할 수 있어요.`;
  if (count > MAX) return `${count - MAX}자를 줄이면 제출할 수 있어요.`;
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
  const cw = useCowriteEditor({ sessionId, hooks: variantHooks, reviewEnabled: true });
  const [intent, setIntent] = useState("");
  const [baselineError, setBaselineError] = useState<string | null>(null);
  const [buttons, setButtons] = useState<AIButton[]>([]);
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
    return <p className="mt-loading">글을 불러오는 중이에요.</p>;
  }
  if (cw.load.status === "error") {
    return (
      <>
        <Header step={1} memberId={memberId} onLogout={onLogout} />
        <main className="mt-page">
          <Card padding={8} elevation="low">
            <VStack gap={4}>
              <Heading level={1}>글을 열지 못했어요</Heading>
              <Banner status="error" title={cw.load.message} description="새로고침하거나, 다른 글로 다시 시작해 주세요." />
            </VStack>
          </Card>
        </main>
      </>
    );
  }

  const session = cw.load.session;
  const state = cw.sync.state;
  const writable = state === "synced" || state === "pending" || state === "offline";
  const waiting = cw.ai.status === "requesting";
  const busy = cw.ai.status !== "idle" || cw.submitting;
  const count = cw.charCount;

  const submitReason =
    (!cw.baseline ? "먼저 인간 초안을 확정해 주세요." : null) ??
    lengthReason(count) ??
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

  const disabledFor = (b: AIButton): string | null => {
    if (!writable || state === "offline") return "연결이 돌아오면 쓸 수 있어요.";
    if (cw.aiBlocked) return cw.aiBlocked;
    if (busy) return null; // another request or review is in progress; keep the normal hint
    if (b.input === "selection" && !cw.selectionText) return "고칠 부분을 먼저 선택하세요.";
    return null;
  };

  const groups: { title: string; items: AIButton[] }[] = [
    { title: "주제로 시작", items: buttons.filter((b) => b.input !== "selection") },
    { title: "선택한 글 고치기", items: buttons.filter((b) => b.input === "selection") },
  ];

  return (
    <>
      <a className="mt-skip" href="#editor">
        본문으로 건너뛰기
      </a>
      <Header step={1} topic={session.topic} memberId={memberId} onLogout={onLogout}>
        <SyncStatus sync={cw.sync} localSeq={cw.localSeq} />
      </Header>

      <div className="mt-work">
        <main className="mt-paper jr-legacy-paper" aria-label="글쓰기">
          <h1 className="mt-paper-title">{session.topic}</h1>

          {state === "offline" && (
            <Banner
              status="warning"
              title="연결이 끊겼어요."
              description="쓴 내용은 이 브라우저에 보관하고 다시 보내는 중이에요."
            />
          )}
          {state === "readonly" && (
            <Banner
              status="info"
              title="다른 탭에서 이 글을 쓰고 있어요."
              description="그 탭을 닫으면 잠시 뒤 여기서 이어 쓸 수 있어요."
            />
          )}
          {state === "conflict" && (
            <Banner
              status="error"
              title={cw.sync.error ?? "기록에 문제가 생겨 편집을 멈췄어요."}
              description="새 글로 다시 시작할 수 있어요."
            />
          )}
          {waiting && (
            <p className="mt-waiting" role="status">
              <Spinner size="sm" />
              AI 제안을 기다리는 동안 글이 잠시 잠겨요.
            </p>
          )}

          <div id="editor" className="mt-editor" data-state={waiting ? "waiting" : "idle"}>
            {count === 0 && !busy && (
              <p className="mt-placeholder" aria-hidden="true">
                여기에 글을 쓰세요. 120~200자를 쓰면 제출할 수 있어요.
              </p>
            )}
            <EditorContent editor={cw.editor} />
          </div>

          <p className="mt-hint mt-notice" role="status" aria-live="polite">
            {cw.notice ?? ""}
          </p>
        </main>

        <aside className="mt-tools jr-legacy-tools" aria-label="AI 도구">
          <Heading level={2}>AI 도구</Heading>
          <section className="jr-baseline" aria-label="인간 초안">
            <h2>{cw.baseline ? "초안 확정 완료" : "AI 없이 초안을 먼저 써 주세요"}</h2>
            {cw.baseline ? <p>초안과 핵심 의도를 저장했어요. 이제 AI와 수정할 수 있어요. 수정 기록은 제출 후 리뷰해요.</p> : <>
              <p>이 글에서 전달하려는 의도·입장을 적고 초안을 확정하세요. 확정한 초안은 바뀌지 않아요.</p>
              <label>핵심 의도·입장<textarea value={intent} maxLength={1000} onChange={(e) => setIntent(e.target.value)} /></label>
              <button type="button" className="jr-button" disabled={!intent.trim() || !count || busy || cw.freezingBaseline || !writable}
                onClick={async () => {
                  setBaselineError(null);
                  try { await cw.freezeBaseline(intent); }
                  catch (e) { setBaselineError(e instanceof Error ? e.message : "초안을 저장하지 못했어요."); }
                }}>{cw.freezingBaseline ? "초안 저장 중" : "인간 초안 확정"}</button>
            </>}
            {baselineError && <p role="alert">{baselineError}</p>}
          </section>
          <ModelPicker cw={cw} />
          {groups
            .filter((g) => g.items.length > 0)
            .map((g) => (
              <section key={g.title} className="mt-tool-group" aria-label={g.title}>
                <Text type="label" color="secondary">
                  {g.title}
                </Text>
                {g.items.map((b) => {
                  const reason = disabledFor(b);
                  const pending = waiting && pendingId === b.id;
                  const error = cw.ai.status === "idle" && cw.ai.buttonId === b.id ? cw.ai.error : undefined;
                  const hintId = `tool-${b.id}-hint`;
                  return (
                    <div key={b.id}>
                      <button
                        type="button"
                        className="mt-tool"
                        data-tool={b.id}
                        onClick={() => {
                          setPendingId(b.id);
                          void cw.requestAI(b);
                        }}
                        disabled={busy || !!reason}
                        aria-busy={pending || undefined}
                        aria-describedby={hintId}
                      >
                        <ToolIcon id={b.id} stage={b.stage} />
                        <span className="mt-tool-label">{b.label}</span>
                        <span id={hintId} className="mt-tool-hint">
                          {pending ? "제안을 받는 중" : (reason ?? HINT[b.id] ?? "")}
                        </span>
                      </button>
                      {error && (
                        <VStack gap={2} paddingBlock={2}>
                          <span className="mt-error" role="alert">
                            {error}
                          </span>
                          <Button
                            label="다시 요청"
                            size="sm"
                            onClick={() => void cw.requestAI(b)}
                            isDisabled={busy || !!reason}
                          />
                        </VStack>
                      )}
                    </div>
                  );
                })}
              </section>
            ))}
          {cw.outlines.length > 0 && (
            <section className="mt-tool-group" aria-label="받은 개요">
              <Text type="label" color="secondary">
                받은 개요
              </Text>
              {cw.outlines.map((o) => (
                <Card key={o.suggestion_id} variant="muted" padding={4}>
                  <VStack gap={3} align="start">
                    <p className="mt-outline-text">{o.proposed}</p>
                    <Button
                      label="커서 위치에 넣기"
                      size="sm"
                      onClick={() => cw.insertOutline(o.suggestion_id)}
                      isDisabled={busy || !writable}
                    />
                  </VStack>
                </Card>
              ))}
            </section>
          )}
        </aside>
      </div>

      <footer className="mt-bar">
        <div className="mt-bar-inner">
          <Meter count={count} />
          <div className="mt-submit">
            {submitError ? (
              <span className="mt-error" role="alert">
                {submitError}
              </span>
            ) : (
              submitReason && (
                <span id="submit-reason" className="mt-hint">
                  {submitReason}
                </span>
              )
            )}
            <Button
              label="제출하기"
              variant="primary"
              onClick={submit}
              isLoading={cw.submitting}
              isDisabled={!!submitReason}
              aria-describedby={submitReason ? "submit-reason" : undefined}
            />
          </div>
        </div>
      </footer>
    </>
  );
}

function Meter({ count }: { count: number }) {
  const ok = count >= MIN && count <= MAX;
  return (
    <div className="mt-meter" data-ok={ok || undefined} data-over={count > MAX || undefined}>
      <Text hasTabularNumbers color="secondary">
        <Text weight="semibold" color="primary">
          {count}
        </Text>{" "}
        / 120–200자
      </Text>
      <div
        className="mt-meter-bar"
        role="meter"
        aria-label="글자 수"
        aria-valuemin={0}
        aria-valuemax={MAX}
        aria-valuenow={Math.min(count, MAX)}
        aria-valuetext={`${count}자`}
      >
        <span className="mt-meter-fill" style={{ width: `${(Math.min(count, SCALE) / SCALE) * 100}%` }} />
        <span className="mt-meter-mark" style={{ left: `${(MIN / SCALE) * 100}%` }} aria-hidden="true" />
        <span className="mt-meter-mark" style={{ left: `${(MAX / SCALE) * 100}%` }} aria-hidden="true" />
      </div>
    </div>
  );
}
