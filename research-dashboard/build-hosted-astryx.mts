import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Builds the Astryx version (editor/apps/research-dashboard) for the pilot site under
// /dash/astryx/. Like build-hosted.mts, the output holds no research data: the page fetches
// the shared snapshot from /api/v1/research/dashboard after a token check.
const usage = "usage: build-hosted-astryx.mts --out DIR [--git-sha SHA]";
export const ASTRYX_SHELL_SCHEMA = "research-dashboard-astryx-shell-v1";
export const ASTRYX_HOSTED_BASE = "/dash/astryx";
export const ASTRYX_PACKAGE = "@whomade/research-dashboard-ui";
export const ASTRYX_APP_DIR = fileURLToPath(new URL("../editor/apps/research-dashboard/", import.meta.url));
const EDITOR_DIR = fileURLToPath(new URL("../editor/", import.meta.url));
const INFO = "build-info.json";
// Every file type the upload sets explicitly (README). Anything else stops the build, so an
// upload never falls back to a guessed type (the site sends nosniff).
export const ASTRYX_CONTENT_TYPES: Record<string, string> = {
  ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8",
  ".woff2":"font/woff2", ".json":"application/json; charset=utf-8", ".txt":"text/plain; charset=utf-8",
  ".svg":"image/svg+xml", ".png":"image/png", ".ico":"image/x-icon",
};

const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
}).sort();
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + sep);
const sha256 = (body: Buffer) => createHash("sha256").update(body).digest("hex");

/**
 * Checks a folder the output may be written to. It must be empty or hold exactly a previous
 * Astryx shell (every file listed in its build-info.json). The folder is synced to the public
 * site bucket, so a snapshot or an export left in it would be published without a token check.
 * Returns the previous shell's files, which are replaced.
 */
export function previousShellFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const present = files(folder).map(path => relative(folder, path).split(sep).join("/"));
  if (!present.length) return [];
  let listed: string[] = [];
  try {
    const info = JSON.parse(readFileSync(join(folder, INFO), "utf8"));
    if (info.schema === ASTRYX_SHELL_SCHEMA && info.files && typeof info.files === "object") listed = [...Object.keys(info.files), INFO];
  } catch {
    // No readable build-info.json: every file counts as foreign.
  }
  const strangers = present.filter(name => !listed.includes(name));
  if (strangers.length)
    throw Error(`화면 파일 폴더에 다른 파일이 있어 중단했습니다(이 폴더는 공개 사이트 버킷에 올라갑니다): ${strangers.slice(0, 5).join(", ")}${strangers.length > 5 ? ` 외 ${strangers.length - 5}개` : ""}. 비어 있는 폴더를 지정하세요.`);
  return present;
}

/** Copies a finished static export to `out` and writes build-info.json with each file's type and hash. */
export function copyAstryxExport(from: string, out: string, {gitSha, builtAt, basePath = ASTRYX_HOSTED_BASE}:
  {gitSha:string; builtAt:string; basePath?:string}) {
  if (!/^[0-9A-Za-z._-]+$/.test(gitSha)) throw Error("git sha 형식이 올바르지 않습니다.");
  const source = resolve(from), folder = resolve(out);
  if (inside(resolve(ASTRYX_APP_DIR), folder) || inside(folder, resolve(ASTRYX_APP_DIR)))
    throw Error("--out은 editor/apps/research-dashboard 밖의 폴더여야 합니다.");
  const built = files(source).map(path => relative(source, path).split(sep).join("/"));
  if (!built.includes("index.html")) throw Error("빌드 결과에 index.html이 없습니다.");
  if (built.includes(INFO)) throw Error(`빌드 결과에 ${INFO}가 이미 있습니다.`);
  const unknown = built.filter(name => !ASTRYX_CONTENT_TYPES[extname(name).toLowerCase()]);
  if (unknown.length) throw Error(`업로드 형식을 정하지 않은 파일이 있습니다: ${unknown.slice(0, 5).join(", ")}`);
  // The page must load its scripts from the hosted path (a build for /astryx/ would show a blank
  // page there) and must say hosted, or it would call the local /api/report on the site.
  const page = readFileSync(join(source, "index.html"), "utf8");
  if (!page.includes(`${basePath}/_next/`))
    throw Error(`index.html이 ${basePath}/_next/ 아래 파일을 가리키지 않습니다. DASH_BASE_PATH=${basePath}로 빌드했는지 확인하세요.`);
  if (!/<meta(?=[^>]*\bname="dashboard-mode")(?=[^>]*\bcontent="hosted")[^>]*>/.test(page))
    throw Error('index.html에 <meta name="dashboard-mode" content="hosted">가 없습니다. DASH_MODE=hosted로 빌드했는지 확인하세요.');
  mkdirSync(folder, {recursive:true});
  for (const name of previousShellFiles(folder)) rmSync(join(folder, name), {force:true});
  for (const dir of readdirSync(folder)) rmSync(join(folder, dir), {recursive:true, force:true});
  cpSync(source, folder, {recursive:true});
  const info = {schema:ASTRYX_SHELL_SCHEMA, git_sha:gitSha, built_at:builtAt, base_path:basePath + "/", entry:"index.html",
    files:Object.fromEntries(built.map(name => {
      const body = readFileSync(join(folder, name));
      return [name, {bytes:body.length, sha256:sha256(body), content_type:ASTRYX_CONTENT_TYPES[extname(name).toLowerCase()]}];
    }))};
  writeFileSync(join(folder, INFO), JSON.stringify(info, null, 2) + "\n");
  return {folder, info};
}

/** Export folder of the hosted build, inside the package and gitignored (next.config.ts DASH_DIST_DIR). */
export const ASTRYX_HOSTED_DIST = "out-hosted";

/**
 * Runs the package build for /dash/astryx/ into its own export folder (out-hosted/, never out/,
 * which the local server serves under /astryx/) and copies it to `out`. The export folder is
 * removed afterwards; a build killed half-way only leaves out-hosted/, which the next run clears.
 */
export function buildHostedAstryx(out: string, {gitSha, builtAt}: {gitSha:string; builtAt:string}) {
  if (!/^[0-9A-Za-z._-]+$/.test(gitSha)) throw Error("git sha 형식이 올바르지 않습니다.");
  previousShellFiles(resolve(out));
  if (!existsSync(join(ASTRYX_APP_DIR, "package.json"))) throw Error("editor/apps/research-dashboard가 없습니다.");
  const exported = join(ASTRYX_APP_DIR, ASTRYX_HOSTED_DIST);
  rmSync(exported, {recursive:true, force:true});
  try {
    const run = spawnSync("pnpm", ["--filter", ASTRYX_PACKAGE, "build"], {
      cwd:EDITOR_DIR, stdio:["ignore", "inherit", "inherit"],
      env:{...process.env, DASH_BASE_PATH:ASTRYX_HOSTED_BASE, DASH_MODE:"hosted", DASH_GIT_SHA:gitSha, DASH_DIST_DIR:ASTRYX_HOSTED_DIST},
    });
    if (run.status !== 0) throw Error(`${ASTRYX_PACKAGE} 빌드가 실패했습니다(종료 코드 ${run.status ?? run.signal}).`);
    if (!existsSync(join(exported, "index.html"))) throw Error(`빌드 뒤 ${ASTRYX_HOSTED_DIST}/index.html이 없습니다.`);
    return copyAstryxExport(exported, out, {gitSha, builtAt});
  } finally {
    rmSync(exported, {recursive:true, force:true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const value = (name: string) => {
    const index = args.indexOf(name);
    if (index < 0) return null;
    const [, found] = args.splice(index, 2);
    if (!found || found.startsWith("--")) throw Error(usage);
    return found;
  };
  try {
    const out = value("--out"), sha = value("--git-sha") ?? "unknown";
    if (!out || args.length) throw Error(usage);
    const {folder, info} = buildHostedAstryx(out, {gitSha:sha, builtAt:new Date().toISOString()});
    const total = Object.values(info.files).reduce((sum, file) => sum + file.bytes, 0);
    console.log(`연구 대시보드 Astryx 셸(${info.base_path}): ${folder} · ${info.git_sha}`);
    console.log(`  파일 ${Object.keys(info.files).length}개 · ${total}바이트 · ${INFO}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
