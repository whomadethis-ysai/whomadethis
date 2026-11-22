import { expect, test, type Page } from "@playwright/test";
import { DOC_END, expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN } from "./labels";
import {
  TEXT,
  acceptRefine,
  answerCopyright,
  answerQuadrant,
  answerSoloDifference,
  expectSoloDraft,
  askChat,
  editor,
  expectQuadrantResult,
  finishResearchFlow,
  insertCard,
  login,
  selectStart,
  startWriting,
  write,
} from "./helpers";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in. The mock answers a chat
// request with three fixed sentences and a refine request with "[다듬음]" before the first word.

/** No page-level horizontal scroll (phone widths). */
async function expectNoHorizontalOverflow(page: Page, where: string) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll, `${where}: 가로로 넘쳐요 (${scroll} > ${client})`).toBeLessThanOrEqual(client);
}

test("mock: chat insert of one sentence card, refine, PRE with copyright items, results range, solo draft, POST", async ({ page }) => {
  await login(page, "anything");
  // E1: the creative task wording is shown on the topic screen (recorded with the session).
  await expect(page.getByText(SCREEN.taskText, { exact: true })).toBeVisible();
  await startWriting(page);
  // Longer stories than the default: this variant stores 120–700 at creation.
  await expect(page.getByText(/\/ 120–700자/)).toBeVisible();
  // E4: the AI solo draft cannot be asked while writing (no button; the server refuses it too).
  await expect(page.getByRole("button", { name: SCREEN.soloButtonLabel })).toHaveCount(0);
  // [연구] Research rule 3, checked on what the browser draws (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await write(page);

  // Free prompt → sentence cards; only the second card goes in (partial insert).
  const cards = await askChat(page);
  expect(cards).toHaveLength(3);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await insertCard(page, 1);
  // The card does not run into the sentence before it ("바라보았다.생각보다"): the SDK puts a space.
  await expect(editor(page)).toContainText(`바라보았다. ${cards[1]}`);
  await expect(editor(page)).not.toContainText(cards[0]);
  await expect(editor(page)).not.toContainText(cards[2]);

  // "이 부분 다듬기": instruction + SDK inline review, editing locked while reviewing.
  await expect(page.getByText(SCREEN.selectFirstHint)).toBeVisible();
  await selectStart(page, 3);
  await page.getByLabel(SCREEN.refineBox).fill("더 담백하게");
  await page.getByRole("button", { name: SCREEN.refineButton, exact: true }).click();
  await expect(page.getByRole("group", { name: FIXED.reviewGroup(SCREEN.refineLabel) })).toBeVisible();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: FIXED.acceptButton }).click();
  await expect(page.locator(".cw-review")).toHaveCount(0);
  await expect(editor(page)).toContainText("[다듬음]오늘은");
  await expect(page.getByLabel(SCREEN.refineBox)).toHaveCount(0); // selection gone → hint again

  // [연구] AI text is in the document now and must still look like the writer's own.
  await expectProvenanceHidden(page);

  // Submit → PRE (with the new items) → results.
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
  await page.getByLabel(SCREEN.preReason).fill("문장 하나만 AI가 썼다");
  await expect(page.getByRole("button", { name: SCREEN.preDone })).toBeDisabled();
  await answerCopyright(page, "일부 인정", 4);
  await expect(page.getByRole("button", { name: SCREEN.preDone })).toBeEnabled();
  await page.getByRole("button", { name: SCREEN.preDone }).click();

  await expect(page.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByText(SCREEN.copyrightDisclaimer)).toBeVisible();
  // 5 sentences: 3 typed, 1 AI as given, 1 typed then polished by AI → min 3/5, max 4/5.
  await expect(page.getByText(SCREEN.rangeText)).toHaveText(/최소 60% – 최대 80%/);
  const table = page.getByRole("table", { name: SCREEN.sentenceTable });
  await expect(table.getByRole("row")).toHaveCount(6); // header + 5 sentences
  await expect(table.getByRole("row").filter({ hasText: cards[1] })).toContainText("AI 그대로");
  await expect(table.getByRole("row").filter({ hasText: "[다듬음]오늘은" })).toContainText("내 글을 AI가 다듬음");
  await expect(table.getByText("직접 씀")).toHaveCount(3);
  await expect(page.getByText(/AI가 준 문장 카드 3개 중 1개를 본문에 넣었어요/)).toBeVisible();
  await expect(page.getByText(/모두 2번 \(대화 요청 1번, 다듬기 요청 1번\)/)).toBeVisible();
  const guide = page.getByRole("table", { name: SCREEN.guideTable });
  await expect(guide.getByRole("row")).toHaveCount(9); // header + K1, K1-p, K2–K7
  // Guide pages show once the lead has checked them against the PDF (COPYRIGHT_GUIDE_PAGES_CHECKED).
  await expect(guide.getByRole("columnheader", { name: "쪽" })).toBeVisible();
  await expect(guide.getByRole("row").filter({ hasText: "AI 글을 골라 배열함" })).toContainText("23쪽, 40–42쪽");

  // E4: the AI solo draft on the same topic, next to the final text. The overlap score and the
  // four-cell classification (E5) are analysis-only and never shown.
  await expectSoloDraft(page, "바닷가 여행");
  const solo = page.getByRole("region", { name: SCREEN.soloHeading });
  await expect(solo.getByRole("figure", { name: SCREEN.soloMine })).toContainText(cards[1]);
  await expect(page.getByText(/Jaccard|겹침|aligned|over_attribution|under_attribution/)).toHaveCount(0);
  // The solo request is not a writing request: the prompt count stays the same.
  await expect(page.getByText(/모두 2번 \(대화 요청 1번, 다듬기 요청 1번\)/)).toBeVisible();

  // POST asks the same three items again, plus how different the two texts feel.
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("65");
  await page.getByLabel(SCREEN.postReason).fill("결과를 보고 조금 낮췄다");
  await expect(page.getByRole("button", { name: SCREEN.postSubmit, exact: true })).toBeDisabled();
  await answerCopyright(page, "불인정", 3);
  const diff = page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup });
  await expect(diff.getByRole("radio")).toHaveCount(5);
  await expect(page.getByRole("button", { name: SCREEN.postSubmit, exact: true })).toBeDisabled();
  await answerSoloDifference(page, 4);
  // The four-cell item is required in POST: four radios, none chosen, nothing computed shown yet.
  const quadrant = page.getByRole("radiogroup", { name: SCREEN.quadrantGroup });
  await expect(quadrant.getByRole("radio")).toHaveCount(4);
  for (const r of await quadrant.getByRole("radio").all()) await expect(r).not.toBeChecked();
  await expect(page.getByText(SCREEN.computedMark)).toHaveCount(0);
  await expect(page.getByText(/과대|과소|귀속/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: SCREEN.postSubmit, exact: true })).toBeDisabled();
  await expect(page.getByText(/아직 남은 항목: 4분면에서 내 글의 위치/)).toBeVisible();
  // Keyboard: arrows move through the cells in reading order (top-left → top-right → bottom-left).
  await quadrant.getByRole("radio", { name: SCREEN.quadrantCells.under_attribution }).focus();
  await page.keyboard.press("Space");
  await expect(quadrant.getByRole("radio", { name: SCREEN.quadrantCells.under_attribution })).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(quadrant.getByRole("radio", { name: SCREEN.quadrantCells.aligned_high })).toBeChecked();
  await expect(page.getByRole("button", { name: SCREEN.postSubmit, exact: true })).toBeEnabled();
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  await expect(page.getByRole("button", { name: SCREEN.newWriting })).toBeVisible();
  // Done: picked aligned_high; POST ownership 3 with the range 60–80% (midpoint 70%, guide wide)
  // is computed as under_attribution (SDK ownershipCell). Only the POST position, no PRE one.
  await expectQuadrantResult(page, "aligned_high", "under_attribution");
  await expect(page.getByText(/두 칸이 달라요/)).toBeVisible();
  await expect(page.getByText(/PRE|자기평가/)).toHaveCount(0);
});

test("mock: the four-cell item is POST only; the same cell picked and computed is marked once each", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await acceptRefine(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  // Not in PRE, and nothing about it on the results screen.
  await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup })).toHaveCount(0);
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("90");
  await page.getByLabel(SCREEN.preReason).fill("거의 다 직접 썼다");
  await answerCopyright(page, "전체 인정", 5);
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  // 4 sentences, the first polished → 75%–100%: guide wide.
  await expect(page.getByText(SCREEN.rangeText)).toHaveText(/최소 75% – 최대 100%/);
  await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup })).toHaveCount(0);
  await expect(page.getByText(SCREEN.quadrantHeading)).toHaveCount(0);
  await expect(page.getByText(SCREEN.computedMark)).toHaveCount(0);
  await expectSoloDraft(page, "바닷가 여행");
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("90");
  await page.getByLabel(SCREEN.postReason).fill("그대로");
  await answerCopyright(page, "전체 인정", 5);
  await answerSoloDifference(page, 3);
  await answerQuadrant(page, "aligned_high");
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  await expectQuadrantResult(page, "aligned_high", "aligned_high");
  await expect(page.getByText(/두 칸이 같아요/)).toBeVisible();
});

test("mock: prompt box — counter, 500-character limit, empty prompt cannot be sent, history order", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  const send = page.getByRole("button", { name: SCREEN.sendButton });
  const box = page.getByLabel(SCREEN.promptBox);
  await expect(send).toBeDisabled();
  await box.fill("   ");
  await expect(send).toBeDisabled();
  // The TextArea counts to 500 and marks a longer text; it cannot be sent.
  await box.fill("가".repeat(501));
  await expect(page.getByText("501/500")).toBeVisible();
  await expect(send).toBeDisabled();
  await box.fill("가".repeat(500));
  await expect(page.getByText("500/500")).toBeVisible();
  await expect(send).toBeEnabled();

  // An empty text can still ask (input: document); answers stack oldest first.
  await askChat(page, "첫 요청");
  await askChat(page, "두 번째 요청이에요");
  const answers = page.getByRole("region", { name: SCREEN.chatLog }).getByRole("article");
  await expect(answers).toHaveCount(2);
  await expect(answers.first()).toContainText("첫 요청");
  await expect(answers.last()).toContainText("두 번째 요청이에요");

  // Two cards from two answers, in an order the AI did not give.
  await insertCard(page, 2);
  await page.getByRole("article").first().getByRole("button", { name: SCREEN.insertButton }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "AI 답의 문장을 넣었어요" })).toBeVisible();
  // [연구] Research rule 3 with AI-only text in the editor.
  await expectProvenanceHidden(page);
});

test("mock: PRE needs the rating, reason and both copyright items; rating starts with no value", async ({ page }) => {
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

  // Only the neutral sentence comes before the guess (no criteria before the results).
  await expect(page.getByText(SCREEN.guessNote, { exact: true })).toBeVisible();
  await expect(page.getByText(/K[1-7]|선택·배열|안내서/)).toHaveCount(0);
  const guess = page.getByRole("radiogroup", { name: SCREEN.guessGroup });
  await expect(guess.getByRole("radio")).toHaveCount(3);
  await expect(page.getByRole("radiogroup", { name: SCREEN.ownershipGroup }).getByRole("radio")).toHaveCount(5);
  for (const r of await guess.getByRole("radio").all()) await expect(r).not.toBeChecked();

  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("63");
  await page.getByLabel(SCREEN.preReason).fill("테스트");
  const done = page.getByRole("button", { name: SCREEN.preDone });
  await expect(done).toBeDisabled();
  await expect(page.getByText(/아직 남은 항목: 저작권 등록 예상, 내 글이라고 느끼는 정도/)).toBeVisible();
  await answerCopyright(page, "전체 인정", 5);
  await expect(done).toBeEnabled();
});

// What a screen reader announces comes from the accessibility tree (roles + names).
test("mock: screen-reader view of the writing and results screens (roles and names)", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);

  await expect(page.getByRole("link", { name: SCREEN.skipLink })).toBeAttached();
  await expect(page.getByRole("main", { name: SCREEN.writingMain })).toBeVisible();
  await expect(page.getByRole("complementary", { name: SCREEN.toolsAside })).toBeVisible();
  await expect(page.locator(".cw-sync")).toHaveAttribute("role", "status");
  await expect(page.getByRole("progressbar", { name: SCREEN.counterMeter })).toHaveAttribute("aria-valuetext", "0자");
  await expect(page.getByRole("button", { name: SCREEN.submitButton, exact: true })).toHaveAccessibleDescription(SCREEN.submitLengthHint);
  await expect(page.getByRole("region", { name: SCREEN.refineSection })).toBeVisible();

  await write(page);
  const cards = await askChat(page);
  // Each insert button is described by its sentence.
  await expect(page.getByRole("button", { name: SCREEN.insertButton }).first()).toHaveAccessibleDescription(cards[0]);
  await acceptRefine(page);
  await expect(page.getByRole("status").filter({ hasText: FIXED.acceptedStatusFull })).toBeAttached();

  await finishResearchFlow(page);
});

test("mock: results keep the SDK provenance view and metric table next to the copyright section", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await acceptRefine(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("90");
  await page.getByLabel(SCREEN.preReason).fill("거의 다 직접 썼다");
  await answerCopyright(page, "전체 인정", 5);
  await page.getByRole("button", { name: SCREEN.preDone }).click();

  await expect(page.getByRole("heading", { level: 1, name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("table", { name: SCREEN.metricTable }).getByRole("row")).toHaveCount(FIXED.metricRows);
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
  // 4 sentences, the first polished by AI → min 75%, max 100%; no cards offered.
  await expect(page.getByText(SCREEN.rangeText)).toHaveText(/최소 75% – 최대 100%/);
  await expect(page.getByText(/AI가 준 문장 카드가 없어서/)).toBeVisible();
});

test("mock: going back — PRE to writing, POST to results keeps the copyright answers", async ({ page }) => {
  const results = page.getByRole("heading", { name: FIXED.resultsTitle });
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();

  await page.getByRole("button", { name: SCREEN.preBack }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(editor(page)).toContainText(TEXT);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 끝.");
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("대부분 직접 썼다");
  await answerCopyright(page, "전체 인정", 5);
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  await expect(results).toBeVisible();
  await expect(page.getByRole("button", { name: SCREEN.preBack })).toHaveCount(0);

  await expectSoloDraft(page, "바닷가 여행");
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await answerCopyright(page, "일부 인정", 2);
  await answerSoloDifference(page, 5);
  await answerQuadrant(page, "aligned_low");
  await page.getByRole("button", { name: SCREEN.postBack }).click();
  await expect(results).toBeVisible();
  // Back on the results the same solo draft is shown again (one per session, not asked again).
  await expectSoloDraft(page, "바닷가 여행");
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await expect(page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup }).getByRole("radio", { name: "5" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: SCREEN.guessGroup }).getByRole("radio", { name: "일부 인정" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: SCREEN.ownershipGroup }).getByRole("radio", { name: "2" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup }).getByRole("radio", { name: SCREEN.quadrantCells.aligned_low })).toBeChecked();
});

test.describe("mock: phone width (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("writing, PRE, results and POST have no horizontal scroll; chat sits under the editor", async ({ page }) => {
    await login(page, "anything");
    await startWriting(page);
    await expectProvenanceHidden(page);
    await write(page);
    const cards = await askChat(page);
    await editor(page).click();
    await page.keyboard.press(DOC_END);
    await insertCard(page, 0);
    await expect(editor(page)).toContainText(cards[0]);
    const paper = await page.getByRole("main", { name: SCREEN.writingMain }).boundingBox();
    const chat = await page.getByRole("complementary", { name: SCREEN.toolsAside }).boundingBox();
    expect(chat!.y).toBeGreaterThan(paper!.y + paper!.height - 1);
    await expectNoHorizontalOverflow(page, "글쓰기");
    await selectStart(page, 3);
    await expect(page.getByLabel(SCREEN.refineBox)).toBeVisible();
    await expectNoHorizontalOverflow(page, "글쓰기(다듬기)");

    await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
    await expectNoHorizontalOverflow(page, "자기평가");
    await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
    await page.getByLabel(SCREEN.preReason).fill("휴대폰에서 썼다");
    await answerCopyright(page, "일부 인정", 4);
    await page.getByRole("button", { name: SCREEN.preDone }).click();
    await expect(page.getByText(SCREEN.rangeText)).toBeVisible();
    await expectSoloDraft(page, "바닷가 여행");
    await expectNoHorizontalOverflow(page, "결과");
    await page.getByRole("button", { name: SCREEN.reassessButton }).click();
    await expect(page.getByLabel(SCREEN.postReason)).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup })).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup })).toBeVisible();
    await expectNoHorizontalOverflow(page, "재평가");
    // The 2×2 grid stays two columns at phone width: top-left and top-right share a row.
    const quadrant = page.getByRole("radiogroup", { name: SCREEN.quadrantGroup });
    const tl = await quadrant.getByRole("radio", { name: SCREEN.quadrantCells.under_attribution }).boundingBox();
    const tr = await quadrant.getByRole("radio", { name: SCREEN.quadrantCells.aligned_high }).boundingBox();
    expect(Math.abs(tl!.y - tr!.y)).toBeLessThan(4);
    expect(tr!.x).toBeGreaterThan(tl!.x);

    await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("60");
    await page.getByLabel(SCREEN.postReason).fill("휴대폰");
    await answerCopyright(page, "일부 인정", 4);
    await answerSoloDifference(page, 2);
    await answerQuadrant(page, "over_attribution");
    await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
    await expectQuadrantResult(page, "over_attribution", "aligned_high");
    await expectNoHorizontalOverflow(page, "완료(4분면)");
  });
});

// Pilot model picker (SDK <ModelPicker>): the chosen model goes with the chat request, and the
// AI solo draft after PRE uses the same model (SDK sessionModel).
test("mock: model picker — the chosen model goes with the chat request and the solo draft", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  const select = page.getByRole("combobox", { name: "AI 모델" });
  await expect(select).toContainText("Mock A");
  await select.click();
  await page.getByRole("option", { name: /Mock B/ }).click();
  await expect(select).toContainText("Mock B");
  await askChat(page);
  const sentModels = () => page.evaluate(() => (globalThis as { __cowriteMockAiModels?: (string | null)[] }).__cowriteMockAiModels);
  expect(await sentModels()).toEqual(["mock-b"]);

  await write(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
  await page.getByLabel(SCREEN.preReason).fill("모델 확인");
  await answerCopyright(page, "일부 인정", 4);
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  await expectSoloDraft(page, "바닷가 여행");
  expect(await sentModels()).toEqual(["mock-b", "mock-b"]);
});
