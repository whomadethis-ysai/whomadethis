import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const file = path => fileURLToPath(new URL(path, import.meta.url));
await build({
  entryPoints: [file("./judge-worker-entry.ts")],
  outfile: file("../../../dist/judge-worker-entry.mjs"),
  platform: "node",
  target: "node22",
  format: "esm",
  bundle: true,
  define: {
    // V1 and the frozen B6 system prompt (one copy in the repo, under the vendored handoff).
    __JUDGE_WORKER_PROMPTS__: JSON.stringify({
      v1: readFileSync(file("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md"), "utf8"),
      b6: readFileSync(file("../../../../server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt"), "utf8"),
    }),
  },
});
