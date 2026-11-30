import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";
import { ONBOARDING_BASE_PATH } from "@whomade/editor-sdk/build";

// The study's shared entry (contract 2.26.0, server SPEC 5.15): token login → consent → choice of
// writing method → tutorial → the chosen editor (/v/continue/ or /v/chat/). Not a variant: it
// records no writing, has no buttons.yaml and no preview builds, and is served at /onboarding/
// (the site root forwards here). The consent version is the one the study server requires
// (REQUIRED_CONSENT_VERSION); the text comes from contract/consent/, approved by hash.
const CONSENT_VERSION = "study-consent-v3";

const nextConfig: NextConfig = {
  output: "export",
  basePath: ONBOARDING_BASE_PATH,
  env: {
    NEXT_PUBLIC_STUDY_CONSENT_VERSION: CONSENT_VERSION,
    NEXT_PUBLIC_STUDY_CONSENT_TEXT: readFileSync(resolve(process.cwd(), `../../../contract/consent/${CONSENT_VERSION}.txt`), "utf8"),
  },
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ["@whomade/editor-sdk"],
  agentRules: false,
  // Lets the browser tests run several dev servers side by side (playwright.config.ts).
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
};

export default nextConfig;
