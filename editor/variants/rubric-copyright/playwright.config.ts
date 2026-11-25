import { basename } from "node:path";
import { defineConfig } from "@playwright/test";

const VARIANT = basename(process.cwd()); // same rule as next.config.ts

// Uses the Chrome installed on this machine (no browser download).
// live: needs the local API on :8010 (see server/AGENTS.md). mock: starts `pnpm dev:mock` itself.
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  // On failure keep a screenshot and a trace (test-results/, uploaded by CI as e2e-results).
  use: { channel: "chrome", headless: true, locale: "ko-KR", screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: [
    { name: "mock", testMatch: /(?:mock|onboarding)\.spec\.ts/, use: { baseURL: `http://localhost:3001/v/${VARIANT}/` } },
    { name: "live", testMatch: /live\.spec\.ts/, use: { baseURL: `http://localhost:3000/v/${VARIANT}/` } },
  ],
  // E2E_ONLY=mock (pnpm e2e <variant> --mock): start only the mock server, so port 3000 stays free.
  webServer: [
    { command: "pnpm dev:mock", url: `http://localhost:3001/v/${VARIANT}/`, reuseExistingServer: true, timeout: 60_000 },
    ...(process.env.E2E_ONLY === "live" ? [] : [
      { port: 3017, approved: true, dist: ".next-onboarding-test" },
      { port: 3018, approved: false, dist: ".next-onboarding-unapproved" },
      { port: 3019, approved: true, dist: ".next-onboarding-preview", preview: "onboarding-review" },
    ].map(({port, approved, dist, preview}) => ({
      command: `pnpm exec next dev --port ${port}`,
      url: `http://localhost:${port}/${preview ? `p/${VARIANT}/${preview}` : `v/${VARIANT}`}/onboarding/`,
      env: { NEXT_PUBLIC_AI_MODE: "live", NEXT_PUBLIC_API_BASE: "/__onboarding_test__/api/v1",
        NEXT_PUBLIC_ONBOARDING_MOCK_CONSENT: approved ? "1" : "0", NEXT_DIST_DIR: dist,
        COWRITE_PREVIEW_VERSION: preview ?? "" },
      timeout: 120_000,
    }))),
    ...(process.env.E2E_ONLY === "mock"
      ? []
      : [{ command: "pnpm dev", url: `http://localhost:3000/v/${VARIANT}/`, reuseExistingServer: true, timeout: 60_000 }]),
  ],
});
