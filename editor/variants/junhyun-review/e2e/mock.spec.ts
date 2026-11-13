import { expect, test } from "@playwright/test";
import { expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN, literal } from "./labels";
import { acceptVocab, freezeDraft, editor, finishResearchFlow, login, selectStart, startWriting, write } from "./helpers";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in.
test("mock: write, AI accept with editing locked, submit, PRE, results, POST", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  // [연구] Research rule 3, checked on what the browser draws (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await write(page);
  await freezeDraft(page);

  // Editing is locked while the suggestion is requested and reviewed.
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.locator(".cw-diff-ins")).toContainText("[수정]");
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: FIXED.keepButton }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");

  await acceptVocab(page);
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveText("[수정]");
  const pct = await finishResearchFlow(page);
  expect(pct).toMatch(/%/);
});

test("mock: shortcuts — Esc keeps the text, ⌘/Ctrl+Enter replaces it, focus starts on 바꾸기", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await freezeDraft(page);

  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.getByRole("button", { name: FIXED.acceptButton })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cw-review")).toHaveCount(0);
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: FIXED.keptStatus })).toBeVisible();

  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.locator(".cw-diff-ins")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveText("[수정]");
  await expect(page.getByRole("status").filter({ hasText: FIXED.acceptedStatus })).toBeVisible();
  // Research rule: once accepted, AI text looks exactly like the person's text.
  const colors = await page.evaluate(() =>
    ["ai", "human"].map((o) => getComputedStyle(document.querySelector(`.tiptap span[data-origin="${o}"]`)!).color),
  );
  expect(colors[0]).toBe(colors[1]);
});

test("mock: self-rating starts with no value and arrow keys do not pick one", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await freezeDraft(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();

  const slider = page.getByRole("slider", { name: SCREEN.preRating, exact: true });
  await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await expect(page.getByText(FIXED.firstValueHint)).toBeVisible();
  await expect(page.getByRole("button", { name: SCREEN.preDone })).toBeDisabled();

  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("63");
  await expect(slider).toHaveAttribute("aria-valuetext", "63%");
  await page.keyboard.press("Tab");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "64%");
  await page.getByLabel(SCREEN.preReason).fill("테스트");
  await expect(page.getByRole("button", { name: SCREEN.preDone })).toBeEnabled();
});

// What a screen reader announces comes from the accessibility tree (roles + names).
test("mock: screen-reader view of every screen (roles and names)", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);

  // Writing screen
  await expect(page.getByRole("link", { name: SCREEN.skipLink })).toBeAttached();
  await expect(page.getByRole("main", { name: SCREEN.writingMain })).toBeVisible();
  await expect(page.getByRole("complementary", { name: SCREEN.toolsAside })).toBeVisible();
  await expect(page.locator(".cw-sync")).toHaveAttribute("role", "status");
  await expect(page.getByRole("meter", { name: SCREEN.counterMeter })).toHaveAttribute("aria-valuetext", "0자");
  const vocab = page.getByRole("button", { name: SCREEN.vocabButton });
  await expect(vocab).toBeDisabled();
  await expect(vocab).toHaveAccessibleDescription("먼저 인간 초안을 확정해 주세요.");
  await expect(page.getByRole("button", { name: SCREEN.submitButton, exact: true })).toHaveAccessibleDescription("먼저 인간 초안을 확정해 주세요.");

  // Suggestion review: a labelled group with two named buttons; result announced in a status region
  await write(page);
  await freezeDraft(page);
  await selectStart(page, 3);
  await vocab.click();
  await expect(page.getByRole("group", { name: FIXED.reviewGroup(SCREEN.vocabLabel) })).toBeVisible();
  await expect(page.getByRole("button", { name: FIXED.acceptButton })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("status").filter({ hasText: FIXED.acceptedStatusFull })).toBeAttached();

  // PRE: slider announces "선택 안 함" until chosen; required field is marked in text
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("slider", { name: SCREEN.preRating, exact: true })).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await expect(page.getByRole("spinbutton", { name: FIXED.ratingNumber(SCREEN.preRating) })).toBeVisible();
  await expect(page.getByRole("textbox", { name: new RegExp(`${literal(SCREEN.preReason).source}.*${FIXED.required}`) })).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
  await page.getByLabel(SCREEN.preReason).fill("테스트");
  await page.getByRole("button", { name: SCREEN.preDone }).click();

  // Results: heading, legend list, a text summary of origins, metrics as a table
  await expect(page.getByRole("heading", { level: 1, name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(FIXED.metricRows);
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
});

test("mock: writer rates all dimensions before model comparison, with no initial answers", async ({page}) => {
  await login(page, "anything"); await startWriting(page); await write(page); await freezeDraft(page); await acceptVocab(page);
  await page.getByRole("button", {name: SCREEN.submitButton, exact: true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
  await page.getByLabel(SCREEN.preReason).fill("직접 쓴 초안을 고쳤다");
  await page.getByRole("button", {name: SCREEN.preDone}).click();
  const review = page.getByRole("region", {name: SCREEN.reviewHeading});
  await expect(review.getByRole("table")).toHaveCount(0);
  const fields = review.getByRole("group", {name: SCREEN.changeGroup}).getByRole("combobox");
  await expect(fields).toHaveCount(6);
  for (const field of await fields.all()) {
    await expect(field).toHaveValue("");
    await field.selectOption("uncertain");
  }
  await review.getByLabel("원래 의도와의 관계").selectOption("new_intent");
  await review.getByLabel("이 수정과 내 글이라는 느낌").selectOption("less");
  await review.getByLabel("전체 저자성 판단에서 이 사건의 중요도").selectOption("3");
  await review.getByLabel("이렇게 판단한 이유").fill("변화를 판단하기 어렵지만 다른 의도를 받아들였다");
  await review.getByRole("button", {name: SCREEN.saveReview}).click();
  await expect(review.getByRole("heading", {name: SCREEN.savedReview})).toBeVisible();
  await expect(review.getByRole("table").getByText("미연결", {exact: true})).toHaveCount(6);
});
