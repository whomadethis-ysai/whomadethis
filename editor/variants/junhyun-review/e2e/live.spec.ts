import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { DOC_END } from "@whomade/editor-sdk/testing";
import { TEXT, acceptVocab, editor, freezeDraft, login, sessionId, startWriting, waitSaved, write } from "./helpers";
import { FIXED, SCREEN } from "./labels";
const API = "http://localhost:8010/api/v1";

test("live: draft and review persist across reloads, export and replay", async ({page}) => {
  await login(page); await startWriting(page); await write(page);
  await expect(page.getByRole("button", {name: SCREEN.vocabButton})).toBeDisabled();
  await freezeDraft(page); await waitSaved(page);
  const sid = sessionId(page);
  const headers = {Authorization: "Bearer dev-member3"};
  const base = (await (await page.request.get(`${API}/sessions/${sid}/baseline`, {headers})).json()).baseline;
  expect(base.intent).toContain("여행");
  await page.reload();
  await expect(page.getByRole("heading", {name: "초안 확정 완료"})).toBeVisible();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(page.getByRole("region", {name: "수정 이력 리뷰"})).toHaveCount(0);
  await acceptVocab(page);
  await editor(page).click(); await page.keyboard.press(DOC_END); await page.keyboard.insertText(" 기억한다.");
  await waitSaved(page);
  expect((await page.request.get(`${API}/sessions/${sid}/review`, {headers})).status()).toBe(409);
  await page.getByRole("button", {name: SCREEN.submitButton, exact: true}).click();
  await expect(page.getByRole("heading", {name: SCREEN.preHeading})).toBeVisible();
  await expect(page.getByRole("region", {name: "수정 이력 리뷰"})).toHaveCount(0);
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("내 주장을 표현했다");
  await page.getByRole("button", {name: SCREEN.preDone}).click();
  await expect(page.getByRole("heading", {name: FIXED.resultsTitle})).toBeVisible();
  const review = page.getByRole("region", {name: "수정 이력 리뷰"});
  await expect(review.getByRole("region", {name: "수정 전"})).toContainText(TEXT);
  await expect(review.getByRole("region", {name: "수정 후"})).toContainText("[수정]");
  await expect(review.getByRole("table")).toHaveCount(0);
  await expect(review.getByText(/현재 LLM 평가기는 미연결/)).toBeVisible();
  await review.getByLabel("원래 의도와의 관계").selectOption("closer");
  await review.getByLabel("이 수정과 내 글이라는 느낌").selectOption("more");
  await review.getByLabel("전체 저자성 판단에서 이 사건의 중요도").selectOption("2");
  await review.getByLabel("이렇게 판단한 이유").fill("내 의도가 더 분명해졌다");
  await expect(review.getByRole("button", {name: "사건 평가 저장"})).toBeDisabled();
  for (const [label, value] of [["논조", "0"], ["구성·배치", "1"], ["주장·스토리라인", "2"], ["핵심문장·위치", "3"], ["특징적 단어·어구", "uncertain"], ["핵심 의도·입장", "not_applicable"]]) {
    await review.getByLabel(new RegExp(`^${label} —`)).selectOption(value);
  }
  await review.getByRole("button", {name: "사건 평가 저장"}).click();
  await expect(review.getByText("이 사건의 평가를 저장했어요")).toBeVisible();
  const stored = await (await page.request.get(`${API}/sessions/${sid}/review`, {headers})).json();
  expect(stored.responses).toHaveLength(1);
  expect(stored.responses[0].authorship).toBe("more");
  expect(stored.responses[0].change_assessment).toEqual({rubric_version: "change-v1", ratings: {
    tone:"0", structure:"1", claim:"2", key_sentence:"3", expression:"uncertain", intent:"not_applicable",
  }});
  await expect(review.getByRole("table")).toBeVisible();
  await expect(review.getByRole("table").getByText("미연결", {exact: true})).toHaveCount(6);
  await page.reload();
  await expect(page.getByText("이 사건의 평가를 저장했어요")).toBeVisible();
  await page.getByLabel("비교 기준").selectOption("baseline");
  await expect(review.getByRole("table")).toHaveCount(0);
  await expect(page.getByLabel(/^논조 —/)).toHaveValue("");
  await expect(page.getByRole("region", {name: "수정 전"})).toContainText(TEXT);
  await page.getByRole("button", {name: SCREEN.reassessButton}).click();
  await page.getByText(SCREEN.postUnchanged, {exact: true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("80");
  await page.getByLabel(SCREEN.postReason).fill("의도를 유지했다");
  await page.getByRole("button", {name: SCREEN.postSubmit, exact: true}).click();
  await expect(page.getByRole("heading", {name: SCREEN.doneHeading})).toBeVisible();
  const repo = join(__dirname, "../../../..");
  const exported = mkdtempSync(join(tmpdir(), "junhyun-export-"));
  const verified = mkdtempSync(join(tmpdir(), "junhyun-verify-"));
  execFileSync("uv", ["run", "python", "-m", "scripts.export", "--out", exported], {cwd: join(repo, "server/backend")});
  execFileSync("pnpm", ["-s", "verify-sessions", "--input", exported, "--output", verified], {cwd: join(repo, "editor")});
  expect(JSON.parse(readFileSync(join(verified, `${sid}.json`), "utf8")).status).toBe("verified");
  expect(JSON.parse(readFileSync(join(exported, "member3", sid, "reviews.json"), "utf8"))).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(exported, "member3", sid, "baseline.json"), "utf8"))).toEqual(base.doc);
});

test("live: second tab cannot freeze a draft without the writer lease", async ({page, context}) => {
  await login(page); await startWriting(page); await write(page); await waitSaved(page);
  const second = await context.newPage(); await second.goto(page.url());
  await expect(second.getByText(SCREEN.readonlyNotice)).toBeVisible();
  await expect(second.getByRole("button", {name: "인간 초안 확정", exact: true})).toBeDisabled();
  await expect(editor(second)).toHaveAttribute("contenteditable", "false");
});
