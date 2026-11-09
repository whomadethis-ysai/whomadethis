import { expect, type Page } from "@playwright/test";
import { DOC_START } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN } from "./labels";

/** 131 characters: enough to submit (120–200). */
export const TEXT =
  "오늘은 친구와 함께 바닷가 마을로 짧은 여행을 떠났다. 아침 기차는 조용했고 창밖으로 논과 산이 천천히 지나갔다. " +
  "도착해서는 시장을 구경하고 따뜻한 국수를 먹었다. 저녁에는 방파제에 앉아 해가 지는 것을 오래 바라보았다.";

export async function login(page: Page, token = "dev-member3") {
  await page.goto("./");
  await page.getByLabel(SCREEN.tokenLabel).fill(token);
  await page.getByRole("button", { name: SCREEN.loginButton }).click();
  await expect(page.getByRole("heading", { name: SCREEN.topicHeading })).toBeVisible();
}

export async function startWriting(page: Page, topic = "바닷가 여행") {
  await page.getByLabel(SCREEN.topicLabel).fill(topic);
  await page.getByRole("button", { name: SCREEN.startButton }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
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

export const cards = (page: Page) => page.getByRole("region", { name: SCREEN.cardsRegion }).getByRole("article");

/** Ask "다르게 쓰기" for the first word and put the card's answer in its place (AI text). */
export async function insertParaphrase(page: Page) {
  const before = await cards(page).count();
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.paraphraseButton, exact: true }).click();
  await expect(cards(page)).toHaveCount(before + 1);
  const card = cards(page).first(); // newest first
  await expect(card).toContainText("[수정]");
  await card.getByRole("button", { name: SCREEN.replaceButton }).click();
  await expect(page.locator('.tiptap span[data-origin="ai"]').first()).toContainText("[수정]");
}

/** Submit → PRE → results → POST → done. Returns the results page's metric text. */
export async function finishResearchFlow(page: Page) {
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("대부분 직접 썼다");
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  await expect(page.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.locator(".cw-word-ai, .cw-word-ai_edited").first()).toBeVisible();
  const pct = await page.getByRole("row", { name: FIXED.sourceRow }).textContent();
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await expect(page.getByLabel(SCREEN.postUnchanged)).toBeChecked();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("75");
  await page.getByLabel(SCREEN.postReason).fill("결과가 비슷했다");
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  return pct;
}
