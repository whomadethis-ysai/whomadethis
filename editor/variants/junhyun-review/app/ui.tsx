"use client";

import { useEffect } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { VStack } from "@astryxdesign/core/VStack";

import { StepProgress } from "@whomade/editor-sdk";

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

const STEPS = ["글쓰기", "자기평가·글뭉치 평가", "결과 보기", "후속 평가"] as const;
type ResearchStep = 1 | 2 | 3 | 4 | "done";

/** Top navigation shared by every screen: brand (+ topic), extra content, member, sign out. */
export function Header({
  topic,
  memberId,
  onLogout,
  children,
  step,
}: {
  topic?: string;
  memberId?: string | null;
  onLogout?: () => void;
  children?: React.ReactNode;
  step?: ResearchStep;
}) {
  return (
    <>
      <div className="mt-top">
        <TopNav
          label="CoWrite"
          heading={<TopNavHeading logo={<Icon icon={LogoGlyph} size="lg" />} heading="CoWrite" subheading={topic} />}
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
      {step !== undefined && <div className="jr-flow-progress"><StepProgress step={step} steps={STEPS} /></div>}
    </>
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

/** The same reading widths used by the CoWrite copyright variant. */
export function CardPage({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <main className={`jr-card-page ${className}`}>
      <Card padding={8} elevation="low" className="jr-page-card">{children}</Card>
    </main>
  );
}

export function ColumnPage({ children }: { children: React.ReactNode }) {
  return <main className="mt-results">{children}</main>;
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

/** Line icons (inline SVG). One per default button; buttons a variant adds use their stage's icon. */
const ICON: Record<string, React.ReactNode> = {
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

export function ToolIcon({ id, stage }: { id: string; stage: string }) {
  return (
    <span className="mt-tool-icon" aria-hidden="true">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        {ICON[id] ?? ICON[stage] ?? ICON.revision}
      </svg>
    </span>
  );
}

/**
 * Each new screen starts at the top. The flow swaps screens without a page load, so the browser
 * kept the old scroll position: after a long screen's last button the next one opened scrolled
 * down (rehearsal 2026-11-30: the thank-you card and the results' next step were out of view).
 */
export function useScrollToTop(key: unknown) {
  useEffect(() => {
    // The browser must not put back an old position (Back/Forward, reload), and the first layout
    // of the new screen must not leave it scrolled down (rehearsal 2026-11-30): go to the top now
    // and once more after the next paint. Nothing later, so a participant who starts scrolling
    // right away is not pulled back up.
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
    const top = () => window.scrollTo(0, 0);
    top();
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(top); });
    return () => cancelAnimationFrame(frame);
  }, [key]);
}
