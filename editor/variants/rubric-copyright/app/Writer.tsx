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
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import {
  COPYRIGHT_TASK,
  EditorContent,
  INSTRUCTION_MAX_CHARS,
  ModelPicker,
  SyncStatus,
  api,
  isInstructionRefusal,
  splitAnswerParts,
  useCowriteEditor,
  validInstruction,
  type Button as AIButton,
  type SessionState,
} from "@whomade/editor-sdk";
import { useEffect, useRef, useState } from "react";
import { variantHooks } from "./hooks";
import { CardPage, Header, LengthMeter, Loading, StepProgress } from "./ui";

// Room kept around the caret when the editor scrolls it into view: the sticky header above and the
// bottom bar (.mt-bar, about 100px when it wraps on a phone) below, so the line being typed stays visible.
const BAR_ROOM = { top: 80, right: 5, bottom: 120, left: 5 };
const SCALE = 770; // length bar scale, so the 700 maximum is not the very end
/** buttons.yaml ids (both are instruction buttons). */
const CHAT_ID = "chat";
const REFINE_ID = "refine";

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
  const cw = useCowriteEditor({ sessionId, hooks: variantHooks, scrollMargin: BAR_ROOM });
  const [buttons, setButtons] = useState<AIButton[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [refineText, setRefineText] = useState("");
  const [sending, setSending] = useState<{ kind: "chat" | "refine"; text: string } | null>(null);
  /** The participant's own request for each chat answer (suggestion_id → text), for the history. */
  const [asked, setAsked] = useState<Record<string, string>>({});
  const lastSent = useRef<string | null>(null);
  const logEnd = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api
      .getButtons(sessionId)
      .then(setButtons)
      .catch(() => setButtons([]));
    // Requests sent before a refresh: the server keeps each instruction with its AI request.
    api
      .listAI(sessionId)
      .then((list) => {
        const found: Record<string, string> = {};
        for (const r of list) if (r.instruction) found[r.suggestion_id] = r.instruction;
        setAsked((prev) => ({ ...found, ...prev }));
      })
      .catch(() => undefined);
  }, [sessionId]);

  useEffect(() => {
    if (cw.load.status === "closed") onClosed(cw.load.session);
  }, [cw.load, onClosed]);

  // A new chat answer belongs to the request just sent.
  const chatAnswers = cw.outlines.filter((o) => o.button_id === CHAT_ID).slice().reverse(); // oldest first
  useEffect(() => {
    const text = lastSent.current;
    if (!text) return;
    const fresh = cw.outlines.find((o) => o.button_id === CHAT_ID && !(o.suggestion_id in asked));
    if (fresh) {
      lastSent.current = null;
      setAsked((prev) => ({ ...prev, [fresh.suggestion_id]: text }));
      setPrompt(""); // answered: the box is ready for the next request
    }
  }, [cw.outlines, asked]);

  // The refine request is done once its suggestion is shown in the text for review.
  const reviewingRefine = cw.ai.status === "reviewing" && cw.ai.suggestion.button_id === REFINE_ID;
  useEffect(() => {
    if (reviewingRefine) setRefineText("");
  }, [reviewingRefine]);

  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: "nearest" });
  }, [chatAnswers.length, sending]);

  if (cw.load.status === "loading" || cw.load.status === "closed") {
    return <Loading label="글을 불러오는 중이에요." />;
  }
  if (cw.load.status === "error") {
    return (
      <>
        <Header memberId={memberId} onLogout={onLogout} />
        <CardPage>
          <VStack gap={4}>
            <StepProgress step={1} />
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
  const reviewing = cw.ai.status === "reviewing";
  const busy = cw.ai.status !== "idle" || cw.submitting;
  const count = cw.charCount;
  const { min, max } = cw.submitRange;
  const submitReason = cw.submitBlockReason;
  const chat = buttons.find((b) => b.id === CHAT_ID);
  const refine = buttons.find((b) => b.id === REFINE_ID);
  const offReason = !writable || state === "offline" ? "연결이 돌아오면 쓸 수 있어요." : cw.aiBlocked;
  const failed = (id: string) => (cw.ai.status === "idle" && cw.ai.buttonId === id ? cw.ai.error : undefined);

  async function submit() {
    setSubmitError(null);
    const result = await cw.submit();
    if (result.ok) onSubmitted();
    else setSubmitError(result.message);
  }

  async function sendChat(e: React.FormEvent) {
    e.preventDefault();
    const text = validInstruction(prompt);
    if (!chat || !text || busy || offReason) return;
    lastSent.current = text;
    setSending({ kind: "chat", text });
    // A failed request keeps the text in the box, so it can be sent again.
    await cw.requestAI(chat, { instruction: text });
    setSending(null);
  }

  async function sendRefine(e: React.FormEvent) {
    e.preventDefault();
    const text = validInstruction(refineText);
    if (!refine || !text || busy || offReason || !cw.selectionText) return;
    setSending({ kind: "refine", text });
    await cw.requestAI(refine, { instruction: text });
    setSending(null);
  }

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
              <StepProgress step={1} />
              <VStack gap={1}>
                <Heading level={1} type="display-3">
                  {session.topic}
                </Heading>
                {/* The task wording (the same as the topic screen and the prompts), kept in view while writing. */}
                <Text as="p" type="body" size="lg" color="secondary">
                  과제: {COPYRIGHT_TASK.text}
                </Text>
              </VStack>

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
                <Banner
                  status="info"
                  role="status"
                  icon={<Spinner size="sm" aria-hidden />}
                  title="AI 답을 기다리는 동안 글이 잠시 잠겨요."
                />
              )}

              <div id="editor" className="mt-editor" data-state={waiting ? "waiting" : "idle"}>
                {count === 0 && !busy && (
                  <Text as="p" color="placeholder" className="mt-placeholder" aria-hidden="true">
                    여기에 글을 쓰세요. {min}~{max}자를 쓰면 제출할 수 있어요.
                  </Text>
                )}
                <EditorContent editor={cw.editor} />
              </div>

              <Text as="p" type="supporting" color="secondary" className="mt-notice" role="status" aria-live="polite">
                {cw.notice ?? ""}
              </Text>
            </VStack>
          </Card>
        </main>

        <aside className="mt-tools" aria-label="AI와 대화">
          <Card elevation="low" padding={5}>
            <VStack gap={5}>
              <VStack gap={1}>
                <Heading level={2}>AI와 대화</Heading>
                <Text as="p" type="supporting" color="secondary">
                  요청을 쓰면 AI가 넣을 만한 문장을 몇 개 제안해요. 각 문장 카드의 &quot;본문에 넣기&quot;로 본문에 넣을 수 있어요.
                </Text>
              </VStack>
              <ModelPicker cw={cw} />

              <VStack as="section" gap={4} aria-label="대화 기록" className="mt-chat-log">
                {chatAnswers.length === 0 && !(sending?.kind === "chat") && (
                  <Text as="p" type="supporting" color="secondary">
                    아직 나눈 대화가 없어요.
                  </Text>
                )}
                {chatAnswers.map((o, n) => {
                  // The fixed refusal of an off-topic request is a message, not sentence cards.
                  const refused = isInstructionRefusal(o.proposed);
                  const parts = refused ? [] : splitAnswerParts(o.proposed);
                  return (
                    <VStack key={o.suggestion_id} gap={2} as="article" aria-label={`대화 ${n + 1}`}>
                      {asked[o.suggestion_id] && (
                        <Card variant="muted" padding={3} className="mt-ask">
                          {/* Label and request on their own lines with a gap (rehearsal 2026-12-01). */}
                          <VStack gap={1}>
                            <Text as="p" type="supporting" color="secondary">
                              내 요청
                            </Text>
                            <Text as="p" className="mt-pre">
                              {asked[o.suggestion_id]}
                            </Text>
                          </VStack>
                        </Card>
                      )}
                      {refused ? (
                        <Card variant="muted" padding={3}>
                          <VStack gap={1}>
                            <Text as="p" type="supporting" color="secondary">
                              AI 답
                            </Text>
                            <Text as="p">{o.proposed.trim()}</Text>
                          </VStack>
                        </Card>
                      ) : (
                        <>
                          <Text as="p" type="label" color="secondary">
                            AI 답 · 문장 {parts.length}개
                          </Text>
                          <VStack as="ol" gap={2} className="mt-cards" aria-label={`AI 답 ${n + 1}의 문장`}>
                            {parts.map((part, i) => {
                              const id = `part-${o.suggestion_id}-${i}`;
                              return (
                                <li key={i}>
                                  <Card padding={3} variant="default" elevation="none" className="mt-card">
                                    <VStack gap={2} align="start">
                                      <Text as="p" id={id}>
                                        {part}
                                      </Text>
                                      <Button
                                        label="본문에 넣기"
                                        size="sm"
                                        aria-describedby={id}
                                        onClick={() => cw.insertOutline(o.suggestion_id, i)}
                                        isDisabled={busy || !writable}
                                      />
                                    </VStack>
                                  </Card>
                                </li>
                              );
                            })}
                          </VStack>
                        </>
                      )}
                    </VStack>
                  );
                })}
                {sending?.kind === "chat" && (
                  <VStack gap={2}>
                    <Card variant="muted" padding={3} className="mt-ask">
                      {/* Label and request on their own lines with a gap (rehearsal 2026-12-01). */}
                      <VStack gap={1}>
                        <Text as="p" type="supporting" color="secondary">
                          내 요청
                        </Text>
                        <Text as="p" className="mt-pre">
                          {sending.text}
                        </Text>
                      </VStack>
                    </Card>
                    <Spinner size="sm" label="AI가 답을 쓰는 중이에요." />
                  </VStack>
                )}
                <div ref={logEnd} />
              </VStack>

              {chat && (
                <form onSubmit={sendChat} noValidate>
                  <VStack gap={2}>
                    <TextArea
                      label="AI에게 할 말"
                      value={prompt}
                      onChange={(v) => setPrompt(v)}
                      rows={3}
                      maxLength={INSTRUCTION_MAX_CHARS}
                      placeholder="예: 주인공이 낯선 편지를 발견하는 장면을 이어 써 줘"
                    />
                    {/* TextArea shows its own n/500 counter (maxLength) and marks an over-long text. */}
                    <HStack justify="end" align="center" gap={3} wrap="wrap">
                      <Button
                        label="보내기"
                        variant="primary"
                        type="submit"
                        isLoading={sending?.kind === "chat"}
                        isDisabled={busy || !!offReason || !validInstruction(prompt)}
                      />
                    </HStack>
                    {offReason && (
                      <Text type="supporting" color="secondary">
                        {offReason}
                      </Text>
                    )}
                    {failed(CHAT_ID) && <FieldStatus type="error" message={failed(CHAT_ID)!} variant="detached" />}
                  </VStack>
                </form>
              )}

              {refine && (
                <VStack as="section" gap={2} aria-label="이 부분 다듬기">
                  <Text type="label" color="secondary">
                    이 부분 다듬기
                  </Text>
                  {reviewing ? (
                    <Text as="p" type="supporting" color="secondary">
                      본문에서 바꿀지 그대로 둘지 골라 주세요.
                    </Text>
                  ) : cw.selectionText ? (
                    <form onSubmit={sendRefine} noValidate>
                      <VStack gap={2}>
                        <Text as="p" type="supporting" color="secondary" maxLines={2}>
                          선택한 글: {cw.selectionText}
                        </Text>
                        <TextArea
                          label="어떻게 다듬을까요?"
                          value={refineText}
                          onChange={(v) => setRefineText(v)}
                          rows={2}
                          maxLength={INSTRUCTION_MAX_CHARS}
                          placeholder="예: 더 짧고 담백하게"
                        />
                        <HStack justify="end" align="center" gap={3} wrap="wrap">
                          <Button
                            label="이 부분 다듬기"
                            type="submit"
                            isLoading={sending?.kind === "refine"}
                            isDisabled={busy || !!offReason || !validInstruction(refineText)}
                          />
                        </HStack>
                      </VStack>
                    </form>
                  ) : (
                    <Text as="p" type="supporting" color="secondary">
                      본문에서 고칠 부분을 선택하면 AI에게 다듬어 달라고 할 수 있어요.
                    </Text>
                  )}
                  {failed(REFINE_ID) && <FieldStatus type="error" message={failed(REFINE_ID)!} variant="detached" />}
                </VStack>
              )}
            </VStack>
          </Card>
        </aside>
      </div>

      <footer className="mt-bar">
        <HStack className="mt-bar-inner" justify="between" align="center" gap={4} wrap="wrap">
          <LengthMeter count={count} min={min} max={max} scale={SCALE} />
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
