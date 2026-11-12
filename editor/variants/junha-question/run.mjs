// Invoke JavaScript CLIs directly, without platform-specific shell syntax.
import { spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const editor = resolve(dir, "../..");
const sdk = resolve(editor, "packages/editor-sdk");
const require = createRequire(import.meta.url);
const action = process.argv[2];
const extra = process.argv.slice(3);

function run(file, args = [], cwd = dir, env = {}) {
  const result = spawnSync(process.execPath, [file, ...args], {
    cwd, stdio: "inherit", env: { ...process.env, ...env },
  });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
function cli(module, cwd = dir) {
  return require.resolve(module, { paths: [cwd] });
}
function build() {
  const hash = execFileSync(process.execPath, [resolve(editor, "scripts/sdk-hash.mjs")], {
    cwd: dir, encoding: "utf8",
  }).trim();
  run(cli("next/dist/bin/next"), ["build", ...extra], dir, { NEXT_PUBLIC_SDK_TREE_SHA256: hash });
}
switch (action) {
  case "dev":
    run(cli("next/dist/bin/next"), ["dev", ...extra]);
    break;
  case "mock":
    run(cli("next/dist/bin/next"), ["dev", "--port", "3001", ...extra], dir,
      { NEXT_PUBLIC_AI_MODE: "mock", NEXT_DIST_DIR: ".next-mock" });
    break;
  case "build":
    build();
    break;
  case "check":
    run(cli("typescript/bin/tsc", sdk), ["--noEmit"], sdk);
    run(cli("typescript/bin/tsc"), ["--noEmit"]);
    run(resolve(dirname(cli("vitest/package.json", sdk)), "vitest.mjs"), ["run"], sdk);
    run(resolve(editor, "scripts/check-rules.mjs"), ["--only", "junha-question"], editor);
    build();
    run(resolve(editor, "scripts/check-rules.mjs"), ["--built", "--only", "junha-question"], editor);
    console.log("[check] 모두 통과 (junha-question)");
    break;
  case "e2e":
  case "e2e-mock":
    run(cli("@playwright/test/cli"), ["test", ...(action === "e2e-mock" ? ["--project=mock"] : []), ...extra], dir,
      action === "e2e-mock" ? { E2E_ONLY: "mock" } : {});
    break;
  default:
    console.error("사용법: node run.mjs dev|mock|build|check|e2e|e2e-mock");
    process.exit(2);
}
