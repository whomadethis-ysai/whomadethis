"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { FieldStatus } from "@astryxdesign/core/FieldStatus";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Link } from "@astryxdesign/core/Link";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Spinner } from "@astryxdesign/core/Spinner";
import { StatusDot } from "@astryxdesign/core/StatusDot";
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
import { CardPage, Header, LengthMeter, Loading } from "./ui";

const MIN = 120;
const MAX = 200;
const SCALE = 220; // length bar scale, so 200 is not the very end

function lengthReason(count: number): string | null {
  if (count < MIN) return `${MIN - count}자 더 쓰면 제출할 수 있어요.`;
  if (count > MAX) return `${count - MAX}자를 줄이면 제출할 수 있어요.`;
  return null;
}

/** CoAuthor keys (Lee et al., CHI 2022, Table 1), shown next to the editor as in the paper. */
const SHORTCUTS: [string, string[]][] = [
  ["AI 제안 받기", ["tab"]],
  ["제안 고르기", ["up", "down"]],
  ["고른 제안 넣기", ["enter"]],
  ["제안 닫기", ["escape"]],
  ["닫은 제안 다시 열기", ["shift+tab"]],
];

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
  const [buttons, setButtons] = useState<AIButton[]>([]);
  const continueButton = buttons.find((b) => b.output === "continue") ?? null;
  const cw = useCowriteEditor({ sessionId, hooks: variantHooks, continueButton });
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
    return <Loading label="글을 불러오는 중이에요." />;
  }
  if (cw.load.status === "error") {
    return (
      <>
        <Header memberId={memberId} onLogout={onLogout} />
        <CardPage>
          <VStack gap={4}>
            <Heading level={1}>글을 열지 못했어요</Heading>
            <Banner status="error" title={cw.load.message} description="새로고침하거나, 다른 글로 다시 시작해 주세요." />
          </VStack>
        </CardPage>
      </>
    );
  }

  const session = cw.load.session;
  const state = cw.sync.state;
  const writable = state === "synced" || state === "pending" || state === "offline";
  const waiting = cw.ai.status === "requesting";
  const choosing = cw.ai.status === "choosing";
  const count = cw.charCount;

  const aiReason = !writable || state === "offline" ? "연결이 돌아오면 쓸 수 있어요." : cw.aiBlocked;
  const submitReason =
    lengthReason(count) ??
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
      <Link href="#editor" className="mt-skip">
        본문으로 건너뛰기
      </Link>
      <Header topic={session.topic} memberId={memberId} onLogout={onLogout}>
        <SyncStatus sync={cw.sync} localSeq={cw.localSeq} />
      </Header>

      <div className="mt-work">
        <main className="mt-paper" aria-label="글쓰기">
          <Card elevation="low" padding={0}>
            <VStack className="mt-paper-body" gap={4}>
              <HStack justify="between" align="center" gap={4} wrap="wrap">
                <Heading level={1} type="display-3">
                  {session.topic}
                </Heading>
                {/* As in the paper: the title spins while suggestions are fetched. The notice below says it in words. */}
                <HStack gap={2} align="center" aria-hidden="true">
                  {waiting ? <Spinner size="sm" aria-hidden /> : <StatusDot variant="accent" label="AI 대기 중" />}
                  <Text type="supporting" color="secondary" weight="medium">
                    AI와 함께 쓰기
                  </Text>
                </HStack>
              </HStack>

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
                  <Text as="p" color="placeholder" className="mt-placeholder" aria-hidden="true">
                    여기에 글을 쓰세요. Tab을 누르면 AI가 이어 쓸 문장을 제안해요.
                  </Text>
                )}
                <EditorContent editor={cw.editor} />
              </div>

              <Text as="p" type="supporting" color="secondary" className="mt-notice" role="status" aria-live="polite">
                {waiting ? "AI 제안을 받는 중이에요. 계속 쓰면 취소돼요." : (cw.notice ?? "")}
              </Text>
            </VStack>
          </Card>
        </main>

        <aside className="mt-tools" aria-label="AI 도구">
          <Card elevation="low" padding={5}>
            <VStack gap={5}>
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
                <Text id="continue-hint" type="supporting" color="secondary">
                  {aiReason ?? "커서 앞까지의 글을 이어 쓸 문장을 최대 5개 제안해요."}
                </Text>
                {cw.canReopen && cw.ai.status === "idle" && (
                  <Button label="닫은 제안 다시 열기" variant="ghost" size="sm" onClick={cw.reopenCandidates} />
                )}
                {/* FieldStatus announces the error itself (assertive live region). */}
                {cw.ai.status === "idle" && cw.ai.error && (
                  <FieldStatus type="error" message={cw.ai.error} variant="detached" />
                )}
              </VStack>

              <VStack as="section" gap={3} aria-label="단축키">
                <Text type="label" color="secondary">
                  단축키
                </Text>
                <MetadataList label={{ position: "start", width: 128 }}>
                  {SHORTCUTS.map(([what, keys]) => (
                    <MetadataListItem key={what} label={what}>
                      <HStack gap={1} align="center">
                        {keys.map((k) => (
                          <Kbd key={k} keys={k} />
                        ))}
                      </HStack>
                    </MetadataListItem>
                  ))}
                </MetadataList>
                <Text type="supporting" color="secondary">
                  본문에서 Esc를 누른 뒤 Tab을 누르면 다음 칸으로 이동해요.
                </Text>
              </VStack>
            </VStack>
          </Card>
        </aside>
      </div>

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
        <HStack className="mt-bar-inner" justify="between" align="center" gap={4} wrap="wrap">
          <LengthMeter count={count} min={MIN} max={MAX} scale={SCALE} />
          <HStack gap={3} align="center" wrap="wrap">
            {submitError ? (
              <FieldStatus type="error" message={submitError} variant="detached" />
            ) : (
              submitReason && (
                <Text id="submit-reason" type="supporting" color="secondary">
                  {submitReason}
                </Text>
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
          </HStack>
        </HStack>
      </footer>
    </>
  );
}

/**
 * The candidate list just below the cursor (paper Figure 3). Focus stays in the editor; the
 * editor points at the highlighted option (aria-activedescendant) so screen readers follow it.
 * The list itself stays a plain listbox (no Astryx Popover: that is a dialog that takes focus and
 * closes itself on outside clicks, which would break typing-closes-it and the click_outside record).
 * Only its surface is Astryx: the Card, the option text and the key help.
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
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const c = editor.view.coordsAtPos(editor.state.selection.head);
      const width = Math.min(520, window.innerWidth - 32);
      setPos({ top: c.bottom + 8, left: Math.max(16, Math.min(c.left, window.innerWidth - width - 16)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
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
    <Card
      ref={ref}
      className="co-popup"
      elevation="high"
      padding={1.5}
      style={{ top: pos.top, left: pos.left }}
      // Keep the cursor in the editor while clicking anywhere in the list.
      onMouseDown={(e) => e.preventDefault()}
    >
      <ul id="co-candidates" className="co-list" role="listbox" aria-label="AI 제안">
        {texts.map((t, i) => (
          <li
            key={i}
            id={`co-candidate-${i}`}
            role="option"
            aria-selected={i === index}
            className="co-option"
            onClick={() => onChoose(i)}
          >
            <Text color="inherit">{t.trim()}</Text>
          </li>
        ))}
      </ul>
      <HStack className="co-popup-help" gap={1.5} align="center" wrap="wrap" aria-hidden="true">
        <Kbd keys="up" />
        <Kbd keys="down" />
        <Text type="supporting" color="secondary">
          고르기
        </Text>
        <Kbd keys="enter" />
        <Text type="supporting" color="secondary">
          넣기
        </Text>
        <Kbd keys="escape" />
        <Text type="supporting" color="secondary">
          닫기
        </Text>
      </HStack>
    </Card>
  );
}
