"use client";

/**
 * The Astryx context every variant wraps its app in (root AGENTS.md 7.6): neutral theme, light only,
 * Korean component strings (e.g. "필수"), and the layer root for popovers and tooltips.
 * The SDK's shared UI is drawn with Astryx, so it needs this context too.
 * Variants: `app/providers.tsx` renders <CowriteProviders>{children}</CowriteProviders>.
 */
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { LayerProvider } from "@astryxdesign/core/Layer";
import koKR from "@astryxdesign/core/locales/ko-KR.generated.js";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import type { ReactNode } from "react";

export function CowriteProviders({ children }: { children: ReactNode }) {
  return (
    <Theme theme={neutralTheme} mode="light">
      <InternationalizationProvider locale="ko-KR" messages={{ "ko-KR": koKR }}>
        <LayerProvider>{children}</LayerProvider>
      </InternationalizationProvider>
    </Theme>
  );
}
