import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { expect, test } from "@playwright/test";
import { editor, login, startWriting, TEXT, write, waitSaved, sessionId, acceptContinue, candidates, toEnd } from "./helpers";
import { FIXED, SCREEN } from "./labels";

/** New chapter pilot is explicit opt-in; legacy accepted-episode tests remain unchanged. */
test("chapter pilot: entire writing trace, 3-5 review units, immutable responses and reveal gate",async({page}, testInfo)=>{
  const live = testInfo.project.name === "live";
  const headers = {Authorization:"Bearer dev-member3"};
  const url = () => `http://localhost:8010/api/v1/sessions/${sessionId(page)}`;
  await login(page);
  await page.getByLabel(/Chapter.*파일럿/).check();
  await startWriting(page);
  if(live) {
    const baseline=await (await page.request.get(`${url()}/baseline`,{headers})).json();
    expect(baseline.seed.protocol).toBe("keyword-chapter-v2");
    expect(["free","ai_ideas_human_writes","human_ideas_ai_writes"]).toContain(baseline.seed.study_role);
  }
  await write(page,TEXT.repeat(3));
  // Retain both accepted and dismissed requests, and a human edit after AI acceptance.
  await acceptContinue(page);
  await toEnd(page);
  await page.keyboard.insertText(" 내가 다시 정리했다.");
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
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
  await expect(page.getByRole("meter")).toHaveAttribute("aria-valuetext",`${count}자`);
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  if(live) expect((await page.request.get(`${url()}/chapters`,{headers})).status()).toBe(409);
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
  await page.getByLabel(SCREEN.preReason).fill("작성 과정 전체를 고려했습니다");
  await page.getByText("예",{exact:true}).click();
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  const review=page.getByRole("region",{name:"Chapter 기반 기여 평가"});
  await expect(review).toBeVisible();
  if(live) expect((await page.request.get(`${url()}/metrics`,{headers})).status()).toBe(409);
  const nav=review.getByRole("navigation",{name:"평가할 글뭉치 선택"});
  const countChapters=await nav.getByRole("button").count();
  expect(countChapters).toBeGreaterThanOrEqual(3);
  expect(countChapters).toBeLessThanOrEqual(5);
  const reveal=review.getByRole("button",{name:"모든 Chapter 평가를 마치고 결과 보기"});
  await expect(reveal).toBeDisabled();
  for(let i=0;i<countChapters;i++){
    await nav.getByRole("button").nth(i).click();
    const form=review.locator("form");
    for(const select of await form.locator("fieldset select").all())await select.selectOption("3");
    await form.locator("textarea").fill(`이 부분은 ${i+1}번째 글뭉치입니다`);
    await form.getByRole("button",{name:"평가 저장"}).click();
    await expect(review.getByText("저장된 평가")).toBeVisible();
    if(live && i===0){
      const state=await (await page.request.get(`${url()}/chapters`,{headers})).json();
      expect(state.evidence_verified).toBe(false);
      const response=state.responses[0];
      expect((await page.request.post(`${url()}/chapter-reviews`,{headers,data:response})).status()).toBe(200);
      expect((await page.request.post(`${url()}/chapter-reviews`,{headers,data:{...response,ownership:1}})).status()).toBe(409);
    }
    if(live && i<countChapters-1) expect((await page.request.get(`${url()}/metrics`,{headers})).status()).toBe(409);
  }
  await expect(reveal).toBeEnabled();
  if(live) await page.reload();
  await expect(review.getByText(`평가 저장 ${countChapters} / ${countChapters}`)).toBeVisible();
  await review.getByRole("button",{name:"모든 Chapter 평가를 마치고 결과 보기"}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
  await expect(review.getByText("완료된 평가입니다.",{exact:false})).toBeVisible();
  if(live){
    const state = await (await page.request.get(`${url()}/chapters`,{headers})).json();
    expect(state.complete).toBe(true);
    expect(state.responses).toHaveLength(countChapters);
    expect((await page.request.post(`${url()}/chapter-reviews`,{headers,data:state.responses[0]})).status()).toBe(409);
  }
  await page.getByRole("button",{name:SCREEN.reassessButton}).click();
  await page.getByText(SCREEN.postUnchanged,{exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("60");
  await page.getByLabel(SCREEN.postReason).fill("최종 결과를 확인했습니다");
  await page.getByText("잘 모르겠어요",{exact:true}).click();
  await page.getByRole("button",{name:SCREEN.postSubmit,exact:true}).click();
  await expect(page.getByRole("heading",{name:SCREEN.doneHeading})).toBeVisible();
  if(live){
    const repo=join(__dirname,"../../../..");
    const exported=mkdtempSync(join(tmpdir(),"pr16-chapter-export-"));
    const verified=mkdtempSync(join(tmpdir(),"pr16-chapter-replay-"));
    execFileSync("uv",["run","python","-m","scripts.export","--out",exported],{cwd:join(repo,"server/backend")});
    const surveys=JSON.parse(readFileSync(join(exported,"member3",sessionId(page),"surveys.json"),"utf8"));
    expect(surveys.pre.author_claim).toBe("yes");
    expect(surveys.post.author_claim).toBe("unsure");
    expect(surveys.post.author_claim_changed_computed).toBe(true);
    const seed=JSON.parse(readFileSync(join(exported,"member3",sessionId(page),"seed.json"),"utf8"));
    expect(["free","ai_ideas_human_writes","human_ideas_ai_writes"]).toContain(seed.study_role);
    execFileSync("pnpm",["verify-sessions","--input",exported,"--output",verified],{cwd:join(repo,"editor")});
    expect(JSON.parse(readFileSync(join(verified,`${sessionId(page)}.json`),"utf8")).status).toBe("verified");
    const audit=execFileSync("pnpm",["exec","tsx","scripts/experiments/issue15/verify_chapter_export.mts",exported],{cwd:join(repo,"editor"),encoding:"utf8"});
    expect(JSON.parse(audit).verified).toBeGreaterThan(0);
    console.log(`CHAPTER_EXPORT=${exported} REPLAY=${verified} ${audit}`);
  }
});


test("chapter pilot: client enforces inclusive 400-700 code-point boundaries",async({page})=>{
  await login(page);
  await page.getByLabel(/Chapter.*파일럿/).check();
  await startWriting(page);
  const submit=page.getByRole("button",{name:SCREEN.submitButton,exact:true});
  for(const size of [399,400,700,701,400]){
    await editor(page).click();
    await page.keyboard.press(DOC_START);
    await page.keyboard.press(`Shift+${DOC_END}`);
    await page.keyboard.insertText("😄".repeat(size));
    await waitSaved(page);
    await expect(page.getByRole("meter")).toHaveAttribute("aria-valuetext",`${size}자`);
    await expect(page.getByRole("meter")).toHaveAttribute("aria-valuemax","700");
    if(size===400||size===700) await expect(submit).toBeEnabled();
    else await expect(submit).toBeDisabled();
  }
  await toEnd(page);
  await page.keyboard.press("Shift+Enter");
  await waitSaved(page);
  await submit.click();
  await expect(page.getByRole("alert").filter({hasText:"수동 줄바꿈"})).toBeVisible();
  await expect(editor(page)).toHaveAttribute("contenteditable","true");
});
