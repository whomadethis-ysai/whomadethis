import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { once } from "node:events";
import { loadDataset } from "../dataset.mts";
import { ASTRYX_OUT, dashboardServer } from "../server.mts";
import { buildHostedShell } from "../build-hosted.mts";
import { ASTRYX_PACKAGE, buildHostedAstryx } from "../build-hosted-astryx.mts";
import { buildSharedSnapshot, serializeSnapshot } from "../share.mts";
import { anchorFor, changeFixtureRubric, changeRepeatAssignment, copyrightFixture, fixture } from "./fixtures.mts";

const require = createRequire(new URL("../../editor/variants/_template/package.json",import.meta.url));
const { chromium,expect } = require("@playwright/test");
const capture = process.argv[2] ? resolve(process.argv[2]) : null;
if(capture)mkdirSync(capture,{recursive:true});
const fixtures = [fixture(),fixture("empty"),fixture("failed")];
const data=fixtures.map(f=>loadDataset(f.root,f.anchor,true));
data.push(loadDataset(fixtures[1].root,"0".repeat(64)));
const copyright=copyrightFixture();
fixtures.push(copyright);
data.push(loadDataset(copyright.root,copyright.anchor,true));
const assignmentConflict=fixture();
fixtures.push(assignmentConflict);
changeRepeatAssignment(assignmentConflict.root);
const conflictScenario=data.push(loadDataset(assignmentConflict.root,anchorFor(assignmentConflict.root),true))-1;
const rubricConflict = fixture("rich","bedrock","v6");
fixtures.push(rubricConflict);
changeFixtureRubric(rubricConflict.root);
const rubricScenario = data.push(loadDataset(rubricConflict.root,anchorFor(rubricConflict.root),true))-1;
const rubricSession = data[rubricScenario].sessions.find(row=>row.sid==="synthetic-04")!;
const rubricDetail = "detail?"+new URLSearchParams({key:JSON.stringify([rubricSession.member,rubricSession.sid])});
const rubricQuery = new URLSearchParams({mode:"bedrock",stratum:rubricSession.stratum});
const servers = data.map(d=>dashboardServer(d).listen(0,"127.0.0.1"));
await Promise.all(servers.map(server=>once(server,"listening")));
const url = (i: number) => {
  const address = servers[i].address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}/`;
};

// Hosted mode: a stand-in for the pilot site. It serves the built shell under /dash/ with
// the site's CSP and nosniff, and the snapshot route with the server's states per token.
// Like the site (no index rewrite for /dash/), only file paths answer: /dash/ itself is 404.
const stamp = {builtAt:"2026-11-23T03:00:00.000Z",gitSha:"0123abc"};
const shell = mkdtempSync(join(tmpdir(),"dashboard-hosted-"));
buildHostedShell(shell,stamp);
const shared = {rubric:serializeSnapshot(buildSharedSnapshot(data[rubricScenario],stamp)),rich:serializeSnapshot(buildSharedSnapshot(data[0],stamp)),copyright:serializeSnapshot(buildSharedSnapshot(data[4],stamp))};
let served = shared.rich;
const apiCalls: {method?:string; url?:string; authorization?:string}[] = [];
const unexpected: string[] = [];
const contentTypes = {html:"text/html; charset=utf-8",js:"text/javascript",css:"text/css",woff2:"font/woff2",json:"application/json"};
const site = createServer((req,res) => {
  res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'");
  res.setHeader("X-Content-Type-Options","nosniff");
  const {pathname} = new URL(req.url ?? "/","http://site");
  const error = (status:number,code:string) => {
    res.writeHead(status,{"Content-Type":"application/json"});
    res.end(JSON.stringify({error:{code,message:code,details:{}}}));
  };
  if (pathname === "/api/v1/research/dashboard") {
    apiCalls.push({method:req.method,url:req.url,authorization:req.headers.authorization});
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (token === "member-viewer") { res.writeHead(200,{"Content-Type":"application/json"}); return res.end(served); }
    return token === "member-outsider" ? error(403,"research_forbidden") : token === "member-early" ? error(404,"not_found")
      : token === "member-busy" ? error(503,"retry_later") : error(401,"unauthorized");
  }
  if (pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
  if (pathname.startsWith("/dash/astryx/")) return astryxSite(pathname,res,error);
  const file = /^\/dash\/([a-z0-9.-]+)$/.exec(pathname)?.[1];
  const type = contentTypes[file?.split(".").pop() ?? ""];
  if (!file || !type) { unexpected.push(req.url ?? ""); return error(404,"not_found"); }
  try {
    const body = readFileSync(join(shell,file));
    res.writeHead(200,{"Content-Type":type});
    res.end(body);
  } catch {
    unexpected.push(req.url ?? "");
    error(404,"not_found");
  }
}).listen(0,"127.0.0.1");
await once(site,"listening");
// The Astryx shell under /dash/astryx/: files only (no index rewrite on /dash/*, so
// /dash/astryx/ itself is 404 like the site), the type build-info.json names, and the CSP the
// site actually sends (server/infra/modules/cowrite-env/edge.tf), which Next's inline scripts need.
let astryxHosted: {dir:string; types:Record<string,string>} | null = null;
const astryxUnexpected: string[] = [];
function astryxSite(pathname:string,res:import("node:http").ServerResponse,error:(status:number,code:string)=>void) {
  res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'self'");
  const name = pathname.slice("/dash/astryx/".length);
  const type = astryxHosted?.types[name];
  if (!astryxHosted || !type || name.split("/").includes("..")) { astryxUnexpected.push(pathname); return error(404,"not_found"); }
  res.writeHead(200,{"Content-Type":type});
  res.end(readFileSync(join(astryxHosted.dir,name)));
}
const siteAddress = site.address();
assert.ok(siteAddress && typeof siteAddress !== "string");
const dash = `http://127.0.0.1:${siteAddress.port}/dash/index.html`;
const browser = await chromium.launch({channel:"chrome",headless:true});
const pages = await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});
const page = await pages.newPage();
const errors:string[]=[];
page.on("pageerror",error=>errors.push(error.message));
page.on("console",msg=>{if(msg.type()==="error")errors.push(msg.text())});
async function select(target:string,title:string,scenario=0){
  await page.goto(url(scenario)+"#"+target);
  await expect(page.getByRole("heading",{level:1,name:title,exact:true})).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
}
async function shot(name:string,target=page){
  if(!capture)return;
  const path=join(capture,name+".png");
  await target.evaluate(()=>document.fonts.ready);
  await target.screenshot({path,animations:"disabled"});
  const png=readFileSync(path);
  assert.equal(png.readUInt32BE(16),1440);
  assert.equal(png.readUInt32BE(20),900);
}
async function exported(key:string,target=page){
  await target.locator(".export-menu summary").click();
  const event=target.waitForEvent("download");
  await target.locator(`[data-export=${key}]`).click();
  return readFileSync((await (await event).path())!);
}
try {
  const cases=[
    ["coverage","Research Coverage","01-research-coverage"],
    ["overview","Overview","02-overview"],
    ["authorship","Authorship & Ownership","03-authorship-ownership"],
    ["disclosure","Disclosure Experiment","04-disclosure-rq1"],
    ["compare","Human vs LLM","05-human-llm-rq2"],
    ["writing","Writing Roles & Human Contribution","06-writing-roles"],
    ["extensions","Research Extensions","07-research-extensions"],
    ["explorer","Participant Explorer","08-participant-explorer"],
  ];
  for(const [key,title,name] of cases){
    await select(key,title);
    await expect(page.getByText("합성 검증 자료",{exact:false}).first()).toBeVisible();
    await shot(name);
  }
  await page.getByRole("link",{name:"synthetic-02",exact:true}).click();
  await expect(page.getByRole("heading",{name:"세션 synthetic-02"})).toBeVisible();
  await page.getByRole("button",{name:"다음",exact:true}).click();
  await expect(page.getByText("Seq 1 · human_input")).toBeVisible();
  await expect(page.getByRole("table").filter({hasText:"global.amazon.nova-2-lite-v1:0 #1"})).toBeVisible();
  await page.getByText("글뭉치 누적 Replay",{exact:true}).first().click();
  await page.getByLabel("글뭉치 Replay 시점").first().selectOption({index:1});
  await expect(page.locator("details .replay-text").first()).not.toHaveText("초기 상태");
  await page.evaluate(()=>window.scrollTo(0,0));
  await shot("09-participant-detail");
  await select("audit","Data Quality & Audit");
  await shot("10-data-quality");
  await select("coverage","Research Coverage",1);
  await expect(page.locator(".card")).toHaveCount(12);
  assert.match(await page.locator(".scope").innerText(),/완료 0세션/);
  await shot("11-empty-research-coverage");
  for(const key of ["coverage","gaps"]){
    const output=JSON.parse((await exported(key)).toString());
    assert.equal(output.areas.length,12);
    assert.equal(output.teamAreas.length,5);
    assert.equal(output.totals.complete,0);
  }
  await select("team","팀 공동 개발·저작권 연구",1);
  await expect(page.locator(".card")).toHaveCount(5);
  for (const id of ["T01","T02","T03","T04","T05"]) {
    await page.goto(url(1)+"#area?area="+id);
    const item = page.locator(`.area[data-area=${id}]`);
    await expect(item).toBeVisible();
    await expect(item.getByText("설계 요구사항",{exact:true})).toBeVisible();
    assert.ok(await item.locator(".empty").count());
  }
  await select("area?area=R09","보상 분배와 공정성",1);
  await expect(page.locator("[data-chart=reward] .empty")).toBeVisible();
  await expect(page.getByText("설계 요구사항",{exact:true})).toBeVisible();
  await shot("12-empty-research-area");
  for(const id of ["R01","R02","R03","R04","R05","R06","R07","R08","R09","R10","R11","R12"]){
    await page.goto(url(1)+"#area?area="+id);
    const item=page.locator(`.area[data-area=${id}]`);
    await expect(item).toBeVisible();
    for(const name of ["현재 증거","누락 데이터와 이유","설계 요구사항","다음 작업","출처와 버전"]){
      await expect(item.getByRole("heading",{name,exact:true})).toBeVisible();
    }
    if(id!=="R12") {
      await expect(item.locator(".empty").first()).toBeVisible();
      await expect(item.locator("meter")).toHaveCount(0);
    }
  }
  await select("area?area=R03","저자 주장과 소유감의 문턱");
  await expect(page.locator("[data-chart=claims] meter").first()).toBeVisible();
  await expect(page.locator("[data-chart=threshold] .empty")).toBeVisible();
  await shot("13-partial-data-research-area");
  await select("area?area=R10","사용자 기준선과 개인차",1);
  await page.getByRole("heading",{name:"설계 요구사항",exact:true}).scrollIntoViewIfNeeded();
  await shot("14-design-requirements-detail");
  await select("audit","Data Quality & Audit",2);
  await expect(page.getByText(/Replay · final document hash differs/)).toBeVisible();
  await select("coverage","Research Coverage",3);
  await expect(page.getByRole("alert")).toContainText("Export 분석 차단");
  await expect(page.locator(".card")).toHaveCount(12);
  await page.setViewportSize({width:1280,height:800});
  await select("compare","Human vs LLM");
  await page.locator(".filters summary").click();
  await page.locator("[name=model]").selectOption("nova");
  await page.getByRole("button",{name:"적용",exact:true}).click();
  await expect(page.locator("[data-chart=judgeStatus]")).not.toContainText("deepseek");
  await expect(page.locator("[data-chart=judgeStatus]")).toContainText("nova");
  await select("authorship","Authorship & Ownership");
  assert.match((await exported("csv")).toString(),/PRE/);
  assert.equal(JSON.parse((await exported("summary")).toString()).totals.complete,7);
  const dl=page.waitForEvent("download");
  await page.locator("[data-chart=prepost]").getByRole("button",{name:"그래프 PNG"}).click();
  assert.equal(readFileSync((await (await dl).path())!).readUInt32BE(16),1200);
  const file=await page.pdf({format:"A4",printBackground:true});
  assert.ok(file.toString("ascii",0,5)==="%PDF-");
  assert.equal(JSON.parse((await exported("quality")).toString()).sessions.length,8);
  if (!await page.locator(".filters").getAttribute("open").then(value=>value !== null)) await page.locator(".filters summary").click();
  await page.locator("[name=role]").selectOption("free");
  await page.getByRole("button",{name:"적용",exact:true}).click();
  await expect(page.locator(".scope")).toContainText("완료 3세션");
  await select("team?variant=seungwoo-rubric-copyright","팀 공동 개발·저작권 연구",4);
  await expect(page.getByText(/미리보기 범위의 seungwoo-rubric-copyright를 각각 선택할 수 있습니다/)).toBeVisible();
  await select("area?area=T04&variant=seungwoo-rubric-copyright","잠정 인정 범위 및 K1-K7",4);
  await expect(page.locator("[data-chart=teamGuide] meter").first()).toBeVisible();
  await expect(page.locator("[data-chart=teamCoder] .empty")).toContainText("공식 시트의 코더 입력 코드 부재");
  await page.getByRole("link",{name:"new-preview · 최소",exact:true}).click();
  await expect(page.getByRole("heading",{name:"공식 저작권 연구 분석"})).toBeVisible();
  await expect(page.getByRole("table").filter({hasText:"ai_new_in_polish"})).toContainText("deleted");
  await expect(page.getByText("미입력").first()).toBeVisible();
  const sheet = page.waitForEvent("download");
  await page.getByRole("button",{name:"공식 코더 입력 시트"}).click();
  assert.match(readFileSync((await (await sheet).path())!,"utf8"),/coder1_code,coder2_code,provisional_detail/);
  await select("area?area=T05&variant=seungwoo-rubric-copyright","AI 단독 초안과 주관적 비교",4);
  await expect(page.locator("[data-chart=teamOverlap]")).toContainText("quote-strip-v1");
  assert.match((await exported("csv")).toString(),/char3_jaccard 평균/);
  const conflictDetail = "detail?"+new URLSearchParams({key:JSON.stringify(["u01","synthetic-08"])});
  for (const width of [1280,1440]) {
    await page.setViewportSize({width,height:width===1280 ? 800 : 900});
    await select("compare","Human vs LLM",conflictScenario);
    const validation=page.locator('[data-area="R07"] header [data-state="VALIDATION_FAILED"]');
    await expect(validation).toHaveText("검증 실패");
    const agreement=page.locator("[data-chart=agreement] .bar-row").filter({hasText:"mock · 내용 · nova 반복"});
    await expect(agreement).toContainText("전체 15쌍");
    await select("audit","Data Quality & Audit",conflictScenario);
    await expect(page.getByText("Judge 독립 검증 실패",{exact:true}).locator("xpath=following-sibling::dd[1]")).toHaveText("2");
    await select(conflictDetail,"세션 상세",conflictScenario);
    await expect(page.getByText(/배정 불일치.*RQ2.*제외/)).toBeVisible();
  }
  await select("compare?"+rubricQuery,"Human vs LLM",rubricScenario);
  await expect(page.locator('[data-area="R07"] > header [data-state="VALIDATION_FAILED"]')).toHaveText("검증 실패");
  await select(rubricDetail,"세션 상세",rubricScenario);
  await expect(page.getByText("Judge 실행",{exact:true}).locator("xpath=following-sibling::dd[1]")).toHaveText("bedrock");
  await expect(page.getByText(/human_rubric_mismatch/)).toBeVisible();
  const pageFont = await page.evaluate(() => document.fonts.check('14px Pretendard','가나다') &&
    [...document.fonts].some(font=>font.family === "Pretendard" && font.status === "loaded"));
  assert.equal(pageFont,true);
  const denied=await page.request.get(url(0)+"api/report",{headers:{"Sec-Fetch-Site":"cross-site"}});
  assert.equal(denied.status(),403);
  assert.deepEqual(errors,[]);

  // Hosted mode under /dash/. Its own context: the token lives in this origin's localStorage.
  const hosted = await (await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true})).newPage();
  const hostedErrors:string[]=[];
  hosted.on("pageerror",error=>hostedErrors.push(error.message));
  // Chrome logs each 401/403/404/503 answer and the aborted request; those are the states under test.
  hosted.on("console",msg=>{if(msg.type()==="error" && !/^Failed to load resource/.test(msg.text()))hostedErrors.push(msg.text())});
  const gate = (state:string) => hosted.locator(`[data-gate=${state}]`);
  const open = async (token:string) => {
    await hosted.locator(".gate input[name=token]").fill(token);
    await hosted.getByRole("button",{name:"열기",exact:true}).click();
  };
  const storedToken = () => hosted.evaluate(()=>localStorage.getItem("cowrite:token"));
  const visit = async (target:string,title:string) => {
    await hosted.goto(dash+"#"+target);
    await expect(hosted.getByRole("heading",{level:1,name:title,exact:true})).toBeVisible();
    assert.equal(await hosted.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
    assert.doesNotMatch(await hosted.locator("body").innerText(),/synthetic-0\d|\bu0\d\b|synthetic-author|new-preview|old-v4|new-v5/);
  };
  await hosted.goto(dash);
  await expect(gate("token")).toContainText("파일럿 접속 토큰을 입력하세요");
  await expect(hosted.locator(".side-note")).toHaveText(/파일럿 공유 · 집계 스냅샷/);
  assert.equal(apiCalls.length,0);
  await open("member-wrong");
  await expect(gate("unauthorized")).toContainText("토큰이 올바르지 않거나 만료되었습니다");
  await open("member-outsider");
  await expect(gate("forbidden")).toContainText("이 계정은 연구 대시보드를 볼 수 없습니다");
  assert.equal(await storedToken(),"member-outsider");
  // Another account's token is used by this tab only: the key is the editor's login, and
  // replacing it would make variant pages record as that other account.
  await hosted.getByRole("button",{name:"다른 토큰으로 열기"}).click();
  await expect(gate("forbidden")).toContainText("이 탭에서만 쓰고 저장하지 않습니다");
  await open("member-wrong");
  await expect(gate("unauthorized")).toContainText("이 탭에서만 쓰고 저장하지 않습니다");
  await open("member-early");
  await expect(gate("empty")).toContainText("아직 공유된 스냅샷이 없습니다");
  assert.equal(apiCalls.at(-1)?.authorization,"Bearer member-early");
  assert.equal(await storedToken(),"member-outsider");
  await hosted.reload();
  await expect(gate("forbidden")).toBeVisible();
  assert.equal(apiCalls.at(-1)?.authorization,"Bearer member-outsider");
  // A token the editor stored under the same key is used without asking again.
  await hosted.evaluate(()=>localStorage.setItem("cowrite:token","member-busy"));
  await hosted.getByRole("button",{name:"다시 시도"}).click();
  await expect(gate("unavailable")).toContainText("잠시 후 다시 시도하세요");
  await hosted.route("**/api/v1/research/dashboard",route=>route.abort());
  await hosted.getByRole("button",{name:"다시 시도"}).click();
  await expect(gate("network")).toContainText("서버에 연결하지 못했습니다");
  await hosted.unroute("**/api/v1/research/dashboard");
  await hosted.evaluate(()=>localStorage.removeItem("cowrite:token"));
  await hosted.reload();
  await open("member-viewer");
  await expect(hosted.getByRole("heading",{level:1,name:"Research Coverage",exact:true})).toBeVisible();
  assert.equal(await storedToken(),"member-viewer");
  assert.deepEqual(await hosted.evaluate(()=>[Object.keys(localStorage),sessionStorage.length,document.cookie]),[["cowrite:token"],0,""]);
  const banner = hosted.locator(".notice.share");
  await expect(banner).toContainText("공유용 집계 스냅샷");
  await expect(banner).toContainText(fixtures[0].anchor.slice(0,12));
  await expect(banner.locator(`time[datetime="${stamp.builtAt}"]`)).toContainText("2026. 11. 23.");
  await expect(hosted.locator(".card")).toHaveCount(12);
  await expect(hosted.locator("#source-label")).toHaveText("합성 Fixture");
  await shot("15-hosted-shared-snapshot",hosted);
  // Only the cohort and the area can be switched.
  await hosted.locator(".filters summary").click();
  assert.deepEqual(await hosted.locator(".filters :is(select,input)").evaluateAll(list=>list.map(item=>item.getAttribute("name"))),["stratum","area"]);
  await expect(hosted.locator(".filters")).toContainText("공유 스냅샷에서는 비교 코호트와 연구 영역만 바꿀 수 있습니다");
  await hosted.locator("[name=area]").selectOption("R03");
  await hosted.getByRole("button",{name:"적용",exact:true}).click();
  await expect(hosted.locator(".card")).toHaveCount(1);
  for (const [target,title] of [["overview","Overview"],["authorship","Authorship & Ownership"],["disclosure","Disclosure Experiment"],
    ["compare","Human vs LLM"],["writing","Writing Roles & Human Contribution"],["extensions","Research Extensions"],["team","팀 공동 개발·저작권 연구"]]) {
    await visit(target,title);
    await expect(banner).toBeVisible();
  }
  await visit("authorship","Authorship & Ownership");
  await expect(hosted.locator("[data-chart=prepost] meter").first()).toBeVisible();
  await expect(hosted.locator("[data-chart=reasons] .empty")).toContainText("공유용 집계 스냅샷에 포함하지 않습니다");
  await expect(hosted.locator("main a[href*='detail']")).toHaveCount(0);
  await visit("disclosure","Disclosure Experiment");
  await expect(hosted.locator("[data-chart=rq1] meter").first()).toBeVisible();
  await expect(hosted.locator("[data-chart=rq1People] .withheld")).toBeVisible();
  await visit("explorer","Participant Explorer");
  await expect(hosted.locator("[data-local-only]")).toContainText("팀장 PC의 로컬 대시보드에서만 볼 수 있습니다");
  await expect(hosted.locator("main table")).toHaveCount(0);
  await visit("detail?"+new URLSearchParams({key:JSON.stringify(["u02","synthetic-02"])}),"세션 상세");
  await expect(hosted.locator("[data-local-only]")).toBeVisible();
  await visit("audit","Data Quality & Audit");
  await expect(hosted.locator("[data-local-only]")).toContainText("세션별 표는 공유 스냅샷에 포함하지 않습니다");
  await expect(hosted.getByText("Manifest SHA-256 "+fixtures[0].anchor)).toBeVisible();
  // Aggregate exports stay; the per-session quality export is not offered.
  await hosted.locator(".export-menu summary").click();
  await expect(hosted.locator("[data-export=quality]")).toBeHidden();
  await expect(hosted.locator("#export-note")).toContainText("로컬 대시보드에서만");
  await hosted.locator(".export-menu summary").click();
  await visit("authorship","Authorship & Ownership");
  const sharedCsv=(await exported("csv",hosted)).toString();
  assert.match(sharedCsv,/PRE/);
  assert.doesNotMatch(sharedCsv,/synthetic-0\d|u0\d/);
  const sharedSummary=JSON.parse((await exported("summary",hosted)).toString());
  assert.deepEqual([sharedSummary.totals.complete,sharedSummary.shared.tier,sharedSummary.shared.built_at],[7,"aggregate",stamp.builtAt]);
  assert.equal(await hosted.evaluate(() => document.fonts.check('14px Pretendard','가나다') &&
    [...document.fonts].some(font=>font.family === "Pretendard" && font.status === "loaded")),true);
  // One read-only request per attempt, and one snapshot for every screen after it loads.
  assert.deepEqual(apiCalls,["wrong","outsider","wrong","early","outsider","busy","viewer"].map(name=>
    ({method:"GET",url:"/api/v1/research/dashboard",authorization:"Bearer member-"+name})));
  // Cohort switch on a snapshot with several cohorts.
  served = shared.copyright;
  await hosted.setViewportSize({width:1280,height:800});
  const cohorts = JSON.parse(shared.copyright.toString("utf8")).strata;
  assert.equal(cohorts.length,3);
  const viewerCalls = () => apiCalls.filter(call=>call.authorization === "Bearer member-viewer").length;
  await hosted.reload();
  await visit("team","팀 공동 개발·저작권 연구");
  const loads = viewerCalls();
  assert.equal(loads,2);
  for (const cohort of cohorts) {
    if (!await hosted.locator(".filters").getAttribute("open").then(value=>value !== null)) await hosted.locator(".filters summary").click();
    assert.deepEqual(await hosted.locator("[name=stratum] option").evaluateAll(list=>list.map(item=>item.getAttribute("value"))),["",...cohorts.map(row=>row.id)]);
    await hosted.locator("[name=stratum]").selectOption(cohort.id);
    await hosted.getByRole("button",{name:"적용",exact:true}).click();
    await expect(hosted.locator(".scope")).toContainText("비교 코호트 · "+cohort.label);
  }
  const preview = cohorts.find(row=>row.id.includes("seungwoo-rubric-copyright"));
  await visit("area?"+new URLSearchParams({area:"T04",stratum:preview.id}),"잠정 인정 범위 및 K1-K7");
  await expect(hosted.locator("[data-chart=teamGuide] .bar-row")).toHaveCount(2);
  await expect(hosted.locator("[data-chart=teamGuide] .withheld")).toContainText("2개");
  assert.equal(viewerCalls(),loads);
  served = shared.rubric;
  await hosted.reload();
  await visit("compare?"+new URLSearchParams({stratum:rubricSession.stratum}),"Human vs LLM");
  await expect(hosted.locator('[data-area="R07"] > header [data-state="VALIDATION_FAILED"]')).toHaveText("검증 실패");
  assert.doesNotMatch(await hosted.locator("main").innerText(),/synthetic-04|human_rubric_mismatch/);

  assert.deepEqual(unexpected,[]);
  assert.deepEqual(hostedErrors,[]);
  console.log("PASS: R01–R12 and T01–T05, Judge and copyright detail, empty/partial/failed states, CSV/JSON/PNG/PDF, Console, 1280×800 / 1440×900.");
  console.log("PASS: hosted /dash/ shell under the site CSP — token, 401/403/404/503/network states, shared aggregate banner, cohort and area only, no participant or session data.");
  await astryxScenarios();
} finally {
  await browser.close();
  await Promise.all([...servers,site].map(server=>new Promise<void>(reopen=>server.close(()=>reopen()))));
  fixtures.forEach(f=>f.dispose());
  rmSync(shell,{recursive:true,force:true});
  if (astryxHosted) rmSync(astryxHosted.dir,{recursive:true,force:true});
}

// The Astryx version (editor/apps/research-dashboard): same data and rules as the vanilla page.
// Local mode is the package's own out/ served by server.mts under /astryx/ (built here when
// missing); hosted mode is a build-hosted-astryx.mts build on the stand-in site above.
function localAstryxBuild(): string | null {
  if (existsSync(join(ASTRYX_OUT,"index.html"))) return null;
  console.log(`Astryx 버전 빌드가 없어 빌드합니다: pnpm --filter ${ASTRYX_PACKAGE} build`);
  const run = spawnSync("pnpm",["--filter",ASTRYX_PACKAGE,"build"],{cwd:new URL("../../editor/",import.meta.url),stdio:["ignore","inherit","inherit"]});
  if (run.status === 0 && existsSync(join(ASTRYX_OUT,"index.html"))) return null;
  return run.error ? run.error.message : `종료 코드 ${run.status ?? run.signal}`;
}
async function astryxScenarios() {
  const failed = localAstryxBuild();
  if (failed) {
    console.log(`SKIP: Astryx 버전 — 빌드가 없고 빌드도 실패했습니다(${failed}). editor에서 pnpm --filter ${ASTRYX_PACKAGE} build를 확인하세요.`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(),"dashboard-astryx-hosted-"));
  astryxHosted = {dir,types:{}};
  const localPage = readFileSync(join(ASTRYX_OUT,"index.html"),"utf8");
  const {info} = buildHostedAstryx(dir,stamp);
  astryxHosted.types = Object.fromEntries(Object.entries(info.files).map(([name,file])=>[name,file.content_type]));
  assert.equal(readFileSync(join(ASTRYX_OUT,"index.html"),"utf8"),localPage,"the hosted build leaves the local out/ alone");
  assert.equal(existsSync(new URL("../../editor/apps/research-dashboard/out-hosted/",import.meta.url)),false,"the hosted export folder is removed");

  const context = await browser.newContext({viewport:{width:1280,height:800},acceptDownloads:true});
  const local = await context.newPage();
  const localErrors:string[]=[];
  local.on("pageerror",error=>localErrors.push(error.message));
  local.on("console",msg=>{if(msg.type()==="error")localErrors.push(msg.text())});
  const base = url(0)+"astryx/";
  const fits = async (target=local) => assert.equal(await target.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
  const view = async (target:string,title:string,scenario=0) => {
    await local.goto(url(scenario)+"astryx/#"+target);
    await expect(local.getByRole("heading",{level:1,name:title,exact:true})).toBeVisible();
    await fits();
  };
  await view("compare?"+rubricQuery,"Human vs LLM",rubricScenario);
  await expect(local.locator('[data-area="R07"] [data-state="VALIDATION_FAILED"]:visible').first()).toHaveText("검증 실패");
  await view(rubricDetail,"세션 상세",rubricScenario);
  await expect(local.getByText("Judge 실행",{exact:true}).locator("xpath=following-sibling::dd[1]")).toHaveText("bedrock");
  await expect(local.getByText(/human_rubric_mismatch/)).toBeVisible();
  const first = await local.request.get(base);
  assert.equal(first.status(),200);
  assert.match(first.headers()["content-security-policy"],/script-src 'self' 'unsafe-inline'/);
  await local.goto(base);
  assert.equal(await local.locator('meta[name="dashboard-mode"]').getAttribute("content"),"local");
  await expect(local.getByRole("heading",{level:1,name:"Research Coverage",exact:true})).toBeVisible();
  await expect(local.getByText("합성 검증 자료",{exact:false}).first()).toBeVisible();
  // Every sidebar entry opens its page, by the hash like the vanilla page.
  const nav = local.getByRole("navigation");
  for (const [label,title] of [["Overview","Overview"],["Authorship & Ownership","Authorship & Ownership"],["Disclosure Experiment","Disclosure Experiment"],
    ["Human vs LLM","Human vs LLM"],["Writing Roles","Writing Roles & Human Contribution"],["Research Extensions","Research Extensions"],
    ["팀 공동 개발 · 저작권 연구","팀 공동 개발·저작권 연구"],["Participant Explorer","Participant Explorer"],["Data Quality & Audit","Data Quality & Audit"],
    ["Research Coverage","Research Coverage"]]) {
    await nav.getByRole("link",{name:label}).first().click();
    await expect(local.getByRole("heading",{level:1,name:title,exact:true})).toBeVisible();
    await fits();
  }
  await local.reload();
  await expect(local.getByRole("heading",{level:1,name:"Research Coverage",exact:true})).toBeVisible();
  await view("coverage","Research Coverage",1);
  await expect(local.getByText(/완료 0세션/).first()).toBeVisible();
  await view("area?area=R03","저자 주장과 소유감의 문턱");
  // A filter: one model narrows the Judge charts, as on the vanilla page.
  await view("compare","Human vs LLM");
  await local.getByText("필터와 비교 코호트",{exact:true}).click();
  await local.getByRole("combobox",{name:"모델",exact:true}).click();
  await local.getByRole("option",{name:"nova",exact:false}).first().click();
  await local.getByRole("button",{name:"적용",exact:true}).click();
  // The auto-chosen cohort is pinned on Apply, as the vanilla form submits its selected option.
  await expect.poll(()=>local.evaluate(()=>location.hash)).toMatch(/^#compare\?(?=.*stratum=)(?=.*model=nova)/);
  await expect(local.locator("[data-chart=judgeStatus]")).toContainText("nova");
  await expect(local.locator("[data-chart=judgeStatus]")).not.toContainText("deepseek");
  // An area the selector cannot show (a team area) is not kept hidden: Apply goes to coverage.
  await view("area?area=T04","잠정 인정 범위 및 K1-K7");
  // The panel stays open after the Apply above (as on the vanilla page).
  await expect(local.getByRole("button",{name:"적용",exact:true})).toBeVisible();
  await local.getByRole("button",{name:"적용",exact:true}).click();
  await expect.poll(()=>local.evaluate(()=>location.hash)).toMatch(/^#coverage(\?|$)/);
  await expect(local.getByRole("heading",{level:1,name:"Research Coverage",exact:true})).toBeVisible();
  // Session detail from the explorer.
  await view("explorer","Participant Explorer");
  await local.getByRole("link",{name:"synthetic-02",exact:true}).first().click();
  await expect(local.getByRole("heading",{level:1,name:"세션 상세",exact:true})).toBeVisible();
  await expect(local.getByRole("heading",{name:"세션 synthetic-02"})).toBeVisible();
  await fits();
  if (capture) await local.screenshot({path:join(capture,"16-astryx-local-detail.png"),animations:"disabled"});
  // Phone width: no page-wide horizontal scroll (wide tables scroll inside their own box).
  await local.setViewportSize({width:390,height:844});
  for (const [target,title] of [["coverage","Research Coverage"],["authorship","Authorship & Ownership"],["compare","Human vs LLM"],
    ["explorer","Participant Explorer"],["audit","Data Quality & Audit"],
    ["detail?"+new URLSearchParams({key:JSON.stringify(["u02","synthetic-02"])}),"세션 상세"]])
    await view(target,title);
  assert.equal((await local.request.get(url(0)+"astryx/nothing-here/")).status(),404);
  assert.deepEqual(localErrors,[]);
  // A view that throws while rendering keeps the shell, like vanilla render()'s catch.
  await local.setViewportSize({width:1280,height:800});
  const reportApi = (address:URL) => address.pathname === "/api/report";
  await local.route(reportApi,route=>route.fulfill({contentType:"application/json",
    body:JSON.stringify({source:{synthetic:true,integrity:"AVAILABLE"},labels:{},totals:{complete:1,participants:1,chapters:1},chosen:"",strata:[],options:{}})}));
  await local.goto(base+"#coverage");
  await expect(local.getByRole("alert").filter({hasText:"로컬 자료를 불러오지 못했습니다"})).toBeVisible();
  await local.unroute(reportApi);
  await local.getByRole("navigation").getByRole("link",{name:"Overview"}).first().click();
  await expect(local.getByRole("heading",{level:1,name:"Overview",exact:true})).toBeVisible();
  console.log("PASS: Astryx /astryx/ (local) — page titles, sidebar, model filter, pinned cohort, unmatched area, session detail, render error kept in the shell, 1280 and 390 widths without horizontal overflow, no console errors.");

  // Hosted mode under /dash/astryx/ on the stand-in site, against the same snapshot API.
  served = shared.rich;
  const entry = dash.replace(/\/dash\/index\.html$/,"/dash/astryx/index.html");
  const hosted = await (await browser.newContext({viewport:{width:1280,height:800},acceptDownloads:true})).newPage();
  const hostedErrors:string[]=[];
  hosted.on("pageerror",error=>hostedErrors.push(error.message));
  hosted.on("console",msg=>{if(msg.type()==="error" && !/^Failed to load resource/.test(msg.text()))hostedErrors.push(msg.text())});
  const calls = apiCalls.length;
  const tokenInput = () => hosted.getByLabel("접속 토큰");
  const open = async (token:string) => {
    await tokenInput().fill(token);
    await hosted.getByRole("button",{name:"열기",exact:true}).click();
  };
  const stored = () => hosted.evaluate(()=>localStorage.getItem("cowrite:token"));
  await hosted.goto(entry);
  assert.equal(await hosted.locator('meta[name="dashboard-mode"]').getAttribute("content"),"hosted");
  await expect(hosted.getByText("파일럿 접속 토큰을 입력하세요",{exact:false})).toBeVisible();
  assert.equal(apiCalls.length,calls);
  await open("member-wrong");
  await expect(hosted.getByText("토큰이 올바르지 않거나 만료되었습니다",{exact:false})).toBeVisible();
  await open("member-outsider");
  await expect(hosted.getByText("이 계정은 연구 대시보드를 볼 수 없습니다",{exact:false})).toBeVisible();
  assert.equal(await stored(),"member-outsider");
  await hosted.getByRole("button",{name:"다른 토큰으로 열기"}).click();
  await expect(hosted.getByText("이 탭에서만 쓰고 저장하지 않습니다",{exact:false})).toBeVisible();
  await open("member-early");
  await expect(hosted.getByText("아직 공유된 스냅샷이 없습니다",{exact:false}).first()).toBeVisible();
  assert.equal(await stored(),"member-outsider");
  await hosted.evaluate(()=>localStorage.setItem("cowrite:token","member-viewer"));
  await hosted.route("**/api/v1/research/dashboard",route=>route.abort());
  await hosted.reload();
  await expect(hosted.getByText("서버에 연결하지 못했습니다",{exact:false})).toBeVisible();
  await hosted.unroute("**/api/v1/research/dashboard");
  await hosted.getByRole("button",{name:"다시 시도"}).click();
  await expect(hosted.getByRole("heading",{level:1,name:"Research Coverage",exact:true})).toBeVisible();
  await expect(hosted.getByText("공유용 집계 스냅샷",{exact:false}).first()).toBeVisible();
  await expect(hosted.getByText(fixtures[0].anchor.slice(0,12),{exact:false}).first()).toBeVisible();
  await fits(hosted);
  if (capture) await hosted.screenshot({path:join(capture,"17-astryx-hosted-shared-snapshot.png"),animations:"disabled"});
  // Only the cohort and the area can be switched.
  await hosted.getByText("필터와 비교 코호트",{exact:true}).click();
  // Two pickers (a Selector with search is a plain button that opens a listbox).
  const form = hosted.getByRole("form",{name:"필터와 비교 코호트"});
  await expect(form.locator("[aria-haspopup]")).toHaveCount(2);
  await expect(form.getByText("비교 코호트",{exact:true})).toBeVisible();
  await expect(form.getByText("연구 영역",{exact:true})).toBeVisible();
  await expect(form.getByText("모델",{exact:true})).toHaveCount(0);
  await expect(hosted.getByText("공유 스냅샷에서는 비교 코호트와 연구 영역만 바꿀 수 있습니다",{exact:false})).toBeVisible();
  for (const [target,title] of [["overview","Overview"],["authorship","Authorship & Ownership"],["team","팀 공동 개발·저작권 연구"],
    ["explorer","Participant Explorer"],["audit","Data Quality & Audit"],
    ["detail?"+new URLSearchParams({key:JSON.stringify(["u02","synthetic-02"])}),"세션 상세"]]) {
    await hosted.goto(entry+"#"+target);
    await expect(hosted.getByRole("heading",{level:1,name:title,exact:true})).toBeVisible();
    await fits(hosted);
    assert.doesNotMatch(await hosted.locator("body").innerText(),/synthetic-0\d|\bu0\d\b|synthetic-author|new-preview|old-v4|new-v5/);
  }
  served = shared.rubric;
  await hosted.goto(entry+"?fixture=rubric#compare?"+new URLSearchParams({stratum:rubricSession.stratum}));
  await expect(hosted.getByRole("heading",{name:"Human vs LLM",exact:true})).toBeVisible();
  await expect(hosted.locator('[data-area="R07"] [data-state="VALIDATION_FAILED"]:visible').first()).toHaveText("검증 실패");
  assert.doesNotMatch(await hosted.locator("body").innerText(),/synthetic-04|human_rubric_mismatch/);
  await hosted.goto(entry+"#explorer");
  await expect(hosted.getByText("팀장 PC의 로컬 대시보드에서만 볼 수 있습니다",{exact:false}).first()).toBeVisible();
  await hosted.setViewportSize({width:390,height:844});
  await hosted.goto(entry+"#coverage");
  await expect(hosted.getByRole("heading",{level:1,name:"Research Coverage",exact:true})).toBeVisible();
  await fits(hosted);
  assert.deepEqual(apiCalls.slice(calls).map(call=>call.authorization),
    ["wrong","outsider","early","viewer",...apiCalls.slice(calls+4).map(()=>"viewer")].map(name=>"Bearer member-"+name));
  assert.ok(apiCalls.slice(calls).every(call=>call.method === "GET" && call.url === "/api/v1/research/dashboard"));
  assert.deepEqual(astryxUnexpected,[]);
  assert.deepEqual(hostedErrors,[]);
  console.log("PASS: Astryx /dash/astryx/ (hosted) under the site CSP — token, 401/403/404/network states, tab-only token, shared aggregate banner, cohort and area only, no participant or session data, 1280 and 390 widths.");
}
