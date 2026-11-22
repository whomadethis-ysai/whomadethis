import { expect, type Page } from "@playwright/test";
import { DOC_START } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN } from "./labels";

/** 131 characters: enough to submit (120–700). */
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

/** Ask the chat for sentences; resolves with the text of each sentence card of the newest answer. */
export async function askChat(page: Page, prompt = "저녁 풍경을 그리는 문장을 써 줘") {
  const before = await page.getByRole("article").count();
  await page.getByLabel(SCREEN.promptBox).fill(prompt);
  await page.getByRole("button", { name: SCREEN.sendButton }).click();
  await expect(page.getByRole("article")).toHaveCount(before + 1, { timeout: 20_000 });
  await expect(page.getByLabel(SCREEN.promptBox)).toHaveValue("");
  const answer = page.getByRole("article").last();
  await expect(answer).toContainText(prompt);
  return answer.locator("li p").allTextContents();
}

/** Put sentence card `index` of the newest answer into the text at the cursor. */
export async function insertCard(page: Page, index: number) {
  await page.getByRole("article").last().getByRole("button", { name: SCREEN.insertButton }).nth(index).click();
}

/** Select the first `n` characters, ask "이 부분 다듬기" with an instruction, and accept. */
export async function acceptRefine(page: Page, n = 3, instruction = "더 담백하게") {
  await selectStart(page, n);
  await page.getByLabel(SCREEN.refineBox).fill(instruction);
  await page.getByRole("button", { name: SCREEN.refineButton, exact: true }).click();
  await expect(page.locator(".cw-diff-ins")).toContainText("[다듬음]");
  await page.getByRole("button", { name: FIXED.acceptButton }).click();
  await expect(page.locator(".cw-review")).toHaveCount(0);
}

/** The copyright items of PRE and POST: registration guess and felt ownership (1–5). */
export async function answerCopyright(page: Page, guess: "전체 인정" | "일부 인정" | "불인정", ownership: number) {
  await expect(page.getByText(SCREEN.guessNote, { exact: true })).toBeVisible();
  await page.getByRole("radiogroup", { name: SCREEN.guessGroup }).getByText(guess, { exact: true }).click();
  await page.getByRole("radiogroup", { name: SCREEN.ownershipGroup }).getByText(String(ownership), { exact: true }).click();
}

/** The mock AI solo draft (SDK mock = server mock_ai.mock_review_panel): first sentence names the topic. */
export const soloOpening = (topic: string) => `[mock] ${topic}에 대한 짧은 이야기.`;

/** Results: the AI solo draft next to the participant's text. Returns the draft text. */
export async function expectSoloDraft(page: Page, topic: string) {
  const section = page.getByRole("region", { name: SCREEN.soloHeading });
  await expect(section.getByRole("figure", { name: SCREEN.soloAi })).toContainText(soloOpening(topic), { timeout: 15_000 });
  await expect(section.getByRole("figure", { name: SCREEN.soloMine })).toBeVisible();
  return (await section.getByRole("figure", { name: SCREEN.soloAi }).locator("p").textContent()) ?? "";
}

/** POST item "두 글이 얼마나 다르다고 느끼나요?" (1–5). */
export async function answerSoloDifference(page: Page, value: number) {
  await page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup }).getByText(String(value), { exact: true }).click();
}

export type Quadrant = keyof typeof SCREEN.quadrantCells;

/** POST item: pick the participant's own cell of the four-cell grid. */
export async function answerQuadrant(page: Page, cell: Quadrant) {
  await page.getByRole("radiogroup", { name: SCREEN.quadrantGroup }).getByRole("radio", { name: SCREEN.quadrantCells[cell] }).check();
}

/** Done screen: the grid marks both cells (computed null = no computed cell) and the text list says the same. */
export async function expectQuadrantResult(page: Page, chosen: Quadrant, computed: Quadrant | null) {
  const section = page.getByRole("region", { name: SCREEN.quadrantHeading });
  await expect(section).toBeVisible();
  await expect(section.getByText(SCREEN.copyrightDisclaimer)).toBeVisible();
  // The text list is for screen readers only (Astryx VisuallyHidden); the grid is what is seen.
  const list = section.getByRole("list", { name: SCREEN.quadrantList });
  await expect(list.getByRole("listitem").filter({ hasText: SCREEN.chosenMark })).toContainText(SCREEN.quadrantCells[chosen], { timeout: 15_000 });
  if (computed) await expect(list.getByRole("listitem").filter({ hasText: SCREEN.computedMark })).toContainText(SCREEN.quadrantCells[computed]);
  // The picture: each mark sits in exactly one cell (the grid itself is aria-hidden; the list is its text).
  for (const cell of Object.keys(SCREEN.quadrantCells) as Quadrant[]) {
    const box = section.locator(`[data-quadrant="${cell}"]`);
    await expect(box).toContainText(SCREEN.quadrantNames[cell]);
    await expect(box).toBeVisible();
    await expect(box.getByText(SCREEN.chosenMark, { exact: true })).toHaveCount(cell === chosen ? 1 : 0);
    await expect(box.getByText(SCREEN.computedMark, { exact: true })).toHaveCount(cell === computed ? 1 : 0);
  }
}

/** Submit → PRE → results (checks the copyright range, then `onResults`) → POST → done. Returns the range text. */
export async function finishResearchFlow(page: Page, expectRange?: RegExp, onResults?: () => Promise<void>) {
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("대부분 직접 썼다");
  await answerCopyright(page, "일부 인정", 4);
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  await expect(page.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.locator(".cw-word-ai, .cw-word-ai_edited").first()).toBeVisible();
  await expect(page.getByText(SCREEN.copyrightDisclaimer)).toBeVisible();
  const range = page.getByText(SCREEN.rangeText);
  await expect(range).toBeVisible({ timeout: 15_000 });
  if (expectRange) await expect(range).toHaveText(expectRange);
  const rangeText = await range.textContent();
  if (onResults) await onResults();
  const solo = page.getByRole("region", { name: SCREEN.soloHeading });
  await expect(solo.getByRole("figure", { name: SCREEN.soloAi })).toBeVisible({ timeout: 15_000 });
  // A results v5 session: the solo sentence names what the prompt was given (length and form too).
  await expect(solo).toContainText(SCREEN.soloNote);
  await expect(solo.getByText(SCREEN.soloLead, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await expect(page.getByLabel(SCREEN.postUnchanged)).toBeChecked();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("75");
  await page.getByLabel(SCREEN.postReason).fill("결과가 비슷했다");
  await answerCopyright(page, "불인정", 3);
  await answerSoloDifference(page, 4);
  await answerQuadrant(page, "aligned_high");
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  return rangeText;
}

export type Verdict = keyof typeof SCREEN.verdictWords;

/**
 * Results: the verdict bar names the verdict and range in its text alternative, shows the reason,
 * and emphasizes only the current word (bold, the verdict's colour); the other two stay dim.
 */
export async function expectVerdict(page: Page, verdict: Verdict, range: string) {
  const section = page.getByRole("region", { name: SCREEN.copyrightHeading });
  await expect(section.getByRole("img", { name: SCREEN.verdictAlt(SCREEN.verdictWords[verdict], range) })).toBeVisible({ timeout: 15_000 });
  await expect(section.getByText(SCREEN.verdictLabel, { exact: true })).toBeVisible();
  await expect(section.getByText(SCREEN.verdictReasons[verdict], { exact: true })).toBeVisible();
  await expect(section.getByText(SCREEN.verdictQuadrantNote, { exact: true })).toBeVisible();
  const words = section.locator(".mt-verdict-word");
  await expect(words).toHaveText(Object.values(SCREEN.verdictWords));
  const styles = await words.evaluateAll((els) =>
    els.map((el) => {
      const text = el.firstElementChild as HTMLElement;
      const s = getComputedStyle(text);
      return { text: el.textContent, weight: Number(s.fontWeight), size: parseFloat(s.fontSize), color: s.color };
    }),
  );
  const on = styles.find((s) => s.text === SCREEN.verdictWords[verdict])!;
  const off = styles.filter((s) => s !== on);
  for (const o of off) {
    expect(on.weight, `${on.text} is bolder than ${o.text}`).toBeGreaterThan(o.weight);
    expect(on.size).toBeGreaterThan(o.size);
    expect(on.color).not.toBe(o.color);
  }
  expect(off[0].color).toBe(off[1].color);
}

/** Results: open the folded guide criteria and return the table. */
export async function openCriteria(page: Page) {
  const section = page.getByRole("region", { name: SCREEN.copyrightHeading });
  const table = section.getByRole("table", { name: SCREEN.guideTable });
  await expect(table).toBeHidden();
  const toggle = section.getByRole("button", { name: SCREEN.criteriaToggle });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(table).toBeVisible();
  return table;
}
