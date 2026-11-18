"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Kbd } from "@astryxdesign/core/Kbd";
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
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { variantHooks } from "./hooks";
import { Header } from "./ui";
import LegacyWriter from "./LegacyWriter";
import { MobileContinue, visibleViewport } from "./MobileContinue";

const MIN_DEFAULT = 120;
const MAX_DEFAULT = 200;
const SCALE = 220; // meter scale, so 200 is not the very end

function lengthReason(count: number, min: number, max: number): string | null {
  if (count < min) return `${min - count}자 더 쓰면 제출할 수 있어요.`;
  if (count > max) return `${count - max}자를 줄이면 제출할 수 있어요.`;
  return null;
}

/** CoAuthor keys (Lee et al., CHI 2022, Table 1), shown next to the editor as in the paper. */
const SHORTCUTS: [string[], string][] = [
  [["tab"], "AI 제안 받기"],
  [["up", "down"], "제안 고르기"],
  [["enter"], "고른 제안 넣기"],
  [["escape"], "제안 닫기"],
  [["shift+tab"], "닫은 제안 다시 열기"],
];

function SeedWriter({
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
  const [buttons, setButtons] = useState<AIButton[]>([]);
  const continueButton = buttons.find((b) => b.output === "continue") ?? null;
  const cw = useCowriteEditor({ sessionId, hooks: variantHooks, continueButton, reviewEnabled: true });
  const [submitError, setSubmitError] = useState<string | null>(null);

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
        <Header memberId={memberId} onLogout={onLogout} />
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
  const choosing = cw.ai.status === "choosing";
  const count = cw.charCount;
  const min = session.submit_min_chars ?? MIN_DEFAULT;
  const max = session.submit_max_chars ?? MAX_DEFAULT;

  const aiReason = !writable || state === "offline" ? "연결이 돌아오면 쓸 수 있어요." : cw.aiBlocked;
  const submitReason =
    lengthReason(count, min, max) ??
    (state === "offline"
      ? "연결이 돌아오면 제출할 수 있어요."
      : !writable
        ? "지금은 제출할 수 없어요."
        : cw.ai.status !== "idle" || cw.submitting
          ? "AI 제안을 먼저 마무리해 주세요."
          : null);

  async function submit() {
    setSubmitError(null);
    const result = await cw.submit();
    if (result.ok) onSubmitted();
    else setSubmitError(result.message);
  }

  const askButton = () => {
    if (!continueButton) return;
    void cw.requestAI(continueButton);
    cw.editor?.commands.focus();
  };

  return (
    <>
      <a className="mt-skip" href="#editor">
        본문으로 건너뛰기
      </a>
      <Header topic={session.topic} memberId={memberId} onLogout={onLogout}>
        <SyncStatus sync={cw.sync} localSeq={cw.localSeq} />
      </Header>

      <div className="mt-work">
        <main className="mt-paper" aria-label="글쓰기">
          <div className="co-title-row">
            <h1 className="mt-paper-title">{session.topic}</h1>
            {/* As in the paper: the title spins while suggestions are fetched. */}
            <span className="co-ai-state" aria-hidden="true">
              {waiting ? <Spinner size="sm" /> : <span className="co-ai-dot" />}
              AI와 함께 쓰기
            </span>
          </div>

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

          <div id="editor" className="mt-editor">
            {count === 0 && cw.ai.status === "idle" && (
              <p className="mt-placeholder" aria-hidden="true">
                여기에 글을 쓰세요. Tab을 누르면 AI가 이어 쓸 문장을 제안해요.
              </p>
            )}
            <EditorContent editor={cw.editor} />
          </div>

          <p className="mt-hint mt-notice" role="status" aria-live="polite">
            {waiting ? "AI 제안을 받는 중이에요. 계속 쓰면 취소돼요." : (cw.notice ?? "")}
          </p>
        </main>

        <aside className="mt-tools" aria-label="AI 도구">
          <section className="jr-baseline" aria-label="처음 준비한 재료">
            <h2>처음 준비한 재료</h2><p>{cw.seed?.question}</p>
            <p><strong>키워드:</strong> {cw.seed?.keywords.join(" · ")}</p>
            <p><strong>의도:</strong> {cw.seed?.intent}</p>
            {cw.seed?.study_role && <p><strong>이번 작성 조건:</strong> {{
              free:"자유 공동작성 — 내용·전개·표현을 사람과 AI가 자유롭게 제안합니다.",
              ai_ideas_human_writes:"AI 아이디어 지원 — AI가 제안한 새 관점과 전개를 참고하되 가능한 한 자신의 문장으로 작성해 보세요.",
              human_ideas_ai_writes:"인간 아이디어·AI 문장 지원 — 직접 정한 논지와 구성을 유지하며 AI가 제안하는 표현을 활용해 보세요.",
            }[cw.seed.study_role]}</p>}
            <p>AI 후보의 채택·거절·수정은 자유입니다. 현재 AI는 고정 예시를 반환하는 mock이에요.</p>
          </section>
          <Heading level={2}>AI 도구</Heading>
          <ModelPicker cw={cw} />
          <VStack gap={2}>
            <Button
              label="AI 이어쓰기"
              endContent={<Kbd keys="tab" />}
              onClick={askButton}
              isLoading={waiting}
              isDisabled={!continueButton || !!aiReason || waiting}
              aria-describedby="continue-hint"
              width="100%"
            />
            <span id="continue-hint" className="mt-hint">
              {aiReason ?? "커서 앞까지의 글을 이어 쓸 문장을 최대 5개 제안해요."}
            </span>
            {cw.canReopen && cw.ai.status === "idle" && (
              <Button label="닫은 제안 다시 열기" variant="ghost" size="sm" onClick={cw.reopenCandidates} />
            )}
            {cw.ai.status === "idle" && cw.ai.error && (
              <span className="mt-error" role="alert">
                {cw.ai.error}
              </span>
            )}
          </VStack>

          <section className="co-keys" aria-label="단축키">
            <Text type="label" color="secondary">
              단축키
            </Text>
            <dl>
              {SHORTCUTS.map(([keys, what]) => (
                <div key={what}>
                  <dt>
                    {keys.map((k) => (
                      <Kbd key={k} keys={k} />
                    ))}
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
            <Text type="supporting" color="secondary">
              본문에서 Esc를 누른 뒤 Tab을 누르면 다음 칸으로 이동해요.
            </Text>
          </section>
        </aside>
      </div>

      <MobileContinue cw={cw} button={continueButton} />

      {choosing && cw.ai.status === "choosing" && cw.editor && (
        <CandidatePopup
          editor={cw.editor}
          texts={cw.ai.texts}
          index={cw.ai.index}
          onChoose={cw.chooseCandidate}
          onOutside={() => cw.dismissCandidates("click_outside")}
        />
      )}

      <footer className="mt-bar">
        <div className="mt-bar-inner">
          <Meter count={count} min={min} max={max} />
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

/**
 * The candidate list just below the cursor (paper Figure 3). Focus stays in the editor; the
 * editor points at the highlighted option (aria-activedescendant) so screen readers follow it.
 */
function CandidatePopup({
  editor,
  texts,
  index,
  onChoose,
  onOutside,
}: {
  editor: NonNullable<ReturnType<typeof useCowriteEditor>["editor"]>;
  texts: string[];
  index: number;
  onChoose: (i: number) => void;
  onOutside: () => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const c = editor.view.coordsAtPos(editor.state.selection.head);
      const v = visibleViewport();
      const width = Math.min(520, v.width - 32);
      const height = Math.min(ref.current?.offsetHeight || 280, v.height - 32);
      setPos({ top: c.bottom + 8 + height <= v.top + v.height ? c.bottom + 8 : Math.max(v.top + 16, c.top - height - 8),
        left: Math.max(v.left + 16, Math.min(c.left, v.left + v.width - width - 16)) });
    };
    place();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", place); viewport?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      viewport?.removeEventListener("resize", place); viewport?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [editor]);

  // The editor announces the highlighted candidate.
  useEffect(() => {
    const dom = editor.view.dom;
    dom.setAttribute("aria-controls", "co-candidates");
    dom.setAttribute("aria-activedescendant", `co-candidate-${index}`);
    return () => {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    };
  }, [editor, index]);

  // A click anywhere else closes the list (recorded as click_outside).
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [onOutside]);

  if (!pos) return null;
  return (
    <ul
      ref={ref}
      id="co-candidates"
      className="co-popup"
      role="listbox"
      aria-label="AI 제안"
      style={{ top: pos.top, left: pos.left, width: Math.min(520, visibleViewport().width - 32), maxHeight: Math.max(44, visibleViewport().top + visibleViewport().height - pos.top - 16) }}
    >
      {texts.map((t, i) => (
        <li
          key={i}
          id={`co-candidate-${i}`}
          role="option"
          aria-selected={i === index}
          className="co-option"
          // Keep the cursor in the editor while clicking a suggestion.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onChoose(i)}
        >
          {t.trim()}
        </li>
      ))}
      <li className="co-popup-help" aria-hidden="true">
        ↑↓ 고르기 · Enter 넣기 · Esc 닫기
      </li>
    </ul>
  );
}

function Meter({ count, min, max }: { count: number; min: number; max: number }) {
  const ok = count >= min && count <= max;
  const scale = Math.max(SCALE, max + 20);
  return (
    <div className="mt-meter" data-ok={ok || undefined} data-over={count > max || undefined}>
      <Text hasTabularNumbers color="secondary">
        <Text weight="semibold" color="primary">
          {count}
        </Text>{" "}
        / {min}-{max}자
      </Text>
      <div
        className="mt-meter-bar"
        role="meter"
        aria-label="글자 수"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(count, max)}
        aria-valuetext={`${count}자`}
      >
        <span className="mt-meter-fill" style={{ width: `${(Math.min(count, scale) / scale) * 100}%` }} />
        <span className="mt-meter-mark" style={{ left: `${(min / scale) * 100}%` }} aria-hidden="true" />
        <span className="mt-meter-mark" style={{ left: `${(max / scale) * 100}%` }} aria-hidden="true" />
      </div>
    </div>
  );
}

/** Existing human-draft sessions retain their original writing protocol. */
export default function Writer(props: Parameters<typeof SeedWriter>[0]) {
  const [seeded, setSeeded] = useState<boolean | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    api.getBaseline(props.sessionId).then((s) => {if(live) setSeeded(!!s.seed);})
      .catch(() => {if(live) setError(true);});
    return () => {live=false;};
  }, [props.sessionId]);
  if(error) return <p role="alert">작성 준비를 불러오지 못했어요. 새로고침해 주세요.</p>;
  if(seeded === null) return <p role="status">작성 준비를 불러오는 중이에요.</p>;
  return seeded ? <SeedWriter {...props}/> : <LegacyWriter {...props}/>;
}
