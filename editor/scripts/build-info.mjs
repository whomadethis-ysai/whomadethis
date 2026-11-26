/**
 * Client build info for a variant build (contract 2.27.0). The variant's `build` script runs it
 * inside the variant folder and puts the values into NEXT_PUBLIC_* for the SDK, which sends them
 * with POST /sessions (stored in META as client_build_git_sha / variant_tree_sha256):
 *
 *   node ../../scripts/build-info.mjs --git-sha        # GITHUB_SHA, else `git rev-parse HEAD`
 *   node ../../scripts/build-info.mjs --variant-tree   # sha256 over the variant folder's files
 *
 * The variant tree hash works like scripts/sdk-hash.mjs: sha256 over "path\0sha256(file)\n" lines
 * sorted by path (relative to the variant folder), for the files git tracks or would track there
 * (`git ls-files --cached --others --exclude-standard`: no node_modules, .next, out, test results),
 * read from the working tree. Prints "" when git is not available, so the build still runs and
 * the SDK sends nothing (sessions then look like an older client's).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.cwd();
const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function gitSha() {
  const sha = (process.env.GITHUB_SHA ?? git(["rev-parse", "HEAD"])).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a git commit: ${sha}`);
  return sha;
}

function variantTree() {
  const files = [...new Set(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."]).split("\0").filter(Boolean))]
    // ls-files paths are relative to the cwd (the variant folder); deleted tracked files are skipped.
    .filter((rel) => existsSync(join(dir, rel)) && statSync(join(dir, rel)).isFile())
    .sort();
  if (!files.length) throw new Error("no files");
  const lines = files.map((rel) => `${rel}\0${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

const mode = process.argv[2];
if (mode !== "--git-sha" && mode !== "--variant-tree") {
  console.error("usage: node build-info.mjs --git-sha | --variant-tree   (run in the variant folder)");
  process.exit(2);
}
try {
  console.log(mode === "--git-sha" ? gitSha() : variantTree());
} catch (e) {
  console.error(`build-info ${mode}: ${e instanceof Error ? e.message : e}; the build sends no client build info`);
  console.log("");
}
