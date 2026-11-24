"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  VerificationBadge,
  registrationByRange,
  selfVsRange,
  type Metrics,
  type RegistrationGuess,
  type StoredPreSurvey,
} from "@whomade/editor-sdk";
import { bandStyle, rangeWords, type AnalysisState } from "./Copyright";
import { GUESS_OPTIONS } from "./Surveys";

/*
 * ② 내 예상과 비교 (results v9, from the seungwoo-rubric-copyright preview's results v1). The participant's own PRE answers (read
 * back from the server, GET /sessions/{sid}/survey/pre) next to two measures: the official text
 * metric (human_pct, the same number as "텍스트 출처 비율" below) and the provisional copyright range.
 * Showing PRE values on the results screen is this variant's lead-approved exception to root
 * AGENTS.md 7.5 (option A: anchoring on POST accepted; results v9 sessions are analysed apart from v1–v8).
 *
 * Both measures are provisional: the SDK VerificationBadge (the same state as in ④) and a note sit
 * right under the bars, so the first place the official number appears keeps the "임시 지표, 검증 전"
 * framing of SPEC 6 (the fixed title and notice stay in ④). The word 기여도 is kept for the
 * participant's own answer ("내가 고른 기여도"), not for the measures (SPEC 6 wording).
 *
 * The bars are a picture with no Astryx counterpart (ProgressBar is progress, not a comparison or a
 * range): plain boxes placed by globals.css with theme tokens only, hidden from screen readers; the
 * label and the value next to each bar are the text.
 */

export type PreState = { status: "loading" } | { status: "error" } | { status: "done"; pre: StoredPreSurvey };

const GUESS_WORD = Object.fromEntries(GUESS_OPTIONS.map((o) => [o.value, o.label])) as Record<RegistrationGuess, string>;

const SELF_VS_RANGE = {
  smaller: "내 생각보다 내 몫이 작게 나왔어요.",
  similar: "내 생각과 비슷하게 나왔어요.",
  larger: "내 생각보다 내 몫이 크게 나왔어요.",
} as const;

const clamp01 = (r: number) => Math.min(Math.max(r, 0), 1);

function BarRow({ name, value, kind, lo, hi }: { name: string; value: string; kind: "self" | "chars" | "copyright"; lo?: number; hi?: number }) {
  return (
    <div className="mt-cmp-row" role="listitem">
      <Text className="mt-cmp-name">{name}</Text>
      <div className="mt-cmp-track" aria-hidden="true">
        {hi !== undefined && (
          <div
            className={`mt-cmp-fill mt-cmp-${kind}`}
            style={lo === undefined ? { insetInlineStart: 0, width: `${clamp01(hi) * 100}%` } : bandStyle(clamp01(lo), Math.max(clamp01(hi), clamp01(lo)))}
          />
        )}
      </div>
      <Text className="mt-cmp-value" weight="semibold" hasTabularNumbers>
        {value}
      </Text>
    </div>
  );
}

export default function ExpectationCompare({
  pre,
  analysis,
  humanPct,
  verification,
  onRetryPre,
  onRetryAnalysis,
}: {
  pre: PreState;
  analysis: AnalysisState;
  /** The server's official text metric (metrics.text_source.human_pct); null when there is no word. */
  humanPct: number | null;
  /** The record's verification state (metrics.verification), shown with the measures. */
  verification: Metrics["verification"];
  onRetryPre: () => void;
  onRetryAnalysis: () => void;
}) {
  const range = analysis.status === "done" ? analysis.a.range : null;
  const p = pre.status === "done" ? pre.pre : null;
  const rule = analysis.status === "done" ? registrationByRange(range) : null;
  const guess = p?.registration_guess ?? null;
  const same = rule !== null && guess === rule;
  const vs = p ? selfVsRange(p.self_pct, range) : null;

  return (
    <Card padding={6} elevation="low">
      <VStack as="section" gap={5} aria-labelledby="compare-heading">
        <Heading level={2} id="compare-heading">
          내 예상과 비교
        </Heading>

        {pre.status === "error" && (
          <Banner
            status="error"
            title="내가 고른 답을 불러오지 못했어요."
            endContent={<Button label="다시 불러오기" size="sm" onClick={onRetryPre} />}
          />
        )}
        {analysis.status === "error" && (
          <Banner
            status="warning"
            title="저작권 기준을 불러오지 못해 일부만 비교했어요."
            description="다시 불러오면 저작권 기준과 등록 예상 비교도 보여요."
            endContent={<Button label="다시 불러오기" size="sm" onClick={onRetryAnalysis} />}
          />
        )}
        {(pre.status === "loading" || analysis.status === "loading") && <Spinner size="sm" label="내 예상과 비교하는 중이에요." />}

        <div className="mt-cmp" role="list" aria-label="내 예상과 기준 비교">
          {p && <BarRow name="내가 고른 기여도" value={`${p.self_pct}%`} kind="self" hi={p.self_pct / 100} />}
          <BarRow name="글자 비율" value={humanPct === null ? "계산할 어절이 없어요" : `${humanPct}%`} kind="chars" hi={humanPct === null ? undefined : humanPct / 100} />
          {analysis.status === "done" && (
            <BarRow
              name="저작권 기준"
              value={range ? rangeWords(range) : "계산할 문장이 없어요"}
              kind="copyright"
              lo={range?.min_ratio}
              hi={range?.max_ratio}
            />
          )}
        </div>
        <VStack gap={1}>
          <HStack gap={2} align="center" wrap="wrap">
            <VerificationBadge state={verification} />
            <Text type="supporting" color="secondary">
              글자 비율과 저작권 기준은 모두 연구용 임시 지표예요.
            </Text>
          </HStack>
          <Text as="p" type="supporting" color="secondary">
            글자 비율은 어절마다 누가 썼는지만 센 값(아래 &quot;텍스트 출처 비율&quot;과 같은 값)이고, 저작권 기준은 문장마다 본 잠정 범위예요.
          </Text>
        </VStack>

        {guess && rule && (
          <VStack gap={1}>
            <Text type="label" color="secondary">
              저작권 등록 예상
            </Text>
            <HStack gap={2} align="center" wrap="wrap">
              <Text as="p" weight="semibold">{`내 예상: ${GUESS_WORD[guess]} → 기준 결과: ${GUESS_WORD[rule]}`}</Text>
              {same && <Icon icon="check" size="sm" color="success" label="내 예상과 같아요" />}
            </HStack>
          </VStack>
        )}
        {vs && <Text as="p">{SELF_VS_RANGE[vs]}</Text>}
      </VStack>
    </Card>
  );
}
