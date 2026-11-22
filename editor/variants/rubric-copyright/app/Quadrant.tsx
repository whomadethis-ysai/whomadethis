"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { List, ListItem } from "@astryxdesign/core/List";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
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
 * Four-cell grid (E5): horizontal = "이 글은 내 글이다" (1–5, high from OWNERSHIP_HIGH_MIN),
 * vertical = midpoint of the provisional guide range (high from GUIDE_HIGH_MIDPOINT). The cells
 * are the SDK's OwnershipCell values; ownershipCell() decides the computed one.
 *
 * POST asks the participant to place their own text (QuadrantPicker). The computed cell is shown
 * only on the done screen, after POST is saved (QuadrantResult), and only for POST (no PRE cell).
 * Wording is neutral on purpose: it describes both axes, never "over/under attribution".
 */

/** Reading order of the grid: top row (guide range wide), then bottom row; left = ownership 1–3. */
const GRID: readonly OwnershipCell[] = ["under_attribution", "aligned_high", "aligned_low", "over_attribution"];

const OWN_LOW_MAX = OWNERSHIP_HIGH_MIN - 1;
const MID_PCT = Math.round(GUIDE_HIGH_MIDPOINT * 100);

/** Both axes in words, per cell (no judgement). */
export const QUADRANT_LABEL: Record<OwnershipCell, string> = {
  aligned_high: "내 글이라고 느끼고, 안내서 기준 인정 범위도 넓음",
  over_attribution: "내 글이라고 느끼고, 안내서 기준 인정 범위는 좁음",
  under_attribution: "내 글이라고 덜 느끼고, 안내서 기준 인정 범위는 넓음",
  aligned_low: "내 글이라고 덜 느끼고, 안내서 기준 인정 범위도 좁음",
};

/** Where the cell sits on the grid, for the text alternative. */
const POSITION: Record<OwnershipCell, string> = {
  under_attribution: "왼쪽 위",
  aligned_high: "오른쪽 위",
  aligned_low: "왼쪽 아래",
  over_attribution: "오른쪽 아래",
};

const X_AXIS = `가로는 '이 글은 내 글이다'에 동의하는 정도예요(왼쪽 1–${OWN_LOW_MAX}, 오른쪽 ${OWNERSHIP_HIGH_MIN}–5).`;
const Y_AXIS = `세로는 결과 화면의 안내서 기준 잠정 인정 비율(최소–최대)의 가운데 값이에요(아래 ${MID_PCT}% 미만, 위 ${MID_PCT}% 이상).`;

const X_LOW = `내 글이라고 덜 느낌 (1–${OWN_LOW_MAX})`;
const X_HIGH = `내 글이라고 느낌 (${OWNERSHIP_HIGH_MIN}–5)`;
const Y_HIGH = `인정 범위 넓음 (${MID_PCT}% 이상)`;
const Y_LOW = `인정 범위 좁음 (${MID_PCT}% 미만)`;

export const QUADRANT_QUESTION = "4분면에서 내 글의 위치를 골라 주세요";

const isCell = (v: unknown): v is OwnershipCell => (OWNERSHIP_CELLS as readonly unknown[]).includes(v);

/** Axis labels around a 2×2 grid (decorative: the same facts are in the description text). */
function AxisLabel({ text, area }: { text: string; area: "y-high" | "y-low" | "x-low" | "x-high" }) {
  return (
    <Text type="supporting" color="secondary" className={`mt-quad-axis mt-quad-${area}`} aria-hidden="true">
      {text}
    </Text>
  );
}

/** POST item: the participant picks their own cell. A radio group laid out as a 2×2 grid. */
export function QuadrantPicker({ value, onChange }: { value: OwnershipCell | null; onChange: (v: OwnershipCell) => void }) {
  return (
    <RadioList
      label={QUADRANT_QUESTION}
      description={`${X_AXIS} ${Y_AXIS}`}
      value={value ?? ""}
      onChange={(v) => isCell(v) && onChange(v)}
      controlClassName="mt-quad"
      isRequired
    >
      <AxisLabel text={Y_HIGH} area="y-high" />
      <Card padding={3} className="mt-quad-cell">
        <RadioListItem value={GRID[0]} label={QUADRANT_LABEL[GRID[0]]} align="first-line" />
      </Card>
      <Card padding={3} className="mt-quad-cell">
        <RadioListItem value={GRID[1]} label={QUADRANT_LABEL[GRID[1]]} align="first-line" />
      </Card>
      <AxisLabel text={Y_LOW} area="y-low" />
      <Card padding={3} className="mt-quad-cell">
        <RadioListItem value={GRID[2]} label={QUADRANT_LABEL[GRID[2]]} align="first-line" />
      </Card>
      <Card padding={3} className="mt-quad-cell">
        <RadioListItem value={GRID[3]} label={QUADRANT_LABEL[GRID[3]]} align="first-line" />
      </Card>
      <AxisLabel text={X_LOW} area="x-low" />
      <AxisLabel text={X_HIGH} area="x-high" />
    </RadioList>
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
    <VStack as="section" gap={4} aria-labelledby="quadrant-heading">
      <Heading level={2} id="quadrant-heading">
        4분면에서 본 내 글 (재평가 기준)
      </Heading>
      <Banner status="info" title={COPYRIGHT_DISCLAIMER_KO} />
      {error ? (
        <Banner status="error" title="4분면 결과를 불러오지 못했어요." endContent={<Button label="다시 불러오기" size="sm" onClick={load} />} />
      ) : !data ? (
        <Spinner size="sm" label="4분면 결과를 불러오는 중이에요." />
      ) : (
        <QuadrantView {...data} />
      )}
    </VStack>
  );
}

function QuadrantView({ chosen, computed }: Loaded) {
  const cell = (c: OwnershipCell) => (
    <Card key={c} padding={3} variant={c === chosen || c === computed ? "default" : "muted"} className="mt-quad-cell" data-quadrant={c}>
      <VStack gap={2}>
        <Text type="supporting">{QUADRANT_LABEL[c]}</Text>
        {(c === chosen || c === computed) && (
          <HStack gap={2} wrap="wrap">
            {c === chosen && <Badge variant="blue" label={CHOSEN} />}
            {c === computed && <Badge variant="purple" label={COMPUTED} />}
          </HStack>
        )}
      </VStack>
    </Card>
  );
  return (
    <VStack gap={4}>
      <Text as="p" type="supporting" color="secondary">
        {X_AXIS} {Y_AXIS}
      </Text>
      {/* The grid is a picture of the list below; screen readers get the list. */}
      <div className="mt-quad" aria-hidden="true">
        <AxisLabel text={Y_HIGH} area="y-high" />
        {cell(GRID[0])}
        {cell(GRID[1])}
        <AxisLabel text={Y_LOW} area="y-low" />
        {cell(GRID[2])}
        {cell(GRID[3])}
        <AxisLabel text={X_LOW} area="x-low" />
        <AxisLabel text={X_HIGH} area="x-high" />
      </div>
      <List aria-label="4분면 위치" density="compact">
        <ListItem
          label={CHOSEN}
          description={chosen ? `${POSITION[chosen]}, ${QUADRANT_LABEL[chosen]}` : "고른 칸이 없어요."}
        />
        <ListItem
          label={COMPUTED}
          description={computed ? `${POSITION[computed]}, ${QUADRANT_LABEL[computed]}` : "안내서 기준 범위를 계산할 수 없어서 보여 주지 않아요."}
        />
      </List>
      {chosen && computed && (
        <Text as="p" type="supporting" color="secondary">
          {chosen === computed ? "두 칸이 같아요." : "두 칸이 달라요."} 계산된 칸은 재평가에서 고른 &apos;이 글은 내 글이다&apos; 점수와 결과 화면의 잠정 범위로 정했어요.
        </Text>
      )}
    </VStack>
  );
}
