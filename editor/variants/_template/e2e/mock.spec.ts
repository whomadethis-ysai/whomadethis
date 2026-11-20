import { expect, test, type Page } from "@playwright/test";
import { DOC_END, expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN, literal } from "./labels";
import { TEXT, acceptVocab, editor, finishResearchFlow, login, selectStart, startWriting, write } from "./helpers";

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

// SPEC 5.10: text copied, cut or dragged inside the editor comes back with its marks; text from
// outside is blocked with a notice. Keys are pressed right after selecting, as fast typists do.
test.describe("mock: copy, cut, drag inside the editor", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const ai = (page: Page) => page.locator('.tiptap span[data-origin="ai"]');

  test("copy and cut keep the AI mark; outside text is blocked", async ({ page }) => {
    await login(page, "anything");
    await startWriting(page);
    await write(page);
    await acceptVocab(page);
    const start = (await editor(page).innerText()).trim();

    // Copy the AI text and paste it at the end: two AI spans, same text.
    await ai(page).first().dblclick();
    await page.keyboard.press(`${mod}+c`);
    await page.keyboard.press(`${mod}+ArrowDown`);
    await page.keyboard.press("End");
    await page.keyboard.press(`${mod}+v`);
    await expect(ai(page)).toHaveCount(2);
    await expect(ai(page).last()).toHaveText("수정");

    // Cut it back out and paste it at the start: nothing lost, still AI (it joins the AI text
    // already there, same suggestion).
    await ai(page).last().dblclick();
    await page.keyboard.press(`${mod}+x`);
    await expect(ai(page)).toHaveCount(1);
    await page.keyboard.press(`${mod}+ArrowUp`);
    await page.keyboard.press(`${mod}+v`);
    await expect(ai(page)).toHaveCount(1);
    await expect(ai(page)).toHaveText("수정[수정]");
    expect(Array.from((await editor(page).innerText()).trim()).length).toBe(Array.from(start).length + 2);

    // Text from outside: nothing changes, the writer is told why.
    const before = await editor(page).innerText();
    await editor(page).evaluate((el) => {
      const data = new DataTransfer();
      data.setData("text/plain", "밖에서 가져온 글");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(page.getByRole("status").filter({ hasText: FIXED.pasteBlocked })).toBeVisible();
    expect(await editor(page).innerText()).toBe(before);
  });

  test("dragging moves text with its mark, keeps what was copied, blocks outside drops", async ({ page }) => {
    await login(page, "anything");
    await startWriting(page);
    await write(page);
    await acceptVocab(page);
    const start = (await editor(page).innerText()).trim();

    // Copied before the drag: still pasteable after it.
    await selectStart(page, 2);
    await page.keyboard.press(`${mod}+c`);

    // Headless Chrome does not start a native drag from selected text, so the drag events
    // ProseMirror listens to are sent by hand (one DataTransfer, like the browser does).
    await ai(page).first().dblclick();
    const to = await editor(page).locator("p").last().boundingBox();
    await editor(page).evaluate((el, at) => {
      const span = el.querySelector('span[data-origin="ai"]')!;
      const box = span.getBoundingClientRect();
      const data = new DataTransfer();
      const opts = (x: number, y: number) => ({ dataTransfer: data, bubbles: true, cancelable: true, clientX: x, clientY: y });
      span.dispatchEvent(new DragEvent("dragstart", opts(box.x + box.width / 2, box.y + box.height / 2)));
      el.dispatchEvent(new DragEvent("dragover", opts(at.x, at.y)));
      el.dispatchEvent(new DragEvent("drop", opts(at.x, at.y)));
      span.dispatchEvent(new DragEvent("dragend", opts(at.x, at.y)));
    }, { x: to!.x + to!.width - 2, y: to!.y + to!.height - 4 });

    // Double-click selected the word "수정": it moved to the end, the brackets stayed. Both AI.
    await expect(ai(page)).toHaveCount(2);
    await expect(ai(page).first()).toHaveText("[]");
    await expect(ai(page).last()).toHaveText("수정");
    const end = (await editor(page).innerText()).trim();
    expect(Array.from(end).length).toBe(Array.from(start).length);
    expect(end.endsWith("수정")).toBe(true);

    await editor(page).click();
    await page.keyboard.press(`${mod}+ArrowUp`);
    await page.keyboard.press(`${mod}+v`);
    await expect(editor(page)).toContainText("[수[]");
    expect(Array.from((await editor(page).innerText()).trim()).length).toBe(Array.from(start).length + 2);

    // A drop that did not start in this editor (another tab, another app) is blocked.
    const before = await editor(page).innerText();
    await editor(page).evaluate((el) => {
      const box = el.getBoundingClientRect();
      const data = new DataTransfer();
      data.setData("text/plain", "수정");
      const opts = { dataTransfer: data, bubbles: true, cancelable: true, clientX: box.x + 10, clientY: box.y + 10 };
      el.dispatchEvent(new DragEvent("dragover", opts));
      el.dispatchEvent(new DragEvent("drop", opts));
    });
    await expect(page.getByRole("status").filter({ hasText: FIXED.pasteBlocked })).toBeVisible();
    expect(await editor(page).innerText()).toBe(before);
  });
});

test("mock: going back — PRE to writing, POST to results; browser back never leaves the app", async ({ page }) => {
  const submit = async () => {
    await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  };
  const results = page.getByRole("heading", { name: FIXED.resultsTitle });
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await submit();

  // The PRE button goes back to the same text, which can be edited and submitted again.
  await page.getByRole("button", { name: SCREEN.preBack }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(editor(page)).toContainText(TEXT);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 끝.");
  await submit();

  // The browser's back on PRE does the same.
  await page.goBack();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(editor(page)).toContainText("끝.");
  // On the writing screen it does nothing.
  await page.goBack();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await submit();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
  await page.getByLabel(SCREEN.preReason).fill("대부분 직접 썼다");
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  await expect(results).toBeVisible();

  // Results: no way back to PRE, and the browser's back stays here.
  await expect(page.getByRole("button", { name: SCREEN.preBack })).toHaveCount(0);
  await page.goBack();
  await expect(results).toBeVisible();

  // POST back to results (button and browser), keeping what was typed.
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await page.getByLabel(SCREEN.postReason).fill("결과가 비슷했다");
  await page.getByRole("button", { name: SCREEN.postBack }).click();
  await expect(results).toBeVisible();
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await expect(page.getByLabel(SCREEN.postReason)).toHaveValue("결과가 비슷했다");
  await page.goBack();
  await expect(results).toBeVisible();
  expect(new URL(page.url()).pathname).toContain("/v/");
});
