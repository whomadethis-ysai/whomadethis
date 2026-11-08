"use client";

import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { LayerProvider } from "@astryxdesign/core/Layer";
import { Theme } from "@astryxdesign/core/theme";
import koKR from "@astryxdesign/core/locales/ko-KR.generated.js";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";

/** Astryx neutral theme, light only, Korean component strings (e.g. "필수"). */
export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <Theme theme={neutralTheme} mode="light">
      <InternationalizationProvider locale="ko-KR" messages={{ "ko-KR": koKR }}>
        <LayerProvider>{children}</LayerProvider>
      </InternationalizationProvider>
    </Theme>
  );
}
