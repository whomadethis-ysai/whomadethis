import { basename } from "node:path";
import type { NextConfig } from "next";
import { previewVersion, publicButtonsJson, variantBasePath } from "@whomade/editor-sdk/build";

// Each variant is a static site served under /v/<variant>/ (this one: /v/chat/, SDK
// PUBLIC_VARIANT_PATHS), or /p/<variant>/<version>/ for a preview build (COWRITE_PREVIEW_VERSION,
// see editor/docs/SPEC.md 8.1 and 8.7). The study onboarding is editor/apps/onboarding (/onboarding/).
// The variant name is the folder name (next runs inside the variant folder). The server reads
// variants/<name>/buttons.yaml with the same name, so the two can never disagree.
const VARIANT = basename(process.cwd());

const nextConfig: NextConfig = {
  output: "export",
  basePath: variantBasePath(VARIANT),
  // NEXT_PUBLIC_BUTTONS: this variant's buttons.yaml (no prompts), used by mock mode.
  env: {
    NEXT_PUBLIC_VARIANT: VARIANT,
    NEXT_PUBLIC_PREVIEW: previewVersion(),
    NEXT_PUBLIC_BUTTONS: publicButtonsJson(),
  },
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ["@whomade/editor-sdk"],
  // Don't let `next dev` write AGENTS.md here; variant folders get their own notes
  // later, and the Next.js docs hint lives in editor/AGENTS.md.
  agentRules: false,
  // Lets the mock-mode dev server (pnpm dev:mock) run next to the normal one.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
};

export default nextConfig;
