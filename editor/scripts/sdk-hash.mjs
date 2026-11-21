/**
 * Tree hash of packages/editor-sdk (SPEC 5.1, 8.5): sha256 over "path\0sha256(file)\n" lines
 * of every source file, sorted by path. Prints the hash; `--env` prints it as
 * NEXT_PUBLIC_SDK_TREE_SHA256=<hash> for builds. Only packages/editor-sdk is hashed: changes to
 * editor/scripts, docs or variants never change it.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const sdk = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "editor-sdk");
const SKIP = new Set(["node_modules", ".turbo", "dist"]);

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const lines = files(sdk)
  .map((p) => relative(sdk, p).split("\\").join("/"))
  .sort()
  .map((rel) => `${rel}\0${createHash("sha256").update(readFileSync(join(sdk, rel))).digest("hex")}\n`);
const hash = createHash("sha256").update(lines.join("")).digest("hex");

console.log(process.argv.includes("--env") ? `NEXT_PUBLIC_SDK_TREE_SHA256=${hash}` : hash);
