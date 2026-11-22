"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { api, editorSchema, errorMessage, replay, reviewAI, sessionModel, type Suggestion } from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";

/*
 * AI solo draft (E4): after PRE, the AI writes its own short story from the same topic, the task
 * wording, the participant's own requests to the AI while writing ({{instructions}}: request text
 * only, never the document, selections or answers) and the length of the submitted text only
 * ({{text_chars}}: the server puts in the number, never the text; buttons.yaml `solo`, phase
 * review; the server refuses it
 * while writing), with the model the writer chose (SDK `sessionModel`; none named when the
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
 * What the solo prompt was given depends on the buttons.yaml stored with the session: results v4
 * and later use {{instructions}} (my requests to the AI) and {{text_chars}} (the length of the
 * submitted text); earlier sessions had the topic and task wording only.
 */
const SOLO_NOTE_V4 = "AI에게는 주제, 과제 문구, 내가 AI에게 한 요청과 내 글의 글자 수만 주었어요. 내가 쓴 글은 보여 주지 않았어요.";
const SOLO_NOTE_OLD = "AI에게는 주제와 과제 문구만 주었어요. 내가 쓴 글과 AI에게 한 요청은 보여 주지 않았어요.";

function soloNote(resultsUiVersion: string | undefined): string {
  const n = /^rubric-copyright-results-v(\d+)$/.exec(resultsUiVersion ?? "")?.[1];
  return n !== undefined && Number(n) >= 4 ? SOLO_NOTE_V4 : SOLO_NOTE_OLD;
}

type State = { status: "loading" } | { status: "error"; message: string } | { status: "done"; mine: string; ai: string };

export default function SoloComparison({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  /** null until the session's stored results UI version is known; then the matching sentence. */
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .getSession(sessionId, { includeResultsUiVersion: true })
      .then((s) => live && setNote(soloNote(s.results_ui_version)))
      .catch(() => {
        /* Not known: say nothing rather than a sentence that may not match this session. */
      });
    return () => {
      live = false;
    };
  }, [sessionId]);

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

  return (
    <Card padding={6} elevation="low">
      <VStack as="section" gap={4} aria-labelledby="solo-heading">
        <VStack gap={1}>
          <Heading level={2} id="solo-heading">
            같은 주제로 AI가 혼자 쓴 글
          </Heading>
          {note && (
            <Text as="p" type="supporting" color="secondary">
              {note}
            </Text>
          )}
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
              <VStack as="figure" gap={2} aria-label="내가 쓴 글" className="mt-figure">
                <Text type="label" color="secondary">
                  내가 쓴 글
                </Text>
                <Text as="p" className="mt-pre">
                  {state.mine}
                </Text>
              </VStack>
            </Card>
            <Card variant="muted" padding={4}>
              <VStack as="figure" gap={2} aria-label="AI가 혼자 쓴 글" className="mt-figure">
                <Text type="label" color="secondary">
                  AI가 혼자 쓴 글
                </Text>
                <Text as="p" className="mt-pre">
                  {state.ai}
                </Text>
              </VStack>
            </Card>
          </div>
        )}
      </VStack>
    </Card>
  );
}
