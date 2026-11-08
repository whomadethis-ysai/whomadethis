import type { Metadata } from "next";
// Fonts are bundled with the site (no external font servers; the deployed CSP blocks them).
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
// Shared tokens and components (save status, suggestion review, origin display, rating input).
import "@whomade/editor-sdk/ui.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "CoWrite",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
