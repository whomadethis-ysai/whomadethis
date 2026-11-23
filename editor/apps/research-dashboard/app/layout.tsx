import type { Metadata, Viewport } from "next";
// Korean font bundled with the site (no external font servers).
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
// Astryx (reset, components, neutral theme) + page layout.
import "./globals.css";
import Providers from "./providers";

const mode = process.env.NEXT_PUBLIC_DASH_MODE === "hosted" ? "hosted" : "local";
const build = process.env.NEXT_PUBLIC_DASH_BUILD ?? "";

export const metadata: Metadata = {
  title: "WhoMadeThis · 연구 대시보드",
  // Same markers as the vanilla shell (research-dashboard/public/index.html): the page reads
  // the mode from <meta name="dashboard-mode">, and the hosted build names its revision.
  other: { "dashboard-mode": mode, ...(build ? { "dashboard-build": build } : {}) },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The theme attributes are set here too so the static HTML is light from the first paint.
    <html lang="ko" data-theme="light" data-astryx-theme="neutral">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
