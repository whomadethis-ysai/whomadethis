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
  use: { channel: "chrome", headless: true, locale: "ko-KR" },
  projects: [
    { name: "mock", testMatch: /mock\.spec\.ts/, use: { baseURL: `http://localhost:3001/v/${VARIANT}/` } },
    { name: "live", testMatch: /live\.spec\.ts/, use: { baseURL: `http://localhost:3000/v/${VARIANT}/` } },
  ],
  // E2E_ONLY=mock (pnpm e2e <variant> --mock): start only the mock server, so port 3000 stays free.
  webServer: [
    { command: "pnpm dev:mock", url: `http://localhost:3001/v/${VARIANT}/`, reuseExistingServer: true, timeout: 60_000 },
    ...(process.env.E2E_ONLY === "mock"
      ? []
      : [{ command: "pnpm dev", url: `http://localhost:3000/v/${VARIANT}/`, reuseExistingServer: true, timeout: 60_000 }]),
  ],
});
