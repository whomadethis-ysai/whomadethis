import { CHAPTER_TASK, MAIN_REPLAY_UI_VERSION } from "./pilot-versions";
import { expect, test } from "@playwright/test";
import { expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { candidates, editor, finishResearchFlow, login, startWriting, toEnd, write, completeChapter, saveChapter, chooseAuthorClaim, TEXT, fitForSubmission } from "./helpers";
import { FIXED, SCREEN, literal } from "./labels";
import { acceptContinue, completeAdoption, sessionId, waitSaved } from "./helpers";
import { installCompatMock, startCompatMock } from "./compat-mock";
import { watchBrowserErrors } from "./browser-errors";

// Mock mode (SPEC 9 Playwright "mock"): no backend; any token logs in.
// CoAuthor flow (Lee et al., CHI 2022): Tab → up to five candidates at the cursor.

test("mock: current length gates have no color-based overflow cue", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  const area = editor(page);
  const submit = page.getByRole("button", { name: SCREEN.submitButton, exact: true });
  const meter = page.getByRole("progressbar", { name: SCREEN.counterMeter });
  await area.click();
  await page.keyboard.insertText("가".repeat(399));
  await expect(meter).toHaveAttribute("aria-valuetext", "399자");
  await expect(submit).toBeDisabled();
  await page.keyboard.insertText("나");
  await expect(meter).toHaveAttribute("aria-valuetext", "400자");
  await expect(submit).toBeEnabled();
  await page.keyboard.insertText("다".repeat(300));
  await expect(meter).toHaveAttribute("aria-valuetext", "700자");
  await expect(submit).toBeEnabled();
  await page.keyboard.insertText("라마");
  await expect(meter).toHaveAttribute("aria-valuetext", "702자");
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAccessibleDescription(/2자를 줄이면 제출할 수 있어요/);
  await expect(area.locator(".cw-overflow-text")).toHaveCount(0);
  await expect(area).toHaveAttribute("contenteditable", "true");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(meter).toHaveAttribute("aria-valuetext", "700자");
  await expect(submit).toBeEnabled();
});

test("mock: Tab gives candidates, ↓ + Enter inserts one as AI text, then the research flow", async ({ page }) => {
  test.setTimeout(120_000); // Completes the full Chapter rating gate.
  await login(page, "anything");
  await startWriting(page);
  // [연구] Research rule 3, checked on what the browser draws (SDK helper; keep this line).
  await expectProvenanceHidden(page);
  await write(page, TEXT.repeat(3));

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

  const displays: string[] = [];
  page.on("console", message => { if (message.text().startsWith("[cowrite mock] display")) displays.push(message.text()); });
  const pct = await finishResearchFlow(page);
  expect(pct).toMatch(/%/);
  // The server's display records (contract 2.27.0): the results once, then POST opened.
  await expect.poll(() => displays.length).toBe(2);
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

test("mock: Chapter PRE starts unanswered and supports five-point keyboard and numeric input", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page, TEXT.repeat(3));
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();

  const slider = page.getByRole("slider", { name: SCREEN.preRating, exact: true });
  await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "0%");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "5%");
  await slider.press("PageUp");
  await expect(slider).toHaveAttribute("aria-valuetext", "10%");
  await slider.press("PageDown");
  await expect(slider).toHaveAttribute("aria-valuetext", "5%");
  await slider.press("End");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "100%");
  await slider.press("Home");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuetext", "0%");

  const number = page.getByLabel(FIXED.ratingNumber(SCREEN.preRating));
  await number.press("End");
  await expect(number).toHaveValue("100");
  await number.press("Home");
  await expect(number).toHaveValue("0");
  await number.press("PageUp");
  await expect(number).toHaveValue("5");
  await number.press("PageDown");
  await expect(number).toHaveValue("0");
  await number.fill("6");
  await expect(number).not.toHaveAttribute("aria-invalid", "true");
  await number.press("5");
  await expect(slider).toHaveAttribute("aria-valuetext", "65%");
  await number.fill("63");
  await expect(number).not.toHaveAttribute("aria-invalid", "true");
  await number.blur();
  await expect(number).toHaveAttribute("aria-invalid", "true");
  await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await number.fill("65");
  await expect(slider).toHaveAttribute("aria-valuetext", "65%");
  await page.getByLabel(SCREEN.preReason).fill("테스트");
  // Chapter v2 also requires the existing authorship response.
  await expect(page.getByRole("button", { name: SCREEN.preDone })).toBeDisabled();
  await chooseAuthorClaim(page);
  await expect(page.getByRole("button", { name: SCREEN.preDone })).toBeEnabled();
});

// What a screen reader announces comes from the accessibility tree (roles + names).
test("mock: screen-reader view of every screen (roles and names)", async ({ page }) => {
  test.setTimeout(120_000); // Completes the full Chapter rating gate.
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
  await write(page, TEXT.repeat(3));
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
  await chooseAuthorClaim(page);
  await page.getByRole("button", { name: SCREEN.preDone }).click();

  // Results: heading, legend list, a text summary of origins, metrics as a table
  await completeChapter(page);
  await expect(page.getByRole("heading", { level: 1, name: FIXED.resultsTitle })).toBeVisible();
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("table").filter({has:page.getByRole("rowheader",{name:FIXED.sourceRow})}).getByRole("row")).toHaveCount(FIXED.metricRows);
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
  // CoAuthor measures from hooks.ts

});

test("mock: every Chapter is saved before any feedback", async ({page}) => {
  test.setTimeout(120_000); // Completes the full Chapter rating gate.
  await login(page,"anything"); await startWriting(page);
  await write(page,TEXT.repeat(2));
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
  await chooseAuthorClaim(page);
  await page.getByRole("button",{name:SCREEN.preDone}).click();
  const review=page.getByRole("region",{name:"글뭉치별 기여 평가"});
  const stages=review.getByRole("navigation").getByRole("button");
  await expect(stages.first()).toBeVisible();
  await saveChapter(page);
  await expect(review.getByRole("button",{name:"모든 글뭉치 평가를 마치고 결과 보기"})).toBeDisabled();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toHaveCount(0);
  await expect(review.getByRole("columnheader",{name:"AI 평가"})).toHaveCount(0);
  for (const chapter of (await stages.all()).slice(1)) {
    await chapter.click();
    await saveChapter(page);
  }
  await review.getByRole("button",{name:"평가 완료 · 결과 보기"}).click();
  await expect(page.getByRole("heading",{name:FIXED.resultsTitle})).toBeVisible();
  const acceptance = page.getByRole("progressbar", { name: "처리한 AI 제안 중 수락 비율" });
  await expect(acceptance).toHaveAttribute("aria-valuetext", "수락 2건 / 결정 2건, 100%");
});

test.describe("mock compatibility across reloads", () => {
  test.use({ baseURL: "http://localhost:3003/v/continue/" });
  let sdkMock: Awaited<ReturnType<typeof startCompatMock>>;
  test.beforeAll(async () => { sdkMock = await startCompatMock(); });
  test.afterAll(async () => { await sdkMock?.close(); });

  for (const protocol of ["keyword-adoption-v1", "keyword-adoption-v2"] as const) {
    test(`${protocol} reopens the same draft and gates results on adoption ratings`, async ({ page }) => {
      const console = watchBrowserErrors(page);
      const mock = await installCompatMock(page, sdkMock, console.expectInjectedError);
      const sid = await mock.seed(protocol);
      await login(page);
      await page.goto(`?sid=${sid}`);
      await expect(editor(page)).toHaveAttribute("contenteditable", "true");
      await write(page, TEXT.slice(0, 120));
      await acceptContinue(page);
      await fitForSubmission(page, protocol === "keyword-adoption-v1" ? 120 : 180, 200);
      await waitSaved(page);
      const savedText = await editor(page).textContent();
      await page.reload();
      await expect(editor(page)).toHaveText(savedText!);
      await expect(page.getByText(protocol === "keyword-adoption-v1" ? /목표 120–200자/ : /목표 180–200자/)).toBeVisible();
      expect(sessionId(page)).toBe(sid);

      await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
      const slider = page.getByRole("slider", {name: SCREEN.preRating, exact: true});
      await expect(slider).toHaveAttribute("step", "1");
      await slider.press("ArrowRight");
      await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
      await expect(page.getByText("처음 값은 막대를 누르거나 숫자로 입력해 고르세요.")).toBeVisible();
      await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("79");
      await slider.press("ArrowRight");
      await expect(slider).toHaveAttribute("aria-valuetext", "80%");
      await page.getByLabel(SCREEN.preReason).fill("이전 작성 기록에 대한 응답입니다.");
      const pre = page.getByRole("button", { name: SCREEN.preDone });
      if (protocol === "keyword-adoption-v2") {
        mock.failNext("/survey/pre");
        await pre.click();
        await expect(page.getByRole("alert").filter({hasText:"저장하지 못했어요."})).toBeVisible();
      }
      await pre.click();
      const review = page.getByRole("region", {name:"채택도 사후 평가"});
      await expect(review.getByRole("navigation").getByRole("button")).toHaveCount(1);
      await expect(review.getByRole("button", {name:"모든 평가를 마치고 결과 보기"})).toBeDisabled();
      await expect(page.getByRole("heading", {name: FIXED.resultsTitle})).toHaveCount(0);
      await completeAdoption(page);
      await expect(page.getByRole("heading", {name: FIXED.resultsTitle})).toBeVisible();
      if (protocol === "keyword-adoption-v2") {
        await page.getByRole("button", { name: SCREEN.reassessButton }).click();
        await page.getByText(SCREEN.postUnchanged, {exact:true}).click();
        await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("75");
        await page.getByLabel(SCREEN.postReason).fill("다시 확인한 응답입니다.");
        const post = page.getByRole("button", {name:SCREEN.postSubmit, exact:true});
        mock.failNext("/survey/post");
        await post.click();
        await expect(page.getByRole("alert").filter({hasText:"저장하지 못했어요."})).toBeVisible();
        await post.click();
        await expect(page.getByRole("heading", {name:SCREEN.doneHeading})).toBeVisible();
      }
      expect(console.errors).toEqual([]);
    });
  }

  test("LegacyWriter reopens a human-draft session with its own tool card", async ({ page }) => {
    const { errors } = watchBrowserErrors(page);
    const mock = await installCompatMock(page, sdkMock);
    const sid = await mock.seed();
    await login(page);
    await page.goto(`?sid=${sid}`);
    const tools = page.getByRole("complementary", {name:SCREEN.toolsAside});
    await expect(tools.getByRole("region", {name:"인간 초안"})).toBeVisible();
    await expect(tools).toHaveCSS("padding-top", "20px");
    await expect(tools).toHaveCSS("overflow-y", "visible");
    await expect(tools).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await write(page);
    await waitSaved(page);
    await expectProvenanceHidden(page);
    await page.reload();
    await expect(editor(page)).toHaveText(TEXT);
    await expect(tools.getByRole("button", {name:"인간 초안 확정"})).toBeDisabled();
    expect(sessionId(page)).toBe(sid);
    expect(errors).toEqual([]);
  });

  for (const postPct of [70, 55]) {
    test(`independent POST restores its draft and compares only after saving ${postPct}%`, async ({page}, info) => {
      test.setTimeout(120_000);
      const console = watchBrowserErrors(page);
      await installCompatMock(page, sdkMock);
      // Server display records (contract 2.27.0): every POST /display answer, in order.
      const displays: {kind: string; shown_at: string; differs: boolean; summary: Record<string, unknown> | null}[] = [];
      page.on("response", response => {
        if (response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/display")) {
          void response.json().then(body => displays.push(body));
        }
      });
      await login(page); await startWriting(page); await write(page, TEXT.repeat(3)); await waitSaved(page);
      await page.getByRole("button",{name:SCREEN.submitButton,exact:true}).click();
      await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("70");
      await page.getByLabel(SCREEN.preReason).fill("사전 응답 원문");
      await chooseAuthorClaim(page);
      await page.getByRole("button",{name:SCREEN.preDone}).click();
      await completeChapter(page);
      const requests: string[] = [];
      page.on("request", request => { if (request.method() === "GET") requests.push(new URL(request.url()).pathname); });
      await page.getByRole("button",{name:SCREEN.reassessButton}).click();
      const sid = sessionId(page);
      const endpoint = `/sessions/${sid}/survey/`;
      await expect(sdkMock.request("GET", endpoint + "pre", undefined)).rejects.toMatchObject({status:409});
      await expect(sdkMock.request("GET", endpoint + "post", undefined)).rejects.toMatchObject({status:409});
      const pct = page.getByLabel(FIXED.ratingNumber(SCREEN.postRating));
      const reason = page.getByLabel(SCREEN.postReason);
      const slider = page.getByRole("slider",{name:SCREEN.postRating,exact:true});
      const submit = page.getByRole("button",{name:SCREEN.postSubmit,exact:true});
      await expect(slider).toHaveAttribute("step","5");
      await expect(slider).toHaveAttribute("aria-valuetext",FIXED.noValue);
      await expect(pct).toHaveValue("");
      await expect(reason).toHaveValue("");
      await expect(page.getByRole("radio",{checked:true})).toHaveCount(0);
      await expect(page.getByText("사전 응답 원문")).toHaveCount(0);
      await expect(page.getByRole("button",{name:"작성 전후 평가 비교 보기"})).toHaveCount(0);
      await expect(submit).toBeDisabled();
      await page.reload();
      await expect(pct).toHaveValue("");
      await pct.fill("56");
      await pct.blur();
      await expect(pct).toHaveAttribute("aria-invalid","true");
      await expect(submit).toBeDisabled();
      await pct.fill(String(postPct));
      await reason.fill("복원할 독립 응답");
      await page.getByRole("radio",{name:"아니요",exact:true}).check();
      await expect.poll(() => page.evaluate(id => JSON.parse(sessionStorage.getItem("cowrite:post_draft:" + id + ":independent") ?? "{}").reason,sid))
        .toBe("복원할 독립 응답");
      await page.reload();
      await expect(pct).toHaveValue(String(postPct));
      await expect(reason).toHaveValue("복원할 독립 응답");
      await expect(page.getByRole("radio",{name:"아니요",exact:true})).toBeChecked();
      await page.screenshot({path:info.outputPath("post-independent.png")});
      expect(requests.filter(path => /\/survey\/(?:pre|post)$/.test(path))).toEqual([]);
      await submit.click();
      await expect(page.getByRole("heading",{name:SCREEN.doneHeading})).toBeVisible();
      await page.getByRole("button",{name:"작성 전후 평가 비교 보기"}).click();
      await expect(page.getByRole("region",{name:"PRE·POST 비교"})).toContainText(`${postPct - 70}%p`);
      await expect(page.getByRole("region",{name:"PRE·POST 비교"})).toContainText("사전 응답 원문");
      expect(await sdkMock.request("GET", endpoint + "post", undefined)).toMatchObject({
        new_pct:postPct, author_claim:"no", reason:"복원할 독립 응답",
        changed_computed:postPct !== 70, author_claim_changed_computed:true,
      });
      expect(await sdkMock.request("GET", endpoint + "post", undefined)).not.toHaveProperty("changed");
      expect(await sdkMock.request("GET", endpoint + "comparison", undefined)).toMatchObject({difference_pp:postPct-70});
      expect(await sdkMock.request("GET", endpoint + "pre", undefined)).toMatchObject({self_pct:70,reason:"사전 응답 원문",author_claim:"yes"});
      // Results once (with the shown numbers), POST opened on each of the three loads but kept at
      // the first server time, then the comparison.
      await expect.poll(() => displays.map(d => d.kind)).toEqual(["results_shown", "post_opened", "post_opened", "post_opened", "comparison_shown"]);
      expect(displays[0].summary).toMatchObject({review:"chapter", verification:"unverified"});
      const opened = displays.filter(d => d.kind === "post_opened");
      expect(new Set(opened.map(d => d.shown_at)).size).toBe(1);
      expect(opened.every(d => !d.differs && d.summary === null)).toBe(true);
      expect(console.errors).toEqual([]);
    });
  }

  test("study capability keeps the previous Chapter task and UI without Judge consent", async ({page}) => {
    await installCompatMock(page, sdkMock);
    await page.route("**/sessions/judge-consent", route =>
      route.fulfill({json:{enabled:false,chapter_v6:false}}));
    await page.goto("./");
    await page.getByLabel(SCREEN.tokenLabel).fill("anything");
    await page.getByRole("button", {name:SCREEN.loginButton}).click();
    await expect(page.getByRole("heading", {name:"무엇에 대해 쓸까요?"})).toBeVisible();
    await expect(page.getByText("오늘의 질문을 읽고, 그 질문에 답하는 글의 주제를 자유롭게 정해 주세요.")).toBeVisible();
    const question = page.locator(".jr-question");
    await expect(question).toContainText("오늘의 질문");
    await expect(question).toContainText("최근 내 생각을 바꾼 작은 순간은 무엇인가요?");
    for (const help of [
      "오늘의 질문에 답할 글의 제목이나 주제를 적어 주세요.",
      "쉼표로 구분해 중복 없이 1–8개를 적어 주세요. AI가 제안할 때 참고해요. 본문 글자 수에는 포함되지 않아요.",
      "이 글에서 전달하고 싶은 생각이나 메시지를 자유롭게 적어 주세요.",
    ]) await expect(page.getByText(help, {exact:true})).toBeVisible();
    const writingMode = page.getByRole("region", {name:"작성 방식"});
    await expect(writingMode).toBeVisible();
    const legacyGuidance = [
      "400–700자로 작성해 주세요. 글쓰기를 시작하면 세 작성 역할 중 하나가 배정돼요.",
      "AI 후보는 자유롭게 선택·거절·수정할 수 있어요. 글을 완성하면 글뭉치별로 평가해요.",
    ];
    for (const line of legacyGuidance) await expect(writingMode.getByText(line, {exact:true})).toBeVisible();
    await expect(page.getByLabel("기계 평가 공개에 동의합니다")).toHaveCount(0);
    const sent = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/sessions"));
    await startWriting(page);
    expect((await sent).postDataJSON()).toMatchObject({
      results_ui_version:"junhyun-review-cowrite-chapter-v3",
      task_version:"junhyun-review-chapter-v2-default-v1",
      task_text:legacyGuidance.join("\n"),
      keyword_seed:{protocol:"keyword-chapter-v2",question:"최근 내 생각을 바꾼 작은 순간은 무엇인가요?"},
    });
    expect((await sent).postDataJSON()).not.toHaveProperty("rubric_version");
  });

  for (const [build, enabled, chapter_v6, shown] of [
    ["on", true, true, true],
    ["on", false, true, false],
    ["on", true, false, false],
    ["on", false, false, false],
    ["off", true, true, false],
  ] as const) {
    test(`Judge consent capability: build ${build}, enabled ${enabled}, v6 ${chapter_v6}`, async ({ page }) => {
      await installCompatMock(page, sdkMock);
      await page.route("**/sessions/judge-consent", route => route.fulfill({json:{enabled, chapter_v6}}));
      const capability = page.waitForResponse(response => response.url().endsWith("/sessions/judge-consent"));
      if (build === "off") await page.goto("http://localhost:3004/v/continue/");
      else await page.goto("./");
      await page.getByLabel(SCREEN.tokenLabel).fill("anything");
      await page.getByRole("button", {name:SCREEN.loginButton}).click();
      expect(await (await capability).json()).toEqual({enabled, chapter_v6});
      // A rendered task and an enabled CTA ensure that the client applied the response.
      await expect(page.getByText(chapter_v6 ? CHAPTER_TASK.text : "최근 내 생각을 바꾼 작은 순간은 무엇인가요?", {exact:true})).toBeVisible();
      await page.getByLabel(SCREEN.topicLabel).fill("바닷가 여행");
      await page.getByLabel(SCREEN.keywordsLabel).fill("바다");
      await page.getByLabel(SCREEN.intentLabel).fill("여행 이야기");
      await expect(page.getByRole("button", {name:SCREEN.startButton})).toBeEnabled();
      const consent = page.getByRole("checkbox", {name:"기계 평가 공개에 동의합니다"});
      if (shown) await expect(consent).toBeVisible();
      else await expect(consent).toHaveCount(0);
    });
  }

  test("default Chapter submits the visible task version, announces failure and retries", async ({ page }) => {
    const console = watchBrowserErrors(page);
    const mock = await installCompatMock(page, sdkMock, console.expectInjectedError);
    await login(page);
    await expect(page.getByText(CHAPTER_TASK.text, { exact:true })).toBeVisible();
    await page.getByLabel(SCREEN.topicLabel).fill("바닷가 여행");
    await page.getByLabel(SCREEN.keywordsLabel).fill("여행, 바다");
    await page.getByLabel(SCREEN.intentLabel).fill("여행을 돌아봅니다.");
    mock.failNext("/sessions");
    const start = page.getByRole("button", {name:SCREEN.startButton});
    await start.click();
    await expect(page.getByRole("alert").filter({hasText:"글을 시작하지 못했어요."})).toBeVisible();
    await start.click();
    await expect(editor(page)).toHaveAttribute("contenteditable", "true");
    expect(mock.creation).toMatchObject({
      keyword_seed: {protocol:"keyword-chapter-v2"},
      submit_min_chars:400,
      submit_max_chars:700,
      results_ui_version:MAIN_REPLAY_UI_VERSION,
      task_version:CHAPTER_TASK.version,
      task_text:CHAPTER_TASK.text,
      rubric_version:"chapter-contribution-ownership-inverse-v2",
    });
    expect(console.errors).toEqual([]);
  });
});

test("Chapter writing retains the paper, tools and submit bar at all review widths", async ({ page }) => {
  const { errors } = watchBrowserErrors(page);
  await login(page);
  await startWriting(page);
  await write(page, TEXT.repeat(3));
  await waitSaved(page);
  const paper = page.getByRole("main", {name:SCREEN.writingMain});
  const tools = page.getByRole("complementary", {name:SCREEN.toolsAside});
  const submit = page.getByRole("button",{name:SCREEN.submitButton,exact:true});
  for (const [width,height] of [[1440,900],[1280,800],[960,800],[820,900],[768,900],[390,844],[320,720]]) {
    await page.setViewportSize({width,height});
    await expect(paper).toBeVisible();
    await expect(tools.getByRole("heading",{name:"AI 도구"})).toBeVisible();
    await expect(submit).toBeEnabled();
    const paperBox = (await paper.boundingBox())!;
    const toolsBox = (await tools.boundingBox())!;
    const submitBox = (await submit.boundingBox())!;
    if (width > 960) expect(toolsBox.x).toBeGreaterThanOrEqual(paperBox.x + paperBox.width);
    else {
      expect(toolsBox.y).toBeGreaterThanOrEqual(paperBox.y + paperBox.height);
      expect(paperBox.width).toBeGreaterThanOrEqual(width - 32);
    }
    expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(height);
    expect(await editor(page).evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(width < 400 ? width - 70 : 500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (process.env.PR32_UI_CAPTURE) {
      await page.evaluate(() => window.scrollTo({top:0,behavior:"instant"}));
      await page.screenshot({path:`${process.env.PR32_UI_CAPTURE}/writing-${width}.png`});
    }
  }
  expect(errors).toEqual([]);
});

for (const code of ["consent_required", "variant_not_allowed"] as const) {
  test(`study onboarding recovery from Chapter Topic: ${code}`, async ({page}) => {
    const backend = await startCompatMock();
    try {
      await installCompatMock(page, backend);
      await page.route("**/__e2e/api/v1/sessions", async route => {
        if (route.request().method() !== "POST") return route.fallback();
        await route.fulfill({status:403,json:{error:{code, details:{
          rule:code === "consent_required" ? "onboarding_missing" : "onboarding_variant_mismatch",
        }}}});
      });
      await page.goto("http://localhost:3003/v/continue/");
      await page.getByLabel(SCREEN.tokenLabel).fill("synthetic-onboarding");
      await page.getByRole("button",{name:SCREEN.loginButton}).click();
      await page.getByLabel(SCREEN.topicLabel).fill("합성 Topic");
      await page.getByLabel(SCREEN.keywordsLabel).fill("바다");
      await page.getByLabel(SCREEN.intentLabel).fill("합성 연구 흐름");
      await page.getByRole("button",{name:SCREEN.startButton}).click();
      await expect(page.getByRole("link",{name:"연구 참여 안내로 이동"}))
        .toHaveAttribute("href","/onboarding/");
      await expect(editor(page)).toHaveCount(0);
    } finally {
      await backend.close();
    }
  });
}

test("study one writing at a time from Chapter Topic: session_in_progress (contract 2.31.0)", async ({page}) => {
  const backend = await startCompatMock();
  try {
    await installCompatMock(page, backend);
    await page.route("**/__e2e/api/v1/sessions", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fulfill({status:409,json:{error:{code:"session_in_progress", details:{
        session_id:"11111111-2222-3333-4444-555555555555", variant:"rubric-copyright", status:"writing",
      }}}});
    });
    await page.goto("http://localhost:3003/v/continue/");
    await page.getByLabel(SCREEN.tokenLabel).fill("synthetic-onboarding");
    await page.getByRole("button",{name:SCREEN.loginButton}).click();
    await page.getByLabel(SCREEN.topicLabel).fill("합성 Topic");
    await page.getByLabel(SCREEN.keywordsLabel).fill("바다");
    await page.getByLabel(SCREEN.intentLabel).fill("합성 연구 흐름");
    await page.getByRole("button",{name:SCREEN.startButton}).click();
    await expect(page.getByRole("link",{name:"쓰던 글 이어 쓰기"}))
      .toHaveAttribute("href","/v/chat/?sid=11111111-2222-3333-4444-555555555555");
    await expect(page.getByRole("link",{name:"연구 참여 안내로 이동"})).toHaveCount(0);
    await expect(editor(page)).toHaveCount(0);
    // Before starting, the other method is one button away (rehearsal 2026-11-30).
    await expect(page.getByRole("button",{name:"글쓰기 방식 다시 고르기"})).toBeVisible();
  } finally {
    await backend.close();
  }
});
