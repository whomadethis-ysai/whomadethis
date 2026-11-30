import { defineConfig } from "@playwright/test";

// Browser tests of the shared study onboarding (pnpm e2e onboarding --mock). Uses the Chrome
// installed on this machine. No API: the tests answer /__onboarding_test__/api/v1 themselves.
//   3017: mock consent text (layout and flow), 3018: the approved text and its hash.
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  use: { channel: "chrome", headless: true, locale: "ko-KR", screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: [{ name: "mock", testMatch: /onboarding\.spec\.ts/ }],
  webServer: [
    { port: 3017, mockText: true, dist: ".next-onboarding-test" },
    { port: 3018, mockText: false, dist: ".next-onboarding-official" },
  ].map(({ port, mockText, dist }) => ({
    command: `pnpm exec next dev --port ${port}`,
    url: `http://localhost:${port}/onboarding/`,
    env: { NEXT_PUBLIC_AI_MODE: "live", NEXT_PUBLIC_API_BASE: "/__onboarding_test__/api/v1",
      NEXT_PUBLIC_ONBOARDING_MOCK_CONSENT: mockText ? "1" : "0", NEXT_DIST_DIR: dist },
    timeout: 120_000,
  })),
});
