/**
 * Upload one built variant to the site and config buckets (editor SPEC 8.6, step 6-8).
 *
 *   node scripts/upload-variant.mjs <variant> --site-bucket <b> --config-bucket <b> [--preview <version>] [--dry-run]
 *
 * --preview <version>: a preview build (editor SPEC 8.7) goes to p/<variant>/<version>/ and its
 * buttons.yaml to config/preview/<variant>/<version>/ (build it with COWRITE_PREVIEW_VERSION).
 * A main build goes to v/<public name>/ (SDK PUBLIC_VARIANT_PATHS: junhyun-review → v/continue/,
 * rubric-copyright → v/chat/; other variants keep v/<variant>/).
 * `onboarding` is the study onboarding app (apps/onboarding): onboarding/, no buttons.yaml, no preview.
 *
 * Run after the variant's own `build` script (out/ exists). Uses the AWS CLI with whatever
 * credentials the caller has (CI: the deploy role from OIDC). Order matters:
 *  1. out/_next/static/ → v/<variant>/_next/static/ without --delete (open pages may still
 *     load old hashed files), cached for a year.
 *  2. everything else (HTML, build-info.json, …) with --delete, `no-cache`, so new HTML never
 *     points at static files that are not there yet.
 *  3. buttons.yaml → config/<variant>/buttons.yaml (the server copies it into each new session).
 * Writes out/build-info.json first: git SHA, SDK tree hash, variant tree hash (the same values the
 * build script put into the site and new sessions store in META, contract 2.27.0), versions, build time.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ONBOARDING_BASE_PATH, variantMainPath } from "../packages/editor-sdk/build/buttons-env.mjs";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const variant = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i > 0 ? args[i + 1] : undefined;
};
const siteBucket = opt("--site-bucket");
const configBucket = opt("--config-bucket");
const dryRun = args.includes("--dry-run");
const preview = opt("--preview");

function fail(msg) {
  console.error(`upload-variant: ${msg}`);
  process.exit(1);
}

const app = variant === "onboarding";
if (!variant || !(app || /^(_template|[a-z0-9]+(-[a-z0-9]+)+)$/.test(variant))) fail("variant name missing or invalid");
if (app && preview !== undefined) fail("the onboarding app has no preview builds");
if (!siteBucket || !configBucket) fail("--site-bucket and --config-bucket are required");
if (preview !== undefined && !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(preview)) fail("--preview version invalid");
if ((preview ?? "") !== (process.env.COWRITE_PREVIEW_VERSION ?? "")) fail("--preview must match the COWRITE_PREVIEW_VERSION the build used");
const dir = app ? join(editor, "apps", "onboarding") : join(editor, "variants", variant);
const out = join(dir, "out");
if (!existsSync(join(out, "index.html"))) fail(`${out}/index.html not found; build the variant first`);
const buttons = join(dir, "buttons.yaml");
if (!app && !existsSync(buttons)) fail(`${buttons} not found`);

const sh = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { cwd: editor, encoding: "utf8" }).trim();
const sdkPkg = JSON.parse(readFileSync(join(editor, "packages/editor-sdk/package.json"), "utf8"));
const api = readFileSync(join(editor, "packages/editor-sdk/src/api.ts"), "utf8");
const buildInfo = {
  variant,
  git_sha: process.env.GITHUB_SHA ?? sh("git", ["rev-parse", "HEAD"]),
  sdk_tree_sha256: sh("node", ["scripts/sdk-hash.mjs"]),
  // Same command as the variant's build script (run in the variant folder); "" without git.
  variant_tree_sha256: execFileSync("node", [join(editor, "scripts/build-info.mjs"), "--variant-tree"], { cwd: dir, encoding: "utf8" }).trim(),
  sdk_version: sdkPkg.version,
  contract_version: api.match(/CONTRACT_VERSION = "([^"]+)"/)?.[1] ?? "unknown",
  built_at: new Date().toISOString(),
  ...(preview ? { preview } : {}),
};
writeFileSync(join(out, "build-info.json"), `${JSON.stringify(buildInfo, null, 2)}\n`);
console.log(`build-info: ${JSON.stringify(buildInfo)}`);

const prefix = preview ? `s3://${siteBucket}/p/${variant}/${preview}`
  : `s3://${siteBucket}${app ? ONBOARDING_BASE_PATH : variantMainPath(variant)}`;
const configKey = preview ? `config/preview/${variant}/${preview}/buttons.yaml` : `config/${variant}/buttons.yaml`;
const steps = [
  ["static files (kept, cached 1 year)", ["s3", "cp", join(out, "_next/static"), `${prefix}/_next/static`,
    "--recursive", "--cache-control", "public, max-age=31536000, immutable", "--only-show-errors"]],
  ["pages and build-info (no-cache, old pages removed)", ["s3", "sync", out, prefix, "--delete",
    "--exclude", "_next/static/*", "--cache-control", "no-cache", "--only-show-errors"]],
  ...(app ? [] : [["buttons.yaml", ["s3", "cp", buttons, `s3://${configBucket}/${configKey}`,
    "--content-type", "application/x-yaml", "--only-show-errors"]]]),
];
for (const [label, awsArgs] of steps) {
  console.log(`${dryRun ? "[dry-run] " : ""}${label}: aws ${awsArgs.join(" ")}`);
  if (!dryRun) execFileSync("aws", awsArgs, { stdio: "inherit" });
}
console.log(dryRun ? `dry-run only, nothing uploaded (${variant})` : `uploaded ${variant}`);
