import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /onboarding\.spec\.ts/,
  timeout: 60_000,
  workers: 1,
  use: { channel: "chrome", headless: true, locale: "ko-KR", baseURL: "http://localhost:3017" },
  webServer: [
    {
      command: "pnpm exec next dev --port 3017",
      url: "http://localhost:3017/v/rubric-copyright/onboarding/",
      env: { NEXT_PUBLIC_API_BASE: "/__onboarding_test__/api/v1", NEXT_PUBLIC_ONBOARDING_MOCK_CONSENT: "1", NEXT_DIST_DIR: ".next-onboarding-test" },
      timeout: 120_000,
    },
    {
      command: "pnpm exec next dev --port 3018",
      url: "http://localhost:3018/v/rubric-copyright/onboarding/",
      env: { NEXT_PUBLIC_API_BASE: "/__onboarding_test__/api/v1", NEXT_PUBLIC_ONBOARDING_MOCK_CONSENT: "0", NEXT_DIST_DIR: ".next-onboarding-unapproved" },
      timeout: 120_000,
    },
  ],
});
