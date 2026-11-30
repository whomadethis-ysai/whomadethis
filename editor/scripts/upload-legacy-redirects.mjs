/**
 * Old addresses of the study editors forward to the new ones (lead decision 2026-11-30):
 *   /v/junhyun-review/             → /v/continue/
 *   /v/rubric-copyright/           → /v/chat/
 *   /v/rubric-copyright/onboarding/ → /onboarding/
 * The query (?sid=…) and fragment are kept, so a bookmarked or half-finished session reopens.
 * The variant id (and so the browser's current session key cowrite:current_sid:<variant>) did
 * not change, only the path.
 *
 *   node scripts/upload-legacy-redirects.mjs --site-bucket <b> [--dry-run]
 *
 * Replaces everything under v/<variant>/ with these small pages (`s3 sync --delete`): the old
 * build there would otherwise keep serving old code. Run after the new paths are deployed.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ONBOARDING_BASE_PATH, PUBLIC_VARIANT_PATHS } from "../packages/editor-sdk/build/buttons-env.mjs";

const args = process.argv.slice(2);
const i = args.indexOf("--site-bucket");
const siteBucket = i >= 0 ? args[i + 1] : undefined;
const dryRun = args.includes("--dry-run");
if (!siteBucket) {
  console.error("usage: node scripts/upload-legacy-redirects.mjs --site-bucket <bucket> [--dry-run]");
  process.exit(2);
}

/** A page that moves to `target` with the same query and fragment (meta refresh without script). */
function redirectPage(target) {
  const t = JSON.stringify(target);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>CoWrite</title>
<script>location.replace(${t} + location.search + location.hash);</script>
<noscript><meta http-equiv="refresh" content="0; url=${target}"></noscript>
</head>
<body>
<p>주소가 바뀌었어요. <a href="${target}">새 주소로 이동</a></p>
</body>
</html>
`;
}

const work = mkdtempSync(join(tmpdir(), "legacy-redirects-"));
try {
  for (const [variant, name] of Object.entries(PUBLIC_VARIANT_PATHS)) {
    const dir = join(work, variant);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), redirectPage(`/v/${name}/`));
    if (variant === "rubric-copyright") {
      // The onboarding used to live inside the 대화형 editor.
      mkdirSync(join(dir, "onboarding"));
      writeFileSync(join(dir, "onboarding", "index.html"), redirectPage(`${ONBOARDING_BASE_PATH}/`));
    }
    const awsArgs = ["s3", "sync", dir, `s3://${siteBucket}/v/${variant}`, "--delete",
      "--cache-control", "no-cache", "--content-type", "text/html; charset=utf-8", "--only-show-errors"];
    console.log(`${dryRun ? "[dry-run] " : ""}/v/${variant}/ → /v/${name}/: aws ${awsArgs.join(" ")}`);
    if (!dryRun) execFileSync("aws", awsArgs, { stdio: "inherit" });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(dryRun ? "dry-run only, nothing uploaded" : "legacy redirects uploaded");
