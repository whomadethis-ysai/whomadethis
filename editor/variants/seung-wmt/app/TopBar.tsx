"use client";

/** Thin top bar shared by every screen: brand, topic, save status, member. */
export default function TopBar({
  topic,
  memberId,
  onLogout,
  children,
}: {
  topic?: string;
  memberId?: string;
  onLogout?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="topbar">
      <span className="brand">
        <span className="brand-mark" aria-hidden="true" />
        CoWrite
      </span>
      {topic && (
        <span className="topbar-topic" title={topic}>
          {topic}
        </span>
      )}
      <span className="topbar-spacer" />
      {children}
      {memberId && <span className="member">{memberId}</span>}
      {onLogout && (
        <button type="button" className="linkish" onClick={onLogout}>
          나가기
        </button>
      )}
    </header>
  );
}
