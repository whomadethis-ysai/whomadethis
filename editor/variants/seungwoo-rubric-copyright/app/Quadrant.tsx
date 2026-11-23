"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { List, ListItem } from "@astryxdesign/core/List";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import { VStack } from "@astryxdesign/core/VStack";
import {
  COPYRIGHT_DISCLAIMER_KO,
  GUIDE_HIGH_MIDPOINT,
  OWNERSHIP_CELLS,
  OWNERSHIP_HIGH_MIN,
  ownershipCell,
  survey,
  type OwnershipCell,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";
import { loadCopyrightAnalysis } from "./Copyright";

/*
 * Four-cell grid (E5): horizontal = "이 글은 내 글이다" score (1–5, high from OWNERSHIP_HIGH_MIN),
 * vertical = midpoint of the provisional registration-criteria range (high from
 * GUIDE_HIGH_MIDPOINT). Preview v5 wording: vertical "내 글로 인정될 문장의 비율" (절반 이상/미만),
 * horizontal "내 글이라고 느끼는 정도" (1–3 / 4–5), each with a line saying how it is counted.
 * The midpoint (min_ratio + max_ratio) / 2 = (human + ½ × (ai_edited + human_polished)) / total,
 * because min counts human sentences and max adds the edited-AI and AI-polished-human ones
 * (SDK analyzeCopyright range): so "직접 쓴 문장은 1개, … 0.5개로 센 비율" is the same number.
 * The cells are the SDK's OwnershipCell values; ownershipCell() decides the computed one.
 *
 * POST asks the participant to place their own text (QuadrantPicker). The computed cell is shown
 * only on the done screen, after POST is saved (QuadrantResult), and only for POST (no PRE cell).
 * Wording is neutral on purpose: it describes both axes, never "over/under attribution".
 * Results v4: short visible cell names; every radio / list entry keeps a full sentence naming both axes.
 */

/** Reading order of the grid: top row (many accepted sentences), then bottom row; left = score 1–3. */
const GRID: readonly OwnershipCell[] = ["under_attribution", "aligned_high", "aligned_low", "over_attribution"];

const OWN_LOW_MAX = OWNERSHIP_HIGH_MIN - 1;
const MID_PCT = Math.round(GUIDE_HIGH_MIDPOINT * 100);

const Y_TITLE = "내 글로 인정될 문장의 비율";
/** How the vertical value is counted: the midpoint of the provisional range, in words. */
const Y_NOTE = "직접 쓴 문장은 1개, AI 문장을 고쳤거나 AI가 다듬은 내 문장은 0.5개로 센 비율";
const X_TITLE = "내 글이라고 느끼는 정도";
const X_NOTE = `'이 글은 내 글이다' 응답 점수(1–5) 기준`;
/** Both axes with how they are counted, for screen readers (the drawn axis titles are aria-hidden). */
const AXES_TEXT = `세로 축은 ${Y_TITLE}로, ${Y_NOTE}이에요. 가로 축은 ${X_TITLE}로, ${X_NOTE}이에요.`;
/** "절반" only while the SDK threshold really is one half. */
const Y_HIGH = GUIDE_HIGH_MIDPOINT === 0.5 ? "절반 이상" : `${MID_PCT}% 이상`;
const Y_LOW = GUIDE_HIGH_MIDPOINT === 0.5 ? "절반 미만" : `${MID_PCT}% 미만`;
const X_LOW = `1–${OWN_LOW_MAX}`;
const X_HIGH = `${OWNERSHIP_HIGH_MIN}–5`;

/** Short visible cell names (lead-approved, results v4). */
export const QUADRANT_NAME: Record<OwnershipCell, string> = {
  aligned_high: "둘 다 높음",
  over_attribution: "내 글 점수만 높음",
  under_attribution: "인정 문장만 많음",
  aligned_low: "둘 다 낮음",
};

const yText = (c: OwnershipCell) => (c === "aligned_high" || c === "under_attribution" ? Y_HIGH : Y_LOW);
const xText = (c: OwnershipCell) => (c === "aligned_high" || c === "over_attribution" ? X_HIGH : X_LOW);

/** Both axes in words, per cell (no judgement): the accessible name of each cell. */
export const QUADRANT_LABEL: Record<OwnershipCell, string> = Object.fromEntries(
  OWNERSHIP_CELLS.map((c) => [c, `${QUADRANT_NAME[c]}: ${Y_TITLE}이 ${yText(c)}이고, ${X_TITLE}가 ${xText(c)}`]),
) as Record<OwnershipCell, string>;

/** Where the cell sits on the grid, for the text alternative. */
const POSITION: Record<OwnershipCell, string> = {
  under_attribution: "왼쪽 위",
  aligned_high: "오른쪽 위",
  aligned_low: "왼쪽 아래",
  over_attribution: "오른쪽 아래",
};

export const QUADRANT_QUESTION = "4분면에서 내 글의 위치를 골라 주세요";
const QUADRANT_HINT = "결과 화면에서 본 내용을 떠올려 골라 주세요.";

const isCell = (v: unknown): v is OwnershipCell => (OWNERSHIP_CELLS as readonly unknown[]).includes(v);

/** Right-pointing arrow in the icon set's stroke style (the built-in set has up/down only). */
function ArrowRightGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 12h15M13 6l6 6-6 6" />
    </svg>
  );
}

/** "Computed" mark: a small target (the cell the calculation landed on). */
function TargetGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} {...props}>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" fill="currentColor" />
    </svg>
  );
}

/**
 * Axis titles, ticks and direction cues around a 2×2 grid (decorative: the same facts are in each
 * cell's accessible name). Children of `.mt-quad` are placed by grid area (globals.css).
 */
function YAxisTitle() {
  return (
    <VStack gap={0.5} align="start" className="mt-quad-ytitle" aria-hidden="true">
      <HStack gap={1} align="center" wrap="wrap">
        <Icon icon="arrowUp" size="sm" color="secondary" />
        <Text type="label">{Y_TITLE}</Text>
        <Text type="supporting" color="secondary">
          (아래 낮음 → 위 높음)
        </Text>
      </HStack>
      <Text type="supporting" color="secondary">
        {Y_NOTE}
      </Text>
    </VStack>
  );
}

function XAxisTitle() {
  return (
    <VStack gap={0.5} align="center" className="mt-quad-xtitle" aria-hidden="true">
      <HStack gap={1} align="center" justify="center" wrap="wrap">
        <Text type="label">{X_TITLE}</Text>
        <Text type="supporting" color="secondary">
          낮음
        </Text>
        <Icon icon={ArrowRightGlyph} size="sm" color="secondary" />
        <Text type="supporting" color="secondary">
          높음
        </Text>
      </HStack>
      <Text type="supporting" color="secondary" className="mt-quad-note">
        {X_NOTE}
      </Text>
    </VStack>
  );
}

function Tick({ text, area }: { text: string; area: "yhigh" | "ylow" | "xlow" | "xhigh" }) {
  return (
    <Text type="supporting" weight="semibold" color="secondary" className={`mt-quad-tick mt-quad-${area}`} aria-hidden="true">
      {text}
    </Text>
  );
}

/**
 * Astryx RadioList sends focus to the first radio when an unselected group is entered from outside
 * (its APG tab stop). On a pointer press that focus() scrolls the page when the top-left cell is
 * off-screen (tall 2×2 grid, phones), so the release lands elsewhere and the pick is lost. Enter
 * the group on the first radio without scrolling first; the press then moves focus within the group,
 * which Astryx leaves alone, and the clicked cell is checked.
 */
function enterGroupWithoutScroll(e: React.PointerEvent<HTMLElement>) {
  const group = e.currentTarget.closest('[role="radiogroup"]');
  if (!group || group.contains(document.activeElement)) return;
  group.querySelector<HTMLInputElement>('input[type="radio"]:not([disabled])')?.focus({ preventScroll: true });
}

/** POST item: the participant picks their own cell. A radio group laid out as a 2×2 grid. */
export function QuadrantPicker({ value, onChange }: { value: OwnershipCell | null; onChange: (v: OwnershipCell) => void }) {
  const cell = (c: OwnershipCell) => (
    <Card key={c} padding={3} variant="default" className={`mt-quad-cell mt-quad-${c}${value === c ? " mt-quad-on" : ""}`}
      onPointerDownCapture={enterGroupWithoutScroll}
    >
      <RadioListItem value={c} label={QUADRANT_NAME[c]} aria-label={QUADRANT_LABEL[c]} align="first-line" />
    </Card>
  );
  return (
    <>
      <VisuallyHidden>
        <Text id="quad-axes">{AXES_TEXT}</Text>
      </VisuallyHidden>
      <RadioList
        label={QUADRANT_QUESTION}
        description={QUADRANT_HINT}
        aria-describedby="quad-axes"
        value={value ?? ""}
        onChange={(v) => isCell(v) && onChange(v)}
        controlClassName="mt-quad"
        isRequired
      >
        <YAxisTitle />
        <Tick text={Y_HIGH} area="yhigh" />
        {cell(GRID[0])}
        {cell(GRID[1])}
        <Tick text={Y_LOW} area="ylow" />
        {cell(GRID[2])}
        {cell(GRID[3])}
        <Tick text={X_LOW} area="xlow" />
        <Tick text={X_HIGH} area="xhigh" />
        <XAxisTitle />
      </RadioList>
    </>
  );
}

const CHOSEN = "내가 고른 칸";
const COMPUTED = "계산된 칸";

type Loaded = { chosen: OwnershipCell | null; computed: OwnershipCell | null };

/**
 * Done screen (after POST): the cell the participant picked and the cell computed from the POST
 * ownership and the session's provisional range (the same SDK analysis as the results screen).
 * Everything is loaded from the server, so it is the same after a refresh.
 */
export function QuadrantResult({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    setError(false);
    survey
      .getPost(sessionId)
      .then(async (post) => {
        const chosen = isCell(post.self_quadrant) ? post.self_quadrant : null;
        // A range the analysis cannot give (no sentences) leaves the computed cell out, not
        // guessed. A failed load is an error with a retry, never shown as "cannot compute".
        const { range } = await loadCopyrightAnalysis(sessionId);
        setData({ chosen, computed: ownershipCell(post.ownership, range) });
      })
      .catch(() => setError(true));
  }, [sessionId]);

  useEffect(load, [load]);

  return (
    <VStack as="section" gap={4} width="100%" aria-labelledby="quadrant-heading">
      <Heading level={2} id="quadrant-heading">
        4분면에서 본 내 글 (후속 평가 기준)
      </Heading>
      {error ? (
        <Banner status="error" title="4분면 결과를 불러오지 못했어요." endContent={<Button label="다시 불러오기" size="sm" onClick={load} />} />
      ) : !data ? (
        <Spinner size="sm" label="4분면 결과를 불러오는 중이에요." />
      ) : (
        <QuadrantView {...data} />
      )}
      <Text as="p" type="supporting" color="secondary">
        {COPYRIGHT_DISCLAIMER_KO}
      </Text>
    </VStack>
  );
}

function QuadrantView({ chosen, computed }: Loaded) {
  const cell = (c: OwnershipCell) => {
    const isChosen = c === chosen;
    const isComputed = c === computed;
    const marked = isChosen || isComputed;
    return (
      <Card
        key={c}
        padding={3}
        variant={marked ? "default" : "muted"}
        className={`mt-quad-cell mt-quad-${c}${marked ? " mt-quad-on" : ""}${isComputed && !isChosen ? " mt-quad-computed" : ""}`}
        data-quadrant={c}
      >
        <VStack gap={2} align="start">
          <Text weight={marked ? "semibold" : "normal"} color={marked ? "primary" : "secondary"}>
            {QUADRANT_NAME[c]}
          </Text>
          {isChosen && <Badge variant="blue" icon={<Icon icon="check" size="sm" />} label={CHOSEN} />}
          {isComputed && <Badge variant="purple" icon={<Icon icon={TargetGlyph} size="sm" />} label={COMPUTED} />}
        </VStack>
      </Card>
    );
  };
  return (
    <VStack gap={3}>
      {/* The grid is a picture of the list below; screen readers get the list. */}
      <div className="mt-quad" aria-hidden="true">
        <YAxisTitle />
        <Tick text={Y_HIGH} area="yhigh" />
        {cell(GRID[0])}
        {cell(GRID[1])}
        <Tick text={Y_LOW} area="ylow" />
        {cell(GRID[2])}
        {cell(GRID[3])}
        <Tick text={X_LOW} area="xlow" />
        <Tick text={X_HIGH} area="xhigh" />
        <XAxisTitle />
      </div>
      <VisuallyHidden>
        <Text as="p">{AXES_TEXT}</Text>
        <List aria-label="4분면 위치" density="compact">
          <ListItem label={CHOSEN} description={chosen ? `${POSITION[chosen]}, ${QUADRANT_LABEL[chosen]}` : "고른 칸이 없어요."} />
          <ListItem
            label={COMPUTED}
            description={
              computed ? `${POSITION[computed]}, ${QUADRANT_LABEL[computed]}` : "저작권 등록 기준 범위를 계산할 수 없어서 보여 주지 않아요."
            }
          />
        </List>
      </VisuallyHidden>
      {chosen && computed ? (
        <Text as="p" weight="semibold">
          {chosen === computed ? "두 칸이 같아요." : "두 칸이 달라요."}
        </Text>
      ) : (
        <Text as="p" color="secondary" aria-hidden="true">
          {!chosen ? "고른 칸이 없어요." : "저작권 등록 기준 범위를 계산할 수 없어서 계산된 칸은 보여 주지 않아요."}
        </Text>
      )}
    </VStack>
  );
}
