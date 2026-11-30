/**
 * Routes of one deployed variant (editor SPEC 8.6 step 9), retried for up to 60 seconds while
 * an old cached page may still be served:
 *   /v/<variant>/            200 HTML (and build-info.json has this commit when --sha is given)
 *   /v/<variant>             301 to /v/<variant>/
 *   one _next/static file    200
 *   /v/<variant>/__nope__/   404
 *
 *   node scripts/smoke-routes.mjs <variant> --base https://<site> [--sha <git sha>] [--preview <version>]
 *
 * --preview <version>: check the preview build at /p/<variant>/<version>/ instead (SPEC 8.7).
 * A main build is at /v/<public name>/ (SDK PUBLIC_VARIANT_PATHS); `onboarding` is the study
 * onboarding app at /onboarding/.
 */
import { ONBOARDING_BASE_PATH, variantMainPath } from "../packages/editor-sdk/build/buttons-env.mjs";

const args = process.argv.slice(2);
const variant = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i > 0 ? args[i + 1] : undefined;
};
const base = opt("--base")?.replace(/\/$/, "");
const sha = opt("--sha");
const preview = opt("--preview");
if (!variant || !base) {
  console.error("usage: node scripts/smoke-routes.mjs <variant> --base <site url> [--sha <git sha>]");
  process.exit(2);
}
const path = preview ? `/p/${variant}/${preview}` : variant === "onboarding" ? ONBOARDING_BASE_PATH : variantMainPath(variant);
const root = `${base}${path}`;

async function once() {
  const problems = [];
  const page = await fetch(`${root}/`, { redirect: "manual", cache: "no-store" });
  const html = await page.text();
  if (page.status !== 200 || !/<html/i.test(html)) problems.push(`${path}/ → ${page.status}`);
  if (sha) {
    const info = await fetch(`${root}/build-info.json`, { cache: "no-store" });
    const got = info.ok ? (await info.json()).git_sha : `HTTP ${info.status}`;
    if (got !== sha) problems.push(`build-info git_sha ${got} ≠ ${sha}`);
  }
  const bare = await fetch(root, { redirect: "manual" });
  const loc = bare.headers.get("location") ?? "";
  if (bare.status !== 301 || !loc.endsWith(`${path}/`)) problems.push(`${path} → ${bare.status} ${loc}`);
  const asset = html.match(/["']((?:\/[vp]\/[^"']+|\/onboarding)\/_next\/static\/[^"']+?\.(?:js|css))["']/)?.[1];
  if (!asset) problems.push("no _next/static file referenced by the page");
  else {
    const a = await fetch(base + asset);
    if (a.status !== 200) problems.push(`${asset} → ${a.status}`);
  }
  const nope = await fetch(`${root}/__nope__/`, { redirect: "manual" });
  if (nope.status !== 404) problems.push(`${path}/__nope__/ → ${nope.status} (expected 404)`);
  return problems;
}

const deadline = Date.now() + 60_000;
let problems = [];
for (;;) {
  problems = await once().catch((e) => [String(e)]);
  if (problems.length === 0 || Date.now() > deadline) break;
  await new Promise((r) => setTimeout(r, 5000));
}
if (problems.length) {
  console.error(`smoke-routes ${variant}: FAIL\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`smoke-routes ${variant}: ok (${root}/)`);
