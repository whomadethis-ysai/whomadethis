/**
 * pnpm check             # everything: all types, SDK tests, rules, every variant built
 * pnpm check <variant>   # only what one variant needs (faster, and other variants cannot block it)
 * pnpm check <variant> --build-only   # rules, build, built-output check (deploy-variants: types and
 *                                     # SDK tests already ran in check.yml)
 * pnpm check onboarding [--build-only] # the study onboarding app (apps/onboarding, not a variant)
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const variant = process.argv.slice(2).find((a) => !a.startsWith("--"));
const buildOnly = process.argv.includes("--build-only");

function step(label, cmd, args) {
  console.log(`\n\x1b[1m[check] ${label}\x1b[0m`);
  const r = spawnSync(cmd, args, { cwd: editor, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`\n\x1b[1m[check] 실패: ${label}\x1b[0m 위의 메시지를 확인해 주세요.`);
    process.exit(r.status ?? 1);
  }
}

if (!variant) {
  step("타입 검사 (전체)", "pnpm", ["-r", "typecheck"]);
  step("SDK 테스트", "pnpm", ["--filter", "@whomade/editor-sdk", "test"]);
  step("규칙 검사 (전체)", "node", ["scripts/check-rules.mjs"]);
  step("빌드 (전체)", "pnpm", ["-r", "build"]);
  step("빌드 결과 검사 (전체)", "node", ["scripts/check-rules.mjs", "--built"]);
} else if (variant === "onboarding") {
  // Not a variant (no buttons.yaml, no [연구] rules): types, the apps' [디자인] rules, build.
  const filter = "./apps/onboarding";
  if (!buildOnly) {
    step("타입 검사 (SDK)", "pnpm", ["--filter", "@whomade/editor-sdk", "typecheck"]);
    step("타입 검사 (onboarding)", "pnpm", ["--filter", filter, "typecheck"]);
    step("SDK 테스트", "pnpm", ["--filter", "@whomade/editor-sdk", "test"]);
  }
  step("규칙 검사 (apps)", "node", ["scripts/check-rules.mjs", "--apps"]);
  step("빌드 (onboarding)", "pnpm", ["--filter", filter, "build"]);
} else {
  if (!existsSync(join(editor, "variants", variant, "package.json"))) {
    console.error(`변형 ${variant}이(가) 없어요. editor/variants/ 아래 폴더 이름을 적어 주세요.`);
    process.exit(2);
  }
  const filter = `./variants/${variant}`;
  if (!buildOnly) {
    step("타입 검사 (SDK)", "pnpm", ["--filter", "@whomade/editor-sdk", "typecheck"]);
    step(`타입 검사 (${variant})`, "pnpm", ["--filter", filter, "typecheck"]);
    step("SDK 테스트", "pnpm", ["--filter", "@whomade/editor-sdk", "test"]);
  }
  step(`규칙 검사 (${variant})`, "node", ["scripts/check-rules.mjs", "--only", variant]);
  step(`빌드 (${variant})`, "pnpm", ["--filter", filter, "build"]);
  step(`빌드 결과 검사 (${variant})`, "node", ["scripts/check-rules.mjs", "--built", "--only", variant]);
}
console.log(`\n\x1b[1m[check] 모두 통과${variant ? ` (${variant})` : ""}\x1b[0m`);
