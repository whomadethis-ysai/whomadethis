import { expect, test, type Page } from "@playwright/test";
import { DOC_END, DOC_START, expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import { FIXED, SCREEN } from "./labels";
import {
  TEXT,
  acceptRefine,
  answerAiShare,
  answerCopyright,
  answerPre,
  answerQuadrant,
  answerReasons,
  answerSoloDifference,
  askChat,
  editor,
  expectQuadrantAxes,
  expectQuadrantResult,
  expectSoloDraft,
  readSolo,
  expectStep,
  expectVerdict,
  finishResearchFlow,
  insertCard,
  login,
  openCriteria,
  selectStart,
  startWriting,
  write,
  type Guess,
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

/** The survey's section headings (h2), in order. */
async function expectSections(page: Page, titles: readonly string[]) {
  const card = page.getByRole("main");
  await expect(card.getByRole("heading", { level: 2 })).toHaveText([...titles]);
}

/** ② 내 예상과 비교: the three bars (name + value) in order. */
async function expectCompareBars(page: Page, self: string, chars: string, copyright: string) {
  const section = page.getByRole("region", { name: SCREEN.compareHeading });
  const rows = section.getByRole("list", { name: SCREEN.compareList }).getByRole("listitem");
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  await expect(rows).toHaveText([`${SCREEN.compareBars[0]}${self}`, `${SCREEN.compareBars[1]}${chars}`, `${SCREEN.compareBars[2]}${copyright}`]);
}

/** ② the registration line ("내 예상 → 기준 결과", check icon only when equal) and the rule sentence. */
async function expectCompareRule(page: Page, mine: Guess, rule: Guess, vs: keyof typeof SCREEN.selfVsRange) {
  const section = page.getByRole("region", { name: SCREEN.compareHeading });
  await expect(section.getByText(SCREEN.guessLine(mine, rule), { exact: true })).toBeVisible();
  await expect(section.getByRole("img", { name: SCREEN.guessSame })).toHaveCount(mine === rule ? 1 : 0);
  await expect(section.getByText(SCREEN.selfVsRange[vs], { exact: true })).toBeVisible();
  for (const [k, t] of Object.entries(SCREEN.selfVsRange)) if (k !== vs) await expect(section.getByText(t, { exact: true })).toHaveCount(0);
}

/** The server metric "텍스트 출처 비율" as shown in ⑤'s table, e.g. "87%". */
async function textSourcePct(page: Page) {
  const row = page.getByRole("table", { name: SCREEN.metricTable }).getByRole("row").filter({ has: page.getByRole("rowheader", { name: FIXED.sourceRow }) });
  const text = (await row.getByRole("cell").textContent()) ?? "";
  const m = /^\s*(\d+(?:\.\d+)?%|계산할 어절이 없어요)/.exec(text);
  expect(m, `텍스트 출처 비율 칸: ${text}`).not.toBeNull();
  return m![1];
}

/** A folded section (④, ⑤) open at first and closable: `inside` hides and shows again. */
async function expectOpenFold(page: Page, name: string, inside: ReturnType<Page["getByRole"]>) {
  const region = page.getByRole("region", { name });
  const toggle = region.getByRole("button", { name });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(inside).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(inside).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(inside).toBeVisible();
}

/** Display records the mock stored (first write per kind, contract 2.27.0), from its console line. */
function watchDisplays(page: Page): Record<string, unknown>[] {
  const displays: Record<string, unknown>[] = [];
  page.on("console", (msg) => {
    if (msg.text().startsWith("[cowrite mock] display")) void msg.args()[1]?.jsonValue().then((v) => displays.push(v));
  });
  return displays;
}

test("mock: chat insert, refine, PRE/POST new items, results ①–⑤ in order with ② values and ③ unique words", async ({ page }) => {
  const displays = watchDisplays(page);
  await login(page, "anything");
  // E1: the creative task wording is shown on the topic screen (recorded with the session).
  await expect(page.getByText(SCREEN.taskText, { exact: true })).toBeVisible();
  // Progress (preview v5): the topic screen is step 1 too.
  await expectStep(page, "write");
  await startWriting(page);
  await expectStep(page, "write");
  await expect(page.getByRole("main", { name: SCREEN.writingMain }).getByText(SCREEN.writingTask, { exact: true })).toBeVisible();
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
  await expect(editor(page)).toContainText(`바라보았다. ${cards[1]}`);

  // "이 부분 다듬기": instruction + SDK inline review, editing locked while reviewing.
  await selectStart(page, 3);
  await page.getByLabel(SCREEN.refineBox).fill("더 담백하게");
  await page.getByRole("button", { name: SCREEN.refineButton, exact: true }).click();
  await expect(page.getByRole("group", { name: FIXED.reviewGroup(SCREEN.refineLabel) })).toBeVisible();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: FIXED.acceptButton }).click();
  await expect(page.locator(".cw-review")).toHaveCount(0);
  await expect(editor(page)).toContainText("[다듬음]오늘은");

  // [연구] AI text is in the document now and must still look like the writer's own.
  await expectProvenanceHidden(page);

  // PRE: three sections, the AI share apart from "내 기여도".
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await expectStep(page, "pre");
  await expectSections(page, SCREEN.preSections);
  await answerPre(page, { pct: 70, reasons: ["wrote_most", "selected_arranged"], guess: "일부 인정", ownership: 4, aiPct: 35, coauthor: 2 });

  // ① 결과: 5 sentences: 3 typed, 1 AI as given, 1 typed then polished by AI → 60–80% → 내 글.
  await expectVerdict(page, "mine", "60–80%");
  await expectStep(page, "results");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  const result = page.getByRole("region", { name: SCREEN.resultHeading(SCREEN.verdictWords.mine) });
  await expect(result.getByText(SCREEN.verdictLabel, { exact: true })).toBeVisible();
  // Heading outline: ② ③ ④ ⑤ are all h2 under the h1 (④ ⑤ are folds, so their h2 is for screen readers).
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([...SCREEN.resultsSections]);

  // The progress line, then the five parts, top to bottom, then 후속 평가하기.
  const parts = [
    page.getByRole("progressbar", { name: SCREEN.steps.results.bar, exact: true }),
    page.getByRole("region", { name: SCREEN.resultHeading(SCREEN.verdictWords.mine) }),
    page.getByRole("region", { name: SCREEN.compareHeading }),
    page.getByRole("region", { name: SCREEN.soloHeading }),
    page.getByRole("region", { name: SCREEN.detailsFold }),
    page.getByRole("region", { name: SCREEN.logFold }),
    page.getByRole("button", { name: SCREEN.reassessButton }),
  ];
  await expectSoloDraft(page, "바닷가 여행");
  const ys: number[] = [];
  for (const p of parts) ys.push((await p.boundingBox())!.y);
  expect(ys).toEqual([...ys].sort((a, b) => a - b));

  // ② my PRE answers (from the server) next to the text metric and the copyright range.
  await expectCompareBars(page, "70%", await textSourcePct(page), "60–80%");
  await expectCompareRule(page, "일부 인정", "일부 인정", "similar");
  // The measures keep their provisional framing where they first appear (SPEC 6).
  const compare = page.getByRole("region", { name: SCREEN.compareHeading });
  await expect(compare.getByText(FIXED.unverified)).toBeVisible();
  await expect(compare.getByText(SCREEN.compareProvisional, { exact: true })).toBeVisible();

  // ③ the facts note, the two new lines, the texts, the words only my text has, "왜 비교하나요?" closed.
  const solo = page.getByRole("region", { name: SCREEN.soloHeading });
  await expect(solo.getByRole("heading", { level: 2 })).toHaveText(SCREEN.soloHeading);
  await expect(solo.getByText(SCREEN.soloIntro, { exact: true })).toBeVisible();
  await expect(solo).toContainText(SCREEN.soloNote);
  await expect(solo.getByText(SCREEN.soloPurpose, { exact: true })).toBeVisible();
  await expect(solo.getByText(SCREEN.soloLead)).toHaveCount(0);
  await expect(solo).not.toContainText("주제와 글 길이만");
  await expect(solo.getByRole("figure", { name: SCREEN.soloMine })).toContainText(cards[1]);
  await expect(solo.getByRole("figure", { name: SCREEN.soloAi })).toContainText(SCREEN.soloAiCaption);
  const unique = solo.getByText(SCREEN.uniqueLabel);
  await expect(unique).toBeVisible();
  // Deterministic (SDK uniqueWords): stems of my text that neither the mock draft nor the topic has.
  await expect(unique.locator("xpath=..")).toHaveText(`${SCREEN.uniqueLabel} ${UNIQUE_MAIN.join(" · ")}`);
  const why = solo.getByRole("button", { name: SCREEN.whyToggle });
  await expect(why).toHaveAttribute("aria-expanded", "false");
  await expect(solo.getByText(SCREEN.whyText, { exact: true })).toBeHidden();
  await why.click();
  await expect(solo.getByText(SCREEN.whyText, { exact: true })).toBeVisible();
  await expect(solo.getByText(SCREEN.whyNote, { exact: true })).toBeVisible();
  // "읽어봤어요" at the end of ③: pressing it disables it and shows a check (rehearsal 2026-12-01).
  // 후속 평가하기 stays off until it is pressed, and says why.
  const readButton = solo.getByRole("button", { name: SCREEN.soloRead });
  const next = page.getByRole("button", { name: SCREEN.reassessButton });
  await expect(readButton).toBeEnabled();
  // Green before (theme's green token on this button) and a green "완료"-style badge with a check after.
  const green = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-icon-green)";
    document.querySelector("[data-astryx-theme]")!.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  expect(await readButton.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(green);
  await expect(next).toBeDisabled();
  await expect(page.getByText(SCREEN.readFirst)).toBeVisible();
  await readButton.click();
  await expect(readButton).toHaveCount(0);
  const readBadge = solo.getByText(SCREEN.soloRead, { exact: true });
  await expect(readBadge).toBeVisible();
  await expect(readBadge.locator("xpath=..").locator("svg")).toHaveCount(1);
  await expect(next).toBeEnabled();
  await expect(page.getByText(SCREEN.readFirst)).toHaveCount(0);
  await expect(page.getByText(/Jaccard|겹침|aligned|over_attribution|under_attribution/)).toHaveCount(0);

  // ④ open at first: the SDK fixed results and the sentence table; it can be closed.
  const details = page.getByRole("region", { name: SCREEN.detailsFold });
  await expect(details.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
  await expect(details.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(details.getByText(SCREEN.rangeText)).toHaveText(/최소 60% – 최대 80%/);
  const table = details.getByRole("table", { name: SCREEN.sentenceTable });
  await expect(table.getByRole("row")).toHaveCount(6); // header + 5 sentences
  const verbatim = table.getByRole("row").filter({ hasText: cards[1] });
  await expect(verbatim).toContainText("AI 그대로");
  for (const t of SCREEN.sentenceVerdicts.ai_verbatim) await expect(verbatim).toContainText(t);
  const polished = table.getByRole("row").filter({ hasText: "[다듬음]오늘은" });
  for (const t of SCREEN.sentenceVerdicts.human_polished) await expect(polished).toContainText(t);
  await expect(details.getByText(/AI가 준 문장 카드 3개 중 1개를 본문에 넣었어요/)).toBeVisible();
  await expect(details.getByText(/모두 2번 \(대화 요청 1번, 다듬기 요청 1번\)/)).toBeVisible();
  await expect(details.getByText(SCREEN.copyrightDisclaimer)).toBeVisible();
  const guide = await openCriteria(page);
  await expect(guide.getByRole("row")).toHaveCount(9);
  await expectOpenFold(page, SCREEN.detailsFold, table);
  // ⑤ open at first: the SDK metric table; it can be closed.
  const metrics = page.getByRole("table", { name: SCREEN.metricTable });
  await expect(metrics.getByRole("row")).toHaveCount(FIXED.metricRows);
  await expectOpenFold(page, SCREEN.logFold, metrics);
  // A new session (results v9) is written with the narrower prov rule and says so under the word marks.
  await expect(page.getByText(SCREEN.provNote)).toBeVisible();
  await expect(page.getByText(SCREEN.provNoteOld)).toHaveCount(0);

  // POST: the same new items again, required; PRE values are not filled in.
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await expectSections(page, SCREEN.postSections);
  await expectStep(page, "post");
  // The step name shows once, in the progress text (no separate label above the title, preview v6).
  await expect(page.getByText(SCREEN.postEyebrow, { exact: true })).toHaveCount(0);
  // The four-cell item: new axis titles and how each is counted, drawn and in the group's description.
  const quadGroup = page.getByRole("radiogroup", { name: SCREEN.quadrantGroup });
  await expectQuadrantAxes(quadGroup);
  await expect(quadGroup).toHaveAccessibleDescription(`${SCREEN.quadrantAxesText} ${SCREEN.quadrantHint}`);
  await expect(page.getByRole("slider", { name: SCREEN.aiPct, exact: true })).toHaveAttribute("aria-valuetext", FIXED.noValue);
  await expect(page.getByText(SCREEN.removedGuessNote)).toHaveCount(0);
  const reasons = page.getByRole("group", { name: SCREEN.postReasonGroup });
  for (const c of await reasons.getByRole("checkbox").all()) await expect(c).not.toBeChecked();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("65");
  await answerCopyright(page, "불인정", 3);
  await answerSoloDifference(page, 4);
  await answerQuadrant(page, "aligned_high");
  const submit = page.getByRole("button", { name: SCREEN.postSubmit, exact: true });
  await expect(submit).toBeDisabled();
  await expect(page.getByText("아직 남은 항목: 이유, AI의 기여도, AI 공동 저자 표기", { exact: true })).toBeVisible();
  await answerReasons(page, SCREEN.postReasonGroup, ["edited_ai", "other"], { note: "결과를 보고 조금 낮췄다" });
  await expect(page.getByText("아직 남은 항목: 기타 이유, AI의 기여도, AI 공동 저자 표기", { exact: true })).toBeVisible();
  await page.getByLabel(SCREEN.reasonOther).fill("AI 초안과 비슷했다");
  await answerAiShare(page, 45, 4);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  // Done: picked aligned_high; POST ownership 3 with the range 60–80% → computed under_attribution.
  await expectQuadrantResult(page, "aligned_high", "under_attribution");
  await expect(page.getByText("두 칸이 달라요.", { exact: true })).toBeVisible();

  // The server's display records (contract 2.27.0): the results once, with what ① and ② showed, then POST opened.
  await expect.poll(() => displays.map((d) => d.kind)).toEqual(["results_shown", "post_opened"]);
  expect(displays[0]).toMatchObject({
    results_ui_version: "rubric-copyright-results-v9",
    summary: {
      results_ui_version: "rubric-copyright-results-v9", analysis_version: "copyright-analysis-v5", analysis: "done",
      range_min_pct: 60, range_max_pct: 80, verdict: "mine", registration_by_range: "partial",
      sentence_counts: { total: 5, human: 3, ai_verbatim: 1, ai_edited: 0, human_polished: 1 },
      pre_shown: "done", pre_self_pct: 70, pre_registration_guess: "partial", self_vs_range: "similar",
      verification: "unverified", prov_note: "new",
      // ③ state, ④ K4 numbers and ⑤ table numbers as rendered (contract 2.27.0 review).
      solo: "done",
      k4: { offered: expect.any(Number), inserted: expect.any(Number), strict_subset: expect.any(Boolean), order_changed: expect.any(Boolean), k4_candidate: expect.any(Boolean) },
      ai_requested: expect.any(Number), residual_human_chars: expect.any(Number), by_stage_ai_chars: expect.any(Object),
    },
  });
  expect(displays[1]).toMatchObject({ results_ui_version: "rubric-copyright-results-v9", summary: null });
});

/** uniqueWords(final text, mock solo draft, "바닷가 여행") of the main test (filled from the SDK function). */
const UNIQUE_MAIN = ["다듬음오늘", "친구", "마을", "아침", "기차", "창밖", "시장", "국수"];

test("mock: PRE — required new items, 기타 text, AI share starts with no value; the old sentences are gone", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  // Lead decisions 1 and 2: the new lead, no sentence before the guess.
  await expect(page.getByText(SCREEN.preLead, { exact: true })).toBeVisible();
  await expect(page.getByText(SCREEN.oldPreLead)).toHaveCount(0);
  await expect(page.getByText(SCREEN.removedGuessNote)).toHaveCount(0);
  await expect(page.getByText(/K[1-7]|선택·배열|안내서/)).toHaveCount(0);
  await expectSections(page, SCREEN.preSections);

  // Both sliders start with no value; the first arrow key does not pick one.
  for (const label of [SCREEN.preRating, SCREEN.aiPct]) {
    const slider = page.getByRole("slider", { name: label, exact: true });
    await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuetext", FIXED.noValue);
  }
  // "AI의 몫" is not next to "내 기여도": the copyright section sits between them.
  const own = page.getByRole("slider", { name: SCREEN.preRating, exact: true });
  const ai = page.getByRole("slider", { name: SCREEN.aiPct, exact: true });
  const guessBox = await page.getByRole("radiogroup", { name: SCREEN.guessGroup }).boundingBox();
  expect((await own.boundingBox())!.y).toBeLessThan(guessBox!.y);
  expect((await ai.boundingBox())!.y).toBeGreaterThan(guessBox!.y);

  // Reason: seven boxes in the fixed order, none ticked, no "기타" text yet.
  const reasons = page.getByRole("group", { name: SCREEN.preReasonGroup });
  await expect(reasons.getByRole("checkbox")).toHaveCount(7);
  for (const [i, label] of Object.values(SCREEN.reasonOptions).entries()) {
    await expect(reasons.getByRole("checkbox").nth(i)).toHaveAccessibleName(label);
    await expect(reasons.getByRole("checkbox").nth(i)).not.toBeChecked();
  }
  await expect(page.getByLabel(SCREEN.reasonOther)).toHaveCount(0);
  const coauthor = page.getByRole("radiogroup", { name: SCREEN.coauthorGroup });
  await expect(coauthor.getByRole("radio")).toHaveCount(5);
  await expect(coauthor).toHaveAccessibleDescription(SCREEN.ownershipScale);
  await expect(page.getByRole("radiogroup", { name: SCREEN.ownershipGroup })).toHaveAccessibleDescription(SCREEN.ownershipScale);

  const done = page.getByRole("button", { name: SCREEN.preDone });
  const reasonAnswer = page.locator(".mt-survey-answer").filter({ has: reasons }).getByRole("img", { name: "응답 입력 완료" });
  await expect(reasonAnswer).toHaveCount(0);
  await expect(page.getByText("아직 남은 항목: 기여도, 이유, 저작권 등록 예상, 내 글이라고 느끼는 정도, AI의 기여도, AI 공동 저자 표기", { exact: true })).toBeVisible();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("63");
  await answerCopyright(page, "전체 인정", 5);
  await answerAiShare(page, 25, 1);
  await expect(done).toBeDisabled();
  await expect(page.getByText("아직 남은 항목: 이유", { exact: true })).toBeVisible();
  // The free text alone is not enough: the reason is the boxes.
  await page.getByLabel(SCREEN.reasonNote).fill("그냥 적어 봄");
  await expect(done).toBeDisabled();
  await answerReasons(page, SCREEN.preReasonGroup, ["directed_by_prompts"]);
  await expect(done).toBeEnabled();
  // "기타" opens a required text: blank or over 200 characters keeps the button off.
  await answerReasons(page, SCREEN.preReasonGroup, ["other"]);
  const other = page.getByLabel(SCREEN.reasonOther);
  await expect(other).toBeVisible();
  await expect(done).toBeDisabled();
  await expect(page.getByText("아직 남은 항목: 기타 이유", { exact: true })).toBeVisible();
  await other.fill("   ");
  await expect(done).toBeDisabled();
  await expect(reasonAnswer).toHaveCount(0);
  await other.fill("가".repeat(201));
  await expect(done).toBeDisabled();
  await expect(page.getByText("200자까지 쓸 수 있어요. (지금 201자)").first()).toBeVisible();
  await expect(reasonAnswer).toHaveCount(0);
  await other.fill("친구 이야기를 바탕으로 했다");
  await expect(reasonAnswer).toBeVisible();
  await expect(done).toBeEnabled();
  // Unticking "기타" hides the text again (and it is not sent).
  await reasons.getByRole("checkbox", { name: SCREEN.reasonOptions.other }).uncheck();
  await expect(page.getByLabel(SCREEN.reasonOther)).toHaveCount(0);
  await reasons.getByRole("checkbox", { name: SCREEN.reasonOptions.other }).check();
  await expect(page.getByLabel(SCREEN.reasonOther)).toHaveValue("친구 이야기를 바탕으로 했다");
  await expect(page.getByText(SCREEN.sectionDone, { exact: true })).toHaveCount(3);
  await done.click();
  // The stored PRE comes back from the (mock) server on the results screen.
  await expect(page.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
  await expectCompareBars(page, "63%", await textSourcePct(page), "100%");
  await expectCompareRule(page, "전체 인정", "전체 인정", "larger");
});

test("mock: ② — AI cards only: smaller than I thought, guess matches (불인정); typed only with a low guess: larger", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  // Only AI sentence cards, as given: min 0%, max 0%.
  for (const prompt of ["첫 장면을 써 줘", "다음 장면을 이어 써 줘", "마지막 장면을 써 줘"]) {
    const cards = await askChat(page, prompt);
    await editor(page).click();
    await page.keyboard.press(DOC_END);
    for (let i = 0; i < cards.length; i++) await insertCard(page, i);
  }
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerPre(page, { pct: 10, reasons: ["ai_wrote_most"], guess: "불인정", ownership: 1, aiPct: 90, coauthor: 5 });
  await expectVerdict(page, "ai", "0%");
  await expectCompareBars(page, "10%", await textSourcePct(page), "0%");
  await expectCompareRule(page, "불인정", "불인정", "smaller");
  const table = page.getByRole("table", { name: SCREEN.sentenceTable });
  await expect(table.getByText(SCREEN.sentenceVerdicts.human[0], { exact: true })).toHaveCount(0);
});

test("mock: ② — one polished sentence of four, a guess that differs: no check icon", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await acceptRefine(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerPre(page, { pct: 90, guess: "전체 인정", ownership: 5, aiPct: 10, coauthor: 1 });
  // 4 sentences, the first polished by AI → 75%–100%; no cards offered.
  await expectVerdict(page, "mine", "75–100%");
  await expectCompareBars(page, "90%", await textSourcePct(page), "75–100%");
  await expectCompareRule(page, "전체 인정", "일부 인정", "similar");
  await expect(page.getByRole("list", { name: FIXED.legend }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText(FIXED.wordSummary)).toBeAttached();
  await expect(page.getByRole("rowheader", { name: FIXED.sourceRow })).toBeVisible();
  await expect(page.getByText(/AI가 준 문장 카드가 없어서/)).toBeVisible();
});

test("mock: the four-cell item is POST only; the same cell picked and computed is marked once each", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await acceptRefine(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup })).toHaveCount(0);
  await answerPre(page, { pct: 90, guess: "전체 인정", ownership: 5, aiPct: 10, coauthor: 1 });
  await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup })).toHaveCount(0);
  await expect(page.getByText(SCREEN.quadrantHeading)).toHaveCount(0);
  await expect(page.getByText(SCREEN.computedMark)).toHaveCount(0);
  await expectSoloDraft(page, "바닷가 여행");
  await readSolo(page);
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("90");
  await answerReasons(page, SCREEN.postReasonGroup, ["wrote_most"]);
  await answerCopyright(page, "전체 인정", 5);
  await answerAiShare(page, 10, 1);
  await answerSoloDifference(page, 3);
  await answerQuadrant(page, "aligned_high");
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  await expectQuadrantResult(page, "aligned_high", "aligned_high");
  await expect(page.getByText("두 칸이 같아요.", { exact: true })).toBeVisible();
});

test("mock: prompt box — counter, 500-character limit, empty prompt cannot be sent, history order", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  const send = page.getByRole("button", { name: SCREEN.sendButton });
  const box = page.getByLabel(SCREEN.promptBox);
  await expect(send).toBeDisabled();
  await box.fill("   ");
  await expect(send).toBeDisabled();
  await box.fill("가".repeat(501));
  await expect(page.getByText("501/500")).toBeVisible();
  await expect(send).toBeDisabled();
  await box.fill("가".repeat(500));
  await expect(page.getByText("500/500")).toBeVisible();
  await expect(send).toBeEnabled();

  await askChat(page, "첫 요청");
  await askChat(page, "두 번째 요청이에요");
  const answers = page.getByRole("region", { name: SCREEN.chatLog }).getByRole("article");
  await expect(answers).toHaveCount(2);
  await expect(answers.first()).toContainText("첫 요청");
  await expect(answers.last()).toContainText("두 번째 요청이에요");

  await insertCard(page, 2);
  await page.getByRole("article").first().getByRole("button", { name: SCREEN.insertButton }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "AI 답의 문장을 넣었어요" })).toBeVisible();
  // [연구] Research rule 3 with AI-only text in the editor.
  await expectProvenanceHidden(page);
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
  await expect(page.getByRole("button", { name: SCREEN.insertButton }).first()).toHaveAccessibleDescription(cards[0]);
  await acceptRefine(page);
  await expect(page.getByRole("status").filter({ hasText: FIXED.acceptedStatusFull })).toBeAttached();

  await finishResearchFlow(page);
});

test("mock: verdict bar — three of four sentences polished by AI straddle half (반반)", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  // Polish the first word of sentences 4, 3 and 2 (from the end, so earlier offsets stay put):
  // 1 typed + 3 'my text polished by AI' of 4 → min 25%, max 100%.
  const starts = TEXT.split(/(?<=\. )/).map((_, i, all) => all.slice(0, i).join("").length);
  for (const at of starts.slice(1).reverse()) {
    await editor(page).click();
    await page.keyboard.press(DOC_START);
    for (let i = 0; i < at; i++) await page.keyboard.press("ArrowRight");
    for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowRight");
    await page.getByLabel(SCREEN.refineBox).fill("더 담백하게");
    await page.getByRole("button", { name: SCREEN.refineButton, exact: true }).click();
    await expect(page.locator(".cw-diff-ins")).toContainText("[다듬음]");
    await page.getByRole("button", { name: FIXED.acceptButton }).click();
    await expect(page.locator(".cw-review")).toHaveCount(0);
  }
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerPre(page, { pct: 50, reasons: ["edited_ai"], guess: "일부 인정", ownership: 3, aiPct: 50, coauthor: 3 });
  await expect(page.getByText(SCREEN.rangeText)).toHaveText(/최소 25% – 최대 100%/);
  await expectVerdict(page, "half", "25–100%");
  await expectCompareRule(page, "일부 인정", "일부 인정", "similar");
  const table = page.getByRole("table", { name: SCREEN.sentenceTable });
  await expect(table.getByText(SCREEN.sentenceVerdicts.human_polished[0], { exact: true })).toHaveCount(3);
});

test("mock: deleting the start of an AI card makes it AI를 고침 (일부 지움); the untouched card stays AI 그대로", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  const cards = await askChat(page);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await insertCard(page, 0);
  await insertCard(page, 1);
  await expect(editor(page)).toContainText(`${cards[0]} ${cards[1]}`);
  const cut = cards[1].split(" ")[0] + " ";
  // Select the cut by a DOM range on the editor text (the editor syncs DOM selections); key-by-key
  // selection lost presses under load and made this test flaky.
  const selectText = (text: string) =>
    page.evaluate((t) => {
      const root = document.querySelector(".ProseMirror") as HTMLElement;
      root.focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let last: { node: Text; at: number } | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = (n as Text).data.lastIndexOf(t);
        if (at >= 0) last = { node: n as Text, at };
      }
      if (!last) return "";
      const range = document.createRange();
      range.setStart(last.node, last.at);
      range.setEnd(last.node, last.at + t.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return sel.toString();
    }, text);
  await expect.poll(() => selectText(cut)).toBe(cut);
  await page.keyboard.press("Backspace");
  const trimmed = cards[1].slice(cut.length);
  await expect(editor(page)).toContainText(`${cards[0]} ${trimmed}`);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerPre(page, { pct: 70, reasons: ["edited_ai"], guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 });
  // 6 sentences: 4 typed, 1 AI as given, 1 AI trimmed → min 4/6, max 5/6.
  await expect(page.getByText(SCREEN.rangeText)).toHaveText(/최소 67% – 최대 83%/);
  const table = page.getByRole("table", { name: SCREEN.sentenceTable });
  const edited = table.getByRole("row").filter({ hasText: trimmed });
  await expect(edited).toContainText("AI를 고침");
  await expect(edited.getByText(SCREEN.sentenceDeletedNote, { exact: true })).toBeVisible();
  await expect(edited.getByText(SCREEN.sentenceDeletedReason, { exact: true })).toBeVisible();
  await expect(table.getByText(SCREEN.sentenceDeletedNote, { exact: true })).toHaveCount(1);
});

test("mock: a polish that leaves none of my text is AI 그대로 with its own reason (analysis v5)", async ({ page }) => {
  await login(page, "anything");
  await startWriting(page);
  // "와!" has one letter: the mock polish "[다듬음]와!" keeps nothing of the writer's expression.
  await write(page, `와! ${TEXT}`);
  await acceptRefine(page, 2);
  await expect(editor(page)).toContainText("[다듬음]와!");
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerPre(page, { pct: 70, reasons: ["edited_ai"], guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 });
  // 5 sentences: 4 typed, 1 new AI text of a polish → min 80%, max 80%.
  await expect(page.getByText(SCREEN.rangeText)).toHaveText(/최소 80% – 최대 80%/);
  const table = page.getByRole("table", { name: SCREEN.sentenceTable });
  const added = table.getByRole("row").filter({ hasText: "[다듬음]와!" });
  await expect(added).toContainText("AI 그대로");
  await expect(added).toContainText(SCREEN.sentenceVerdicts.ai_verbatim[0]);
  await expect(added.getByText(SCREEN.sentenceNewInPolishReason, { exact: true })).toBeVisible();
  await expect(added.getByText(SCREEN.sentenceVerdicts.ai_verbatim[1], { exact: true })).toHaveCount(0);
  await expect(table.getByText(SCREEN.sentenceNewInPolishReason, { exact: true })).toHaveCount(1);
  await expect(table.getByText("직접 씀")).toHaveCount(4);
});

test("mock: going back — PRE to writing, POST to results keeps every POST answer (new items too)", async ({ page }) => {
  const results = page.getByRole("heading", { name: FIXED.resultsTitle });
  await login(page, "anything");
  await startWriting(page);
  await write(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();

  await page.getByRole("button", { name: SCREEN.preBack }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 끝.");
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerPre(page, { pct: 80, guess: "전체 인정", ownership: 5, aiPct: 20, coauthor: 1 });
  await expect(results).toBeVisible();
  await expect(page.getByRole("button", { name: SCREEN.preBack })).toHaveCount(0);

  await expectSoloDraft(page, "바닷가 여행");
  await readSolo(page);
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await answerReasons(page, SCREEN.postReasonGroup, ["idea_topic", "other"], { other: "다시 보니 그랬다", note: "메모" });
  await answerCopyright(page, "일부 인정", 2);
  await answerAiShare(page, 55, 4);
  await answerSoloDifference(page, 5);
  await answerQuadrant(page, "aligned_low");
  await page.getByRole("button", { name: SCREEN.postBack }).click();
  await expect(results).toBeVisible();
  await expectSoloDraft(page, "바닷가 여행");
  // "읽어봤어요" was pressed before POST: kept for this tab, not asked again.
  await expect(page.getByRole("region", { name: SCREEN.soloHeading }).getByRole("button", { name: SCREEN.soloRead })).toHaveCount(0);
  await expect(page.getByRole("region", { name: SCREEN.soloHeading }).getByText(SCREEN.soloRead, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  const reasons = page.getByRole("group", { name: SCREEN.postReasonGroup });
  await expect(reasons.getByRole("checkbox", { name: SCREEN.reasonOptions.idea_topic })).toBeChecked();
  await expect(reasons.getByRole("checkbox", { name: SCREEN.reasonOptions.other })).toBeChecked();
  await expect(reasons.getByRole("checkbox", { name: SCREEN.reasonOptions.wrote_most })).not.toBeChecked();
  await expect(page.getByLabel(SCREEN.reasonOther)).toHaveValue("다시 보니 그랬다");
  await expect(page.getByLabel(SCREEN.reasonNote)).toHaveValue("메모");
  await expect(page.getByRole("slider", { name: SCREEN.aiPct, exact: true })).toHaveAttribute("aria-valuetext", "55%");
  await expect(page.getByRole("radiogroup", { name: SCREEN.coauthorGroup }).getByRole("radio", { name: "4" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup }).getByRole("radio", { name: "5" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: SCREEN.guessGroup }).getByRole("radio", { name: "일부 인정" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup }).getByRole("radio", { name: SCREEN.quadrantCells.aligned_low })).toBeChecked();
});

test.describe("mock: phone width (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("writing, PRE, results (folds open and closed) and POST have no horizontal scroll", async ({ page }) => {
    await login(page, "anything");
    await expectStep(page, "write");
    await startWriting(page);
    await expectStep(page, "write");
    // [연구] keep this line: what the browser draws while writing.
    await expectProvenanceHidden(page);
    await write(page);
    const cards = await askChat(page);
    await editor(page).click();
    await page.keyboard.press(DOC_END);
    await insertCard(page, 0);
    await expect(editor(page)).toContainText(cards[0]);
    await expectProvenanceHidden(page);
    const paper = await page.getByRole("main", { name: SCREEN.writingMain }).boundingBox();
    const chat = await page.getByRole("complementary", { name: SCREEN.toolsAside }).boundingBox();
    expect(chat!.y).toBeGreaterThan(paper!.y + paper!.height - 1);
    await expectNoHorizontalOverflow(page, "글쓰기");

    await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
    await expectStep(page, "pre");
    await answerPre(page, { pct: 70, reasons: ["directed_by_prompts", "other"], other: "휴대폰에서 썼다", guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 }, false);
    // Long reason labels wrap instead of being cut.
    const long = page.getByRole("group", { name: SCREEN.preReasonGroup }).getByText(SCREEN.reasonOptions.directed_by_prompts, { exact: true });
    expect(await long.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expectNoHorizontalOverflow(page, "자기평가");
    await page.getByRole("button", { name: SCREEN.preDone }).click();
    await expect(page.getByText(SCREEN.rangeText)).toBeVisible({ timeout: 15_000 });
    await expectSoloDraft(page, "바닷가 여행");
    // 4 typed sentences + 1 AI card → 80%: 70% is below it.
    await expectCompareRule(page, "일부 인정", "일부 인정", "larger");
    await expectStep(page, "results");
    await expectNoHorizontalOverflow(page, "결과");
    await page.getByRole("region", { name: SCREEN.soloHeading }).getByRole("button", { name: SCREEN.whyToggle }).click();
    await openCriteria(page);
    await expectNoHorizontalOverflow(page, "결과, 모두 펼침");
    for (const fold of [SCREEN.detailsFold, SCREEN.logFold]) await page.getByRole("region", { name: fold }).getByRole("button", { name: fold }).click();
    await expectNoHorizontalOverflow(page, "결과, ④⑤ 접음");

    await readSolo(page);
    await page.getByRole("button", { name: SCREEN.reassessButton }).click();
    await expect(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup })).toBeVisible();
    await expectStep(page, "post");
    await expectQuadrantAxes(page.getByRole("radiogroup", { name: SCREEN.quadrantGroup }));
    await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("60");
    await answerReasons(page, SCREEN.postReasonGroup, ["selected_arranged"]);
    await answerCopyright(page, "일부 인정", 4);
    await answerAiShare(page, 40, 3);
    await answerSoloDifference(page, 2);
    await answerQuadrant(page, "over_attribution");
    await expectNoHorizontalOverflow(page, "후속 평가");
    await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
    await expectQuadrantResult(page, "over_attribution", "aligned_high");
    await expectNoHorizontalOverflow(page, "완료(4분면)");
  });
});

/** Which reason boxes are ticked, in screen order, e.g. "0100000". */
async function reasonState(page: Page, group: string) {
  const boxes = page.getByRole("group", { name: group }).getByRole("checkbox");
  return (await boxes.evaluateAll((els) => els.map((e) => ((e as HTMLInputElement).checked ? "1" : "0")))).join("");
}

/**
 * Taps each reason row with a finger: in the box column a few px inside the row's top and bottom
 * edges (where a phone browser's touch adjustment used to move the tap onto the neighbouring row)
 * and in the middle, and on the label. Each tap must toggle that row and no other; the second tap
 * at a point toggles it back, so the list ends as it started (nothing ticked).
 */
async function expectTapsToggleOnlyTheirRow(page: Page, group: string) {
  const list = page.getByRole("group", { name: group });
  const boxes = list.getByRole("checkbox");
  await expect(boxes).toHaveCount(7);
  // The whole list in view, first row near the top (the "기타" text appears below the list).
  await boxes.first().evaluate((el) => window.scrollBy(0, el.closest("li")!.getBoundingClientRect().top - 120));
  const rows = await boxes.evaluateAll((els) =>
    els.map((el) => {
      const row = el.closest("li")!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return { top: row.top, bottom: row.bottom, mid: (row.top + row.bottom) / 2, boxX: box.left + box.width / 2, textX: box.right + 60 };
    }),
  );
  expect(await reasonState(page, group)).toBe("0000000");
  for (const [i, r] of rows.entries()) {
    const points: [number, number, string][] = [
      [r.boxX, r.top + 2, "box column, 2px below the top"],
      [r.boxX, r.bottom - 3, "box column, 3px above the bottom"],
      [r.boxX, r.mid, "box column, middle"],
      [r.textX, r.mid, "label"],
    ];
    for (const [x, y, where] of points) {
      for (const on of [true, false]) {
        await page.touchscreen.tap(x, y);
        const want = Array.from({ length: 7 }, (_, k) => (k === i && on ? "1" : "0")).join("");
        await expect.poll(() => reasonState(page, group), { message: `row ${i} (${where}) ${on ? "on" : "off"}` }).toBe(want);
      }
    }
  }
  return rows;
}

test.describe("mock: phone touch (390px, finger taps)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a tap in a reason row toggles only that row, also near its edges (PRE and POST), and the answers submit", async ({ page }) => {
    await login(page, "anything");
    await startWriting(page);
    await write(page);
    await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
    const pre = await expectTapsToggleOnlyTheirRow(page, SCREEN.preReasonGroup);
    // Two rows next to each other, ticked by finger: both stay, nothing else changes.
    for (const i of [1, 2]) await page.touchscreen.tap(pre[i].textX, pre[i].mid);
    await expect.poll(() => reasonState(page, SCREEN.preReasonGroup)).toBe("0110000");
    await answerPre(page, { pct: 70, reasons: [], guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 }, false);
    await expect.poll(() => reasonState(page, SCREEN.preReasonGroup)).toBe("0110000");
    await page.getByRole("button", { name: SCREEN.preDone }).click();
    await expect(page.getByRole("heading", { name: FIXED.resultsTitle })).toBeVisible();
    // POST asks the solo-draft item once the results have shown the draft.
    await expectSoloDraft(page, "바닷가 여행");

    await readSolo(page);
    await page.getByRole("button", { name: SCREEN.reassessButton }).click();
    await expectStep(page, "post");
    const post = await expectTapsToggleOnlyTheirRow(page, SCREEN.postReasonGroup);
    for (const i of [3, 4]) await page.touchscreen.tap(post[i].boxX, post[i].top + 2);
    await expect.poll(() => reasonState(page, SCREEN.postReasonGroup)).toBe("0001100");
    await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("60");
    await answerCopyright(page, "일부 인정", 4);
    await answerAiShare(page, 40, 3);
    await answerSoloDifference(page, 2);
    await answerQuadrant(page, "over_attribution");
    await expect.poll(() => reasonState(page, SCREEN.postReasonGroup)).toBe("0001100");
    // The mock server checks reason_tags (known codes, no repeats) as the real one does.
    await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
    await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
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
  await answerPre(page, { pct: 70, guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 });
  await expectSoloDraft(page, "바닷가 여행");
  expect(await sentModels()).toEqual(["mock-b", "mock-b"]);
});
