"use client";

import { CowriteProviders } from "@whomade/editor-sdk";

/** Astryx context (neutral theme, light, Korean strings) from the SDK; the SDK's shared UI needs it too. */
export default function Providers({ children }: { children: React.ReactNode }) {
  return <CowriteProviders>{children}</CowriteProviders>;
}
