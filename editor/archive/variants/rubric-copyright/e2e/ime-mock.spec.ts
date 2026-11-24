import { expect, test, type Page } from "@playwright/test";
import { DOC_END } from "@whomade/editor-sdk/testing";
import { askChat, editor, insertCard, login, startWriting } from "./helpers";

// Korean IME composition next to and inside an AI sentence card, in real Chrome (CDP
// Input.imeSetComposition, the same events a Korean IME sends). Chrome re-reads the composing
// text node, which is the AI card's node, so ProseMirror replaces the whole card with its new
// text; the SDK prov plugin must count only the new syllable as the writer's (SDK
// test/prov-edits.test.ts has the same cases without a browser).
//
// This test reads the provenance attributes of the editor DOM to check the recorded marks. Tests
// may; the page itself never shows or uses them (expectProvenanceHidden in mock.spec.ts).

/** Spans per paragraph: origin, /E for edited, /after for after_ai, then the text. */
async function spans(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".tiptap p")).map((p) =>
      Array.from(p.querySelectorAll("span[data-prov]"))
        .map((s) => {
          const e = s as HTMLElement;
          return `${e.getAttribute("data-origin")}${e.getAttribute("data-edited") ? "/E" : ""}${e.getAttribute("data-after-ai") ? "/after" : ""}:${e.textContent}`;
        })
        .join(" | "),
    ),
  );
}

/** The writer's sentence, then sentence card 0 at the end of it. Returns the card's text. */
async function setup(page: Page): Promise<string> {
  await login(page, "anything");
  await startWriting(page);
  await editor(page).click();
  await page.keyboard.insertText("내 글이다.");
  const cards = await askChat(page);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await insertCard(page, 0);
  await expect(editor(page)).toContainText(cards[0]);
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai:${cards[0]}`]);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  return cards[0];
}

/** Compose a Hangul syllable jamo by jamo like a Korean IME, then commit it. */
async function compose(page: Page, steps: string[], commit: string) {
  const cdp = await page.context().newCDPSession(page);
  for (const s of steps) {
    await cdp.send("Input.imeSetComposition", { text: s, selectionStart: s.length, selectionEnd: s.length });
    await page.waitForTimeout(50);
  }
  await cdp.send("Input.insertText", { text: commit });
  await page.waitForTimeout(50);
  await cdp.detach();
}

test("mock IME: syllables composed right after an AI card are the writer's; the card stays AI, unedited", async ({ page }) => {
  const card = await setup(page);
  await compose(page, ["ㄱ", "그"], "그");
  await compose(page, ["ㄹ", "리"], "리");
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai:${card} | human/after:그 | human:리`]);
});

test("mock IME: a syllable composed inside an AI card is the writer's; the rest of the card stays AI (edited)", async ({ page }) => {
  const card = await setup(page);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await compose(page, ["ㄱ", "그"], "그");
  const cut = Array.from(card).length - 5;
  const [head, tail] = [Array.from(card).slice(0, cut).join(""), Array.from(card).slice(cut).join("")];
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai/E:${head} | human/after:그 | ai/E:${tail}`]);
});

test("mock IME: composing the same syllable as the next one inside a card adds just one syllable", async ({ page }) => {
  const card = await setup(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  const chars = Array.from(card);
  const next = chars[chars.length - 3];
  await compose(page, [next], next);
  const text = [...chars.slice(0, -3), next, ...chars.slice(-3)].join("");
  await expect(editor(page)).toContainText(text);
  const got = (await spans(page))[0].split(" | ");
  // Which of the two equal syllables is counted as typed does not matter: same text either way.
  expect(got.filter((s) => s.startsWith("human/after:"))).toEqual([`human/after:${next}`]);
  expect(got.filter((s) => s.startsWith("ai/E:")).map((s) => s.slice(5)).join("") + next).toHaveLength(Array.from(card).length + 1);
  expect(got.some((s) => s.startsWith("ai:"))).toBe(false);
});

test("mock IME: a composition of the next syllable inside a card, cancelled, leaves the card's text as it was", async ({ page }) => {
  const card = await setup(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  const chars = Array.from(card);
  const next = chars[chars.length - 3];
  await compose(page, [next, ""], "");
  await expect(editor(page)).toContainText(card);
  // The syllable that went away is the composed one, not the card's own (same text either way).
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai/E:${card}`]);
});

test("mock IME: composed right after a card then deleted leaves the card as it was", async ({ page }) => {
  const card = await setup(page);
  await compose(page, ["ㄱ", "그"], "그");
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai:${card} | human/after:그`]);
  await page.keyboard.press("Backspace");
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai:${card}`]);
});

test("mock IME: Enter after a card, then a syllable on the new line", async ({ page }) => {
  const card = await setup(page);
  await page.keyboard.press("Enter");
  await compose(page, ["ㄱ", "그"], "그");
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai:${card}`, "human:그"]);
});

test("mock IME: right before a card's first character", async ({ page }) => {
  const card = await setup(page);
  for (let i = 0; i < Array.from(card).length; i++) await page.keyboard.press("ArrowLeft");
  await compose(page, ["ㄱ", "그"], "그");
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | human/after:그 | ai:${card}`]);
});

test("mock IME: a space then a syllable after a card", async ({ page }) => {
  const card = await setup(page);
  await page.keyboard.press("Space");
  await compose(page, ["ㄱ", "그"], "그");
  await expect.poll(() => spans(page)).toEqual([`human:내 글이다.  | ai:${card} | human/after:  | human:그`]);
});
