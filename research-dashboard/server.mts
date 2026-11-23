import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

export function dashboardServer(dataset: Dataset) {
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
  });
}
