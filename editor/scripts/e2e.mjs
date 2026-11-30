/**
 * Browser tests (Playwright) of one variant.
 *
 *   pnpm e2e <variant> --mock   # mock tests only: no server, port 3001 only (start here)
 *   pnpm e2e <variant>          # mock + live: live needs the API on :8010 and port 3000 free
 *   pnpm e2e                    # the template (_template)
 *   pnpm e2e onboarding --mock  # the study onboarding app (apps/onboarding, mock tests only)
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const variant = args.find((a) => !a.startsWith("--")) ?? "_template";
// The onboarding app has only mock tests (it answers its own API calls).
const mock = args.includes("--mock") || variant === "onboarding";
const dir = variant === "onboarding" ? join(editor, "apps", "onboarding") : join(editor, "variants", variant);

if (!existsSync(join(dir, "playwright.config.ts"))) {
  console.error(`변형 ${variant}이(가) 없거나 playwright.config.ts가 없어요.`);
  process.exit(2);
}

const listening = (port) =>
  new Promise((resolve) => {
    const s = connect({ port, host: "127.0.0.1" }, () => (s.end(), resolve(true)));
    s.on("error", () => resolve(false));
  });

if (!mock && !(await listening(8010))) {
  console.error("live 테스트에는 API(:8010)가 필요해요. 다른 창에서 `pnpm dev:all <변형>`을 켜 두거나, 먼저 `--mock`으로 돌려 보세요.");
  process.exit(1);
}

const r = spawnSync("npx", ["playwright", "test", ...(mock ? ["--project=mock"] : [])], {
  cwd: dir,
  stdio: "inherit",
  env: { ...process.env, ...(mock ? { E2E_ONLY: "mock" } : {}) },
});
if (r.status !== 0) {
  console.error(
    "\n[e2e] 실패했어요. 실패한 문구가 e2e/labels.ts의 SCREEN에 있으면 그 값을 새 화면 문구로 고치고, " +
      "FIXED나 [연구]라면 화면을 고쳐야 해요(variants/AGENTS.md 4장). " +
      "같은 변형의 개발 서버가 켜져 있으면 끄고 다시 돌려 주세요.",
  );
}
process.exit(r.status ?? 1);
