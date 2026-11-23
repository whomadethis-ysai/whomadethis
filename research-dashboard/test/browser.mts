import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { once } from "node:events";
import { loadDataset } from "../dataset.mts";
import { dashboardServer } from "../server.mts";
import { anchorFor, changeRepeatAssignment, copyrightFixture, fixture } from "./fixtures.mts";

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
const servers = data.map(d=>dashboardServer(d).listen(0,"127.0.0.1"));
await Promise.all(servers.map(server=>once(server,"listening")));
const url = (i: number) => {
  const address = servers[i].address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}/`;
};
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
async function shot(name:string){
  if(!capture)return;
  const path=join(capture,name+".png");
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path,animations:"disabled"});
  const png=readFileSync(path);
  assert.equal(png.readUInt32BE(16),1440);
  assert.equal(png.readUInt32BE(20),900);
}
async function exported(key:string){
  await page.locator(".export-menu summary").click();
  const event=page.waitForEvent("download");
  await page.locator(`[data-export=${key}]`).click();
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
  const pageFont = await page.evaluate(() => document.fonts.check('14px Pretendard','가나다') &&
    [...document.fonts].some(font=>font.family === "Pretendard" && font.status === "loaded"));
  assert.equal(pageFont,true);
  const denied=await page.request.get(url(0)+"api/report",{headers:{"Sec-Fetch-Site":"cross-site"}});
  assert.equal(denied.status(),403);
  assert.deepEqual(errors,[]);
  console.log("PASS: R01–R12 and T01–T05, Judge and copyright detail, empty/partial/failed states, CSV/JSON/PNG/PDF, Console, 1280×800 / 1440×900.");
} finally {
  await browser.close();
  await Promise.all(servers.map(server=>new Promise<void>(reopen=>server.close(()=>reopen()))));
  fixtures.forEach(f=>f.dispose());
}
