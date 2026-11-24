import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadDataset } from "../dataset.mts";
import { ASTRYX_OUT, dashboardServer, resolveAstryxPath } from "../server.mts";
import { ASTRYX_SHELL_SCHEMA, buildHostedAstryx, copyAstryxExport, previousShellFiles } from "../build-hosted-astryx.mts";
import { fixture } from "./fixtures.mts";

const stamp = {builtAt:"2026-11-23T03:00:00.000Z", gitSha:"0123abc"};
// A stand-in for a Next static export: the page, a chunk under _next/, a folder route and an RSC payload.
function fakeExport(base: string) {
  const root = mkdtempSync(join(tmpdir(), "astryx-export-"));
  const put = (name: string, body: string) => {
    mkdirSync(dirname(join(root, name)), {recursive:true});
    writeFileSync(join(root, name), body);
  };
  const mode = base.startsWith("/dash/") ? "hosted" : "local";
  put("index.html", `<!doctype html><meta name="dashboard-mode" content="${mode}"/><script src="${base}/_next/static/chunks/app.js"></script>`);
  put("index.txt", "0:[]");
  put("_next/static/chunks/app.js", "console.log(1)");
  put("_next/static/css/app.css", "body{}");
  put("_next/static/media/font.woff2", "wOF2");
  put("404/index.html", "<!doctype html>404");
  put("404.html", "<!doctype html>404");
  return root;
}
const get = (port: number, path: string, headers: Record<string, string> = {}) => new Promise<{status:number; headers:Record<string, any>; body:string}>((done, fail) => {
  // node:http keeps the path as written (fetch would normalize .. and %2e%2e away).
  request({host:"127.0.0.1", port, path, headers}, res => {
    const chunks: Buffer[] = [];
    res.on("data", chunk => chunks.push(chunk));
    res.on("end", () => done({status:res.statusCode ?? 0, headers:res.headers, body:Buffer.concat(chunks).toString("utf8")}));
  }).on("error", fail).end();
});

test("Astryx path resolution stays inside the export folder", () => {
  const out = fakeExport("/astryx");
  const outside = mkdtempSync(join(tmpdir(), "astryx-outside-"));
  writeFileSync(join(outside, "secret.json"), "{}");
  symlinkSync(join(outside, "secret.json"), join(out, "linked.json"));
  // Answers are real paths (macOS tmpdir is a symlink to /private/var).
  const real = realpathSync(out);
  try {
    assert.deepEqual(resolveAstryxPath(join(out, "missing"), "/astryx/"), {missing:"build"});
    assert.deepEqual(resolveAstryxPath(out, "/astryx/"), {file:join(real, "index.html"), type:"text/html; charset=utf-8"});
    assert.deepEqual(resolveAstryxPath(out, "/astryx/index.html"), {file:join(real, "index.html"), type:"text/html; charset=utf-8"});
    assert.deepEqual(resolveAstryxPath(out, "/astryx/404/"), {file:join(real, "404", "index.html"), type:"text/html; charset=utf-8"});
    assert.deepEqual(resolveAstryxPath(out, "/astryx/404"), {redirect:"/astryx/404/"});
    assert.equal((resolveAstryxPath(out, "/astryx/_next/static/chunks/app.js") as any).type, "text/javascript; charset=utf-8");
    assert.equal((resolveAstryxPath(out, "/astryx/_next/static/media/font.woff2") as any).type, "font/woff2");
    assert.equal((resolveAstryxPath(out, "/astryx/index.txt") as any).type, "text/plain; charset=utf-8");
    for (const path of ["/astryx/..%2Fpackage.json", "/astryx/%2e%2e/package.json", "/astryx/_next/%2e%2e/%2e%2e/index.html",
      "/astryx/a%5C..%5Cindex.html", "/astryx/%00", "/astryx/%E0%A4%A", "/astryx/index.html/", "/astryx/linked.json",
      "/astryx//index.html", "/astryx/nothing.js"])
      assert.deepEqual(resolveAstryxPath(out, path), {missing:"file"}, path);
  } finally {
    rmSync(out, {recursive:true, force:true});
    rmSync(outside, {recursive:true, force:true});
  }
});

test("local server: /astryx/ serves the export with its own CSP and leaves the vanilla routes alone", async () => {
  const data = fixture("empty");
  const out = fakeExport("/astryx");
  const dataset = loadDataset(data.root, data.anchor, true);
  const servers = [dashboardServer(dataset, {astryxOut:out}), dashboardServer(dataset, {astryxOut:join(out, "none")})]
    .map(server => server.listen(0, "127.0.0.1"));
  await Promise.all(servers.map(server => once(server, "listening")));
  const [port, unbuilt] = servers.map(server => (server.address() as {port:number}).port);
  try {
    const page = await get(port, "/astryx/");
    assert.equal(page.status, 200);
    assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
    assert.match(page.headers["content-security-policy"], /^default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'$/);
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.equal(page.headers["cache-control"], "no-store");
    const chunk = await get(port, "/astryx/_next/static/chunks/app.js");
    assert.deepEqual([chunk.status, chunk.headers["content-type"], chunk.body], [200, "text/javascript; charset=utf-8", "console.log(1)"]);
    assert.equal((await get(port, "/astryx/_next/static/css/app.css")).headers["content-type"], "text/css; charset=utf-8");
    const bare = await get(port, "/astryx?x=1");
    assert.deepEqual([bare.status, bare.headers.location], [308, "/astryx/?x=1"]);
    assert.deepEqual([(await get(port, "/astryx/404")).headers.location], ["/astryx/404/"]);
    // URL parsing folds %2e%2e before routing; an encoded slash reaches the resolver and stops there.
    assert.equal((await get(port, "/astryx/%2e%2e/%2e%2e/research-dashboard/server.mts")).status, 404);
    const traversal = await get(port, "/astryx/..%2F..%2Fresearch-dashboard%2Fserver.mts");
    assert.equal(traversal.status, 404);
    assert.match(traversal.body, /페이지를 찾을 수 없습니다/);
    const missing = await get(unbuilt, "/astryx/");
    assert.equal(missing.status, 404);
    assert.match(missing.body, /Astryx 버전이 아직 빌드되지 않았습니다/);
    assert.match(missing.body, /pnpm --filter @whomade\/research-dashboard-ui build/);
    // The vanilla page keeps its strict CSP; the same Host and Sec-Fetch guards cover /astryx/.
    const vanilla = await get(port, "/");
    assert.equal(vanilla.status, 200);
    assert.match(vanilla.headers["content-security-policy"], /script-src 'self'; style-src 'self';/);
    assert.equal((await get(port, "/astryx/", {"Sec-Fetch-Site":"cross-site"})).status, 403);
    assert.equal((await get(port, "/astryx/", {Host:"localhost:" + port})).status, 403);
    assert.equal((await get(port, "/api/report")).status, 200);
  } finally {
    await Promise.all(servers.map(server => new Promise(done => server.close(done))));
    rmSync(out, {recursive:true, force:true});
    data.dispose();
  }
});

test("hosted Astryx shell: copies a /dash/astryx/ export, records types and hashes, refuses foreign files", () => {
  const built = fakeExport("/dash/astryx");
  const local = fakeExport("/astryx");
  const out = mkdtempSync(join(tmpdir(), "astryx-shell-")), spare = mkdtempSync(join(tmpdir(), "astryx-shell-"));
  try {
    const {info} = copyAstryxExport(built, out, stamp);
    assert.equal(info.schema, ASTRYX_SHELL_SCHEMA);
    assert.equal(info.base_path, "/dash/astryx/");
    assert.deepEqual(Object.keys(info.files).sort(), ["404.html", "404/index.html", "_next/static/chunks/app.js",
      "_next/static/css/app.css", "_next/static/media/font.woff2", "index.html", "index.txt"]);
    assert.equal(info.files["_next/static/chunks/app.js"].content_type, "text/javascript; charset=utf-8");
    assert.deepEqual(JSON.parse(readFileSync(join(out, "build-info.json"), "utf8")), info);
    assert.deepEqual(previousShellFiles(out).length, 8);
    // Rebuilding into its own output replaces it, stale chunks included.
    writeFileSync(join(built, "_next/static/chunks/app.js"), "console.log(2)");
    rmSync(join(built, "index.txt"));
    const again = copyAstryxExport(built, out, {...stamp, gitSha:"unknown"}).info;
    assert.equal(again.files["index.txt"], undefined);
    assert.throws(() => readFileSync(join(out, "index.txt")));
    // A build for the local /astryx/ path would load nothing on the site.
    assert.throws(() => copyAstryxExport(local, spare, stamp), /DASH_BASE_PATH=\/dash\/astryx/);
    assert.throws(() => copyAstryxExport(built, out, {...stamp, gitSha:'"><script>'}), /git sha 형식/);
    const page = readFileSync(join(built, "index.html"), "utf8");
    writeFileSync(join(built, "index.html"), page.replace('content="hosted"', 'content="local"'));
    assert.throws(() => copyAstryxExport(built, spare, stamp), /DASH_MODE=hosted/);
    writeFileSync(join(built, "index.html"), page);
    assert.throws(() => copyAstryxExport(built, ASTRYX_OUT, stamp), /editor\/apps\/research-dashboard 밖/);
    writeFileSync(join(built, "notes.md"), "x");
    assert.throws(() => copyAstryxExport(built, out, stamp), /업로드 형식을 정하지 않은 파일.*notes\.md/);
    rmSync(join(built, "notes.md"));
    // The folder is synced to the public site bucket: a snapshot left there stops the build,
    // before the package build runs.
    writeFileSync(join(out, "snapshot.json"), "{}\n");
    const before = readFileSync(join(out, "build-info.json"), "utf8");
    assert.throws(() => copyAstryxExport(built, out, stamp), /다른 파일이 있어 중단했습니다.*snapshot\.json/);
    assert.throws(() => buildHostedAstryx(out, stamp), /다른 파일이 있어 중단했습니다.*snapshot\.json/);
    assert.equal(readFileSync(join(out, "build-info.json"), "utf8"), before);
    assert.ok(readdirSync(out).includes("snapshot.json"));
  } finally {
    for (const dir of [built, local, out, spare]) rmSync(dir, {recursive:true, force:true});
  }
});
