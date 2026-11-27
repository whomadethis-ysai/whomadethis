import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defineConfig } from "@playwright/test";

if (!process.env.W08_RUN_ID) {
  const id = randomBytes(6).toString("hex");
  const directory = join(tmpdir(), `cowrite-v7-${id}`);
  mkdirSync(directory, {mode: 0o700});
  process.env.W08_RUN_ID = id;
  process.env.W08_RUN_DIR = directory;
  process.once("exit", () => rmSync(directory, {recursive: true, force: true}));
}

const variant = resolve(__dirname, "..");
const api = `http://127.0.0.1:${port("W08_API_PORT", 8012)}/api/v1`;
const web = `http://localhost:${port("W08_WEB_PORT", 3012)}`;
function port(variable: string, fallback: number) {
  const value = Number(process.env[variable] ?? fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65_535) throw new Error(`Invalid ${variable}`);
  process.env[variable] = String(value);
  return value;
}
export default defineConfig({
  testDir: __dirname,
  outputDir: resolve(variant, ".next-v7-live/playwright-results"),
  testMatch: /judge-v7-live\.spec\.ts$/,
  timeout: 240_000,
  workers: 1,
  reporter: "list",
  use: {channel: "chrome", headless: true, locale: "ko-KR", baseURL: `${web}/v/junhyun-review/`},
  webServer: [
    {command: "uv run --no-sync python -m tests.judge_v7_live serve", cwd: resolve(variant, "../../../server/backend"),
      url: `${api}/health`, timeout: 120_000,
      gracefulShutdown: {signal: "SIGTERM", timeout: 10_000}},
    {command: `pnpm exec next dev --port ${process.env.W08_WEB_PORT}`, cwd: variant, url: `${web}/v/junhyun-review/`, timeout: 120_000,
      env: {NEXT_PUBLIC_AI_MODE: "live", NEXT_PUBLIC_API_BASE: api,
        NEXT_PUBLIC_JUDGE_DISCLOSURE: "1", NEXT_PUBLIC_JUDGE_PREPARATION_TEST: "0", NEXT_DIST_DIR: ".next-v7-live"}},
  ],
});
