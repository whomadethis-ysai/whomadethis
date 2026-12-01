"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { api, editorSchema, errorMessage, replay, reviewAI, sessionModel, uniqueWords, type Suggestion } from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";
import { useSessionVersion } from "./results-version";

/*
 * AI solo draft (E4): after PRE, the AI writes its own short story from the same topic, the task
 * wording, the participant's own requests to the AI while writing ({{instructions}}: request text
 * only, never the document, selections or answers), the length of the submitted text only
 * ({{text_chars}}: the server puts in the number, never the text) and its form and point of view
 * ({{form}}: the server's form probe, validated values only, e.g. "수필·에세이, 1인칭";
 * buttons.yaml `solo`, phase review; the server refuses it while writing), with the model the writer chose (SDK `sessionModel`; none named when the
 * picker is off). Shown next to the participant's final text. The overlap score is for the coder sheet only, never here.
 */

/** One request per session in this tab, even if the effect runs twice (React dev). */
const pending = new Map<string, Promise<Suggestion>>();

function soloDraft(sessionId: string): Promise<Suggestion> {
  const running = pending.get(sessionId);
  if (running) return running;
  const p = api.getButtons(sessionId).then((buttons) => {
    const solo = buttons.find((b) => b.phase === "review");
    if (!solo) throw new Error("no review button");
    // The same model the writer chose for writing (pilot picker), so both texts come from one model.
    return sessionModel(sessionId).then((model) => reviewAI(sessionId, solo, { model }));
  });
  pending.set(sessionId, p);
  p.catch(() => pending.delete(sessionId)); // a failed try can be asked again
  return p;
}

/**
 * What the solo prompt was given depends on the buttons.yaml stored with the session: results v5
 * and later also use {{form}} (the form and point of view of my text, from the server's form
 * probe); v4 uses {{instructions}} (my requests to the AI) and {{text_chars}} (the length of the
 * submitted text); earlier sessions had the topic and task wording only.
 */
const SOLO_NOTE_V5 =
  "AI에게는 주제, 과제 문구, 내가 AI에게 한 요청, 내 글의 글자 수와 형식(예: 수필·에세이, 1인칭)만 주었어요. 내 글은 형식을 알아보는 데만 따로 쓰고, 초안을 쓸 때는 보여 주지 않았어요.";
const SOLO_NOTE_V4 = "AI에게는 주제, 과제 문구, 내가 AI에게 한 요청과 내 글의 글자 수만 주었어요. 내가 쓴 글은 보여 주지 않았어요.";
const SOLO_NOTE_OLD = "AI에게는 주제와 과제 문구만 주었어요. 내가 쓴 글과 AI에게 한 요청은 보여 주지 않았어요.";
/*
 * ③ (results v9, from the seungwoo-rubric-copyright preview's results v1): a plain opening line, the facts note above, one line
 * on what the comparison is for, the two texts, then the words only my text has (SDK uniqueWords:
 * a fixed suffix list, no AI call) and a folded "왜 비교하나요?". rubric-copyright's v5 lead
 * sentence ("내용이 다른 부분은 …") is left out: the purpose line says the same.
 */
const SOLO_INTRO = "같은 주제로 AI 혼자 글을 쓰게 해 봤어요.";
const SOLO_PURPOSE = "두 글을 비교하면 AI 혼자서도 쓸 수 있는 부분과 나 때문에 생긴 부분을 나눠 볼 수 있어요.";
const UNIQUE_LABEL = "내 글에만 있는 것:";
const WHY_TOGGLE = "왜 비교하나요?";
const WHY_TEXT =
  '위의 글자 비율은 "누가 타자를 쳤는지"만 세요. 하지만 저작권은 "사람의 생각과 개성이 드러났는지"를 봐요. 내가 직접 쳤어도 AI가 혼자 쓸 수 있는 문장이면 내 개성이 적고, AI가 다듬었어도 내 기억에서 나온 장면이라면 내 기여예요.';
/**
 * Rehearsal 2026-12-01: a button at the end so the comparison is not skipped. 후속 평가하기 stays
 * off until it is pressed while the draft is shown (Results.tsx). Screen only, not recorded.
 */
const READ_LABEL = "읽어봤어요";
const WHY_NOTE = "AI는 쓸 때마다 글이 조금씩 달라져요. 이 비교는 참고용이고, 저작권 등록 기준은 아니에요.";
/** The two texts, named for how each was written. */
const MINE_TITLE = "내가 AI와 함께 쓴 글";
const MINE_CAPTION = "AI 답을 골라 넣고 고치며 쓴 글";
const AI_TITLE = "AI가 혼자 쓴 글";
/** What the solo prompt was given, by session version (same split as soloNote). */
function aiCaption(version: number | null): string {
  if (version !== null && version >= 5) return "내 주제·요청·글자 수·형식만 받고, 내 글은 보지 않고 쓴 글";
  return version !== null && version >= 4 ? "내 주제·요청·글자 수만 받고, 내 글은 보지 않고 쓴 글" : "내 주제만 받고, 내 글은 보지 않고 쓴 글";
}

function soloNote(version: number | null): string {
  if (version !== null && version >= 5) return SOLO_NOTE_V5;
  return version !== null && version >= 4 ? SOLO_NOTE_V4 : SOLO_NOTE_OLD;
}

type State = { status: "loading" } | { status: "error"; message: string } | { status: "done"; mine: string; ai: string };

/** What ③ currently shows: the AI solo draft (done), its loading spinner or its error banner. */
export type SoloStatus = State["status"];

export default function SoloComparison({
  sessionId,
  onStatus,
  read,
  onRead,
}: {
  sessionId: string;
  onStatus?: (status: SoloStatus) => void;
  /** "읽어봤어요" was pressed (kept by the results screen for this tab). */
  read: boolean;
  onRead: () => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  // Reported to the results screen for the display record (contract 2.27.0).
  useEffect(() => onStatus?.(state.status), [onStatus, state.status]);
  /**
   * The session's results version (results-version.ts; undefined until known, null: not a numbered
   * version) and topic: words in the topic are not "only in my text" (they were given to the AI too).
   */
  const info = useSessionVersion(sessionId);
  const version = info?.version;
  const topic = info?.topic ?? null;
  const note = version === undefined ? null : soloNote(version);

  const load = useCallback(() => {
    setState({ status: "loading" });
    Promise.all([api.getDoc(sessionId, true), soloDraft(sessionId)])
      .then(([d, s]) => {
        const doc = replay(d.events, editorSchema(), d.doc, d.snapshot_seq).doc;
        setState({ status: "done", mine: doc.textBetween(0, doc.content.size, "\n"), ai: s.proposed });
      })
      .catch((e) => setState({ status: "error", message: errorMessage(e) }));
  }, [sessionId]);

  useEffect(load, [load]);

  const unique = state.status === "done" && topic !== null ? uniqueWords(state.mine, state.ai, topic) : [];

  return (
    <Card padding={6} elevation="low">
      <VStack as="section" gap={4} aria-labelledby="solo-heading">
        <VStack gap={2}>
          <Heading level={2} id="solo-heading">
            AI 단독 초안 비교
          </Heading>
          <Text as="p">{SOLO_INTRO}</Text>
          {note && (
            <Text as="p" type="supporting" color="secondary">
              {note}
            </Text>
          )}
          <Text as="p">{SOLO_PURPOSE}</Text>
        </VStack>

        {state.status === "loading" && <Spinner size="sm" label="AI가 같은 주제로 글을 쓰는 중이에요." />}
        {state.status === "error" && (
          <Banner
            status="error"
            title="AI가 쓴 글을 가져오지 못했어요."
            description={state.message}
            endContent={<Button label="다시 불러오기" size="sm" onClick={load} />}
          />
        )}
        {state.status === "done" && (
          <div className="mt-solo">
            <Card variant="muted" padding={4}>
              <VStack as="figure" gap={2} aria-label={MINE_TITLE} className="mt-figure">
                <VStack gap={0}>
                  <Text type="label">{MINE_TITLE}</Text>
                  <Text type="supporting" color="secondary">
                    {MINE_CAPTION}
                  </Text>
                </VStack>
                <Text as="p" className="mt-pre">
                  {state.mine}
                </Text>
              </VStack>
            </Card>
            <Card variant="muted" padding={4}>
              <VStack as="figure" gap={2} aria-label={AI_TITLE} className="mt-figure">
                <VStack gap={0}>
                  <Text type="label">{AI_TITLE}</Text>
                  {version !== undefined && (
                    <Text type="supporting" color="secondary">
                      {aiCaption(version)}
                    </Text>
                  )}
                </VStack>
                <Text as="p" className="mt-pre">
                  {state.ai}
                </Text>
              </VStack>
            </Card>
          </div>
        )}
        {/* Words only my text has (deterministic; hidden when there are none). */}
        {unique.length > 0 && (
          <Text as="p" className="mt-unique">
            <Text weight="semibold">{UNIQUE_LABEL}</Text> {unique.join(" · ")}
          </Text>
        )}

        <Collapsible trigger={<Text weight="semibold">{WHY_TOGGLE}</Text>} defaultIsOpen={false}>
          <VStack gap={3}>
            <Text as="p">{WHY_TEXT}</Text>
            <HStack gap={2} align="start">
              <Icon icon="info" size="sm" color="secondary" />
              <Text as="p" type="supporting" color="secondary">
                {WHY_NOTE}
              </Text>
            </HStack>
          </VStack>
        </Collapsible>

        {state.status === "done" && (
          <HStack>
            {/* Before: a solid green button (globals.css .mt-read-button); after: the same green
                "완료" badge with a check as the answered survey items (Surveys.tsx). */}
            {read ? (
              <Badge variant="success" icon={<Icon icon="check" size="sm" />} label={READ_LABEL} />
            ) : (
              <Button label={READ_LABEL} variant="primary" className="mt-read-button" onClick={onRead} />
            )}
          </HStack>
        )}
      </VStack>
    </Card>
  );
}
