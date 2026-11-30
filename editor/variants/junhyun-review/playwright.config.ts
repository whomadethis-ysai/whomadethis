import { basename } from "node:path";
import { defineConfig } from "@playwright/test";
import { variantBasePath } from "@whomade/editor-sdk/build";

const VARIANT = basename(process.cwd()); // same rule as next.config.ts
const PATH = variantBasePath(VARIANT, {}); // /v/continue (SDK PUBLIC_VARIANT_PATHS)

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
    { name: "mock", testMatch: /(?:mock|chapter-pilot|judge-preparation)\.spec\.ts/, use: { baseURL: `http://localhost:3001${PATH}/` } },
    { name: "live", testMatch: /(?:^|[/\\])(?:live|chapter-pilot)\.spec\.ts$/, use: { baseURL: `http://localhost:3000${PATH}/` } },
  ],
  // E2E_ONLY=mock (pnpm e2e <variant> --mock): start only the mock server, so port 3000 stays free.
  webServer: [
    { command: "pnpm dev:mock", url: `http://localhost:3001${PATH}/`, reuseExistingServer: true, timeout: 60_000 },
    ...(process.env.E2E_ONLY === "live" ? [] : [{
      // A fetch client lets Playwright keep the SDK Mock state outside the page across reloads.
      command: "NEXT_PUBLIC_AI_MODE=live NEXT_PUBLIC_JUDGE_DISCLOSURE=1 NEXT_PUBLIC_JUDGE_PREPARATION_TEST=1 NEXT_PUBLIC_API_BASE=/__e2e/api/v1 NEXT_DIST_DIR=.next-mock-resume pnpm dev --port 3003",
      url: `http://localhost:3003${PATH}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    }, {
      command: "NEXT_PUBLIC_AI_MODE=live NEXT_PUBLIC_JUDGE_DISCLOSURE=0 NEXT_PUBLIC_API_BASE=/__e2e/api/v1 NEXT_DIST_DIR=.next-judge-off pnpm dev --port 3004",
      url: `http://localhost:3004${PATH}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    }]),
    ...(process.env.E2E_ONLY === "mock"
      ? []
      : [{ command: "pnpm dev", url: `http://localhost:3000${PATH}/`, reuseExistingServer: true, timeout: 60_000 }]),
  ],
});
