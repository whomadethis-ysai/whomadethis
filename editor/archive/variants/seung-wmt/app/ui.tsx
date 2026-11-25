"use client";

import { Button } from "@astryxdesign/core/Button";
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
 * Screen pieces every screen shares, built from Astryx parts. This variant's mood (cool greys,
 * hairlines, indigo action, azure AI) comes from the theme values in globals.css
 * ([data-astryx-theme] --color-*, :root --cw-*), not from CSS on these parts.
 */

/** Brand mark: a dark rounded tile with two strokes, a person (indigo tint) and AI (azure). */
function LogoGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 18 18" fill="none" strokeLinecap="round" {...props}>
      <rect width="18" height="18" rx="4" style={{ fill: "var(--color-text-primary)" }} />
      <path d="M5 7h8" strokeWidth="2" style={{ stroke: "var(--color-accent-muted)" }} />
      <path d="M5 11h4" strokeWidth="2" style={{ stroke: "var(--cw-ai-mark)" }} />
    </svg>
  );
}

/** Thin top bar shared by every screen: brand, extra content (save status), member, sign out. */
export function Header({
  memberId,
  onLogout,
  children,
}: {
  memberId?: string | null;
  onLogout?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="wmt-top">
      <TopNav
        label="CoWrite"
        heading={<TopNavHeading logo={<Icon icon={LogoGlyph} size="md" />} heading="CoWrite" />}
        endContent={
          <HStack gap={3} align="center">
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

/**
 * One centred column (login, topic, surveys, done, errors). This variant draws pages on the bare
 * background (no card): a 600px column that starts low on the screen. `<main>` is the landmark.
 */
export function ColumnPage({ width = 600, children }: { width?: number; children: React.ReactNode }) {
  return (
    <main className="wmt-page">
      <Center axis="horizontal" paddingInline={6}>
        <VStack gap={6} width="100%" maxWidth={width}>
          {children}
        </VStack>
      </Center>
    </main>
  );
}

/** Eyebrow (with the small indigo square), title and lead at the top of a page. */
export function PageTitle({ eyebrow, title, lead }: { eyebrow?: string; title: string; lead?: string }) {
  return (
    <VStack gap={3}>
      {eyebrow && (
        <HStack gap={2} align="center">
          <span className="wmt-eyebrow-mark" aria-hidden="true" />
          <Text type="label" color="secondary">
            {eyebrow}
          </Text>
        </HStack>
      )}
      <Heading level={1} type="display-3">
        {title}
      </Heading>
      {lead && (
        <Text as="p" color="secondary">
          {lead}
        </Text>
      )}
    </VStack>
  );
}

/**
 * Character count against the submit range. The bar runs to `scale` so `max` is not the very end;
 * marks show the range. Indigo while it can still be submitted, vermilion once it is over `max`.
 */
export function LengthMeter({ count, min, max, scale }: { count: number; min: number; max: number; scale: number }) {
  const variant = count > max ? "error" : "accent";
  return (
    <HStack gap={4} align="center">
      <Text type="supporting" hasTabularNumbers color="secondary">
        <Text type="supporting" weight="semibold" color="primary">
          {count}
        </Text>{" "}
        / {min}–{max}자
      </Text>
      <ProgressBar
        className="wmt-meter"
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

/** Line icons. One per default button; buttons a variant adds use their stage's icon. */
const GLYPH: Record<string, React.ReactNode> = {
  outline: <path d="M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.6v.2h3v-.2c0-.6.3-1.2.9-1.6A4 4 0 0 0 8 2.5ZM6.5 13.5h3" />,
  storyline: <path d="M5 13V3M2.75 5.25 5 3l2.25 2.25M11 3v10M8.75 10.75 11 13l2.25-2.25" />,
  expand: <path d="M3 12.5 10.5 5l1.5 1.5-7.5 7.5H3v-1.5ZM9.5 6l1.5 1.5" />,
  logic: (
    <>
      <circle cx="4" cy="4" r="1.75" />
      <circle cx="4" cy="12" r="1.75" />
      <circle cx="12" cy="8" r="1.75" />
      <path d="M4 5.75v4.5M5.6 4.8l4.8 2.4" />
    </>
  ),
  vocab: <path d="M2 12.5 5 3.5l3 9M3 9.5h4M10 8.5h4M12.5 7 14 8.5 12.5 10" />,
  idea: <path d="M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.6v.2h3v-.2c0-.6.3-1.2.9-1.6A4 4 0 0 0 8 2.5ZM6.5 13.5h3" />,
  structure: <path d="M3 4h10M3 8h6M3 12h8" />,
  sentence: <path d="M3 12.5 10.5 5l1.5 1.5-7.5 7.5H3v-1.5ZM9.5 6l1.5 1.5" />,
  revision: <path d="m3.5 8.5 3 3 6-7" />,
};

const glyphs = new Map<string, React.ComponentType<React.SVGProps<SVGSVGElement>>>();
function glyphFor(key: string) {
  let g = glyphs.get(key);
  if (!g) {
    const paths = GLYPH[key] ?? GLYPH.revision;
    g = function ToolGlyph(props: React.SVGProps<SVGSVGElement>) {
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
          {paths}
        </svg>
      );
    };
    glyphs.set(key, g);
  }
  return g;
}

/**
 * The tool's icon on its own colour tile (violet, azure, cyan, teal, emerald: globals.css
 * `.wmt-tile[data-hue]`). Unknown tools use the AI colour.
 */
export function ToolIcon({ id, stage }: { id: string; stage: string }) {
  const key = GLYPH[id] ? id : GLYPH[stage] ? stage : "revision";
  return (
    <span className="wmt-tile" data-hue={id} aria-hidden="true">
      <Icon icon={glyphFor(key)} size="sm" color="inherit" />
    </span>
  );
}
