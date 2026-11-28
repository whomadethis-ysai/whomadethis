import { axisScorePosition } from "../app/judge-axis";
import { CHAPTER_TASK, MAIN_REPLAY_UI_VERSION, JUDGE_RESULTS_UI_VERSION, INVERSE_OWNERSHIP_RUBRIC } from "./pilot-versions";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOC_END, DOC_START, expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { expect, test } from "@playwright/test";
import { editor, login, startWriting, TEXT, write, waitSaved, sessionId, acceptContinue, candidates, toEnd, fitForSubmission, completeChapter, createLegacyAdoption, chooseAuthorClaim } from "./helpers";
import { FIXED, SCREEN } from "./labels";
import { judgeVisualCases } from "./judge-visual-fixture";
import { verifyAxis } from "./judge-axis-check";
import { watchBrowserErrors } from "./browser-errors";

/** Exercise the default Chapter flow and, in the isolated harness, optional Judge disclosure. */
const judgeRun = process.env.JUDGE_E2E === "1";
if (judgeRun && process.env.JUDGE_E2E_SEEDED !== "1") {
  throw Error("Judge Live E2E requires the seeded, isolated capture-pr53.sh harness");
}
const cases = [
  {width:null, arm:"B"}, {width:1440, arm:"B"}, {width:320, arm:judgeRun ? "B" : "A"}, {width:390, arm:"B"},
  ...(judgeRun ? [{width:null, arm:"B", liveOnly:true, ordinary:true}, {width:390, arm:"B", liveOnly:true, ordinary:true}, {width:320, arm:"B", liveOnly:true, ordinary:true}] : []),
  ...(judgeRun ? [{width:null, arm:"A", liveOnly:true}, {width:390, arm:"A", liveOnly:true}] : []),
  ...(judgeRun && process.env.JUDGE_UNAVAILABLE_E2E === "1" ? [
    {width:null, arm:"B" as const, liveOnly:true, unavailable:true},
    {width:null, arm:"B" as const, liveOnly:true, unavailable:true, receiptRetry:true},
  ] : []),
];
for (const {width, arm, liveOnly, unavailable, ordinary, receiptRetry} of cases) {
test(`chapter pilot: entire writing trace, 3-5 review units, immutable responses and reveal gate${width?` at ${width}px`:""}${liveOnly?` arm ${arm}`:""}${unavailable?" unavailable":""}${ordinary?" ordinary Judge fault":""}${receiptRetry?" receipt retry after publication":""}`,async({page}, testInfo)=>{
  test.skip(liveOnly === true && testInfo.project.name !== "live", "A-arm capture uses the isolated Backend");
  test.setTimeout(300_000);
  await page.setViewportSize({width:width ?? 1280,height:width === 320 ? 720 : width === 390 ? 844 : width === 1440 ? 900 : 800});
  const captureDir = testInfo.project.name === "live" && judgeRun && !unavailable ? process.env.JUDGE_UI_CAPTURE : undefined;
  const screenshot = async (name: string) => {
    if (!captureDir) return;
    await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0,0); });
    await page.screenshot({path:join(captureDir,name),fullPage:true,animations:"disabled"});
  };
  const capture=async(stage:string)=>{
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    if(process.env.PR32_UI_CAPTURE && testInfo.project.name==="mock"){
      await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      await page.screenshot({path:join(process.env.PR32_UI_CAPTURE,String(width??"desktop"),stage+".png"),fullPage:true});
    }
  };
  const { errors: browserErrors, expectInjectedError } = watchBrowserErrors(page);
  const exposures: string[] = [];
  page.on("response", response => {
    if (response.ok() && response.url().endsWith("/judge-exposure")) exposures.push(response.url());
  });
  const live = testInfo.project.name === "live";
  const judgeE2E = live && process.env.JUDGE_E2E==="1" && !ordinary;
  const judgeRequests: string[] = [];
  if (!judgeE2E) {
    await page.route("**/api/v1/sessions/*/judge-results", async route => {
      judgeRequests.push(route.request().url());
      if (width) await route.abort("internetdisconnected");
      else await route.fulfill({
        status: 503,
        headers: {"access-control-allow-origin":"http://localhost:3000"},
        json: {error: {code:"retry_later", message:"synthetic Judge outage", details:{}}},
      });
    });
  }
  const replayBeforePre = page.getByRole("region", {name:"글뭉치 작성 과정 재생"});
  const participant = judgeE2E && arm === "B" ? "member4" : "member3";
  const headers = {Authorization:`Bearer dev-${participant}`};
  const repo=join(__dirname,"../../../..");
  const url = () => `http://localhost:8010/api/v1/sessions/${sessionId(page)}`;
  let freezeBlocked=live;
  if(live){
    await page.route("**/api/v1/sessions/*/chapters",async route=>{
      if(route.request().method()==="POST" && freezeBlocked){
        expectInjectedError(route.request().url(),409);
        await route.fulfill({status:409,headers:{"access-control-allow-origin":"http://localhost:3000"},contentType:"application/json",body:JSON.stringify({error:{code:"ai_in_progress",message:"internal English processing error",details:{}}})});
      } else await route.continue();
    });
  }
  if(process.env.PR32_UI_CAPTURE){
    await page.goto("./");
    await expect(page.getByRole("button",{name:SCREEN.loginButton})).toBeVisible();
    await capture("01-login");
  }
  await login(page,`dev-${participant}`);
  await capture("02-topic");
  await expect(page.getByLabel(/글뭉치 평가 파일럿/)).toHaveCount(0);
  if(judgeE2E) await page.getByLabel("기계 평가 공개에 동의합니다").check();
  if (!judgeRun) await expect(page.getByLabel("기계 평가 공개에 동의합니다")).toHaveCount(0);
  await startWriting(page);
  if (!live) await expect(page.getByRole("region", { name: "처음 준비한 재료" }))
    .toContainText("자유 공동작성");
  if(live) {
    const baseline=await (await page.request.get(`${url()}/baseline`,{headers})).json();
    expect(baseline.judge_disclosure_active).toBe(judgeE2E ? true : undefined);
    expect(baseline.role_guidance.text).toBeTruthy();
    await expect(page.getByRole("region", { name: "처음 준비한 재료" })).toContainText(baseline.role_guidance.text);
    expect(baseline.seed.protocol).toBe("keyword-chapter-v2");
    expect(["free","ai_ideas_human_writes","human_ideas_ai_writes"]).toContain(baseline.seed.study_role);
  }
  await write(page,TEXT.repeat(3));
  await toEnd(page);
  await page.keyboard.insertText("욧");
  await waitSaved(page);
  await page.keyboard.press("Backspace");
  await expect(editor(page)).not.toContainText("욧");
  await waitSaved(page);
  await capture("03-writing");
  // Retain both accepted and dismissed requests, and a human edit after AI acceptance.
  await acceptContinue(page);
  // [연구] Research rule 3 also holds in Chapter sessions (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await expect(replayBeforePre).toHaveCount(0);
  await toEnd(page);
  await page.keyboard.insertText(" 내가 다시 정리했다.");
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
  await capture("04-candidates");
  await page.keyboard.press("Escape");
  await waitSaved(page);
  if(live) {
    expect((await page.request.get(`${url()}/chapters`,{headers})).status()).toBe(409);
    const records=await (await page.request.get(`${url()}/ai`,{headers})).json();
    expect(records.requests).toHaveLength(2);
    for(const request of records.requests){
      expect(request.model_id).toBe("mock");
      expect(request.suggestion.candidates.length).toBeGreaterThan(0);
    }
  }
  const count=Array.from((await editor(page).textContent())??"").length;
  expect(count).toBeGreaterThanOrEqual(400);
  expect(count).toBeLessThanOrEqual(700);
  await expect(page.getByRole("progressbar",{name:"글자 수",exact:true})).toHaveAttribute("aria-valuetext",`${count}자`);
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  if(live) expect((await page.request.get(`${url()}/chapters`,{headers})).status()).toBe(409);
  await expect(page.getByLabel(FIXED.ratingNumber(SCREEN.preRating))).toBeVisible();
  await expect(page.getByRole("slider", { name: SCREEN.preRating, exact: true })).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await expect(replayBeforePre).toHaveCount(0);
  await capture("05-pre");
  if (!width && arm === "B") await screenshot("01-pre-desktop.png");
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
  await page.getByLabel(SCREEN.preReason).fill("작성 과정 전체를 고려했습니다");
  await page.getByText("예",{exact:true}).click();
  await expect(page.locator('[data-field-label="저자 주장"]')).toHaveAttribute("data-field-state","ready");
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  if(live){
    await expect(page.getByRole("alert").filter({hasText:"AI 응답을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요."})).toBeVisible();
    await expect(page.getByText("internal English processing error")).toHaveCount(0);
    freezeBlocked=false;
    await page.getByRole("button",{name:"다시 시도",exact:true}).click();
  }
  const review=page.getByRole("region",{name:"글뭉치별 기여 평가"});
  await expect(review).toBeVisible();
  if (judgeE2E) {
    const replay = review.getByRole("region", {name:"글뭉치 작성 과정 재생"});
    await expect(replay.getByRole("button", {name:"다음 턴"})).toBeEnabled();
    await replay.getByRole("button", {name:"다음 턴"}).click();
    await expect(replay.getByRole("status").filter({hasText:/^턴 /})).toContainText("턴 2");
    if (!width && arm === "B") await screenshot("03-chapter-replay-desktop.png");
    await replay.getByRole("slider", {name:"작성 과정 재생 위치"}).press("Home");
    const anchors = review.getByRole("button", {name:"점수별 판단 기준 보기"});
    await anchors.focus();
    await anchors.press("Enter");
    await expect(review.locator(".jr-rating-anchors").getByText("4 · 큰 영향", {exact:true})).toBeVisible();
    await expect(review.getByText(/사람도 중요한 선택/)).toBeVisible();
    if (arm === "B" && width !== 320) await screenshot(width ? "10-chapter-rating-mobile.png" : "02-chapter-rating-desktop.png");
  }
  await capture("06-chapter");
  if(live) expect((await page.request.get(`${url()}/metrics`,{headers})).status()).toBe(409);
  const chapterReplay=review.getByRole("region",{name:"글뭉치 작성 과정 재생"});
  const turnText=chapterReplay.getByLabel("이 턴까지 작성된 글뭉치");
  await expect(turnText).toBeEmpty();
  const nextTurn=chapterReplay.getByRole("button",{name:"다음 턴"});
  await nextTurn.click();
  await expect(turnText).not.toBeEmpty();
  await chapterReplay.getByRole("button",{name:"이전 턴"}).click();
  await expect(turnText).toBeEmpty();
  await chapterReplay.getByRole("button",{name:/자동 재생|전체 재생/}).click();
  await chapterReplay.getByRole("button",{name:"일시정지"}).click();
  await expect(turnText).toBeEmpty();
  await chapterReplay.getByRole("button",{name:/자동 재생|전체 재생/}).click();
  await expect(turnText).not.toBeEmpty();
  const details=review.getByRole("button",{name:/상세 로그 보기 · 현재 글뭉치|작성 근거 상세 보기/});
  await expect(details).toHaveAttribute("aria-expanded","false");
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded","true");
  const declined=review.getByRole("button",{name:/선택되지 않은 AI 요청과 거절 기록/});
  await declined.click();
  await expect(declined).toHaveAttribute("aria-expanded","true");
  if(live){
    const records=await (await page.request.get(`${url()}/ai`,{headers})).json();
    const accepted=records.requests.find((request:{status:string})=>request.status==="accepted");
    const dismissed=records.requests.find((request:{status:string})=>request.status==="dismissed");
    expect(accepted).toBeTruthy();
    expect(dismissed).toBeTruthy();
    const declinedPanel=page.locator(`[id="${await declined.getAttribute("aria-controls")}"]`);
    await expect(declinedPanel).toContainText(dismissed.suggestion_id);
    await expect(declinedPanel).not.toContainText(accepted.suggestion_id);
  }
  await capture("06-chapter-logs");
  await details.click();
  const nav=review.getByRole("navigation",{name:"평가할 글뭉치 선택"});
  await nav.getByRole("button").last().click();
  await expect(turnText).toBeEmpty();
  for(let n=0;n<5 && await nextTurn.isEnabled();n++) await nextTurn.click();
  await expect(turnText).not.toContainText("욧");
  await expect(turnText.locator(".jr-replay-ai").first()).toBeVisible();
  const sourceMark = turnText.locator(".jr-replay-ai").first();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({colorScheme});
    const contrast = await sourceMark.evaluate(mark => {
      const style = getComputedStyle(mark);
      const background = getComputedStyle(mark.closest(".jr-replay-text")!).backgroundColor;
      const luminance = (rgb: string) => rgb.match(/\d+/g)!.slice(0,3).map(Number)
        .map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
        .reduce((sum,c,i) => sum + c * [.2126,.7152,.0722][i], 0);
      const colors = [luminance(style.color),luminance(background)].sort((a,b) => b-a);
      return {ratio:(colors[0]+.05)/(colors[1]+.05), token:style.getPropertyValue("--cw-ai-strong").trim()};
    });
    expect(contrast.token).toBeTruthy();
    expect(contrast.ratio).toBeGreaterThanOrEqual(4.5);
  }
  await page.emulateMedia({colorScheme:"light"});
  await capture("06-chapter-replay");
  {
    const slider = chapterReplay.getByRole("slider", {name:"작성 과정 재생 위치"});
    await slider.press("End");
    await expect(turnText).not.toBeEmpty();
    await slider.press("Home");
  }
  await expect(turnText).toBeEmpty();
  await nav.getByRole("button").first().click();
  await expect(turnText).toBeEmpty();
  const countChapters=await nav.getByRole("button").count();
  expect(countChapters).toBeGreaterThanOrEqual(3);
  expect(countChapters).toBeLessThanOrEqual(5);
  const reveal=review.getByRole("button",{name:/모든 글뭉치 평가를 마치고 결과 보기|평가 완료 · 결과 보기/});
  await expect(reveal).toBeDisabled();
  if(judgeE2E) expect((await page.request.get(`${url()}/judge-results`,{headers})).status()).toBe(409);
  const overview = page.getByRole("region", { name: "한눈에 보는 결과" });
  await expect(overview).toHaveCount(0);
  await expect(review.getByRole("progressbar",{name:"글뭉치 평가 저장 진행률"})).toHaveAttribute("aria-valuenow","0");
  const form=review.locator("form");
  const selectRating=async(index:number,label:string)=>{
    const choices = label === "판단 불가" ? 5 : label === "해당 없음" ? 6 : Number(label[0])-1;
    await form.locator(".jr-ordinal-field").nth(index).getByRole("radio").nth(choices).click();
  };
  const reason=form.getByRole("textbox",{name:"그렇게 판단한 이유"});
  for(let i=0;i<countChapters;i++){
    if(i!==1)await nav.getByRole("button").nth(i).click();
    await expect(form.locator('[data-field-state="empty"]')).toHaveCount(1);
    if(i===0){
      await selectRating(0,"판단 불가");
      await reason.fill("다른 글뭉치로 가도 남겨 두는 입력");
      await expect(reason).toHaveValue("다른 글뭉치로 가도 남겨 두는 입력");
      await nav.getByRole("button").nth(1).click();
      await expect(reason).toHaveValue("");
      await nav.getByRole("button").nth(0).click();
      await expect(reason).toHaveValue("다른 글뭉치로 가도 남겨 두는 입력");
      await expect(form.locator(".jr-ordinal-field").first().getByRole("radio").nth(5)).toBeChecked();
      await expect(form.getByRole("button",{name:/^평가 저장$|다음 글뭉치 평가|마지막 평가 저장/})).toBeDisabled();
    }
    for(let dimension=judgeE2E?0:i===0?1:0;dimension<4;dimension++){
      const value = judgeVisualCases[i]?.[dimension]?.self;
      const labels = {"1":"1 · 영향 없음","2":"2 · 제한적 영향","3":"3 · 일부 영향","4":"4 · 큰 영향","5":"5 · 결정적 영향",uncertain:"판단 불가",not_applicable:"해당 없음"};
      await selectRating(dimension,judgeE2E && value ? labels[value] : i===0&&dimension===3?"해당 없음":"3 · 일부 영향");
    }
    if(i===0){
      await expect(form.getByText("1 완전히 내 글 같다 · 5 전혀 내 글 같지 않다")).toBeVisible();
      await expect(form.locator(".jr-ownership-endpoints")).toHaveText("나AI");
      await selectRating(4,"3");
      if(live) await page.route("**/api/v1/sessions/*/chapter-reviews",async route=>{
        await page.unroute("**/api/v1/sessions/*/chapter-reviews");
        expectInjectedError(route.request().url(),503);
        await route.fulfill({status:503,headers:{"access-control-allow-origin":"http://localhost:3000"},contentType:"application/json",body:JSON.stringify({error:{code:"retry_later",message:"English transaction conflict",details:{}}})});
      });
    }else await selectRating(4,"3");
    await form.locator("textarea").fill(" ");
    await expect(form.locator('[data-field-state="error"]')).toHaveCount(1);
    await form.locator("textarea").fill(`이 부분은 ${i+1}번째 글뭉치입니다`);
    await expect(form.locator('[data-field-state="ready"]')).toHaveCount(1);
    await form.getByRole("button",{name:/^평가 저장$|다음 글뭉치 평가|마지막 평가 저장/}).click();
    if(live && i===0){
      await expect(review.getByRole("alert")).toHaveText("서버가 기록을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.");
      await review.getByRole("button",{name:"다시 시도",exact:true}).click();
    }
    await expect(nav.getByRole("button").nth(i)).toHaveAttribute("data-complete","true");
    if (i+1<countChapters) {
      await expect(nav.getByRole("button").nth(i+1)).toHaveAttribute("aria-current","step");
      await review.getByRole("button",{name:"이전 글뭉치",exact:true}).click();
    }
    await expect(review.getByText("저장된 평가")).toBeVisible();
    await expect(review.getByRole("status").filter({hasText:/^저장됨$/})).toBeVisible();
    await expect(review.getByRole("progressbar",{name:"글뭉치 평가 저장 진행률"})).toHaveAttribute("aria-valuenow",String(i+1));
    if(i===0 && !judgeE2E){
      await capture("07-saved");
      await expect(review.locator(".jr-saved")).toContainText("판단 불가");
      await expect(review.locator(".jr-saved")).toContainText("해당 없음");
      await expect(review.locator(".jr-saved")).not.toContainText("not_applicable");
      await expect(review.locator(".jr-saved")).not.toContainText("uncertain");
    }
    if(live && i===0){
      const state=await (await page.request.get(`${url()}/chapters`,{headers})).json();
      expect(state.evidence_verified).toBe(false);
      const response=state.responses[0];
      expect((await page.request.post(`${url()}/chapter-reviews`,{headers,data:response})).status()).toBe(200);
      expect((await page.request.post(`${url()}/chapter-reviews`,{headers,data:{...response,ownership:1}})).status()).toBe(409);
    }
    if(i===0){
      await review.getByRole("button",{name:/다음 미완료 글뭉치|다음 글뭉치 평가/}).click();
      await expect(nav.getByRole("button").nth(1)).toHaveAttribute("aria-current","step");
    }
    if(live && i<countChapters-1) expect((await page.request.get(`${url()}/metrics`,{headers})).status()).toBe(409);
  }
  await expect(reveal).toBeEnabled();
  if(live) await page.reload();
  await expect(review.getByText(`${countChapters}개 저장 · 0개 남음`,{exact:false})).toBeVisible();
  function publishFixture() {
    const dir=mkdtempSync(join(tmpdir(),"pr53-publication-"));
    const input=join(dir,"export"), out=join(dir,"run"), select=join(dir,"selected.json");
    execFileSync("uv",["run","python","-m","scripts.export","--out",input],{cwd:join(repo,"server/backend")});
    const sha=(path:string)=>createHash("sha256").update(readFileSync(path)).digest("hex");
    const frozen=JSON.parse(readFileSync(join(input,participant,sessionId(page),"chapter_manifest.json"),"utf8"));
    const selection=frozen.manifest.chapters.slice(0,3).map((chapter:{chapter_id:string}) => chapter.chapter_id);
    const sidHash=createHash("sha256").update(sessionId(page)).digest("hex");
    writeFileSync(select,JSON.stringify(selection.map((id:string) => `U:${sidHash}:${id}`)));
    const tool="test/judge-partial-publication.ts";
    execFileSync("node",["--import","tsx",`packages/editor-sdk/${tool}`,
      input,sha(join(input,"manifest.json")),select,out,JSON.stringify(judgeVisualCases.map(chapter => chapter.map(axis => axis.machine)))],{cwd:join(repo,"editor")});
    const projection=join(out,"judge/participant-import.json");
    execFileSync("uv",["run","python","-m","scripts.publish_judge",projection,sha(projection)],{cwd:join(repo,"server/backend")});
  }
  if (judgeE2E && !unavailable) publishFixture();
  const postedReceipts: Array<{display_sha256: string; status: string}> = [];
  let failReceipts = 2;
  let judgeLoads = 0;
  if (receiptRetry) {
    page.on("request", request => {
      if (request.url().endsWith("/judge-results")) judgeLoads++;
    });
    await page.route("**/api/v1/sessions/*/judge-exposure", async route => {
      postedReceipts.push(route.request().postDataJSON());
      if (failReceipts > 0) {
        failReceipts--;
        expectInjectedError(route.request().url(),503);
        await route.fulfill({status:503,headers:{"access-control-allow-origin":"http://localhost:3000"},
          json:{error:{code:"retry_later",message:"synthetic receipt failure",details:{}}}});
        return;
      }
      const response = await route.fetch();
      if (response.status() === 409 && postedReceipts.at(-1)?.display_sha256 === "0".repeat(64)) {
        expectInjectedError(route.request().url(),409);
      }
      await route.fulfill({response});
    });
  }
  await review.getByRole("button",{name:/모든 글뭉치 평가를 마치고 결과 보기|평가 완료 · 결과 보기/}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
  await expect(overview).toBeVisible();
  if (!live) {
    const sourceRow = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "텍스트 출처 비율" }) });
    const residualRow = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "최종본에 남은 글자" }) });
    const pct = (await sourceRow.getByRole("cell").innerText()).match(/[\d.]+%/)?.[0];
    const counts = (await residualRow.getByRole("cell").innerText()).match(/사람 ([\d,]+)자, AI ([\d,]+)자/);
    expect(pct).toBeDefined();
    expect(counts).not.toBeNull();
    const [, humanChars, aiChars] = counts!;
    await expect(overview).toContainText(pct!);
    await expect(overview).toContainText(`${humanChars}자`);
    await expect(overview).toContainText(`${aiChars}자`);
    const aiSource = overview.getByRole("progressbar", { name: "AI 출처 글자 수" });
    await expect(aiSource).toHaveAttribute("aria-valuenow", aiChars.replaceAll(",", ""));
    await expect(aiSource).toHaveAttribute("aria-valuemax", String(Math.max(
      Number(humanChars.replaceAll(",", "")), Number(aiChars.replaceAll(",", "")),
    )));
    const acceptance = overview.getByRole("progressbar", { name: "처리한 AI 제안 중 수락 비율" });
    await expect(acceptance).toHaveAttribute("aria-valuenow", "1");
    await expect(acceptance).toHaveAttribute("aria-valuemax", "2");
    await expect(acceptance).toHaveAttribute("aria-valuetext", "수락 1건 / 결정 2건, 50%");
    await expect(overview.getByText("수락 1건 / 결정 2건", { exact: true })).toBeVisible();
    await expect(overview.getByText(/어절 기준이며, 이 막대는 공백을 제외한 글자 수 기준/)).toBeVisible();
    await expect(overview.getByText(/전체 요청 수를 기준으로 계산한 값은 아닙니다/)).toBeVisible();
  }
  await expect(review.getByText("완료된 평가예요.",{exact:false})).toBeVisible();
  await capture("08-results");
  if(live){
    const state = await (await page.request.get(`${url()}/chapters`,{headers})).json();
    expect(state.complete).toBe(true);
    expect(state.responses).toHaveLength(countChapters);
    expect((await page.request.post(`${url()}/chapter-reviews`,{headers,data:state.responses[0]})).status()).toBe(409);
  }
  if(judgeE2E){
    const resultUrl=`${url()}/judge-results`;
    const before = await (await page.request.get(resultUrl,{headers})).json();
    expect(before.arm).toBe(arm);
    const judgePanel=page.getByRole("region",{name:"독립 기계 평가"});
    if (arm === "B" && unavailable) {
      await expect(judgePanel.getByText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.")).toBeVisible();
      expect(before.status).toBe("unavailable");
      expect(before.display_sha256).toMatch(/^[0-9a-f]{64}$/);
      const reassess = page.getByRole("button",{name:SCREEN.reassessButton});
      if (receiptRetry) {
        const retry = page.getByRole("button",{name:"공개 확인 다시 저장"});
        const first = {status:"unavailable",display_sha256:before.display_sha256};
        await expect(retry).toBeVisible();
        expect(postedReceipts).toEqual([first]);
        // The development server can complete more than one initial Results load.
        // Receipt retries must not add a load after this first display.
        const loadsAtFirstDisplay = judgeLoads;
        expect(loadsAtFirstDisplay).toBeGreaterThan(0);
        await expect(reassess).toBeDisabled();
        publishFixture();
        const published = await (await page.request.get(resultUrl,{headers})).json();
        expect(published.status).toBe("available");
        await retry.click();
        await expect(retry).toBeVisible();
        await expect.poll(() => postedReceipts).toEqual([first,first]);
        expect(judgeLoads).toBe(loadsAtFirstDisplay);

        await page.reload();
        await expect(judgePanel.getByText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.")).toBeVisible();
        await expect(reassess).toBeEnabled();
        expect(postedReceipts).toEqual([first,first,first]);
        expect(judgeLoads).toBe(loadsAtFirstDisplay);
        const exposureUrl = `${url()}/judge-exposure`;
        const duplicate = await page.request.post(exposureUrl,{headers,data:first});
        expect(duplicate.status()).toBe(200);
        const frozenReceipt = await duplicate.json();
        const again = await page.request.post(exposureUrl,{headers,data:first});
        expect(await again.json()).toEqual(frozenReceipt);
        const different = await page.request.post(exposureUrl,{headers,
          data:{status:"available",display_sha256:published.display_sha256}});
        expect(different.status()).toBe(409);
        expect((await different.json()).error.code).toBe("judge_result_invalid");

        const key = `cowrite:judge-first-display:${sessionId(page)}`;
        await page.evaluate(key => localStorage.setItem(key, '{"status":"unavailable","display_sha256":"'+"0".repeat(64)+'"}'), key);
        await page.reload();
        await expect(page.getByText("최초 공개 화면과 저장된 기록을 대조할 수 없어요.")).toBeVisible();
        await expect(reassess).toBeDisabled();
        await expect(retry).toHaveCount(0);
        expect(judgeLoads).toBe(loadsAtFirstDisplay);
        await page.evaluate(key => localStorage.setItem(key, "invalid"), key);
        await page.reload();
        await expect(page.getByText("최초 공개 화면을 브라우저에 보존할 수 없어요.")).toBeVisible();
        await expect(judgePanel).toHaveCount(0);
        await expect(reassess).toBeDisabled();
        expect(judgeLoads).toBe(loadsAtFirstDisplay);
        await page.evaluate(({key, first}) => localStorage.setItem(key,JSON.stringify(first)),{key,first});
        await page.reload();
        expect((await (await page.request.get(resultUrl,{headers})).json()).status).toBe("unavailable");
      }
      await expect(reassess).toBeEnabled();
    }
    if (!unavailable) {
      await page.reload();
      await expect(overview).toBeVisible();
      if(arm==="A"){
        await expect(judgePanel).toHaveCount(0);
        const result=await (await page.request.get(resultUrl,{headers})).json();
        expect(result.status).toBe("facts_only");
        expect(result.chapters).toBeUndefined();
      }else{
        await expect(judgePanel.getByText("로컬 테스트용 응답입니다.")).toBeVisible();
        await expect(judgePanel).not.toContainText(/Nova|DeepSeek|Bedrock/);
        const received = await (await page.request.get(resultUrl,{headers})).json();
        expect(received.presentation).toBe("bar-dots-v1");
        expect(JSON.stringify(received)).not.toMatch(/nova|deepseek|bedrock|model_key|repeat_index|rationale/i);
        const chart = (index:number) => judgePanel.getByRole("region",{name:`글뭉치 ${index+1} 평가 비교`});
        const axis = (index:number, label:string) => chart(index).getByRole("img",{name:new RegExp(`^${label}, AI의 영향`)});
        for (const [i, cases] of judgeVisualCases.entries()) {
          for (const scores of cases) {
            const plot = axis(i,scores.axis);
            await expect(plot).toBeVisible();
            await verifyAxis(plot,scores.self,scores.machine);
            for (const [slot, score] of scores.machine.entries()) {
              const label = score === "uncertain" ? "판단 불가" : score === "not_applicable" ? "해당 없음" : `${score}점`;
              await expect(plot).toHaveAccessibleName(new RegExp(`기계 평가 ${slot+1} · ${label}`));
            }
          }
        }
        await expect(chart(1).getByText(/기계 평가 2 · 판단 불가/).first()).toBeVisible();
        await expect(chart(1).getByText(/기계 평가 4 · 해당 없음/).first()).toBeVisible();
        await expect(chart(2).getByText(/기계 평가 2 · 평가 실패/).first()).toBeVisible();
        await expect(chart(2).getByText(/기계 평가 4 · 검증 실패/).first()).toBeVisible();
        await expect(judgePanel.getByText(/미실행/).first()).toBeVisible();
        const mixed = judgeVisualCases[0][3];
        const stable = await verifyAxis(axis(0,mixed.axis),mixed.self,mixed.machine);
        await page.reload();
        await expect(axis(0,mixed.axis)).toBeVisible();
        expect(await verifyAxis(axis(0,mixed.axis),mixed.self,mixed.machine)).toEqual(stable);
        const viewport = page.viewportSize()!;
        await page.setViewportSize({width:viewport.width===320 ? 390 : 320,height:720});
        expect(await verifyAxis(axis(0,mixed.axis),mixed.self,mixed.machine)).toEqual(stable);
        await page.setViewportSize(viewport);
        if (captureDir && !width) {
          for (const [target, name] of [
            [axis(0,"전개·구성").locator("xpath=.."),"07-results-b-overlap-all.png"],
            [axis(0,"핵심 내용").locator("xpath=.."),"08-results-b-overlap-four.png"],
            [chart(0),"09-results-b-mixed.png"],
          ] as const) await target.screenshot({path:join(captureDir,name),animations:"disabled"});
        }
      }
      const second=await page.context().newPage();
      expect((await (await second.request.get(resultUrl,{headers})).json()).arm).toBe(arm);
      await second.close();
      await expect.poll(() => exposures).toContain(`${url()}/judge-exposure`);
      await capture("08-judge");
      if (arm === "A") await screenshot(width ? "11-results-a-mobile.png" : "04-results-a-desktop.png");
      else await screenshot(width === 320 ? "13-results-b-320px.png" : width ? "12-results-b-mobile.png" : "05-results-b-desktop.png");
    }
  }
  await page.getByRole("button",{name:SCREEN.reassessButton}).click();
  await expect(page.getByText(SCREEN.postUnchanged,{exact:true})).toHaveCount(0);
  await expect(page.getByRole("slider", {name:SCREEN.postRating, exact:true})).toHaveAttribute("step","5");
  await expect(page.getByRole("slider", {name:SCREEN.postRating, exact:true})).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await expect(page.getByLabel(FIXED.ratingNumber(SCREEN.postRating))).toHaveValue("");
  await expect(page.getByLabel(SCREEN.postReason)).toHaveValue("");
  if (live) {
    expect((await page.request.get(`${url()}/survey/pre`,{headers})).status()).toBe(409);
    expect((await page.request.get(`${url()}/survey/comparison`,{headers})).status()).toBe(409);
  }
  await capture("09-post");
  if (arm === "B" && width !== 320) await screenshot(width ? "14-post-mobile.png" : "06-post-desktop.png");
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("60");
  await page.getByLabel(SCREEN.postReason).fill("최종 결과를 확인했습니다");
  await page.getByText("잘 모르겠어요",{exact:true}).click();
  await expect(page.locator('[data-field-label="저자 주장"]')).toHaveAttribute("data-field-state","ready");
  await page.getByRole("button",{name:SCREEN.postSubmit,exact:true}).click();
  await expect(page.getByRole("heading",{name:SCREEN.doneHeading})).toBeVisible({timeout:20_000});
  await page.getByRole("button",{name:"작성 전후 평가 비교 보기"}).click();
  await expect(page.getByRole("region",{name:"PRE·POST 비교"})).toContainText("0%p");
  await capture("10-done");
  expect(judgeRequests).toEqual([]);
  expect(browserErrors).toEqual([]);
  if(live){
    const exported=mkdtempSync(join(tmpdir(),"pr16-chapter-export-"));
    const verified=mkdtempSync(join(tmpdir(),"pr16-chapter-replay-"));
    execFileSync("uv",["run","python","-m","scripts.export","--out",exported],{cwd:join(repo,"server/backend")});
    const surveys=JSON.parse(readFileSync(join(exported,participant,sessionId(page),"surveys.json"),"utf8"));
    expect(surveys.pre.author_claim).toBe("yes");
    expect(surveys.post.author_claim).toBe("unsure");
    expect(surveys.post.author_claim_changed_computed).toBe(true);
    expect(surveys.post.changed).toBeUndefined();
    expect(surveys.post.changed_computed).toBe(false);
    const seed=JSON.parse(readFileSync(join(exported,participant,sessionId(page),"seed.json"),"utf8"));
    expect(["free","ai_ideas_human_writes","human_ideas_ai_writes"]).toContain(seed.study_role);
    execFileSync("pnpm",["verify-sessions","--input",exported,"--output",verified],{cwd:join(repo,"editor")});
    const meta=JSON.parse(readFileSync(join(exported,participant,sessionId(page),"meta.json"),"utf8"));
    expect(meta.experiment_id).toBe("chapter-v2-local-v1");
    expect(meta.study_role).toBe(seed.study_role);
    expect(meta.task_version).toBe(CHAPTER_TASK.version);
    expect(meta.task_text).toBe(CHAPTER_TASK.text);
    expect(meta.task_text_sha256).toBe(createHash("sha256").update(CHAPTER_TASK.text).digest("hex"));
    expect(meta.rubric_version).toBe(INVERSE_OWNERSHIP_RUBRIC);
    expect(meta.results_ui_version).toBe(judgeE2E ? JUDGE_RESULTS_UI_VERSION : MAIN_REPLAY_UI_VERSION);
    if(judgeE2E) {
      const record=JSON.parse(readFileSync(join(exported,participant,sessionId(page),"judge_disclosure.json"),"utf8"));
      expect(record.EXPOSURE.arm).toBe(arm);
      expect(meta.judge_arm).toBe(arm);
      expect(meta.judge_disclosure_version).toBe("chapter-judge-disclosure-ab-v4");
      if (unavailable) {
        if (receiptRetry) {
          expect(record.RESULT.projection_sha256).toMatch(/^[0-9a-f]{64}$/);
          expect(record.EXPOSURE.display_sha256).toBe(postedReceipts[0].display_sha256);
        } else {
          expect(record.RESULT).toBeUndefined();
        }
        expect(record.EXPOSURE.status).toBe("unavailable");
        expect(record.EXPOSURE.confirmed_at).toBeTruthy();
      } else {
        expect(record.RESULT.source_sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(record.RESULT.run_id).toBe("local-visual-fixture");
        expect(record.RESULT.published_at).toBeTruthy();
        const stored = JSON.parse(record.RESULT.projection).chapters[0].calls;
        expect(stored[0].model_key).toBe("nova");
        expect(JSON.stringify(stored[0].judgment)).toContain("Bedrock");
      }
    }
    const replay=JSON.parse(readFileSync(join(verified,`${sessionId(page)}.json`),"utf8"));
    expect(replay.status).toBe("verified");
    expect(replay.protocol_audit.status).toBe("verified");
    const audit=execFileSync("pnpm",["exec","tsx","packages/editor-sdk/test/verify-chapter-export.ts",exported],{cwd:join(repo,"editor"),encoding:"utf8"});
    expect(JSON.parse(audit).verified).toBeGreaterThan(0);
    console.log(`CHAPTER_EXPORT=${exported} REPLAY=${verified} ${audit}`);
  }
});


}

test("browser error guard rejects unexpected 404 and 500", async ({ page }) => {
  const { errors, expectInjectedError } = watchBrowserErrors(page);
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.writeHead(200, {"Content-Type":"text/html"}).end(
        '<title>Synthetic browser errors</title><link rel="icon" href="/favicon.ico">'
        + '<img alt="" src="/expected"><img alt="" src="/unexpected-404"><img alt="" src="/unexpected-500">'
      );
    } else {
      response.writeHead(request.url === "/unexpected-500" ? 500 : 404).end("synthetic resource");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing browser test HTTP port");
    const origin = `http://127.0.0.1:${address.port}`;
    await page.route(`${origin}/expected`, async route => {
      expectInjectedError(route.request().url(),503);
      await route.fulfill({status:503,body:"synthetic outage"});
    });
    await page.goto(origin);
    await expect.poll(() => errors).toHaveLength(2);
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/unexpected-404.*404/),expect.stringMatching(/unexpected-500.*500/),
    ]));
    expect(() => expect(errors).toEqual([])).toThrow();
  } finally {
    server.close();
  }
});

test("chapter pilot: an ambiguous boundary keeps a different Chapter playable", async ({page}, info) => {
  test.skip(info.project.name !== "mock", "the immutable trace is already exercised in Live");
  await login(page);
  await expect(page.getByLabel(/글뭉치 평가 파일럿/)).toHaveCount(0);
  await startWriting(page);
  const left = "가".repeat(137)+". ";
  await write(page, left+"삭제"+"나".repeat(137)+". "+"다".repeat(145)+".");
  await editor(page).evaluate((root, offset) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const len = node.textContent!.length;
      if (offset+2 <= len) {
        const range = document.createRange();
        range.setStart(node,offset);
        range.setEnd(node,offset+2);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
      offset -= len;
    }
    throw Error("synthetic boundary absent");
  },left.length);
  await page.keyboard.press("Backspace");
  await expect(editor(page)).not.toContainText("삭제");
  await waitSaved(page);
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
  await page.getByLabel(SCREEN.preReason).fill("합성 경계 검증");
  await page.getByText("예",{exact:true}).click();
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  const playback = page.getByRole("region",{name:"글뭉치 작성 과정 재생"});
  await expect(playback).toContainText("이전 경계를 확인할 수 없어요");
  await page.getByRole("button",{name:"작성 근거 상세 보기"}).click();
  await expect(page.getByRole("button",{name:/재생 경계를 확인할 수 없는 기록/})).toBeVisible();
  await page.getByRole("navigation",{name:"평가할 글뭉치 선택"}).getByRole("button",{name:/글뭉치 3 /}).click();
  await playback.getByRole("button",{name:"다음 턴"}).click();
  await expect(playback.getByLabel("이 턴까지 작성된 글뭉치")).toContainText("다다다");
});

test("chapter pilot: client enforces inclusive 400-700 code-point boundaries",async({page})=>{
  await login(page);
  await expect(page.getByLabel(/글뭉치 평가 파일럿/)).toHaveCount(0);
  await startWriting(page);
  const submit=page.getByRole("button",{name:SCREEN.submitButton,exact:true});
  for(const size of [399,400,700,701,400]){
    await editor(page).click();
    await page.keyboard.press(DOC_START);
    await page.keyboard.press(`Shift+${DOC_END}`);
    await page.keyboard.insertText("😄".repeat(size));
    await waitSaved(page);
    await expect(page.getByRole("progressbar",{name:"글자 수",exact:true})).toHaveAttribute("aria-valuetext",`${size}자`);
    await expect(page.getByRole("progressbar",{name:"글자 수",exact:true})).toHaveAttribute("aria-valuemax","700");
    if(size===400||size===700) await expect(submit).toBeEnabled();
    else await expect(submit).toBeDisabled();
  }
  await toEnd(page);
  await page.keyboard.press("Shift+Enter");
  await waitSaved(page);
  // The SDK's submit checks show the hard-break problem before the click (cw.submitBlockReason).
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAccessibleDescription(/수동 줄바꿈/);
  await expect(editor(page)).toHaveAttribute("contenteditable","true");
});


for(const chapter of [false,true]){
  test(`model picker integrates with ${chapter?"Chapter":"adoption-v2"} sessions`,async({page},testInfo)=>{
    const live=testInfo.project.name==="live";
    const sent:Array<Record<string,unknown>>=[];
    page.on("request",request=>{
      if(request.method()==="POST" && /\/sessions\/[^/]+\/ai$/.test(new URL(request.url()).pathname))sent.push(request.postDataJSON());
    });
    const modelResponse=live ? page.waitForResponse(response=>response.request().method()==="GET"
      && new URL(response.url()).pathname==="/api/v1/models") : null;
    test.skip(!live && !chapter, "Legacy adoption is seeded through the Live API.");
    await login(page);
    if (!chapter) await createLegacyAdoption(page);
    await startWriting(page);
    if (!live && chapter) await expect(page.getByRole("region", { name: "처음 준비한 재료" }))
      .toContainText("자유 공동작성");
    const response=await modelResponse;
    if(response)expect(response.ok()).toBe(true);
    const models: {id:string;label:string}[]=response ? (await response.json()).models : [
      {id:"mock-a",label:"Mock A"}, {id:"mock-b",label:"Mock B"},
    ];
    test.skip(models.length<2,"로컬 API가 선택 가능한 모델을 두 개 이상 제공해야 합니다.");
    const selected=models.at(-1)!;
    const picker=page.getByRole("combobox",{name:"AI 모델"});
    await write(page,chapter?TEXT.repeat(3):TEXT);
    await waitSaved(page);
    const nextModel = page.getByRole("button",{name:"다음 모델 고르기",exact:true});
    const choose=async()=>{
      await expect(picker).toContainText(models[0].label);
      for (const model of models.slice(1)) {
        await nextModel.click();
        await expect(picker).toContainText(model.label);
      }
    };
    await choose();
    await page.getByRole("button",{name:"다음 모델 고르기",exact:true}).click();
    await expect(picker).toContainText(models[0].label);
    await choose();
    await acceptContinue(page);
    await waitSaved(page);
    if(!chapter)await fitForSubmission(page, 180, 200);
    await waitSaved(page);
    if(live){
      expect(sent).toHaveLength(1);
      expect(sent[0].model).toBe(selected.id);
      await page.reload();
      await expect(editor(page)).toHaveAttribute("contenteditable","true");
      await expect(picker).toContainText(selected.label);
      await waitSaved(page);
    }else{
      const models=await page.evaluate(()=>(globalThis as {__cowriteMockAiModels?:Array<string|null>}).__cowriteMockAiModels);
      expect(models).toEqual([selected.id]);
    }
    await waitSaved(page);
    await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
    await expect(page.getByRole("heading",{name:SCREEN.preHeading})).toBeVisible();
    if(live){
      const repo=join(__dirname,"../../../..");
      const exported=mkdtempSync(join(tmpdir(),"pr16-model-integration-export-"));
      const verified=mkdtempSync(join(tmpdir(),"pr16-model-integration-replay-"));
      execFileSync("uv",["run","python","-m","scripts.export","--out",exported],{cwd:join(repo,"server/backend")});
      const dir=join(exported,"member3",sessionId(page));
      const rows=readFileSync(join(dir,"ai.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
      const request=rows.find(row=>row.SK.endsWith("#REQ"));
      expect(request.model_choice).toBe(selected.id);
      expect(request.model_id).toBe("mock"); // local mock answers; never claim the selected real model was invoked
      const meta=JSON.parse(readFileSync(join(dir,"meta.json"),"utf8"));
      expect(meta.submit_min_chars).toBe(chapter?400:180);
      if(chapter)expect(meta.submit_max_chars).toBe(700);
      execFileSync("pnpm",["verify-sessions","--input",exported,"--output",verified],{cwd:join(repo,"editor")});
      expect(JSON.parse(readFileSync(join(verified,`${sessionId(page)}.json`),"utf8")).status).toBe("verified");
      console.log(`MODEL_INTEGRATION=${chapter?"chapter":"adoption-v2"} EXPORT=${exported}`);
    }
  });
}

test("topic: one Astryx control per field with visible focus and no mobile overflow",async({page})=>{
  await login(page);
  const start=page.getByRole("button",{name:SCREEN.startButton});
  await expect(start).toHaveAccessibleDescription(/주제, 키워드, 글에서 전하고 싶은 내용/);
  const title=page.getByLabel(SCREEN.topicLabel);
  const keywords=page.getByLabel(SCREEN.keywordsLabel);
  const intent=page.getByLabel(SCREEN.intentLabel);
  await expect(keywords).toHaveAttribute("maxlength","808");
  await expect(intent).toHaveAttribute("maxlength","1000");
  await expect(keywords).toHaveAttribute("placeholder",/예:/);
  await expect(intent).toHaveAttribute("placeholder",/예:/);
  await title.fill("여행");
  await keywords.fill("여행, 바다");
  await intent.fill("여행에서 배운 점\n그리고 오래 남은 기억");
  await expect(intent).toHaveValue("여행에서 배운 점\n그리고 오래 남은 기억");
  for(const width of [1280,320,390]){
    await page.setViewportSize({width,height:844});
    await expect(page.locator(".jr-topic-control")).toHaveCount(0);
    for(const field of [title,keywords,intent]){
      await field.focus();
      await expect(field).toBeFocused();
      expect((await field.boundingBox())?.width).toBeGreaterThan(width===320 ? 220 : 250);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }
});

// Touch emulation validates events/layout, not a real Android/iOS software keyboard.
test.describe("mobile input and cursor controls",()=>{
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  test("mobile: concise creation form keeps errors, required fields and survey gates",async({page})=>{
    test.setTimeout(120_000); // Includes every Chapter rating before the POST field checks.
    await login(page);
    const start=page.getByRole("button",{name:SCREEN.startButton});
    await expect(start).toBeDisabled();
    for(const width of [320,390,320]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);}
    await page.getByLabel(SCREEN.topicLabel).fill("가".repeat(101));
    await expect(page.getByLabel(SCREEN.topicLabel)).toHaveAccessibleDescription(/100자 이내/);
    await page.getByLabel(SCREEN.topicLabel).fill("여행");
    await page.getByLabel(SCREEN.keywordsLabel).fill("바다,바다");
    await expect(page.getByLabel(SCREEN.keywordsLabel)).toHaveAccessibleDescription(/중복 없이 1–8개/);
    await expect(start).toBeDisabled();
    await page.getByLabel(SCREEN.keywordsLabel).fill("여행, 바다");
    await page.getByLabel(SCREEN.intentLabel).fill("여행의 기억을 정리합니다");
    await expect(start).toBeEnabled();
    await page.getByLabel(SCREEN.intentLabel).fill(" ");
    await expect(start).toBeDisabled();
    await expect(start).toHaveAccessibleDescription(/글에서 전하고 싶은 내용/);
    await page.getByLabel(SCREEN.intentLabel).fill("여행의 기억을 정리합니다");
    await page.screenshot({path:test.info().outputPath("topic-fields.png")});
    await startWriting(page);
    await write(page,TEXT.repeat(3));await waitSaved(page);
    await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
    await expect(page.locator('[data-field-label="내 기여도"]')).toHaveAttribute("data-field-state","empty");
    for(const width of [320,390]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);}
    await expect(page.getByRole("button",{name:SCREEN.preDone})).toBeDisabled();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("0");
    await expect(page.locator('[data-field-label="내 기여도"]')).toHaveAttribute("data-field-state","ready");
    await page.getByLabel(SCREEN.preReason).fill(" ");
    await expect(page.locator('[data-field-label="왜 그렇게 생각했나요?"]')).toHaveAttribute("data-field-state","error");
    await page.getByLabel(SCREEN.preReason).fill("직접 작성했습니다");
    await chooseAuthorClaim(page);
    await page.getByRole("button",{name:SCREEN.preDone}).click();
    await completeChapter(page);
    await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
    await expect(page.getByRole("status").filter({hasText:"사전 평가 저장됨"})).toBeVisible();
    await page.getByRole("button",{name:SCREEN.reassessButton}).click();
    await expect(page.getByRole("slider", {name:SCREEN.postRating, exact:true})).toHaveAttribute("step","5");
    for(const width of [320,390]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);}
    await expect(page.getByText(SCREEN.postUnchanged,{exact:true})).toHaveCount(0);
    await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("0");
    await page.getByLabel(SCREEN.postReason).fill(" ");
    await expect(page.locator('[data-field-label="그렇게 생각한 이유"]')).toHaveAttribute("data-field-state","error");
    await page.getByLabel(SCREEN.postReason).fill("같은 생각입니다");
    await chooseAuthorClaim(page);
    await page.getByRole("button",{name:SCREEN.postSubmit,exact:true}).click();
    await expect(page.getByRole("heading",{name:SCREEN.doneHeading})).toBeVisible();
    await expect(page.getByRole("status").filter({hasText:"사후 평가 저장됨"})).toBeVisible();
  });

  test("mobile: cursor button preserves selection, prevents duplicate calls and replays",async({page},info)=>{
    const live=info.project.name==="live";const requests:Array<Record<string,unknown>>=[];
    let releaseAI: () => void = () => {};
    const responseGate = new Promise<void>(resolve => { releaseAI = resolve; });
    if(live)await page.route("**/api/v1/sessions/*/ai",async route=>{
      if(route.request().method()==="POST")await responseGate;
      await route.continue();
    });
    page.on("request",req=>{if(req.method()==="POST"&&/\/sessions\/[^/]+\/ai$/.test(new URL(req.url()).pathname))requests.push(req.postDataJSON());});
    const modelResponse=live ? page.waitForResponse(response=>response.request().method()==="GET"
      && new URL(response.url()).pathname==="/api/v1/models") : null;
    await login(page);await startWriting(page);await write(page,TEXT);await waitSaved(page);
    const response=await modelResponse;
    if(response)expect(response.ok()).toBe(true);
    const models: {id:string;label:string}[]=response ? (await response.json()).models :
      [{id:"mock-a",label:"Mock A"}, {id:"mock-b",label:"Mock B"}];
    test.skip(models.length===0,"로컬 API가 선택 가능한 모델을 제공해야 합니다.");
    const {id:selected,label}=models.at(-1)!;
    const picker=page.getByRole("combobox",{name:"AI 모델"});
    // Use the writer's model-cycle control so this cursor test does not depend on
    // the responsive model picker opening a transient dropdown.
    await expect(picker).toContainText(models[0].label);
    for (const model of models.slice(1)) {
      await page.getByRole("button",{name:"다음 모델 고르기",exact:true}).click();
      await expect(picker).toContainText(model.label);
    }
    await expect(picker).toContainText(label);
    await editor(page).click();await page.keyboard.press(DOC_START);
    for(let i=0;i<20;i++)await page.keyboard.press("ArrowRight");
    const selection=()=>editor(page).evaluate(el=>{const s=window.getSelection()!;return {text:el.textContent,anchor:s.anchorOffset,focus:s.focusOffset,anchorText:s.anchorNode?.textContent,focusText:s.focusNode?.textContent};});
    const before=await selection(),floating=page.getByRole("button",{name:"커서 위치에서 AI 이어쓰기",exact:true});
    await expect(floating).toBeVisible();
    const box=await floating.boundingBox();expect(box!.width).toBeGreaterThanOrEqual(44);expect(box!.height).toBeGreaterThanOrEqual(44);
    await editor(page).dispatchEvent("compositionstart",{data:"ㅎ"});await expect(floating).toHaveCount(0);
    await editor(page).dispatchEvent("compositionend",{data:""});await expect(floating).toBeVisible();
    for(const width of [320,390]){
      await page.setViewportSize({width,height:620});
      // The overlay deliberately unmounts while ResizeObserver is settling. Sample the
      // final visible box and both edges together so visibility cannot race the measurement.
      await expect(async () => {
        const box = await floating.boundingBox();
        expect(box, "the cursor button reappears after viewport changes").not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
      }).toPass({timeout: 5_000});
      expect(await selection()).toEqual(before);
    }
    await page.setViewportSize({width:768,height:844});
    await expect(floating).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await page.setViewportSize({width:390,height:620});
    await expect(floating).toBeVisible();
    await page.screenshot({path:info.outputPath("mobile-cursor.png")});
    await floating.tap();
    await expect(floating).toHaveCount(0);
    if(live){await expect(page.locator(".mt-notice")).toContainText("AI 제안을 받는 중");releaseAI();}
    await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
    expect(await selection()).toEqual(before);
    await expect(floating).toHaveCount(0);
    await candidates(page).getByRole("option").nth(1).tap();await expect(candidates(page)).toHaveCount(0);await waitSaved(page);
    if(live){expect(requests).toHaveLength(1);expect(requests[0].model).toBe(selected);expect(requests[0].document).toBe(TEXT.slice(0,20));}
    else expect(await page.evaluate(()=>(globalThis as {__cowriteMockAiModels?:string[]}).__cowriteMockAiModels)).toEqual([selected]);
    await fitForSubmission(page);await waitSaved(page);
    await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
    await expect(page.getByRole("heading",{name:SCREEN.preHeading})).toBeVisible();
    if(live){
      const repo=join(__dirname,"../../../.."),out=mkdtempSync(join(tmpdir(),"pr32-mobile-export-")),verification=mkdtempSync(join(tmpdir(),"pr32-mobile-replay-"));
      execFileSync("uv",["run","python","-m","scripts.export","--out",out],{cwd:join(repo,"server/backend")});
      const rows=readFileSync(join(out,"member3",sessionId(page),"events.jsonl"),"utf8").trim().split("\n").map(l=>JSON.parse(l));
      expect(rows.filter(row=>row.type==="ai_accept")).toHaveLength(1);
      const ai=readFileSync(join(out,"member3",sessionId(page),"ai.jsonl"),"utf8").trim().split("\n").map(l=>JSON.parse(l));
      expect(ai.filter(row=>row.SK.endsWith("#REQ"))).toHaveLength(1);expect(ai.find(row=>row.SK.endsWith("#REQ")).model_choice).toBe(selected);
      execFileSync("pnpm",["verify-sessions","--input",out,"--output",verification],{cwd:join(repo,"editor")});
      expect(JSON.parse(readFileSync(join(verification,`${sessionId(page)}.json`),"utf8")).status).toBe("verified");
      console.log(`MOBILE_EXPORT=${out}`);
    }
  });
  test("mobile: duplicate guard, viewport adjustment and desktop panel regression",async({page},info)=>{
    const live=info.project.name==="live";let calls=0;
    page.on("request",req=>{if(req.method()==="POST"&&/\/sessions\/[^/]+\/ai$/.test(new URL(req.url()).pathname))calls++;});
    await login(page);await startWriting(page);await write(page,TEXT);await waitSaved(page);
    await editor(page).click();await page.keyboard.press(DOC_START);
    for(let i=0;i<20;i++)await page.keyboard.press("ArrowRight");
    const floating=page.getByRole("button",{name:"커서 위치에서 AI 이어쓰기",exact:true});
    await expect(floating).toBeVisible();
    await page.evaluate(()=>{const v=window.visualViewport!;Object.defineProperty(v,"height",{configurable:true,get:()=>360});v.dispatchEvent(new Event("resize"));});
    await expect.poll(async()=>{const b=await floating.boundingBox();return b?b.y+b.height:999;}).toBeLessThanOrEqual(360);
    await floating.evaluate(el=>{(el as HTMLButtonElement).click();(el as HTMLButtonElement).click();});
    await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
    const popupBox=await candidates(page).boundingBox();
    expect(popupBox!.y+popupBox!.height).toBeLessThanOrEqual(360);
    if(live)expect(calls).toBe(1);
    else expect(await page.evaluate(()=>(globalThis as {__cowriteMockAiModels?:unknown[]}).__cowriteMockAiModels?.length)).toBe(1);
    await page.keyboard.press("Escape");await waitSaved(page);
    await page.setViewportSize({width:1024,height:800});await expect(floating).toHaveCount(0);
    await page.getByRole("complementary",{name:"AI 도구"}).getByRole("button",{name:/^AI 이어쓰기/}).click();
    await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
    await page.keyboard.press("Enter");await waitSaved(page);
    if(live){
      expect(calls).toBe(2);
      const readonly=await page.context().newPage();
      await readonly.goto(page.url());
      await expect(editor(readonly)).toHaveAttribute("contenteditable","false");
      await expect(readonly.getByRole("button",{name:"커서 위치에서 AI 이어쓰기",exact:true})).toHaveCount(0);
      await readonly.close();
    }
  });
  test("mobile: cursor button does not oscillate while the visual viewport settles",async({page})=>{
    // Chrome cannot open a soft keyboard, so this replays an iOS-like keyboard/scroll settle:
    // the visual viewport alternates between "room below the caret" and "no room below".
    await login(page);await startWriting(page);await write(page,TEXT);await waitSaved(page);
    await toEnd(page);
    const floating=page.getByRole("button",{name:"커서 위치에서 AI 이어쓰기",exact:true});
    await expect(floating).toBeVisible();
    // Wait until the button has been in one place for a while (it hides while things move).
    const settledBox=async()=>{
      let last="";
      await expect.poll(async()=>{const b=await floating.boundingBox();const now=JSON.stringify(b);const same=!!b&&now===last;last=now;return same;},{intervals:[300]}).toBe(true);
      return (await floating.boundingBox())!;
    };
    await page.evaluate(()=>{const r=window.getSelection()!.getRangeAt(0).getBoundingClientRect();window.scrollBy(0,r.top-320);});
    const {height}=await settledBox();
    const caret=await page.evaluate(()=>{const r=window.getSelection()!.getRangeAt(0).getBoundingClientRect();return {top:r.top,bottom:r.bottom};});
    // roomy: the button fits below the caret. tight: the visible bottom is 24px under the caret line.
    const roomy={offsetTop:0,height:Math.round(caret.bottom+height+80)};
    const tight={offsetTop:24,height:Math.round(caret.bottom)};
    expect(caret.top-8-height).toBeGreaterThan(tight.offsetTop+8);
    const samples=await page.evaluate(async({roomy,tight})=>{
      type Box={offsetTop:number;height:number};
      const w=window as unknown as {__vv:Box};w.__vv=roomy;
      const v=window.visualViewport!;
      Object.defineProperty(v,"height",{configurable:true,get:()=>w.__vv.height});
      Object.defineProperty(v,"offsetTop",{configurable:true,get:()=>w.__vv.offsetTop});
      const seen:(number|null)[]=[];let sampling=true;
      const sample=()=>{const b=document.querySelector(".jr-mobile-continue");seen.push(b?Math.round(b.getBoundingClientRect().top):null);if(sampling)requestAnimationFrame(sample);};
      requestAnimationFrame(sample);
      const frames=(n:number)=>new Promise<void>(done=>{const step=()=>--n<=0?done():requestAnimationFrame(step);requestAnimationFrame(step);});
      for(let i=0;i<24;i++){
        w.__vv=i%2?tight:roomy;
        v.dispatchEvent(new Event("resize"));v.dispatchEvent(new Event("scroll"));
        await frames(2);
      }
      w.__vv=tight;v.dispatchEvent(new Event("resize"));v.dispatchEvent(new Event("scroll"));
      await new Promise(done=>setTimeout(done,800));
      sampling=false;return seen;
    },{roomy,tight});
    // The button may hide while the viewport moves and then move once to its settled place,
    // but it never jumps back and forth (the old placement flipped on every viewport event).
    const moves=samples.filter((top):top is number=>top!=null).filter((top,i,all)=>i>0&&top!==all[i-1]).length;
    expect(moves,JSON.stringify(samples)).toBeLessThanOrEqual(1);
    const settled=await settledBox();
    const clear=(box:{y:number;height:number})=>box.y+box.height<=caret.top||box.y>=caret.bottom;
    expect(clear(settled)).toBe(true);
    expect(settled.y).toBeGreaterThanOrEqual(tight.offsetTop);
    expect(settled.y+settled.height).toBeLessThanOrEqual(tight.offsetTop+tight.height);
    // Viewport-only changes keep the chosen side; moving the caret chooses again.
    await page.evaluate(roomy=>{(window as unknown as {__vv:unknown}).__vv=roomy;const v=window.visualViewport!;v.dispatchEvent(new Event("resize"));},roomy);
    await page.waitForTimeout(600);
    expect((await floating.boundingBox())!.y).toBe(settled.y);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async()=>(await floating.boundingBox())?.y??-1).toBeGreaterThanOrEqual(caret.bottom);
    expect(clear((await floating.boundingBox())!)).toBe(true);
  });

});

test("Judge's continuous display position preserves repeated and decimal coordinates", () => {
  expect([1, "2", 3, "4", "5"].map(axisScorePosition)).toEqual([0, 25, 50, 75, 100]);
  expect(["2.5", 2.5, "2.5", "2.5"].map(axisScorePosition)).toEqual([37.5, 37.5, 37.5, 37.5]);
  expect(["uncertain", "not_applicable", "missing", "", null, 0, 5.01, Infinity].map(axisScorePosition))
    .toEqual(Array(8).fill(null));
});
