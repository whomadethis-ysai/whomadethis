import { expect, type Page } from "@playwright/test";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN } from "./labels";

/** Korean fixture also used for legacy 180–200-character adoption sessions. */
export const TEXT =
  "오늘은 친구와 함께 바닷가 마을로 짧은 여행을 떠났다. 아침 기차는 조용했고 창밖으로 논과 산이 천천히 지나갔다. " +
  "도착해서는 시장을 구경하고 따뜻한 국수를 먹었다. 저녁에는 방파제에 앉아 해가 지는 것을 오래 바라보았다." +
  " 돌아오는 길에는 친구와 오늘의 일들을 정리했다. 작게 보였던 만남과 풍경이 오랫동안 기억에 남을 것 같았다.";

export async function login(page: Page, token = "dev-member3") {
  await page.goto("./");
  await page.getByLabel(SCREEN.tokenLabel).fill(token);
  await page.getByRole("button", { name: SCREEN.loginButton }).click();
  await expect(page.getByRole("heading", { name: SCREEN.topicHeading })).toBeVisible();
}

export async function startWriting(page: Page, topic = "바닷가 여행") {
  await page.getByLabel(SCREEN.topicLabel).fill(topic);
  await page.getByLabel(SCREEN.keywordsLabel).fill("여행, 바다, 친구, 기차, 변화");
  await page.getByLabel(SCREEN.intentLabel).fill("여행의 작은 경험이 주는 의미를 전한다");
  await page.getByRole("button", { name: SCREEN.startButton }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 20_000 });
}

export const editor = (page: Page) => page.locator(".tiptap");

export async function write(page: Page, text = TEXT) {
  await editor(page).click();
  await page.keyboard.insertText(text);
}

/** Select the first `n` characters of the document with the keyboard. */
export async function selectStart(page: Page, n: number) {
  await editor(page).click();
  await page.keyboard.press(DOC_START);
  for (let i = 0; i < n; i++) await page.keyboard.press("Shift+ArrowRight");
}

/** Wait until the server has confirmed every event made so far (typing is grouped for 300 ms first). */
export async function waitSaved(page: Page) {
  await page.waitForTimeout(500);
  await expect(page.locator(".cw-sync")).toHaveText(FIXED.saved, { timeout: 15_000 });
  await expect
    .poll(async () => {
      const [acked, made] = ((await page.locator(".cw-sync").getAttribute("title")) ?? "").match(/\d+/g)!.map(Number);
      return acked === made && made > 0;
    }, { timeout: 15_000 })
    .toBe(true);
}

export function sessionId(page: Page): string {
  return new URL(page.url()).searchParams.get("sid")!;
}

/** Cursor to the end of the text. */
export async function toEnd(page: Page) {
  await editor(page).click();
  await page.keyboard.press(DOC_END);
}

export const candidates = (page: Page) => page.getByRole("listbox", { name: SCREEN.candidateList });

/** Tab → candidates → ↓ → Enter: inserts the second candidate at the end. */
export async function acceptContinue(page: Page) {
  await toEnd(page);
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(candidates(page)).toHaveCount(0);
}

/** Adjust only test fixture length via real editor commands; preserves recorded changes. */
export async function fitForSubmission(page: Page, min = 400, max = 700) {
  // Read the actual editable text (Unicode code points), avoiding React meter render lag.
  const count = Array.from((await editor(page).textContent()) ?? "").length;
  if (count < min) {
    await toEnd(page);
    await page.keyboard.insertText("가".repeat(min - count));
  } else if (count > max) {
    await toEnd(page);
    for (let n = count; n > max; n--) await page.keyboard.press("Backspace");
  }
}

/** Submit → PRE → results → POST → done. Returns the results page's metric text. */
export async function finishResearchFlow(page: Page) {
  await fitForSubmission(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("대부분 직접 썼다");
  await chooseAuthorClaim(page);
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  await completeChapter(page);
  await expect(page.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.locator(".cw-word-ai, .cw-word-ai_edited").first()).toBeVisible();
  const pct = await page.getByRole("row", { name: FIXED.sourceRow }).textContent();
  await expect(page.getByText("맨 아래 후속 평가하기를 누르면", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  // Each new screen starts at the top (rehearsal 2026-11-30): the last button was at the end of a long page.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByLabel(FIXED.ratingNumber(SCREEN.postRating))).toHaveValue("");
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("75");
  await page.getByLabel(SCREEN.postReason).fill("결과가 비슷했다");
  await chooseAuthorClaim(page);
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  // Study: another writing with the other method starts from the onboarding (contract 2.31.0).
  await expect(page.getByRole("button", { name: "다른 방식으로 쓰기" })).toBeVisible();
  // "새 글 쓰기" is a history entry: Back returns to this done screen (rehearsal 2026-12-01).
  await page.getByRole("button", { name: "새 글 쓰기" }).click();
  await expect(page.getByRole("button", { name: SCREEN.startButton })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  // Each new screen starts at the top (rehearsal 2026-11-30): the last button was at the end of a long page.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  return pct;
}

export async function saveStage(page: Page) {
  const review=page.getByRole("region",{name:"채택도 사후 평가"});
  for (const field of await review.getByRole("group",{name:"AI 제안 채택도"}).getByRole("combobox").all()) {
    await expect(field).toHaveValue("");
    await field.selectOption("3");
  }
  await review.getByLabel("이렇게 판단한 이유").fill("내 의도를 유지하면서 제안을 일부 받아들였다");
  await review.getByRole("button",{name:"단계 평가 저장"}).click();
  await expect(review.getByRole("heading",{name:"이 단계의 평가를 저장했어요"})).toBeVisible();
}
export async function completeAdoption(page: Page) {
  const review=page.getByRole("region",{name:"채택도 사후 평가"});
  await expect(review).toBeVisible();
  const steps=review.getByRole("navigation").getByRole("button");
  for(let i=0;i<await steps.count();i++) {
    await steps.nth(i).click();
    await saveStage(page);
  }
  await review.getByRole("button",{name:"모든 평가를 마치고 결과 보기"}).click();
}


export async function chooseAuthorClaim(page: Page) {
  await page.getByRole("radio", { name: "예", exact: true }).click();
}

export async function saveChapter(page: Page) {
  const review = page.getByRole("region", { name: "글뭉치별 기여 평가" });
  const ordinal = review.locator(".jr-ordinal-field");
  if (await ordinal.count()) {
    const stage = review.getByRole("navigation").locator('[aria-current="step"]');
    const saved = review.getByRole("navigation").getByRole("button").nth(
      await stage.evaluate(element => Array.from(element.parentElement!.children).indexOf(element)),
    );
    for (const field of await ordinal.all()) {
      const score = field.getByRole("radio").nth(2);
      await score.check();
      await expect(score).toBeChecked();
    }
    await review.getByRole("textbox", { name: "그렇게 판단한 이유" }).fill("작성 중 제안을 참고한 부분이 있습니다.");
    await review.locator("form").getByRole("button", { name: /다음 글뭉치 평가|마지막 평가 저장/ }).click();
    await expect(saved).toHaveAttribute("data-complete", "true");
    return;
  }
  const fields = review.getByRole("combobox");
  await expect(fields).toHaveCount(5);
  for (let i = 0; i < 5; i++) {
    await fields.nth(i).click();
    await page.getByRole("option", { name: i === 4 ? "3" : "3 · 일부 영향", exact: true }).click();
    // The mobile selector restores focus when the sheet closes.
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  const reason = review.getByRole("textbox", { name: "그렇게 판단한 이유" });
  await reason.fill("작성 중 제안을 참고한 부분이 있습니다.");
  await expect(reason).toHaveValue("작성 중 제안을 참고한 부분이 있습니다.");
  await review.getByRole("button", { name: "평가 저장" }).click();
  await expect(review.getByRole("heading", { name: "저장된 평가" })).toBeVisible();
}

export async function completeChapter(page: Page) {
  const review = page.getByRole("region", { name: "글뭉치별 기여 평가" });
  const chapters = review.getByRole("navigation").getByRole("button");
  await expect(chapters.first()).toBeVisible();
  for (const chapter of await chapters.all()) {
    await chapter.click();
    await saveChapter(page);
  }
  await review.getByRole("button", { name: /모든 글뭉치 평가를 마치고 결과 보기|평가 완료 · 결과 보기/ }).click();
}

/** Seed an existing adoption session through the real API path. No legacy start option in the UI. */
export async function createLegacyAdoption(page: Page) {
  await page.route("**/api/v1/sessions", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    body.keyword_seed.protocol = "keyword-adoption-v2";
    body.submit_min_chars = 180;
    delete body.submit_max_chars;
    delete body.results_ui_version;
    delete body.rubric_version;
    delete body.task_version;
    delete body.task_text;
    await route.continue({ postData: body });
  }, { times: 1 });
}
