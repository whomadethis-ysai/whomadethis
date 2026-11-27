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
    __JUDGE_WORKER_PROMPT__: JSON.stringify(readFileSync(file("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md"), "utf8")),
  },
});
