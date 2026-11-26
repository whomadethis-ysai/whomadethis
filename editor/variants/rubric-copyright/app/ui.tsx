"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { VStack } from "@astryxdesign/core/VStack";

/*
 * Screen pieces every screen shares, built from Astryx parts. A variant restyles them through
 * the theme values in globals.css ([data-astryx-theme] --color-*, :root --cw-*), not with CSS here.
 */

/** Brand mark: a rounded tile in the accent colour with two text lines. */
function LogoGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" strokeLinecap="round" {...props}>
      <rect width="24" height="24" rx="7" style={{ fill: "var(--color-accent)" }} />
      <path d="M8 10h8M8 14.5h5" strokeWidth="1.9" style={{ stroke: "var(--color-on-accent)" }} />
    </svg>
  );
}

/** Top navigation shared by every screen: brand (+ topic), extra content, member, sign out. */
export function Header({
  topic,
  memberId,
  onLogout,
  navClassName,
  accountClassName,
  children,
}: {
  topic?: string;
  memberId?: string | null;
  onLogout?: () => void;
  navClassName?: string;
  accountClassName?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="mt-top">
      <TopNav
        className={navClassName}
        label="CoWrite"
        heading={<TopNavHeading logo={<Icon icon={LogoGlyph} size="lg" />} heading="CoWrite" subheading={topic} />}
        endContent={
          <HStack className={accountClassName} gap={3} align="center">
            {children}
            {memberId && (
              <Text type="supporting" color="secondary">
                {memberId}
              </Text>
            )}
            {onLogout && <Button label="나가기" variant="ghost" size="sm" onClick={onLogout} />}
          </HStack>
        }
      />
    </div>
  );
}

/** Whole-screen wait (booting, loading a writing, computing results). The spinner names itself with the text. */
export function Loading({ label }: { label: string }) {
  return (
    <Center minHeight="60vh" padding={6}>
      <Spinner size="md" label={label} />
    </Center>
  );
}

/** One centred card (login, topic, surveys, done, errors). `<main>` is the page's landmark. */
export function CardPage({ children }: { children: React.ReactNode }) {
  return (
    <main>
      <Center axis="horizontal" paddingInline={4} paddingBlockStart={10} paddingBlockEnd={10}>
        <Card padding={8} elevation="low" width="100%" maxWidth={560}>
          {children}
        </Card>
      </Center>
    </main>
  );
}

/** A wider reading column (results). */
export function ColumnPage({ children }: { children: React.ReactNode }) {
  return (
    <main>
      <Center axis="horizontal" paddingInline={4} paddingBlockStart={10} paddingBlockEnd={10}>
        <VStack gap={6} width="100%" maxWidth={760}>
          {children}
        </VStack>
      </Center>
    </main>
  );
}

/** Eyebrow, title and lead at the top of a card page. */
export function PageTitle({ eyebrow, title, lead }: { eyebrow?: string; title: string; lead?: string }) {
  return (
    <VStack gap={2}>
      {eyebrow && (
        <Text type="label" color="secondary">
          {eyebrow}
        </Text>
      )}
      <Heading level={1}>{title}</Heading>
      {lead && (
        <Text as="p" color="secondary">
          {lead}
        </Text>
      )}
    </VStack>
  );
}

/** The four steps a participant goes through (preview v5): writing, PRE, results, POST. */
const STEPS = ["글쓰기", "자기평가", "결과 보기", "후속 평가"] as const;

/**
 * Where the participant is in the flow: "N/4 · <단계>" and an Astryx ProgressBar, at the top of each
 * step screen (topic and writing are both step 1). "done" shows "완료" without a number. The visible
 * line is hidden from screen readers; the bar says the same ("진행 2/4 단계", value "자기평가").
 */
export function StepProgress({ step }: { step: 1 | 2 | 3 | 4 | "done" }) {
  const done = step === "done";
  const n = done ? STEPS.length : step;
  const name = done ? "완료" : STEPS[n - 1];
  return (
    <VStack gap={1.5} width="100%" className="mt-steps">
      <Text type="supporting" weight="semibold" color="secondary" aria-hidden="true" hasTabularNumbers>
        {done ? "완료" : `${n}/${STEPS.length} · ${name}`}
      </Text>
      <ProgressBar
        label={done ? "진행 완료" : `진행 ${n}/${STEPS.length} 단계`}
        isLabelHidden
        value={n}
        max={STEPS.length}
        variant={done ? "success" : "accent"}
        formatValueLabel={() => (done ? "모든 단계를 마쳤어요" : name)}
      />
    </VStack>
  );
}

/**
 * Character count against the submit range. The bar runs to `scale` so `max` is not the very end;
 * marks show the range, and the colour says below / inside / over it.
 */
export function LengthMeter({ count, min, max, scale }: { count: number; min: number; max: number; scale: number }) {
  const variant = count > max ? "error" : count >= min ? "success" : "neutral";
  return (
    <HStack gap={4} align="center">
      <Text hasTabularNumbers color="secondary">
        <Text weight="semibold" color="primary">
          {count}
        </Text>{" "}
        / {min}–{max}자
      </Text>
      <ProgressBar
        className="mt-meter"
        label="글자 수"
        isLabelHidden
        value={Math.min(count, scale)}
        max={scale}
        variant={variant}
        formatValueLabel={() => `${count}자`}
        marks={[
          { value: min, label: `최소 ${min}자` },
          { value: max, label: `최대 ${max}자` },
        ]}
      />
    </HStack>
  );
}
