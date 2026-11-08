"use client";

import { Button } from "@astryxdesign/core/Button";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";

/** Top navigation shared by every screen: brand (+ topic), extra content, member, sign out. */
export function Header({
  topic,
  memberId,
  onLogout,
  children,
}: {
  topic?: string;
  memberId?: string | null;
  onLogout?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="mt-top">
      <TopNav
        label="CoWrite"
        heading={
          <TopNavHeading
            logo={
              <span className="mt-logo" aria-hidden="true">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <path d="M3.5 5.5h9M3.5 10.5h5.5" />
                </svg>
              </span>
            }
            heading="CoWrite"
            subheading={topic}
          />
        }
        endContent={
          <>
            {children}
            {memberId && <span className="mt-member">{memberId}</span>}
            {onLogout && <Button label="나가기" variant="ghost" size="sm" onClick={onLogout} />}
          </>
        }
      />
    </div>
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
