import { defineConfig } from "@playwright/test";

const command = (port: number, dist: string) =>
  `NEXT_PUBLIC_AI_MODE=live NEXT_PUBLIC_UNIFIED_SURVEY_PREVIEW=1 NEXT_PUBLIC_API_BASE=/__e2e/api/v1 NEXT_DIST_DIR=${dist} pnpm dev --port ${port}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "unified-survey.spec.ts",
  outputDir: "./playwright-report/unified-artifacts",
  timeout: 180_000,
  workers: 1,
  use: {channel:"chrome", headless:true, locale:"ko-KR", screenshot:"only-on-failure", trace:"retain-on-failure"},
  webServer: [
    { command:command(3021, ".next-mock-resume"), url:"http://localhost:3021/v/junhyun-review/", timeout:90_000 },
    { command:command(3022, ".next-mock-3012"), cwd:"../rubric-copyright", url:"http://localhost:3022/v/rubric-copyright/", timeout:90_000 },
  ],
});
