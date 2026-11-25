import type { Metadata } from "next";
// Fonts are bundled with the site (no external font servers; the deployed CSP blocks them).
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
// Shared tokens and components (save status, suggestion review, origin display, rating input).
import "@whomade/editor-sdk/ui.css";
// Astryx (reset, components, neutral theme) + this variant's theme values and layout.
import "./globals.css";
import Providers from "./providers";

export const metadata: Metadata = {
  title: "CoWrite",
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
