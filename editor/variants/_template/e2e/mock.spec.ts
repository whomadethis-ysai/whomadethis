import { expect, test } from "@playwright/test";
import { expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN, literal } from "./labels";
import { acceptVocab, editor, finishResearchFlow, login, selectStart, startWriting, write } from "./helpers";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in.
test("mock: write, AI accept with editing locked, submit, PRE, results, POST", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  // [연구] Research rule 3, checked on what the browser draws (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await write(page);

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

  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.getByRole("button", { name: FIXED.acceptButton })).toBeFocused();
  // Both choices are Tab stops (keyboard users must reach 그대로 두기 without knowing Esc).
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: FIXED.keepButton })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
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
  await expect(page.getByRole("progressbar", { name: SCREEN.counterMeter })).toHaveAttribute("aria-valuetext", "0자");
  const vocab = page.getByRole("button", { name: SCREEN.vocabButton });
  await expect(vocab).toBeDisabled();
  await expect(vocab).toHaveAccessibleDescription(SCREEN.selectFirstHint);
  await expect(page.getByRole("button", { name: SCREEN.submitButton, exact: true })).toHaveAccessibleDescription(SCREEN.submitLengthHint);

  // Suggestion review: a labelled group with two named buttons; result announced in a status region
  await write(page);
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

// Pilot model picker (contract 2.7.0, SDK <ModelPicker>): the mock offers Mock A (default) and Mock B (marked expensive).
test("mock: model picker — 다음 모델 cycles, and the chosen model goes with the AI request", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);

  const select = page.getByRole("combobox", { name: "AI 모델" });
  const next = page.getByRole("button", { name: "다음 모델" });
  const badge = select.getByText("비쌈");
  await expect(select).toContainText("Mock A");
  await expect(badge).toHaveCount(0);
  await next.click();
  await expect(select).toContainText("Mock B");
  await expect(badge).toBeVisible();
  // Focus stays on the button, so the new choice is announced.
  await expect(page.locator(".cw-model-picker > [role=status]")).toHaveText("Mock B · local · 비쌈 선택됨");
  await next.click();
  await expect(select).toContainText("Mock A"); // wraps around
  await expect(badge).toHaveCount(0);

  await select.click();
  await page.getByRole("option", { name: /Mock B/ }).click();
  await expect(select).toContainText("Mock B");
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.locator(".cw-diff-ins")).toContainText("[수정]");
  // Locked while the suggestion is reviewed.
  await expect(next).toBeDisabled();
  await expect(select).toHaveAttribute("aria-disabled", "true");
  const sent = await page.evaluate(() => (globalThis as { __cowriteMockAiModels?: (string | null)[] }).__cowriteMockAiModels);
  expect(sent).toEqual(["mock-b"]);
  await page.getByRole("button", { name: FIXED.keepButton }).click();
  await expect(next).toBeEnabled();
  await expect(select).toContainText("Mock B");
});
