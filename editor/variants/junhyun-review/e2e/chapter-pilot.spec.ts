import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { expect, test } from "@playwright/test";
import { editor, login, startWriting, TEXT, write, waitSaved, sessionId, acceptContinue, candidates, toEnd, fitForSubmission } from "./helpers";
import { FIXED, SCREEN } from "./labels";

/** New chapter pilot is explicit opt-in; legacy accepted-episode tests remain unchanged. */
test("chapter pilot: entire writing trace, 3-5 review units, immutable responses and reveal gate",async({page}, testInfo)=>{
  const live = testInfo.project.name === "live";
  const headers = {Authorization:"Bearer dev-member3"};
  const url = () => `http://localhost:8010/api/v1/sessions/${sessionId(page)}`;
  let freezeBlocked=live;
  if(live){
    await page.route("**/api/v1/sessions/*/chapters",async route=>{
      if(route.request().method()==="POST" && freezeBlocked){
        await route.fulfill({status:409,headers:{"access-control-allow-origin":"http://localhost:3000"},contentType:"application/json",body:JSON.stringify({error:{code:"ai_in_progress",message:"internal English processing error",details:{}}})});
      } else await route.continue();
    });
  }
  await login(page);
  await page.getByLabel(/글뭉치 평가 파일럿/).check();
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
  if(live){
    await expect(page.getByRole("alert").filter({hasText:"AI 응답을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요."})).toBeVisible();
    await expect(page.getByText("internal English processing error")).toHaveCount(0);
    freezeBlocked=false;
    await page.getByRole("button",{name:"다시 시도",exact:true}).click();
  }
  const review=page.getByRole("region",{name:"글뭉치별 기여 평가"});
  await expect(review).toBeVisible();
  if(live) expect((await page.request.get(`${url()}/metrics`,{headers})).status()).toBe(409);
  if(live){
    const records=await (await page.request.get(`${url()}/ai`,{headers})).json();
    const accepted=records.requests.find((request:{status:string})=>request.status==="accepted");
    const unlinked=review.locator("details").filter({has:page.locator("summary").filter({hasText:"연결이 확정되지 않은 AI 요청·거절 후보 보기"})});
    expect(accepted).toBeTruthy();
    await expect(unlinked).not.toContainText(accepted.suggestion_id);
  }
  const nav=review.getByRole("navigation",{name:"평가할 글뭉치 선택"});
  const countChapters=await nav.getByRole("button").count();
  expect(countChapters).toBeGreaterThanOrEqual(3);
  expect(countChapters).toBeLessThanOrEqual(5);
  const reveal=review.getByRole("button",{name:"모든 글뭉치 평가를 마치고 결과 보기"});
  await expect(reveal).toBeDisabled();
  for(let i=0;i<countChapters;i++){
    await nav.getByRole("button").nth(i).click();
    const form=review.locator("form");
    for(const select of await form.locator("fieldset select").all())await select.selectOption("3");
    if(i===0){
      await form.getByRole("combobox").nth(0).selectOption("uncertain");
      await form.getByRole("combobox").nth(3).selectOption("not_applicable");
      await expect(form.getByRole("option",{name:"1 · 전혀 내 글 같지 않다",exact:true})).toHaveCount(1);
      await expect(form.getByRole("option",{name:"5 · 완전히 내 글 같다",exact:true})).toHaveCount(1);
      if(live) await page.route("**/api/v1/sessions/*/chapter-reviews",async route=>{
        await page.unroute("**/api/v1/sessions/*/chapter-reviews");
        await route.fulfill({status:503,headers:{"access-control-allow-origin":"http://localhost:3000"},contentType:"application/json",body:JSON.stringify({error:{code:"retry_later",message:"English transaction conflict",details:{}}})});
      });
    }
    await form.locator("textarea").fill(`이 부분은 ${i+1}번째 글뭉치입니다`);
    await form.getByRole("button",{name:"평가 저장"}).click();
    if(live && i===0){
      await expect(review.getByRole("alert")).toHaveText("서버가 기록을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.");
      await review.getByRole("button",{name:"다시 시도",exact:true}).click();
    }
    await expect(review.getByText("저장된 평가")).toBeVisible();
    if(i===0){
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
    if(live && i<countChapters-1) expect((await page.request.get(`${url()}/metrics`,{headers})).status()).toBe(409);
  }
  await expect(reveal).toBeEnabled();
  if(live) await page.reload();
  await expect(review.getByText(`평가 저장 ${countChapters} / ${countChapters}`)).toBeVisible();
  await review.getByRole("button",{name:"모든 글뭉치 평가를 마치고 결과 보기"}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
  await expect(review.getByText("완료된 평가예요.",{exact:false})).toBeVisible();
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
    const audit=execFileSync("pnpm",["exec","tsx","packages/editor-sdk/test/verify-chapter-export.ts",exported],{cwd:join(repo,"editor"),encoding:"utf8"});
    expect(JSON.parse(audit).verified).toBeGreaterThan(0);
    console.log(`CHAPTER_EXPORT=${exported} REPLAY=${verified} ${audit}`);
  }
});


test("chapter pilot: client enforces inclusive 400-700 code-point boundaries",async({page})=>{
  await login(page);
  await page.getByLabel(/글뭉치 평가 파일럿/).check();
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


for(const chapter of [false,true]){
  test(`model picker integrates with ${chapter?"Chapter":"adoption-v2"} sessions`,async({page},testInfo)=>{
    const live=testInfo.project.name==="live";
    const sent:Array<Record<string,unknown>>=[];
    page.on("request",request=>{
      if(request.method()==="POST" && /\/sessions\/[^/]+\/ai$/.test(new URL(request.url()).pathname))sent.push(request.postDataJSON());
    });
    await login(page);
    if(chapter)await page.getByLabel(/글뭉치 평가 파일럿/).check();
    await startWriting(page);
    const picker=page.getByLabel("AI 모델",{exact:true});
    await expect(picker).toBeVisible();
    const ids=await picker.locator("option").evaluateAll(options=>options.map(option=>(option as HTMLOptionElement).value));
    expect(ids.length).toBeGreaterThanOrEqual(2);
    const selected=ids.at(-1)!;
    await picker.selectOption(selected);
    await page.getByRole("button",{name:"다음 모델 고르기",exact:true}).click();
    await expect(picker).toHaveValue(ids[0]);
    await picker.selectOption(selected);
    await write(page,chapter?TEXT.repeat(3):TEXT);
    await acceptContinue(page);
    await waitSaved(page);
    if(!chapter)await fitForSubmission(page);
    await waitSaved(page);
    if(live){
      expect(sent).toHaveLength(1);
      expect(sent[0].model).toBe(selected);
      await page.reload();
      await expect(editor(page)).toHaveAttribute("contenteditable","true");
      await expect(picker).toHaveValue(selected);
      await waitSaved(page);
    }else{
      const models=await page.evaluate(()=>(globalThis as {__cowriteMockAiModels?:Array<string|null>}).__cowriteMockAiModels);
      expect(models).toEqual([selected]);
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
      expect(request.model_choice).toBe(selected);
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
