import { expect, test } from "@playwright/test";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { cards, editor, finishResearchFlow, insertParaphrase, login, selectStart, startWriting, write } from "./helpers";
import { FIXED, SCREEN, literal } from "./labels";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in.
// HaLLMark (Hoque et al., CHI 2024): provenance is shown while writing (approved exception).

test("mock: a card answer goes in as AI text, shown in orange and counted live, then the research flow", async ({
  page,
}) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);

  // A document prompt: no selection needed; the answer lands on a card, editing stays possible after.
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.getByRole("button", { name: SCREEN.concludeButton, exact: true }).click();
  await expect(cards(page)).toHaveCount(1);
  await cards(page).first().getByRole("button", { name: SCREEN.insertButton }).click();
  await expect(page.getByRole("status").filter({ hasText: FIXED.insertedStatus })).toBeAttached();
  await expect(cards(page).first()).toContainText("본문에 넣음");

  // Provenance is visible while writing: AI text looks different from the writer's text.
  const ai = page.locator('.tiptap span[data-origin="ai"]');
  await expect(ai).toHaveCount(1);
  const bg = await page.evaluate(() =>
    ["ai", "human"].map(
      (o) => getComputedStyle(document.querySelector(`.tiptap span[data-origin="${o}"]`)!).backgroundColor,
    ),
  );
  expect(bg[0]).not.toBe(bg[1]);
  const history = page.getByRole("region", { name: SCREEN.historyRegion });
  await expect(history.getByRole("img")).toHaveAttribute("aria-label", /AI가 쓴 글 [1-9]/);
  await expect(history.getByRole("button", { name: literal(SCREEN.promptTile(1, SCREEN.concludeButton)) })).toBeVisible();

  const pct = await finishResearchFlow(page);
  expect(pct).toMatch(/%/);
});

test("mock: label text as AI-influenced (linked to a prompt), AI text cannot be labelled, remove the label", async ({
  page,
}) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await insertParaphrase(page); // "[수정]오늘은" is AI text at the start

  // The writer's own text (characters 20–24) → AI-influenced, linked to prompt 1.
  await editor(page).click();
  await page.keyboard.press(DOC_START);
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
  // Astryx Selector (combobox): open it and pick the first prompt (option 0 is "no prompt").
  await page.getByRole("combobox", { name: SCREEN.linkSelect }).click();
  await page.getByRole("option").nth(1).click();
  await page.getByRole("button", { name: SCREEN.labelButton }).click();
  await expect(page.getByRole("status").filter({ hasText: FIXED.labelledStatus })).toBeAttached();
  const label = page.locator(".tiptap [data-influence]");
  await expect(label).toHaveCount(1);
  await expect(label).toHaveText(/^.{4}$/u);
  await expect(label).toHaveAttribute("data-influence-id", /[0-9a-f-]{36}/);
  await expect(page.getByRole("region", { name: SCREEN.historyRegion }).getByRole("img")).toHaveAttribute(
    "aria-label",
    /AI 영향 [1-9]/,
  );

  // AI-written text is already recorded as AI: nothing to label.
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.labelButton }).click();
  await expect(page.getByRole("alert").filter({ hasText: SCREEN.labelRefused })).toBeVisible();

  // Remove: select over the label.
  await editor(page).click();
  await page.keyboard.press(DOC_START);
  for (let i = 0; i < 18; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.getByRole("button", { name: SCREEN.unlabelButton }).click();
  await expect(page.getByRole("status").filter({ hasText: FIXED.unlabelledStatus })).toBeAttached();
  await expect(label).toHaveCount(0);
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

  // Writing screen: three named columns, each can be hidden with a toggle button.
  await expect(page.getByRole("link", { name: SCREEN.skipLink })).toBeAttached();
  await expect(page.getByRole("main", { name: SCREEN.writingMain })).toBeVisible();
  await expect(page.getByRole("complementary", { name: SCREEN.toolsAside })).toBeVisible();
  const history = page.getByRole("region", { name: SCREEN.historyRegion });
  await expect(history).toBeVisible();
  const toggle = page.getByRole("group", { name: SCREEN.viewsGroup }).getByRole("button", { name: SCREEN.historyRegion });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(history).toBeHidden();
  await toggle.click();
  await expect(history).toBeVisible();

  await expect(page.locator(".cw-sync")).toHaveAttribute("role", "status");
  await expect(page.getByRole("progressbar", { name: SCREEN.counterMeter })).toHaveAttribute("aria-valuetext", "0자");
  const paraphrase = page.getByRole("button", { name: SCREEN.paraphraseButton, exact: true });
  await expect(paraphrase).toBeDisabled();
  await expect(paraphrase).toHaveAccessibleDescription(SCREEN.selectFirstHint);
  await expect(page.getByRole("toolbar", { name: SCREEN.labelToolbar })).toBeVisible();
  await expect(page.getByRole("button", { name: SCREEN.submitButton, exact: true })).toHaveAccessibleDescription(
    SCREEN.submitLengthHint,
  );
  await expect(history.getByRole("figure", { name: SCREEN.sourceFigure })).toBeVisible();
  await expect(history.getByRole("figure", { name: SCREEN.timelineFigure })).toBeVisible();

  // A card is an article named by its prompt; the timeline tile is a named toggle button.
  await write(page);
  await insertParaphrase(page);
  await expect(cards(page).first()).toHaveAccessibleName(literal(`1. ${SCREEN.paraphraseButton}`));
  const tile = history.getByRole("button", { name: literal(SCREEN.promptTile(1, SCREEN.paraphraseButton)) });
  await tile.click();
  await expect(tile).toHaveAttribute("aria-pressed", "true");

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

  // Results: heading, legend list, a text summary of origins, metrics as a table, HaLLMark views
  await expect(page.getByRole("heading", { level: 1, name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(FIXED.metricRows);
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
  const hm = page.getByRole("region", { name: SCREEN.resultsHallmark });
  await expect(hm.locator('mark[data-source="ai"]')).toContainText("[수정]");
  await expect(hm.getByRole("figure", { name: SCREEN.timelineFigure })).toBeVisible();
  await expect(page.getByRole("region", { name: "변형 자체 지표" })).toContainText("hallmark-1");
});
