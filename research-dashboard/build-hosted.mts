import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Builds the page shell that the public site serves under /dash/. The shell holds no
// research data: the page fetches the shared snapshot from the API after a token check.
const usage = "usage: build-hosted.mts --out DIR [--git-sha SHA]";
export const SHELL_SCHEMA = "research-dashboard-shell-v1";
// Everything the shell folder may hold. The folder is synced to the public site bucket,
// so any other file in it (a snapshot, an export) would be published without a token check.
export const SHELL_FILES = ["index.html", "app.js", "styles.css", "pretendard.woff2", "build-info.json"];

export function buildHostedShell(out: string, {gitSha, builtAt}: {gitSha:string; builtAt:string}) {
  const source = (file: string) => readFileSync(new URL("public/" + file, import.meta.url), "utf8");
  const replaceOnce = (text: string, from: string, to: string) => {
    if (text.split(from).length !== 2) throw Error(`index.html에서 '${from}'를 정확히 한 번 찾지 못했습니다.`);
    return text.replace(from, to);
  };
  if (!/^[0-9A-Za-z._-]+$/.test(gitSha)) throw Error("git sha 형식이 올바르지 않습니다.");
  const script = Buffer.from(source("app.mjs"), "utf8"), styles = Buffer.from(source("styles.css"), "utf8");
  const version = (body: Buffer) => createHash("sha256").update(body).digest("hex").slice(0, 12);
  // Local and hosted pages share one source. The build only switches the mode marker and
  // adds ?v=<content hash> to the asset URLs. That query only refreshes the browser cache:
  // CloudFront leaves the query string out of its cache key on this path, so /dash/* must
  // be invalidated after every upload. The script is published as app.js so an upload that
  // guesses types by extension still sends a JavaScript type; the site forces nosniff,
  // which blocks a module served as anything else.
  let html = source("index.html");
  html = replaceOnce(html, '<meta name="dashboard-mode" content="local">',
    `<meta name="dashboard-mode" content="hosted">\n  <meta name="dashboard-build" content="${gitSha}">`);
  html = replaceOnce(html, 'href="styles.css"', `href="styles.css?v=${version(styles)}"`);
  html = replaceOnce(html, 'src="app.mjs"', `src="app.js?v=${version(script)}"`);
  const workspaceRequire = createRequire(new URL("../editor/package.json", import.meta.url));
  const files: [string, Buffer][] = [
    ["index.html", Buffer.from(html, "utf8")],
    ["app.js", script],
    ["styles.css", styles],
    ["pretendard.woff2", readFileSync(workspaceRequire.resolve("pretendard/dist/web/variable/woff2/PretendardVariable.woff2"))],
  ];
  const folder = resolve(out);
  mkdirSync(folder, {recursive:true});
  const strangers = readdirSync(folder).filter(name => !SHELL_FILES.includes(name));
  if (strangers.length)
    throw Error(`화면 파일 폴더에 다른 파일이 있어 중단했습니다(이 폴더는 공개 사이트 버킷에 올라갑니다): ${strangers.slice(0, 5).join(", ")}${strangers.length > 5 ? ` 외 ${strangers.length - 5}개` : ""}. 비어 있는 폴더를 지정하세요.`);
  for (const [name, body] of files) writeFileSync(join(folder, name), body);
  const info = {schema:SHELL_SCHEMA, git_sha:gitSha, built_at:builtAt,
    files:Object.fromEntries(files.map(([name, body]) =>
      [name, {bytes:body.length, sha256:createHash("sha256").update(body).digest("hex")}]))};
  writeFileSync(join(folder, "build-info.json"), JSON.stringify(info, null, 2) + "\n");
  return {folder, info};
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
    const {folder, info} = buildHostedShell(out, {gitSha:sha, builtAt:new Date().toISOString()});
    console.log(`연구 대시보드 셸(/dash/): ${folder} · ${info.git_sha}`);
    for (const [name, file] of Object.entries(info.files)) console.log(`  ${name} · ${file.bytes}바이트`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
