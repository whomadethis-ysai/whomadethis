"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { FieldStatus } from "@astryxdesign/core/FieldStatus";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Link } from "@astryxdesign/core/Link";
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
import { ColumnPage, Header, LengthMeter, Loading, PageTitle, ToolIcon } from "./ui";

const MIN = 120;
const MAX = 200;
const SCALE = 220; // length bar scale, so 200 is not the very end
/** Hangul characters a tool button shows on one line in the 300px tool column (measured: 17); longer labels get a tooltip. */
const LABEL_FITS = 17;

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
  const cw = useCowriteEditor({ sessionId, hooks: variantHooks });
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
    return <Loading label="글을 불러오는 중이에요." />;
  }
  if (cw.load.status === "error") {
    return (
      <>
        <Header memberId={memberId} onLogout={onLogout} />
        <ColumnPage>
          <PageTitle title="글을 열지 못했어요" />
          <Banner status="error" title={cw.load.message} description="새로고침하거나, 다른 글로 다시 시작해 주세요." />
        </ColumnPage>
      </>
    );
  }

  const session = cw.load.session;
  const state = cw.sync.state;
  const writable = state === "synced" || state === "pending" || state === "offline";
  const waiting = cw.ai.status === "requesting";
  const reviewing = cw.ai.status === "reviewing";
  const busy = cw.ai.status !== "idle" || cw.submitting;
  const count = cw.charCount;

  const submitReason =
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
      <Link href="#editor" className="wmt-skip">
        본문으로 건너뛰기
      </Link>
      <Header memberId={memberId} onLogout={onLogout}>
        <SyncStatus sync={cw.sync} localSeq={cw.localSeq} />
      </Header>

      {/* Two columns: the 680px sheet, and the AI tools on a hairline-separated rail at the right. */}
      <div className="wmt-work">
        <main className="wmt-sheet" aria-label="글쓰기">
          <VStack className="wmt-sheet-body" gap={5}>
            <Heading level={1} type="display-3">
              {session.topic}
            </Heading>

            {state === "offline" && (
              <Banner
                status="error"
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
              <Banner
                status="info"
                role="status"
                icon={<Spinner size="sm" aria-hidden />}
                title="AI 제안을 기다리는 동안 글이 잠시 잠겨요."
              />
            )}

            <div id="editor" className="wmt-editor" data-state={waiting ? "waiting" : reviewing ? "reviewing" : "idle"}>
              {count === 0 && !busy && (
                <Text as="p" color="placeholder" className="wmt-placeholder" aria-hidden="true">
                  여기에 글을 쓰세요. 120~200자를 쓰면 제출할 수 있어요.
                </Text>
              )}
              <EditorContent editor={cw.editor} />
            </div>

            <Text as="p" type="supporting" color="secondary" className="wmt-notice" role="status" aria-live="polite">
              {cw.notice ?? ""}
            </Text>
          </VStack>

          {/* Count and submit stay in reach at the bottom of the sheet without sitting on the text. */}
          <div className="wmt-bar">
            <HStack className="wmt-bar-inner" justify="between" align="center" gap={4} wrap="wrap">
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
          </div>
        </main>

        <aside className="wmt-tools" aria-label="AI 도구">
          <VStack gap={6}>
            <HStack gap={2} align="center">
              <span className="wmt-ai-mark" aria-hidden="true" />
              <Text as="h2" type="label">
                AI 도구
              </Text>
            </HStack>
            <ModelPicker cw={cw} />
            {groups
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <VStack as="section" key={g.title} gap={2} aria-label={g.title}>
                  <Text type="supporting" weight="semibold" color="secondary">
                    {g.title}
                  </Text>
                  {g.items.map((b) => {
                    const reason = disabledFor(b);
                    const pending = waiting && pendingId === b.id;
                    const error = cw.ai.status === "idle" && cw.ai.buttonId === b.id ? cw.ai.error : undefined;
                    const hintId = `tool-${b.id}-hint`;
                    return (
                      <VStack key={b.id} gap={1}>
                        {/* A two-line card: colour tile, name, and a hint that says what the tool does
                            or why it is off. The name is the accessible name (Button label); the hint
                            line is its description. */}
                        <Button
                          className="wmt-tool"
                          data-tool={b.id}
                          label={b.label}
                          tooltip={b.label.length > LABEL_FITS ? b.label : undefined}
                          variant="secondary"
                          size="lg"
                          width="100%"
                          onClick={() => {
                            setPendingId(b.id);
                            void cw.requestAI(b);
                          }}
                          isLoading={pending}
                          isDisabled={busy || !!reason}
                          aria-describedby={hintId}
                        >
                          <HStack gap={3} align="center" width="100%">
                            <ToolIcon id={b.id} stage={b.stage} />
                            <VStack gap={0} align="start">
                              <Text weight="semibold" maxLines={1}>
                                {b.label}
                              </Text>
                              <Text id={hintId} type="supporting" color="secondary">
                                {pending ? "제안을 받는 중" : (reason ?? HINT[b.id] ?? "")}
                              </Text>
                            </VStack>
                          </HStack>
                        </Button>
                        {error && (
                          <VStack gap={2} paddingBlock={1} align="start" className="wmt-tool-hint">
                            <FieldStatus type="error" message={error} variant="detached" />
                            <Button
                              label="다시 요청"
                              size="sm"
                              onClick={() => {
                                setPendingId(b.id);
                                void cw.requestAI(b);
                              }}
                              isDisabled={busy || !!reason}
                            />
                          </VStack>
                        )}
                      </VStack>
                    );
                  })}
                </VStack>
              ))}
            {cw.outlines.length > 0 && (
              <VStack as="section" gap={2} aria-label="받은 개요">
                <Text type="supporting" weight="semibold" color="secondary">
                  받은 개요
                </Text>
                {cw.outlines.map((o) => (
                  <Card key={o.suggestion_id} padding={4}>
                    <VStack gap={3} align="start">
                      <Text as="p" type="supporting" color="secondary" className="wmt-outline-text">
                        {o.proposed}
                      </Text>
                      <Button
                        label="커서 위치에 넣기"
                        size="sm"
                        onClick={() => cw.insertOutline(o.suggestion_id)}
                        isDisabled={busy || !writable}
                      />
                    </VStack>
                  </Card>
                ))}
              </VStack>
            )}
          </VStack>
        </aside>
      </div>
    </>
  );
}
