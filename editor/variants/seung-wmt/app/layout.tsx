import type { Metadata } from "next";
// Fonts are bundled with the site (no external font servers; the deployed CSP blocks them).
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
// Shared tokens and components (save status, suggestion review, origin display, rating input).
import "@whomade/editor-sdk/ui.css";
import "./globals.css";
import Providers from "./providers";

export const metadata: Metadata = {
  title: "CoWrite",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The SDK's shared UI is drawn with Astryx: the theme attributes give it the neutral tokens from the
    // first paint. This variant keeps its own screens and CSS (no Astryx reset) until it moves to Astryx.
    <html lang="ko" data-theme="light" data-astryx-theme="neutral">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
