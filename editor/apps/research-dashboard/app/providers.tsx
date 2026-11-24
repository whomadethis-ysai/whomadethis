"use client";

import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { LayerProvider } from "@astryxdesign/core/Layer";
import koKR from "@astryxdesign/core/locales/ko-KR.generated.js";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";

/** Astryx context: neutral theme, light mode, Korean component strings (same as the editor SDK). */
export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <Theme theme={neutralTheme} mode="light">
      <InternationalizationProvider locale="ko-KR" messages={{ "ko-KR": koKR }}>
        <LayerProvider>{children}</LayerProvider>
      </InternationalizationProvider>
    </Theme>
  );
}
