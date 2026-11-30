"use client";

import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { VStack } from "@astryxdesign/core/VStack";

/*
 * The screen pieces the onboarding shares with the 대화형 editor (variants/rubric-copyright/app/ui.tsx),
 * copied so the two look the same: header, whole-screen wait, page title.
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
