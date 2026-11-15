import { expect, test } from "@playwright/test";
import { expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { candidates, editor, finishResearchFlow, login, startWriting, toEnd, write, completeAdoption, saveStage, TEXT, fitForSubmission } from "./helpers";
import { FIXED, SCREEN, literal } from "./labels";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in.
// CoAuthor flow (Lee et al., CHI 2022): Tab → up to five candidates at the cursor.

test("mock: 179-180-200-201 boundaries and source-neutral scarlet overflow can be revised", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  const area = editor(page);
  const submit = page.getByRole("button", { name: SCREEN.submitButton, exact: true });
  const meter = page.getByRole("meter", { name: SCREEN.counterMeter });
  await area.click();
  await page.keyboard.insertText("가".repeat(179));
  await expect(meter).toHaveAttribute("aria-valuetext", "179자");
  await expect(submit).toBeDisabled();
  await expect(area.locator(".cw-overflow-text")).toHaveCount(0);

  await page.keyboard.insertText("나");
  await expect(meter).toHaveAttribute("aria-valuetext", "180자");
  await expect(submit).toBeEnabled();

  await page.keyboard.insertText("다".repeat(20));
  await expect(meter).toHaveAttribute("aria-valuetext", "200자");
  await expect(submit).toBeEnabled();
  await expect(area.locator(".cw-overflow-text")).toHaveCount(0);

  await page.keyboard.insertText("라마");
  await expect(meter).toHaveAttribute("aria-valuetext", "202자");
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAccessibleDescription(/2자를 줄이면 제출할 수 있어요/);
  const colored = area.locator(".cw-overflow-text");
  await expect(colored).toHaveText("라마");
  await expect(colored).toHaveCSS("color", "rgb(189, 62, 24)");
  await expect(area).toHaveAttribute("contenteditable", "true");

  await page.keyboard.press("Backspace");
  await expect(colored).toHaveText("라");
  await page.keyboard.press("Backspace");
  await expect(meter).toHaveAttribute("aria-valuetext", "200자");
  await expect(colored).toHaveCount(0);
  await expect(submit).toBeEnabled();
});


test("mock: Tab gives candidates, ↓ + Enter inserts one as AI text, then the research flow", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  // [연구] Research rule 3, checked on what the browser draws (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await write(page, TEXT.slice(0, 160));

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
  await expect(page.getByRole("meter", { name: SCREEN.counterMeter })).toHaveAttribute("aria-valuetext", "0자");
  await expect(page.getByRole("button", { name: literal(SCREEN.continueButton) })).toHaveAccessibleDescription(
    SCREEN.continueHint,
  );
  await expect(page.getByRole("button", { name: SCREEN.submitButton, exact: true })).toHaveAccessibleDescription(
    SCREEN.submitLengthHint,
  );

  // Candidates: a named listbox; the editor points at the highlighted option; the count is announced.
  await write(page, TEXT.slice(0, 160));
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
  await completeAdoption(page);
  await expect(page.getByRole("heading", { level: 1, name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("table").filter({has:page.getByRole("rowheader",{name:FIXED.sourceRow})}).getByRole("row")).toHaveCount(FIXED.metricRows);
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
  // CoAuthor measures from hooks.ts

});

test("mock: every selected stage is saved before any feedback", async ({page}) => {
  await login(page,"anything"); await startWriting(page);
  await write(page,"짧은 생각.");
  for(let i=0;i<2;i++) {
    await toEnd(page); await page.keyboard.press("Tab");
    await expect(candidates(page).getByRole("option")).toHaveCount(5);
    await page.keyboard.press("Enter");
  }
  await toEnd(page); await page.keyboard.insertText(" 작은 기억을 다시 돌아보며 생각이 바뀐 이유를 차근차근 적었다. 친구와 나눈 대화는 익숙한 풍경을 다른 눈으로 바라보게 했다. 나는 그때의 기분과 생각을 오래 기억하고 싶다.");
  await fitForSubmission(page);
  await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
  await page.getByLabel(SCREEN.preReason).fill("생각을 정리했다");
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  const review=page.getByRole("region",{name:"채택도 사후 평가"});
  const stages=review.getByRole("navigation").getByRole("button");
  await expect(stages).toHaveCount(2);
  await saveStage(page);
  await expect(review.getByRole("button",{name:"모든 평가를 마치고 결과 보기"})).toBeDisabled();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toHaveCount(0);
  await expect(review.getByRole("columnheader",{name:"AI 평가"})).toHaveCount(0);
  await stages.nth(1).click(); await saveStage(page);
  await review.getByRole("button",{name:"모든 평가를 마치고 결과 보기"}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
});
