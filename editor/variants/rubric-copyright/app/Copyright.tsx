"use client";

import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import { VStack } from "@astryxdesign/core/VStack";
import {
  COPYRIGHT_CATEGORY_LABELS_KO,
  COPYRIGHT_DISCLAIMER_KO,
  COPYRIGHT_GUIDE,
  COPYRIGHT_GUIDE_PAGES_CHECKED,
  COPYRIGHT_GUIDE_SOURCE_KO,
  api,
  copyrightAnalysis,
  editorSchema,
  replay,
  type CopyrightAnalysis,
  type CopyrightCategory,
  type CopyrightSentence,
} from "@whomade/editor-sdk";

/*
 * Copyright-guide comparison on the results screen (after PRE), results v9 layout (made from the
 * seungwoo-rubric-copyright preview's results v1): the verdict card ① (VerdictSummary) at the top,
 * the sentence-level details in ④ "왜 이렇게 나왔나요?" (CopyrightDetails). Results.tsx loads the
 * analysis once for both. The rest of this note is the history of the earlier rubric-copyright
 * screens (results v1–v8, editor/archive/variants/rubric-copyright).
 *
 * Copyright-guide comparison on the results screen (after PRE). The numbers come from the SDK
 * (copyrightAnalysis over the final document, every event and the AI requests); this file only
 * shows them. Provisional research calculation; coders give the final K1–K7 codes.
 *
 * Results v4 presentation (the calculation is unchanged): a verdict bar first (AI 글 · 반반 · 내 글
 * over the provisional range), then each sentence with its source and a plain-word verdict, and the
 * guide criteria folded away under "어떤 기준으로 판단했나요?".
 *
 * Results v6 (analysis copyright-analysis-v4): deleting part of an AI sentence counts as editing
 * it. A sentence only trimmed that way gets a small "일부 지움" next to its badges and its own
 * reason; one part of which another AI suggestion rewrote says so (the sentence's `edits`).
 *
 * Analysis copyright-analysis-v5: a polish (이 부분 다듬기) that wrote new sentences out of the
 * writer's text (e.g. two sentences filled out into four) leaves those without the writer's
 * expression; they are AI 그대로 with their own reason (the sentence's `new_in_polish`).
 */

/** Fixed disclaimer (research design): one SDK constant, also in the coder sheet README. */
const DISCLAIMER = COPYRIGHT_DISCLAIMER_KO;
/** The one source line under the heading (results v4; the guide itself is named here once). */
const GUIDE_SOURCE_LINE = "문화체육관광부·한국저작권위원회 「생성형 AI 활용 저작물의 저작권 등록 안내서」(2025)를 따랐어요.";
/** Guide pages are shown only after the lead checked them against the PDF (SDK flag). */
const SHOW_PAGES = COPYRIGHT_GUIDE_PAGES_CHECKED !== null;

const CATEGORY_BADGE: Record<CopyrightCategory, BadgeVariant> = {
  human: "green",
  ai_verbatim: "blue",
  ai_edited: "purple",
  human_polished: "orange",
};

/** What each guide code means for protection, in plain words. */
const PROTECTION_KO: Record<string, string> = {
  no: "보호 안 됨",
  separate: "따로 판단",
  "edited part": "고친 부분만",
  compilation: "선택·배열이 창작이면",
  yes: "보호",
  "human part": "사람이 쓴 부분만",
};

const pct = (r: number) => `${Math.round(r * 100)}%`;

/**
 * Provisional verdict over the range (lead-approved rule): 내 글 when even the minimum (typed
 * sentences only) is at least half, AI 글 when even the maximum (edited and polished sentences
 * counted too) is under half, otherwise 반반. The four-cell grid uses the midpoint instead.
 */
export type Verdict = "ai" | "half" | "mine";
const HALF = 0.5;
export function verdictOf(range: { min_ratio: number; max_ratio: number }): Verdict {
  if (range.min_ratio >= HALF) return "mine";
  if (range.max_ratio < HALF) return "ai";
  return "half";
}

/** Left to right on the bar: 0% = AI 글, 50% = 반반, 100% = 내 글. */
const VERDICT_ORDER: readonly Verdict[] = ["ai", "half", "mine"];
export const VERDICT_WORD: Record<Verdict, string> = { ai: "AI 글", half: "반반", mine: "내 글" };
const VERDICT_REASON: Record<Verdict, string> = {
  mine: "사람이 직접 쓴 문장만으로도 절반이 넘어요.",
  ai: "고치거나 다듬은 문장까지 모두 인정해도 절반이 안 돼요.",
  half: "AI가 고치거나 다듬은 문장을 어떻게 보느냐에 따라 달라져요.",
};
const QUADRANT_NOTE = "4분면은 최소·최대의 가운데 값으로 나눠요.";
const RANGE_NOTE = "최소는 직접 쓴 문장만, 최대는 AI 문장을 고친 것과 AI가 다듬은 내 문장까지 센 값이에요.";

/** "60–80%", or "70%" when both ends are the same. */
export function rangeWords(range: { min_ratio: number; max_ratio: number }): string {
  const lo = Math.round(range.min_ratio * 100);
  const hi = Math.round(range.max_ratio * 100);
  return lo === hi ? `${lo}%` : `${lo}–${hi}%`;
}

/** Per-sentence verdict in plain words, from the source category alone. */
const SENTENCE_VERDICT: Record<CopyrightCategory, { label: string; badge: BadgeVariant; reason: string }> = {
  human: { label: "인정", badge: "success", reason: "내가 직접 쓴 문장이에요." },
  ai_verbatim: { label: "인정 어려움", badge: "neutral", reason: "AI가 쓴 문장을 그대로 넣었어요." },
  ai_edited: { label: "판단 필요", badge: "warning", reason: "AI 문장을 고쳤어요. 얼마나 바꿨는지에 따라 달라져요." },
  human_polished: { label: "판단 필요", badge: "warning", reason: "내 문장을 AI가 다듬었어요. 내 표현이 많이 남아 있으면 인정돼요." },
};

/** Small note next to the badges of an AI sentence the writer only trimmed (results v6). */
const DELETED_ONLY_NOTE = "일부 지움";
/** Reason of an AI 그대로 sentence a polish of the writer's text wrote new (analysis v5). */
const NEW_IN_POLISH_REASON = "AI가 다듬으면서 새로 쓴 문장이에요.";

/** The verdict reason of one sentence: ai_edited ones by what was edited (results v6). */
function sentenceReason(s: CopyrightSentence): string {
  if (s.category === "ai_edited") {
    if (s.edits.length === 1 && s.edits[0] === "deleted") return "AI 문장에서 일부를 지웠어요. 지운 것도 고친 것으로 봐요. 얼마나 바꿨는지에 따라 달라져요.";
  }
  if (s.category === "ai_verbatim" && s.new_in_polish) return NEW_IN_POLISH_REASON;
  return SENTENCE_VERDICT[s.category].reason;
}

const deletedOnly = (s: CopyrightSentence) => s.category === "ai_edited" && s.edits.length === 1 && s.edits[0] === "deleted";

/** Band position on the track; a single value (min = max) is drawn as a short mark centred on it. */
export function bandStyle(lo: number, hi: number): React.CSSProperties {
  if (hi - lo >= 0.02) return { insetInlineStart: `${lo * 100}%`, width: `${(hi - lo) * 100}%` };
  return { insetInlineStart: `clamp(0px, calc(${lo * 100}% - 4px), calc(100% - 8px))`, width: "8px" };
}

/**
 * The verdict bar: a track from AI 글 (0%) to 내 글 (100%) with a midline at 50% and the provisional
 * range as a band. A picture with no Astryx counterpart: plain boxes placed by globals.css with
 * theme tokens only; one text alternative names the verdict and the range.
 */
export function VerdictBar({ range }: { range: { min_ratio: number; max_ratio: number } }) {
  const verdict = verdictOf(range);
  const lo = Math.min(Math.max(range.min_ratio, 0), 1);
  const hi = Math.min(Math.max(range.max_ratio, lo), 1);
  return (
    <div className="mt-verdict" role="img" aria-label={`잠정 결론: ${VERDICT_WORD[verdict]}. 인정될 수 있는 문장은 ${rangeWords(range)}.`}>
      <div className="mt-verdict-words">
        {VERDICT_ORDER.map((v) => (
          <span key={v} className={`mt-verdict-word mt-verdict-${v}`} data-on={v === verdict ? "true" : undefined}>
            <Text color="inherit" size={v === verdict ? "xl" : "base"} weight={v === verdict ? "bold" : "normal"}>
              {VERDICT_WORD[v]}
            </Text>
          </span>
        ))}
      </div>
      <div className="mt-verdict-scale">
        <div className="mt-verdict-track">
          <div className="mt-verdict-band" style={bandStyle(lo, hi)} />
        </div>
        <div className="mt-verdict-mid" />
      </div>
    </div>
  );
}

function k4Text(a: CopyrightAnalysis): string {
  const k = a.k4;
  if (k.offered === 0) return "AI가 준 문장 카드가 없어서, 골라서 배열한 흔적은 볼 수 없어요.";
  const parts = [
    `AI가 준 문장 카드 ${k.offered}개 중 ${k.inserted}개를 본문에 넣었어요.`,
    k.inserted === 0
      ? ""
      : k.strict_subset
        ? "일부만 골랐고,"
        : "카드를 모두 넣었고,",
    k.inserted === 0 ? "" : k.order_changed ? "AI가 준 순서와 다르게 배열했어요." : "AI가 준 순서를 바꾸지 않았어요.",
  ];
  const verdict = k.k4_candidate
    ? "저작권 등록 기준의 '선택·배열'(K4) 조건(후보 2개 이상, 일부만 고름, 순서를 바꿈)이 모두 보여요. 그 선택과 배열이 창작인지는 연구자가 판단해요."
    : "저작권 등록 기준의 '선택·배열'(K4) 조건(후보 2개 이상, 일부만 고름, 순서를 바꿈)이 모두 보이지는 않아요.";
  return `${parts.filter(Boolean).join(" ")} ${verdict}`;
}

/** The SDK analysis of this session, from the server's records (also used by the done screen). */
export async function loadCopyrightAnalysis(sessionId: string): Promise<CopyrightAnalysis> {
  const [d, records] = await Promise.all([api.getDoc(sessionId, true), api.listAI(sessionId)]);
  const doc = replay(d.events, editorSchema(), d.doc, d.snapshot_seq).doc.toJSON();
  return copyrightAnalysis(doc, d.events, records);
}

/** Loading state of the analysis shared by ① and ④ (Results.tsx loads it once). */
export type AnalysisState = { status: "loading" } | { status: "error" } | { status: "done"; a: CopyrightAnalysis };

function AnalysisError({ onRetry }: { onRetry: () => void }) {
  return (
    <Banner
      status="error"
      title="저작권 등록 기준 계산을 불러오지 못했어요."
      endContent={<Button label="다시 불러오기" size="sm" onClick={onRetry} />}
    />
  );
}

/**
 * ① 결과: the verdict in one sentence ("이 글은 「반반」이에요"), the provisional range as "저작권 기준으로
 * 내 글로 인정될 부분 60–80%", the verdict bar and its reason, and the fixed disclaimer (always shown,
 * also while loading or after an error). The page's h1, under a "잠정 결론" label as in the earlier rubric-copyright screens.
 */
export function VerdictSummary({ state, onRetry }: { state: AnalysisState; onRetry: () => void }) {
  const a = state.status === "done" ? state.a : null;
  const verdict = a?.range ? verdictOf(a.range) : null;
  return (
    <Card padding={6} elevation="low">
      <VStack as="section" gap={4} aria-labelledby="result-heading">
        <VStack gap={2}>
          {/* The earlier rubric-copyright screens' "잠정 결론" label, kept next to the verdict sentence so it never reads as final. */}
          <Text type="label" color="secondary">
            {verdict ? "잠정 결론" : "결과"}
          </Text>
          <Heading level={1} id="result-heading">
            {a?.range && verdict ? `이 글은 「${VERDICT_WORD[verdict]}」이에요` : "결과"}
          </Heading>
          {a?.range && (
            <Text as="p" size="lg" weight="semibold">
              저작권 기준으로 내 글로 인정될 부분 <span className="mt-nowrap">{rangeWords(a.range)}</span>
            </Text>
          )}
        </VStack>
        {state.status === "loading" && <Spinner size="sm" label="저작권 등록 기준으로 계산하는 중이에요." />}
        {state.status === "error" && <AnalysisError onRetry={onRetry} />}
        {a && !a.range && (
          <Text as="p" weight="semibold">
            계산할 문장이 없어요.
          </Text>
        )}
        {a?.range && verdict && (
          <>
            <VerdictBar range={a.range} />
            <Text as="p" weight="semibold">
              {VERDICT_REASON[verdict]}
            </Text>
          </>
        )}
        <Banner status="info" title={DISCLAIMER} />
      </VStack>
    </Card>
  );
}

/**
 * ④ part: how the verdict came out, sentence by sentence (the earlier screens' copyright section
 * without its verdict bar): the range in words, the sentence table, K4, the request count, the
 * guide criteria (folded) and the disclaimer.
 */
export function CopyrightDetails({ state, onRetry }: { state: AnalysisState; onRetry: () => void }) {
  if (state.status === "loading") return <Spinner size="sm" label="저작권 등록 기준으로 계산하는 중이에요." />;
  if (state.status === "error") return <AnalysisError onRetry={onRetry} />;
  const a = state.a;
  return (
    <VStack as="section" gap={5} aria-labelledby="copyright-heading">
      <VStack gap={2}>
        <Heading level={3} id="copyright-heading">
          저작권 등록 기준으로 본 내 글
        </Heading>
        <Text as="p" type="supporting" color="secondary">
          {GUIDE_SOURCE_LINE}
        </Text>
      </VStack>

      {a.range ? (
        <VStack gap={1}>
          <Text as="p">{`잠정 인정 문장 비율 최소 ${pct(a.range.min_ratio)} – 최대 ${pct(a.range.max_ratio)}`}</Text>
          <Text as="p" type="supporting" color="secondary">
            {RANGE_NOTE}
          </Text>
          <Text as="p" type="supporting" color="secondary">
            {QUADRANT_NOTE}
          </Text>
        </VStack>
      ) : (
        <Text as="p">계산할 문장이 없어요.</Text>
      )}

      {a.replay_error && (
        <Banner status="warning" title="기록 일부를 다시 확인하지 못했어요." description="그래서 위아래 계산이 실제와 조금 다를 수 있어요." />
      )}

      <VStack gap={2}>
        <Heading level={4}>문장마다 본 출처</Heading>
        <Table density="balanced" dividers="rows" verticalAlign="top" aria-label="문장별 출처">
          <TableHeader>
            <TableRow>
              {/* A narrow column: "#" on screen, "번호" for screen readers. */}
              <TableHeaderCell scope="col" className="mt-num">
                <VisuallyHidden>번호</VisuallyHidden>
                <span aria-hidden="true">#</span>
              </TableHeaderCell>
              <TableHeaderCell scope="col">문장과 판단</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {a.sentences.map((s) => {
              const v = SENTENCE_VERDICT[s.category];
              return (
                <TableRow key={s.index}>
                  <TableCell className="mt-num">
                    <Text color="secondary" hasTabularNumbers>
                      {s.index + 1}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <VStack gap={2}>
                      <Text>{s.text}</Text>
                      <HStack gap={1} align="center" wrap="wrap">
                        <Badge variant={CATEGORY_BADGE[s.category]} label={COPYRIGHT_CATEGORY_LABELS_KO[s.category]} />
                        <Badge variant={v.badge} label={v.label} />
                        {deletedOnly(s) && (
                          <Text type="supporting" color="secondary">
                            {DELETED_ONLY_NOTE}
                          </Text>
                        )}
                      </HStack>
                      <Text type="supporting" color="secondary">
                        {sentenceReason(s)}
                      </Text>
                    </VStack>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </VStack>

      <VStack gap={2}>
        <Heading level={4}>골라서 배열하기 (K4)</Heading>
        <Text as="p">{k4Text(a)}</Text>
      </VStack>

      <VStack gap={2}>
        <Heading level={4}>AI에게 보낸 요청</Heading>
        <Text as="p">
          {`모두 ${a.prompts.total}번 (대화 요청 ${a.prompts.panel}번, 다듬기 요청 ${a.prompts.replace}번). 요청 글 자체는 따로 판단해요(K1-p).`}
        </Text>
      </VStack>

      <Collapsible trigger={<Text weight="semibold">어떤 기준으로 판단했나요?</Text>} defaultIsOpen={false}>
        <VStack gap={3} className="mt-criteria">
          <Text as="p">
            사람이 직접 쓴 문장은 인정되고, AI가 쓴 문장을 그대로 넣은 것은 인정되기 어려워요. AI 문장을 고쳤거나 내
            문장을 AI가 다듬었으면 얼마나, 어떻게 바꿨는지에 따라 달라서 연구자가 문장마다 판단해요. 그래서 위의 비율은
            최소(직접 쓴 문장만)와 최대(고치거나 다듬은 문장까지)로 보여 줘요. AI 문장을 골라서 배열한 방식은 K4에서 따로
            봐요.
          </Text>
          <Table density="compact" dividers="rows" verticalAlign="top" aria-label="안내서 기준 요약">
            <TableHeader>
              <TableRow>
                <TableHeaderCell scope="col">이런 글은</TableHeaderCell>
                <TableHeaderCell scope="col">보호</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {COPYRIGHT_GUIDE.map((g) => (
                <TableRow key={g.code}>
                  <TableCell>
                    <VStack gap={0.5}>
                      <Text>{g.summary_ko}</Text>
                      <Text type="supporting" color="secondary">
                        {SHOW_PAGES && g.pages ? `${g.code}, 안내서 ${g.pages}` : g.code}
                      </Text>
                    </VStack>
                  </TableCell>
                  <TableCell>
                    <Text>{PROTECTION_KO[g.protected] ?? g.protected}</Text>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Text as="p" type="supporting" color="secondary">
            {`출처: ${COPYRIGHT_GUIDE_SOURCE_KO}`}
          </Text>
        </VStack>
      </Collapsible>

      <Text as="p" type="supporting" color="secondary">
        {DISCLAIMER}
      </Text>
    </VStack>
  );
}
