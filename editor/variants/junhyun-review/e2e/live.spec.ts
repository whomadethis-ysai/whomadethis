import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { acceptContinue, editor, login, sessionId, startWriting, waitSaved, write, saveStage, toEnd, candidates, TEXT, fitForSubmission, createLegacyAdoption } from "./helpers";
import { FIXED, SCREEN } from "./labels";
const API = "http://localhost:8010/api/v1";

test("live: empty draft continuation, seed persistence, blind review gate, export and replay", async ({page}) => {
  await login(page); await createLegacyAdoption(page); await startWriting(page);
  const sid=sessionId(page), headers={Authorization:"Bearer dev-member3"};
  const base=await (await page.request.get(`${API}/sessions/${sid}/baseline`,{headers})).json();
  expect(base.baseline).toBeNull(); expect(base.seed.keywords).toHaveLength(5);
  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable","true");
  await expect(page.getByRole("complementary").getByText(base.seed.intent)).toBeVisible();
  await acceptContinue(page); await write(page, TEXT.slice(0, 158)); await waitSaved(page);
  await toEnd(page); await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).toHaveCount(5);
  await page.keyboard.press("Escape");
  const requests=(await (await page.request.get(`${API}/sessions/${sid}/ai`,{headers})).json()).requests;
  const boundary=requests.at(-1).base_seq;
  await write(page," 이후의 별도 생각."); await fitForSubmission(page, 180, 200); await waitSaved(page);
  expect((await page.request.get(`${API}/sessions/${sid}/review`,{headers})).status()).toBe(409);
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("내 의도를 표현했다");
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  const review=page.getByRole("region",{name:"채택도 사후 평가"});
  await expect(review).toBeVisible();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toHaveCount(0);
  await expect(review.getByText("최초 생성 단계 — 직전 본문 없음")).toBeVisible();
  await expect(review.getByRole("button",{name:"모든 평가를 마치고 결과 보기"})).toBeDisabled();
  expect((await page.request.get(`${API}/sessions/${sid}/metrics`,{headers})).status()).toBe(409);
  await expect(review.getByRole("region",{name:"수정 후"})).toContainText("오늘은 친구와");
  await expect(review.getByRole("region",{name:"수정 후"})).not.toContainText("이후의 별도 생각");
  await saveStage(page);
  const stored=await (await page.request.get(`${API}/sessions/${sid}/review`,{headers})).json();
  expect(stored.adoption.responses).toHaveLength(1);
  expect(stored.adoption.selection_policy).toBe("accepted-episode-v2");
  expect(stored.adoption.targets[0].end_seq).toBe(boundary);
  expect(stored.adoption.responses[0].end_seq).toBe(boundary);
  expect(stored.adoption.responses[0].ratings).toEqual({content:"3",structure:"3",expression:"3",word:"3"});
  expect(stored.adoption.responses[0].ownership).toBe(3);
  await expect(review.getByRole("columnheader",{name:"AI 평가"})).toHaveCount(0);
  await page.reload();
  await expect(review.getByRole("heading",{name:"이 단계의 평가를 저장했어요"})).toBeVisible();
  await review.getByRole("button",{name:"모든 평가를 마치고 결과 보기"}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
  await expect(review.getByRole("table").getByText("미연결",{exact:true})).toHaveCount(4);
  expect((await page.request.post(`${API}/sessions/${sid}/adoption-review`,{headers,data:stored.adoption.responses[0]})).status()).toBe(409);
  await page.getByRole("button",{name:SCREEN.reassessButton}).click();
  await page.getByText(SCREEN.postUnchanged,{exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("80");
  await page.getByLabel(SCREEN.postReason).fill("의도를 유지했다");
  await page.getByRole("button",{name:SCREEN.postSubmit,exact:true}).click();
  await expect(page.getByRole("heading",{name:SCREEN.doneHeading})).toBeVisible();
  const repo = join(__dirname, "../../../..");
  const exported = mkdtempSync(join(tmpdir(), "junhyun-export-"));
  const verified = mkdtempSync(join(tmpdir(), "junhyun-verify-"));
  execFileSync("uv", ["run", "python", "-m", "scripts.export", "--out", exported], {cwd: join(repo, "server/backend")});
  execFileSync("pnpm", ["-s", "verify-sessions", "--input", exported, "--output", verified], {cwd: join(repo, "editor")});
  expect(JSON.parse(readFileSync(join(verified, `${sid}.json`), "utf8")).status).toBe("verified");
  expect(JSON.parse(readFileSync(join(exported, "member3", sid, "adoption_reviews.json"), "utf8"))).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(exported, "member3", sid, "seed.json"), "utf8"))).toEqual(base.seed);
});

test("live: second tab has no writer lease", async ({page,context}) => {
  await login(page); await startWriting(page); await write(page); await waitSaved(page);
  const second=await context.newPage(); await second.goto(page.url());
  await expect(second.getByText(SCREEN.readonlyNotice)).toBeVisible();
  await expect(editor(second)).toHaveAttribute("contenteditable","false");
  await expect(second.getByRole("button",{name:/이어쓰기/})).toBeDisabled();
});


// Restore the existing v1 protocol through the public creation API; do not add a new UI condition.
test("live: Chapter v1 fixture resumes with model selection, blind review and a verified export",async({page})=>{
  test.setTimeout(120_000);
  await page.route("**/api/v1/sessions",async route=>{
    if(route.request().method()!=="POST")return route.continue();
    const body=route.request().postDataJSON();
    body.keyword_seed.protocol="keyword-chapter-v1";
    delete body.keyword_seed.study_role;
    delete body.results_ui_version;
    delete body.rubric_version;
    delete body.task_version;
    delete body.task_text;
    await route.continue({postData:JSON.stringify(body)});
  });
  const modelResponse = page.waitForResponse(response => response.request().method() === "GET"
    && new URL(response.url()).pathname === "/api/v1/models");
  await login(page);
  await expect(page.getByLabel(/글뭉치 평가 파일럿/)).toHaveCount(0);
  await startWriting(page);
  const sid=sessionId(page),headers={Authorization:"Bearer dev-member3"};
  const models: {id: string; label: string}[] = (await (await modelResponse).json()).models;
  test.skip(models.length < 2, "로컬 API가 선택 가능한 모델을 두 개 이상 제공해야 합니다.");
  const selected = models.at(-1)!;
  const picker = page.getByRole("combobox", {name: "AI 모델"});
  await expect(picker).toContainText(models[0].label);
  for (const model of models.slice(1)) {
    await page.getByRole("button", {name:"다음 모델 고르기", exact:true}).click();
    await expect(picker).toContainText(model.label);
  }
  await write(page,TEXT.repeat(3));await acceptContinue(page);await waitSaved(page);
  await page.reload();await expect(editor(page)).toHaveAttribute("contenteditable","true");
  await expect(picker).toContainText(selected.label);await waitSaved(page);
  const seed=(await (await page.request.get(`${API}/sessions/${sid}/baseline`,{headers})).json()).seed;
  expect(seed.protocol).toBe("keyword-chapter-v1");expect(seed.study_role).toBeUndefined();
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  await page.getByRole("button", {name: "글 다시 고치기"}).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  const reopened = (await (await page.request.get(`${API}/sessions/${sid}`, {headers})).json());
  expect(reopened.status).toBe("writing");
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
  await page.getByLabel(SCREEN.preReason).fill("기존 글뭉치 세션을 평가합니다");
  await expect(page.getByRole("radio",{name:"예",exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  const review=page.getByRole("region",{name:"글뭉치별 기여 평가"});await expect(review).toBeVisible();
  await expect(review.getByRole("region",{name:"글뭉치 작성 과정 재생"})).toHaveCount(0);
  expect((await page.request.get(`${API}/sessions/${sid}/metrics`,{headers})).status()).toBe(409);
  const nav=review.getByRole("navigation",{name:"평가할 글뭉치 선택"});
  const count=await nav.getByRole("button").count();expect(count).toBeGreaterThan(0);
  for(let i=0;i<count;i++){
    await nav.getByRole("button").nth(i).click();
    const form=review.locator("form");
    const fields = form.getByRole("combobox");
    await expect(fields).toHaveCount(5);
    for (let dimension = 0; dimension < 5; dimension++) {
      const label = dimension === 4 ? "3" : "3 · 일부 영향";
      await fields.nth(dimension).click();
      await page.getByRole("option", {name: label, exact: true}).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(fields.nth(dimension)).toContainText(label);
    }
    await form.locator("textarea").fill("작성 기록과 최종 글을 함께 확인했습니다");
    await expect(form.locator('[data-field-state="ready"]')).toHaveCount(6);
    await form.getByRole("button",{name:"평가 저장"}).click();
    await expect(review.getByText("저장된 평가")).toBeVisible();
  }
  await review.getByRole("button",{name:"모든 글뭉치 평가를 마치고 결과 보기"}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
  await page.getByRole("button",{name:SCREEN.reassessButton}).click();
  const postReason = page.getByLabel(SCREEN.postReason);
  await postReason.fill("기존 조건을 유지했습니다");
  await page.getByRole("button", {name: "결과 다시 보기"}).click();
  await expect(page.getByRole("heading", {name: FIXED.resultsTitle})).toBeVisible();
  await page.getByRole("button",{name:SCREEN.reassessButton}).click();
  await expect(postReason).toHaveValue("기존 조건을 유지했습니다");
  await page.getByText(SCREEN.postUnchanged,{exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("60");
  await page.getByRole("button",{name:SCREEN.postSubmit,exact:true}).click();
  await expect(page.getByRole("heading",{name:SCREEN.doneHeading})).toBeVisible();
  const repo=join(__dirname,"../../../.."),out=mkdtempSync(join(tmpdir(),"pr32-v1-export-")),verified=mkdtempSync(join(tmpdir(),"pr32-v1-replay-"));
  execFileSync("uv",["run","python","-m","scripts.export","--out",out],{cwd:join(repo,"server/backend")});
  const folder=join(out,"member3",sid),surveys=JSON.parse(readFileSync(join(folder,"surveys.json"),"utf8"));
  const meta=JSON.parse(readFileSync(join(folder,"meta.json"),"utf8"));
  expect(meta.task_version).toBeUndefined();
  expect(meta.task_text).toBeUndefined();
  expect(surveys.pre.author_claim).toBeUndefined();expect(surveys.post.author_claim).toBeUndefined();
  const request=readFileSync(join(folder,"ai.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)).find(row=>row.SK.endsWith("#REQ"));
  expect(request.model_choice).toBe(selected.id);expect(request.model_id).toBe("mock");
  execFileSync("pnpm",["verify-sessions","--input",out,"--output",verified],{cwd:join(repo,"editor")});
  expect(JSON.parse(readFileSync(join(verified,`${sid}.json`),"utf8")).status).toBe("verified");
  console.log(`PR32_V1_EXPORT=${out} ${execFileSync("pnpm",["exec","tsx","packages/editor-sdk/test/verify-chapter-export.ts",out],{cwd:join(repo,"editor"),encoding:"utf8"})}`);
});
