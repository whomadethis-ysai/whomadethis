import { createRequire } from "node:module";
import { createServer } from "node:http";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadDataset, sessionDetail, type Dataset } from "./dataset.mts";
import { makeReport } from "./report.mts";
import { STATUS_LABELS } from "./registry.mts";

const assets = new Map([
  ["/", ["index.html", "text/html"]], ["/styles.css", ["styles.css", "text/css"]],
  ["/app.mjs", ["app.mjs", "text/javascript"]],
].map(([path, [file, type]]) => [path, { body:readFileSync(new URL("public/" + file, import.meta.url)), type }]));
const workspaceRequire = createRequire(new URL("../editor/package.json", import.meta.url));
assets.set("/pretendard.woff2", {
  body:readFileSync(workspaceRequire.resolve("pretendard/dist/web/variable/woff2/PretendardVariable.woff2")),
  type:"font/woff2",
});
const host = "127.0.0.1";

// The Astryx version (editor/apps/research-dashboard) is a separate Next.js static export of
// the same screens. This server only hands out its built files under /astryx/; the page
// calls /api/report and /api/session like the vanilla page. Next's export needs inline
// scripts and styles, so these paths get their own CSP. Files are read per request, so a
// build made after the server started shows up on reload.
export const ASTRYX_PREFIX = "/astryx/";
export const ASTRYX_OUT = fileURLToPath(new URL("../editor/apps/research-dashboard/out/", import.meta.url));
export const ASTRYX_BUILD_COMMAND = "cd editor && pnpm --filter @whomade/research-dashboard-ui build";
const ASTRYX_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const STATIC_TYPES: Record<string, string> = {
  ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".mjs":"text/javascript; charset=utf-8",
  ".css":"text/css; charset=utf-8", ".woff2":"font/woff2", ".woff":"font/woff", ".json":"application/json; charset=utf-8",
  ".txt":"text/plain; charset=utf-8", ".map":"application/json; charset=utf-8", ".svg":"image/svg+xml",
  ".png":"image/png", ".ico":"image/x-icon", ".webp":"image/webp",
};
type StaticAnswer = {file:string; type:string} | {redirect:string} | {missing:"build" | "file"};

/** Maps a /astryx/... path onto the export folder. Never leaves the folder (.., encoded slashes, symlinks). */
export function resolveAstryxPath(outDir: string, pathname: string): StaticAnswer {
  if (!existsSync(join(outDir, "index.html"))) return {missing:"build"};
  let segments: string[];
  try {
    segments = pathname.slice(ASTRYX_PREFIX.length).split("/").map(decodeURIComponent);
  } catch {
    return {missing:"file"};
  }
  const directory = segments.at(-1) === "";
  if (directory) segments.pop();
  if (segments.some(part => !part || part.startsWith(".") || /[\\/\0]/.test(part))) return {missing:"file"};
  let root: string, target: string;
  try {
    root = realpathSync(outDir);
    target = realpathSync(join(root, ...segments));
  } catch {
    return {missing:"file"};
  }
  if (target !== root && !target.startsWith(root + sep)) return {missing:"file"};
  if (statSync(target).isDirectory()) {
    // trailingSlash: true. A folder answers with its index.html, and only at the slash form.
    if (!directory) return {redirect:pathname + "/"};
    target = join(target, "index.html");
    if (!existsSync(target)) return {missing:"file"};
  } else if (directory) return {missing:"file"};
  const type = STATIC_TYPES[extname(target).toLowerCase()];
  return type ? {file:target, type} : {missing:"file"};
}

function astryxMissingPage(kind: "build" | "file") {
  const body = kind === "build"
    ? `<h1>Astryx 버전이 아직 빌드되지 않았습니다</h1><p>먼저 빌드한 뒤 이 페이지를 새로 고치세요.</p><pre>${ASTRYX_BUILD_COMMAND}</pre>`
    : "<h1>페이지를 찾을 수 없습니다</h1><p>Astryx 버전의 화면은 <a href=\"/astryx/\">/astryx/</a> 한 곳에서 열립니다.</p>";
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>연구 대시보드 · Astryx</title></head><body>${body}<p><a href="/">기존 연구 대시보드로 이동</a></p></body></html>`;
}

export function dashboardServer(dataset: Dataset, {astryxOut = ASTRYX_OUT}: {astryxOut?: string} = {}) {
  const details = new Map(dataset.sessions.map(session => [JSON.stringify([session.member,session.sid]),session]));
  return createServer((req,res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const json = (status: number, value: unknown) => {
      res.writeHead(status, {"Content-Type":"application/json; charset=utf-8"});
      res.end(JSON.stringify(value));
    };
    const address = res.socket?.localPort;
    if (req.headers.host !== `${host}:${address}` || req.headers["sec-fetch-site"] === "cross-site") {
      return json(403,{error:"127.0.0.1에서 직접 접속하세요."});
    }
    if (req.method !== "GET") return json(405,{error:"읽기 전용입니다."});
    try {
      const url = new URL(req.url ?? "/", `http://${host}:${address}`);
      if (url.pathname === "/api/report") return json(200,{...makeReport(dataset,url.searchParams),labels:STATUS_LABELS});
      if (url.pathname === "/api/session") {
        const session = details.get(url.searchParams.get("key") ?? "");
        return session ? json(200,sessionDetail(session)) : json(404,{error:"세션을 찾을 수 없습니다."});
      }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
      if (url.pathname === "/astryx") {
        res.writeHead(308,{Location:ASTRYX_PREFIX + url.search});
        return res.end();
      }
      if (url.pathname.startsWith(ASTRYX_PREFIX)) {
        res.setHeader("Content-Security-Policy", ASTRYX_CSP);
        const found = resolveAstryxPath(astryxOut, url.pathname);
        if ("redirect" in found) {
          res.writeHead(308,{Location:found.redirect + url.search});
          return res.end();
        }
        if ("missing" in found) {
          res.writeHead(404,{"Content-Type":"text/html; charset=utf-8"});
          return res.end(astryxMissingPage(found.missing));
        }
        const body = readFileSync(found.file);
        res.writeHead(200,{"Content-Type":found.type});
        return res.end(body);
      }
      const asset = assets.get(url.pathname);
      if (!asset) return json(404,{error:"경로를 찾을 수 없습니다."});
      res.writeHead(200,{"Content-Type":asset.type.startsWith("text/") ? asset.type + "; charset=utf-8" : asset.type});
      res.end(asset.body);
    } catch {
      return json(500,{error:"로컬 연구 자료를 처리하지 못했습니다."});
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, anchor, option, path, coderAnchor, extra] = process.argv.slice(2);
  if (option && (option !== "--coder-sheet" || !path || !coderAnchor || extra))
    throw Error("usage: server.mts [EXPORT MANIFEST_SHA [--coder-sheet CSV SHA256]]");
  const dataset = loadDataset(root, anchor, false, path && coderAnchor ? {path,anchor:coderAnchor} : undefined);
  const port = Number(process.env.RESEARCH_DASHBOARD_PORT ?? 4175);
  dashboardServer(dataset).listen(port, host, () => {
    console.log(`Research Dashboard: http://${host}:${port}/ · ${dataset.integrity}`);
    console.log(existsSync(join(ASTRYX_OUT, "index.html"))
      ? `Astryx 버전: http://${host}:${port}${ASTRYX_PREFIX}`
      : `Astryx 버전: 빌드 없음 (${ASTRYX_BUILD_COMMAND})`);
  });
}
