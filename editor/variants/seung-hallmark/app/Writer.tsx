"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { FieldStatus } from "@astryxdesign/core/FieldStatus";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Link } from "@astryxdesign/core/Link";
import { Selector } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { ToggleButton, ToggleButtonGroup } from "@astryxdesign/core/ToggleButton";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { VStack } from "@astryxdesign/core/VStack";
import {
  EditorContent,
  ModelPicker,
  SyncStatus,
  api,
  provenanceCounts,
  useCowriteEditor,
  type AiRecord,
  type Button as AIButton,
  type CowriteEvent,
  type SessionState,
} from "@whomade/editor-sdk";
import { useEffect, useMemo, useState } from "react";
import { CategoryBadge, PromptCard, PromptCounts, SourceDot, SourceSummary, Timeline, buttonLabels } from "./Hallmark";
import { CATEGORY_LABEL, buildTimeline, categoryOf, insertedIds, mergeEvents, type Category } from "./provenance";
import { variantHooks } from "./hooks";
import { CardPage, Header, LengthMeter, Loading } from "./ui";

const MIN = 120;
const MAX = 200;
const SCALE = 220; // length bar scale, so 200 is not the very end
/** Selector value for "no linked prompt" (an option value cannot be empty). */
const NO_LINK = "none";

type View = "editor" | "prompt" | "history";
const VIEWS: { id: View; label: string }[] = [
  { id: "editor", label: "글쓰기" },
  { id: "prompt", label: "AI에게 묻기" },
  { id: "history", label: "기록 보기" },
];

function lengthReason(count: number): string | null {
  if (count < MIN) return `${MIN - count}자 더 쓰면 제출할 수 있어요.`;
  if (count > MAX) return `${count - MAX}자를 줄이면 제출할 수 있어요.`;
  return null;
}

/**
 * HaLLMark (Hoque et al., CHI 2024): three columns that can each be shown or hidden —
 * the editor with AI text highlighted (orange) and the writer's "AI-influenced" labels (green),
 * the prompt wizard with prompt cards, and the provenance views (summary + timeline).
 * Approved exception: this variant shows provenance while writing (root AGENTS.md).
 */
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
  const [records, setRecords] = useState<AiRecord[]>([]);
  const [events, setEvents] = useState<CowriteEvent[]>([]);
  const [shown, setShown] = useState<Record<View, boolean>>({ editor: true, prompt: true, history: true });
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [atCursor, setAtCursor] = useState<string | null>(null);
  const [linkTo, setLinkTo] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);

  const ready = cw.load.status === "ready";
  const idle = cw.ai.status === "idle";

  useEffect(() => {
    api
      .getButtons(sessionId)
      .then(setButtons)
      .catch(() => setButtons([]));
  }, [sessionId]);

  useEffect(() => {
    if (cw.load.status === "closed") onClosed(cw.load.session);
  }, [cw.load, onClosed]);

  // Every recorded event (server + this tab) for the timeline.
  useEffect(() => {
    if (!ready) return;
    const off = cw.onEvent((e) => setEvents((prev) => mergeEvents(prev, [e])));
    api
      .getDoc(sessionId, true)
      .then((d) => setEvents((prev) => mergeEvents(d.events, prev)))
      .catch(() => undefined);
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sessionId]);

  // Prompt history: again after every answer.
  useEffect(() => {
    if (!ready || !idle) return;
    api
      .listAI(sessionId)
      .then(setRecords)
      .catch(() => undefined);
  }, [ready, idle, sessionId, cw.outlines.length]);

  // Clicking AI text or labelled text shows its prompt (paper 4.2.4 "Click on annotated text").
  useEffect(() => {
    const editor = cw.editor;
    if (!editor) return;
    const update = () => {
      const marks = editor.state.selection.$from.marks();
      const prov = marks.find((m) => m.type.name === "prov");
      const infl = marks.find((m) => m.type.name === "influence");
      const id = (prov?.attrs.origin === "ai" ? prov.attrs.suggestion_id : infl?.attrs.suggestion_id) as string | null;
      setAtCursor(id ?? null);
    };
    editor.on("selectionUpdate", update);
    return () => {
      editor.off("selectionUpdate", update);
    };
  }, [cw.editor]);

  const counts = useMemo(
    () => (cw.editor ? provenanceCounts(cw.editor.state.doc.toJSON()) : { human: 0, ai: 0, influenced: 0, total: 0 }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cw.editor, cw.docVersion],
  );
  const timeline = useMemo(() => buildTimeline(events, records), [events, records]);
  const inserted = useMemo(() => insertedIds(events), [events]);
  const labels = useMemo(() => buttonLabels(buttons), [buttons]);
  const cards = records.filter((r) => r.output === "panel" && r.suggestion);
  const numberOf = (id: string) => records.findIndex((r) => r.suggestion_id === id) + 1;
  const active = hover ?? pinned ?? atCursor;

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
  const busy = !idle || cw.submitting;
  const count = cw.charCount;
  const canEdit = writable && !busy;

  const submitReason =
    lengthReason(count) ??
    (state === "offline"
      ? "연결이 돌아오면 제출할 수 있어요."
      : !writable
        ? "지금은 제출할 수 없어요."
        : busy
          ? "AI 답을 먼저 받아 주세요."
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
    if (busy) return null;
    if (b.input === "selection" && !cw.selectionText) return "글을 먼저 선택하세요.";
    return null;
  };

  const ask = (b: AIButton) => {
    setCardError(null);
    void cw.requestAI(b);
  };

  const redoReason = (r: AiRecord): string | null => {
    const b = buttons.find((x) => x.id === r.button_id);
    if (!b) return "이 버튼은 더 이상 없어요.";
    if (!canEdit) return null;
    if (cw.aiBlocked) return cw.aiBlocked;
    return null;
  };
  const redo = (r: AiRecord) => {
    const b = buttons.find((x) => x.id === r.button_id);
    if (!b) return;
    // Same context as before: select the text again if it is still there.
    if (b.input === "selection" && !cw.selectText(r.context)) {
      setCardError("맥락으로 보낸 글이 바뀌었어요. 글을 다시 선택하고 위 버튼을 눌러 주세요.");
      return;
    }
    cw.logEvent("hm_redo", { suggestion_id: r.suggestion_id, button_id: r.button_id });
    ask(b);
  };

  const setViews = (on: string[]) => {
    const next = { editor: on.includes("editor"), prompt: on.includes("prompt"), history: on.includes("history") };
    if (!next.editor && !next.prompt && !next.history) return; // keep at least one
    setShown(next);
    cw.logEvent("hm_view", { editor: next.editor, prompt: next.prompt, history: next.history });
  };

  const pin = (id: string | null) => {
    setPinned(id);
    if (id) cw.logEvent("hm_inspect", { suggestion_id: id, via: "timeline" });
  };

  const label = (add: boolean) => {
    const ok = add ? cw.markInfluence(linkTo || null) : cw.clearInfluence();
    if (!ok) setCardError(add ? "선택한 글 중 표시할 수 있는 내 글이 없어요." : "선택한 글에 지울 표시가 없어요.");
    else setCardError(null);
    cw.editor?.commands.focus();
  };

  const groups: { cat: Category; items: AIButton[] }[] = [
    { cat: "generate", items: buttons.filter((b) => categoryOf(b.id) === "generate") },
    { cat: "edit", items: buttons.filter((b) => categoryOf(b.id) === "edit") },
  ];
  const visible = VIEWS.filter((v) => shown[v.id]).length;

  return (
    <>
      <Link href="#editor" className="mt-skip">
        본문으로 건너뛰기
      </Link>
      <Header topic={session.topic} memberId={memberId} onLogout={onLogout}>
        <SyncStatus sync={cw.sync} localSeq={cw.localSeq} />
      </Header>

      {/* The linked prompt's text, highlighted in the editor (hover/click on a tile, card or text). */}
      {active && (
        <style>{`.hm-editor [data-suggestion-id="${active}"], .hm-editor [data-influence-id="${active}"] { outline: 2px solid var(--hm-link); outline-offset: 1px; border-radius: 3px; }`}</style>
      )}

      <div className="hm-views">
        <ToggleButtonGroup type="multiple" label="보기" size="sm" value={VIEWS.filter((v) => shown[v.id]).map((v) => v.id)} onChange={setViews}>
          {VIEWS.map((v) => (
            <ToggleButton key={v.id} value={v.id} label={v.label} />
          ))}
        </ToggleButtonGroup>
      </div>

      <div className="hm-work" style={{ gridTemplateColumns: `repeat(${visible}, minmax(0, 1fr))` }}>
        <main className="mt-paper hm-col" aria-label="글쓰기" hidden={!shown.editor}>
          <Card elevation="low" padding={0}>
            <VStack className="mt-paper-body" gap={4}>
              <Heading level={1} type="display-3">
                {session.topic}
              </Heading>

              {state === "offline" && (
                <Banner status="warning" title="연결이 끊겼어요." description="쓴 내용은 이 브라우저에 보관하고 다시 보내는 중이에요." />
              )}
              {state === "readonly" && (
                <Banner status="info" title="다른 탭에서 이 글을 쓰고 있어요." description="그 탭을 닫으면 잠시 뒤 여기서 이어 쓸 수 있어요." />
              )}
              {state === "conflict" && (
                <Banner
                  status="error"
                  title={cw.sync.error ?? "기록에 문제가 생겨 편집을 멈췄어요."}
                  description="새 글로 다시 시작할 수 있어요."
                />
              )}

              <HStack as="ul" className="hm-dots hm-key" gap={4} wrap="wrap" aria-label="글 색 안내">
                {(
                  [
                    ["ai", "AI가 쓴 글"],
                    ["influenced", "AI 영향 (내가 표시)"],
                    ["human", "내가 쓴 글"],
                  ] as const
                ).map(([source, text]) => (
                  <HStack as="li" key={source} gap={1.5} align="center">
                    <SourceDot source={source} />
                    <Text type="supporting" color="secondary">
                      {text}
                    </Text>
                  </HStack>
                ))}
              </HStack>

              <Toolbar
                label="AI 영향 표시"
                size="sm"
                className="hm-labelbar"
                startContent={
                  <HStack gap={2} align="center" wrap="wrap">
                    <Selector
                      label="연결할 프롬프트"
                      isLabelHidden
                      size="sm"
                      value={linkTo || NO_LINK}
                      onChange={(v) => setLinkTo(v === NO_LINK ? "" : v)}
                      options={[
                        { value: NO_LINK, label: "프롬프트 연결 안 함" },
                        ...records.map((r, i) => ({ value: r.suggestion_id, label: `${i + 1}. ${labels[r.button_id] ?? r.button_id}` })),
                      ]}
                    />
                    <Button label="AI 영향으로 표시" size="sm" onClick={() => label(true)} isDisabled={!cw.selectionText || !canEdit} />
                    <Button label="표시 지우기" size="sm" variant="ghost" onClick={() => label(false)} isDisabled={!cw.selectionText || !canEdit} />
                  </HStack>
                }
              />

              {waiting && (
                <Banner
                  status="info"
                  role="status"
                  icon={<Spinner size="sm" aria-hidden />}
                  title="AI 답을 기다리는 동안 글이 잠시 잠겨요."
                />
              )}

              <div id="editor" className="mt-editor hm-editor" data-state={waiting ? "waiting" : "idle"}>
                {count === 0 && !busy && (
                  <Text as="p" color="placeholder" className="mt-placeholder" aria-hidden="true">
                    여기에 글을 쓰세요. AI가 쓴 글은 주황색으로 표시돼요.
                  </Text>
                )}
                <EditorContent editor={cw.editor} />
              </div>

              <Text as="p" type="supporting" color="secondary" className="mt-notice" role="status" aria-live="polite">
                {cw.notice ?? ""}
              </Text>
              {/* FieldStatus announces the error itself (assertive live region). */}
              {cardError && <FieldStatus type="error" message={cardError} variant="detached" />}
            </VStack>
          </Card>
        </main>

        <aside className="mt-tools hm-col" aria-label="AI 도구" hidden={!shown.prompt}>
          <Card elevation="low" padding={5}>
            <VStack gap={5}>
              <Heading level={2}>AI에게 묻기</Heading>
              <ModelPicker cw={cw} />
              <Card variant="muted" padding={3} aria-live="polite">
                <VStack gap={1}>
                  <Text type="label" color="secondary">
                    맥락
                  </Text>
                  <Text as="p" type="supporting" color="secondary" maxLines={3}>
                    {cw.selectionText ? cw.selectionText : "본문에서 글을 선택하면 맥락으로 함께 보내요."}
                  </Text>
                </VStack>
              </Card>
              {groups
                .filter((g) => g.items.length > 0)
                .map((g) => (
                  <VStack as="section" key={g.cat} gap={2} aria-label={`${CATEGORY_LABEL[g.cat]} 프롬프트`}>
                    <HStack gap={2} align="center">
                      <Text type="label" color="secondary">
                        {g.cat === "generate" ? "새 글 받기" : "고치기"}
                      </Text>
                      <CategoryBadge category={g.cat} />
                    </HStack>
                    <HStack gap={2} wrap="wrap">
                      {g.items.map((b) => {
                        const reason = disabledFor(b);
                        return (
                          <Button
                            key={b.id}
                            label={b.label}
                            size="sm"
                            variant="secondary"
                            data-category={g.cat}
                            onClick={() => ask(b)}
                            isDisabled={busy || !!reason}
                            aria-describedby={reason ? "hm-prompt-hint" : undefined}
                          />
                        );
                      })}
                    </HStack>
                  </VStack>
                ))}
              <Text as="p" id="hm-prompt-hint" type="supporting" color="secondary">
                {!writable || state === "offline"
                  ? "연결이 돌아오면 쓸 수 있어요."
                  : (cw.aiBlocked ?? (cw.selectionText ? "" : "글을 선택하면 꺼진 버튼이 켜져요."))}
              </Text>
              {waiting && (
                <HStack gap={2} align="center" role="status">
                  <Spinner size="sm" aria-hidden />
                  <Text type="supporting" color="secondary">
                    AI 답을 받는 중이에요.
                  </Text>
                </HStack>
              )}
              {cw.ai.status === "idle" && cw.ai.error && <FieldStatus type="error" message={cw.ai.error} variant="detached" />}

              <VStack as="section" gap={3} aria-label="프롬프트 카드">
                <Text type="label" color="secondary">
                  프롬프트 카드 {cards.length}개
                </Text>
                {cards.length === 0 && (
                  <Text as="p" type="supporting" color="secondary">
                    위 버튼을 누르면 AI 답이 여기에 카드로 쌓여요.
                  </Text>
                )}
                {[...cards].reverse().map((r) => (
                  <PromptCard
                    key={r.suggestion_id}
                    record={r}
                    number={numberOf(r.suggestion_id)}
                    label={labels[r.button_id] ?? r.button_id}
                    inserted={inserted.has(r.suggestion_id)}
                    active={active === r.suggestion_id}
                    canInsert={canEdit && cw.outlines.some((o) => o.suggestion_id === r.suggestion_id)}
                    insertLabel={cw.selectionText ? "선택한 글과 바꾸기" : "커서 위치에 넣기"}
                    redo={redoReason(r)}
                    onInsert={() => cw.insertOutline(r.suggestion_id)}
                    onRedo={() => redo(r)}
                  />
                ))}
              </VStack>
            </VStack>
          </Card>
        </aside>

        <section className="hm-col" aria-label="기록 보기" hidden={!shown.history}>
          <Card elevation="low" padding={5}>
            <VStack gap={5}>
              <Heading level={2}>기록 보기</Heading>
              <SourceSummary counts={counts} />
              <PromptCounts records={records} />
              <Timeline items={timeline} labels={labels} active={active} pinned={pinned} onHover={setHover} onPin={pin} />
            </VStack>
          </Card>
        </section>
      </div>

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
