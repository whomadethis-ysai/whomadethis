import { expect, test } from "@playwright/test";
import { expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { candidates, editor, finishResearchFlow, login, startWriting, toEnd, write } from "./helpers";
import { FIXED, SCREEN, literal } from "./labels";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in.
// CoAuthor flow (Lee et al., CHI 2022): Tab → up to five candidates at the cursor.

test("mock: Tab gives candidates, ↓ + Enter inserts one as AI text, then the research flow", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  // [연구] Research rule 3, checked on what the browser draws (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await write(page);

  await toEnd(page);
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).toHaveCount(5);
  // Editing stays on while choosing (unlike the replace review).
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await page.keyboard.press("ArrowDown");
  await expect(candidates(page).getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(candidates(page)).toHaveCount(0);
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: FIXED.insertedStatus })).toBeAttached();

  // Research rule: AI text looks exactly like the person's text while writing.
  const colors = await page.evaluate(() =>
    ["ai", "human"].map((o) => getComputedStyle(document.querySelector(`.tiptap span[data-origin="${o}"]`)!).color),
  );
  expect(colors[0]).toBe(colors[1]);

  const pct = await finishResearchFlow(page);
  expect(pct).toMatch(/%/);
});

test("mock: typing closes the list, Shift+Tab reopens it, Esc closes it, Esc then Tab leaves the editor", async ({
  page,
}) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page, "바닷가에 다녀왔다.");

  await page.keyboard.press("Tab");
  await expect(candidates(page)).toBeVisible();
  await page.keyboard.type(" 그날");
  await expect(candidates(page)).toHaveCount(0);
  await expect(editor(page)).toContainText("바닷가에 다녀왔다. 그날");

  await page.keyboard.press("Shift+Tab");
  await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: FIXED.reopenedStatus })).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(candidates(page)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: FIXED.dismissedStatus })).toBeAttached();
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveCount(0);

  // Keyboard users are never trapped: Esc (nothing open) then Tab moves focus on.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(editor(page)).not.toBeFocused();
  await expect(candidates(page)).toHaveCount(0);

  // A click on a candidate inserts it too.
  await toEnd(page);
  await page.keyboard.press("Tab");
  await candidates(page).getByRole("option").nth(2).click();
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveCount(1);
  await expect(editor(page)).toBeFocused();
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
  await expect(page.getByRole("button", { name: literal(SCREEN.continueButton) })).toHaveAccessibleDescription(
    SCREEN.continueHint,
  );
  await expect(page.getByRole("button", { name: SCREEN.submitButton, exact: true })).toHaveAccessibleDescription(
    SCREEN.submitLengthHint,
  );

  // Candidates: a named listbox; the editor points at the highlighted option; the count is announced.
  await write(page);
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).toHaveCount(5);
  await expect(page.getByRole("status").filter({ hasText: FIXED.candidatesShown })).toBeAttached();
  await expect(editor(page)).toHaveAttribute("aria-activedescendant", "co-candidate-0");
  await page.keyboard.press("ArrowDown");
  await expect(editor(page)).toHaveAttribute("aria-activedescendant", "co-candidate-1");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: FIXED.insertedStatus })).toBeAttached();
  await expect(editor(page)).not.toHaveAttribute("aria-activedescendant");

  // PRE: slider announces "선택 안 함" until chosen; required field is marked in text
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("slider", { name: SCREEN.preRating, exact: true })).toHaveAttribute(
    "aria-valuetext",
    FIXED.noValue,
  );
  await expect(page.getByRole("spinbutton", { name: FIXED.ratingNumber(SCREEN.preRating) })).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: new RegExp(`${literal(SCREEN.preReason).source}.*${FIXED.required}`) }),
  ).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
  await page.getByLabel(SCREEN.preReason).fill("테스트");
  await page.getByRole("button", { name: SCREEN.preDone }).click();

  // Results: heading, legend list, a text summary of origins, metrics as a table
  await expect(page.getByRole("heading", { level: 1, name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(FIXED.metricRows);
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
  // CoAuthor measures from hooks.ts
  await expect(page.getByRole("region", { name: "변형 자체 지표" })).toContainText("coauthor-1");
});

