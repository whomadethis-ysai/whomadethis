import { execFileSync } from "node:child_process";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  TEXT,
  acceptRefine,
  answerEarlierPre,
  answerAiShare,
  answerCopyright,
  answerPre,
  answerQuadrant,
  answerReasons,
  answerSoloDifference,
  readSolo,
  askChat,
  editor,
  expectQuadrantResult,
  expectVerdict,
  finishResearchFlow,
  insertCard,
  login,
  selectStart,
  sessionId,
  startWriting,
  waitSaved,
  write,
} from "./helpers";
import { FIXED, SCREEN } from "./labels";

// Live tests against the local backend (SPEC 9 Playwright "live", V2). The local API answers
// with its mock AI (three fixed sentences per chat request, "[다듬음]" for a refine request).
const repo = join(__dirname, "..", "..", "..", "..");
const backend = join(repo, "server", "backend");
const API = "http://localhost:8010/api/v1";

async function serverSession(page: Page, sid: string) {
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  const resp = await page.request.get(`${API}/sessions/${sid}`, { headers: { Authorization: `Bearer ${token}` } });
  return resp.json();
}

/** GET /sessions/{sid}/survey/post (contract 2.16.0): status and body. */
async function serverPostSurvey(page: Page, sid: string) {
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  const resp = await page.request.get(`${API}/sessions/${sid}/survey/post`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: resp.status(), body: await resp.json() };
}

/** GET /sessions/{sid}/survey/pre (contract 2.21.0): status and body. */
async function serverPreSurvey(page: Page, sid: string) {
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  const resp = await page.request.get(`${API}/sessions/${sid}/survey/pre`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: resp.status(), body: await resp.json() };
}

/** The PRE that finishResearchFlow (helpers) saves, as the server stores it. */
const STORED_PRE = {
  self_pct: 80,
  reason: "대부분 직접 썼다",
  registration_guess: "partial",
  ownership: 4,
  ai_pct: 30,
  coauthor: 2,
  reason_tags: ["idea_topic", "wrote_most", "other"],
  reason_other: "제목도 내가 지었다",
};

/** Export every session (scripts.export), then replay them (pnpm verify-sessions). */
function exportAndVerify() {
  const exportDir = mkdtempSync(join(tmpdir(), "cowrite-export-"));
  const resultDir = mkdtempSync(join(tmpdir(), "cowrite-verify-"));
  execFileSync("uv", ["run", "python", "-m", "scripts.export", "--out", exportDir], { cwd: backend });
  execFileSync("pnpm", ["-s", "verify-sessions", "--input", exportDir, "--output", resultDir], {
    cwd: join(repo, "editor"),
  });
  return { exportDir, resultDir };
}

/** The submit length rule (server protocols.doc_char_count, SDK doc.textContent): text-node code points. */
type DocNode = { type?: string; text?: string; content?: DocNode[] };
const docChars = (node: DocNode): number =>
  node.type === "text" ? Array.from(node.text ?? "").length : (node.content ?? []).reduce((sum, c) => sum + docChars(c), 0);

/** A body sentence of TEXT (helpers), pasted into a chat request in the main live test. */
const PASTED = "아침 기차는 조용했고 창밖으로 논과 산이 천천히 지나갔다.";

const readJsonl = (path: string) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

test("live: chat card insert, refine, copyright survey items — saved, replayed (verify-sessions) and in the coder sheet", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "검증 흐름");
  await write(page);
  const cards = await askChat(page, "저녁 풍경을 그리는 문장을 써 줘");
  expect(cards.length).toBeGreaterThanOrEqual(2);
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await insertCard(page, 1);
  await expect(editor(page)).toContainText(cards[1]);
  await acceptRefine(page, 3, "더 담백하게");
  // An off-topic request gets the fixed refusal (server mock: MOCK_REFUSE_MARKER): no cards, and it
  // stays out of the solo prompt's {{instructions}}.
  const refused = await askChat(page, "[mock-refuse] 오늘 날씨 알려 줘");
  expect(refused).toEqual([]);
  // A request with a body sentence pasted into it: the solo prompt gets the request without it
  // (server quote-strip-v1). No card of this answer goes in.
  await askChat(page, `${PASTED} 이 다음 장면을 써 줘`);
  await waitSaved(page);
  const sid = sessionId(page);
  // 5 sentences: 3 typed, 1 AI card, 1 typed then polished → 60%–80% (server mock AI).
  await finishResearchFlow(page, /최소 60% – 최대 80%/, async () => {
    await expectVerdict(page, "mine", "60–80%");
    // ② reads my PRE back from the server (GET survey/pre, contract 2.21.0); reading changes nothing.
    const pre = await serverPreSurvey(page, sid);
    expect(pre.status).toBe(200);
    expect(pre.body).toEqual(STORED_PRE);
    expect((await serverSession(page, sid)).status).toBe("revealed");
    const compare = page.getByRole("region", { name: SCREEN.compareHeading });
    await expect(compare.getByRole("listitem").first()).toHaveText(`${SCREEN.compareBars[0]}80%`);
    await expect(compare.getByText(SCREEN.guessLine("일부 인정", "일부 인정"), { exact: true })).toBeVisible();
    await expect(compare.getByText(SCREEN.selfVsRange.similar, { exact: true })).toBeVisible();
  });

  // Done: picked aligned_high; POST ownership 3 with the range 60–80% → computed under_attribution.
  await expectQuadrantResult(page, "aligned_high", "under_attribution");
  const stored = await serverPostSurvey(page, sid);
  expect(stored.status).toBe(200);
  expect(stored.body).toMatchObject({ self_quadrant: "aligned_high", ownership: 3, new_pct: 75, solo_difference: 4 });
  // The new POST items (contract 2.21.0): no "기타", so no reason_other; the free text was left empty.
  expect(stored.body).toMatchObject({ ai_pct: 40, coauthor: 3, reason_tags: ["wrote_most", "edited_ai"], reason: "" });
  expect(stored.body).not.toHaveProperty("reason_other");
  expect(stored.body).toMatchObject({ ai_pct_changed_computed: true, coauthor_changed_computed: true });
  // PRE stays readable after POST.
  expect(await serverPreSurvey(page, sid)).toEqual({ status: 200, body: STORED_PRE });
  // A refresh keeps the done screen: everything comes back from the server.
  await page.reload();
  await expect(page.getByRole("heading", { name: SCREEN.doneHeading })).toBeVisible();
  await expectQuadrantResult(page, "aligned_high", "under_attribution");

  const { exportDir, resultDir } = exportAndVerify();
  const result = JSON.parse(readFileSync(join(resultDir, `${sid}.json`), "utf8"));
  expect(result.status).toBe("verified");
  const dir = join(exportDir, "member3", sid);

  // The free prompt is stored with each request (contract 2.15.0), with the server guard version.
  const ai = readJsonl(join(dir, "ai.jsonl"));
  const reqs = ai.filter((r) => r.SK?.endsWith("#REQ"));
  const chat = reqs.find((r) => r.button_id === "chat" && !r.instruction.includes("[mock-refuse]") && !r.instruction.startsWith(PASTED));
  const refine = reqs.find((r) => r.button_id === "refine");
  expect(chat.instruction).toBe("저녁 풍경을 그리는 문장을 써 줘");
  expect(refine.instruction).toBe("더 담백하게");
  expect(chat.instruction_guard).toBe("instruction-guard-v1");
  expect(chat.instruction_sha256).toMatch(/^[0-9a-f]{64}$/);

  // One card went in: outline_copy with part_index / part_count.
  const events = readJsonl(join(dir, "events.jsonl"));
  const copy = events.find((e) => e.type === "outline_copy");
  expect(copy.payload.part_index).toBe(1);
  expect(copy.payload.part_count).toBe(cards.length);
  expect(copy.payload.text).toBe(cards[1]);

  // PRE/POST copyright items and the computed change, plus the moments of SPEC 7.8.
  const surveys = JSON.parse(readFileSync(join(dir, "surveys.json"), "utf8"));
  expect(surveys.pre).toMatchObject(STORED_PRE);
  expect(surveys.post).toMatchObject({
    new_pct: 75,
    registration_guess: "none",
    ownership: 3,
    registration_guess_changed_computed: true,
    ownership_changed_computed: true,
  });
  expect(surveys.post.results_shown_at).toBeTruthy();
  expect(surveys.post.self_quadrant).toBe("aligned_high");
  expect(surveys.post).not.toHaveProperty("self_quadrant_changed_computed");
  expect(surveys.pre).not.toHaveProperty("self_quadrant");
  expect(surveys.post.post_opened_at).toBeTruthy();

  // The coder sheet picks the session up with the same provisional categories.
  const sheetDir = mkdtempSync(join(tmpdir(), "cowrite-sheet-"));
  execFileSync("pnpm", ["-s", "copyright-sheet", "--input", exportDir, "--output", sheetDir], { cwd: join(repo, "editor") });
  const sheet = readFileSync(join(sheetDir, "copyright-sheet.csv"), "utf8");
  const rows = sheet.split("\r\n").filter((l) => l.includes(sid));
  expect(rows).toHaveLength(5);
  expect(rows.filter((l) => l.includes("ai_verbatim"))).toHaveLength(1);
  expect(rows.filter((l) => l.includes("human_polished"))).toHaveLength(1);

  // E1/E3: the study versions and the exact task wording, kept in META at creation (meta.json).
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  expect(meta).toMatchObject({
    variant: "rubric-copyright",
    results_ui_version: "rubric-copyright-results-v9",
    analysis_version: "copyright-analysis-v5",
    rubric_version: "kr-guide-2025-06-rubric-2026-11-14",
    task_version: "creative-free-v1",
    submit_min_chars: 120,
    submit_max_chars: 700,
    task_text: SCREEN.taskText,
  });
  expect(meta.task_text_sha256).toMatch(/^[0-9a-f]{64}$/);

  // E4: one AI solo draft, asked after PRE (phase review), from the topic, my own requests while
  // writing ({{instructions}}: request text only, in order, the refused one left out, behind the
  // instruction guard) and the length of the submitted text ({{text_chars}}, contract 2.17.0): the
  // number only, never the text. Its form and point of view ({{form}}, contract 2.19.0) come from the
  // server's form probe (form-probe-v1) on the final text: only the validated values reach the
  // prompt (the local mock model answers 이야기, 1인칭), with an audit record on the same REQ.
  const solo = reqs.filter((r) => r.button_id === "solo");
  expect(solo).toHaveLength(1);
  expect(solo[0].phase).toBe("review");
  expect(solo[0].instruction).toBeUndefined();
  expect(solo[0].instruction_guard).toBe("solo-guard-v1");
  expect(solo[0].rendered_prompt).toContain("검증 흐름");
  expect(solo[0].rendered_prompt).toContain(
    '[참가자 요청 시작]\n{"instructions": ["저녁 풍경을 그리는 문장을 써 줘", "더 담백하게", "(참가자 글 인용 생략) 이 다음 장면을 써 줘"]}\n[참가자 요청 끝]',
  );
  expect(solo[0].rendered_prompt).not.toContain(PASTED);
  expect(solo[0]).toMatchObject({
    instructions_filter: "quote-strip-v1",
    instructions_quote_min_chars: 15,
    instructions_count: 3,
    instructions_quoted: 1,
    instructions_dropped: 0,
    instructions_stripped_chars: Array.from(PASTED).length,
  });
  // Each instruction request keeps the document it was asked on (the filter's reference).
  expect(reqs.find((r) => r.instruction?.startsWith(PASTED))?.request_document).toContain(PASTED);
  expect(solo[0].rendered_prompt).not.toContain("[mock-refuse]");
  expect(solo[0].rendered_prompt).not.toContain("날씨");
  expect(JSON.stringify(reqs.find((r) => r.instruction === "[mock-refuse] 오늘 날씨 알려 줘")?.response)).toContain("이 요청은 이 글쓰기와 관련된 것만 도울 수 있어요.");
  const finalDoc = JSON.parse(readFileSync(join(dir, "snapshots", `${meta.final_seq}.json`), "utf8"));
  const chars = docChars(finalDoc);
  expect(chars).toBeGreaterThanOrEqual(120);
  expect(chars).toBeLessThanOrEqual(700);
  expect(solo[0].rendered_prompt).toContain(`${chars}자 안팎(공백 포함)으로 쓰세요.`);
  expect(solo[0].rendered_prompt).not.toContain("{{");
  expect(solo[0].rendered_prompt).not.toContain(TEXT.slice(0, 20));
  expect(solo[0].rendered_prompt).not.toContain(cards[1]);
  expect(solo[0].rendered_prompt).not.toContain("[다듬음]");
  expect(solo[0].rendered_prompt).toContain("참가자 글의 형식: 이야기, 1인칭\n");
  expect(solo[0]).toMatchObject({
    form_probe: "form-probe-v1",
    form_probe_status: "ok",
    form_probe_form: "이야기",
    form_probe_pov: "1인칭",
    form_probe_model_id: "mock",
  });
  expect(JSON.parse(String(solo[0].form_probe_raw))).toEqual({ form: "이야기", pov: "1인칭" });
  expect(surveys.post.solo_difference).toBe(4);

  // Coder sheet: overlap with the solo draft and the provisional cells (analysis only).
  const sessions = readFileSync(join(sheetDir, "copyright-sessions.csv"), "utf8");
  const [head, ...lines] = sessions.replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
  const cols = head.split(",");
  const line = lines.find((l) => l.includes(sid))!;
  expect(line).toBeTruthy();
  for (const c of ["overlap_char3_jaccard", "overlap_lcs_ratio", "solo_form", "solo_pov", "solo_form_probe", "cell_pre_provisional", "cell_post_provisional", "self_quadrant", "quadrant_match", "task_version"]) {
    expect(cols).toContain(c);
  }
  const cell = (name: string) => line.split(",")[cols.indexOf(name)];
  expect([cell("cell_post_provisional"), cell("self_quadrant"), cell("quadrant_match")]).toEqual(["under_attribution", "aligned_high", "false"]);
  expect(line).toContain("overlap-char3-jaccard-lcs-v1");
  expect([cell("solo_form"), cell("solo_pov"), cell("solo_form_probe")]).toEqual(["이야기", "1인칭", "form-probe-v1/ok"]);
  expect(["solo_instructions_filter", "solo_instructions_quoted", "solo_instructions_dropped"].map(cell)).toEqual(["quote-strip-v1", "1", "0"]);
  expect(line).toContain("creative-free-v1");
  // Contract 2.21.0 columns at the end: this variant's new PRE/POST items.
  expect(
    ["variant", "ai_pct_pre", "ai_pct_post", "coauthor_pre", "coauthor_post", "reason_tags_pre", "reason_tags_post", "reason_other_pre", "reason_other_post", "pct_sum_pre", "pct_sum_post"].map(cell),
  ).toEqual(["rubric-copyright", "30", "40", "2", "3", "idea_topic wrote_most other", "wrote_most edited_ai", "제목도 내가 지었다", "", "110", "115"]);

  // Contract 2.27.0: the server's display records (what ① and ② showed, server times), the events'
  // server receive times beside events.jsonl, the version fields in META and the exposure columns.
  const display = JSON.parse(readFileSync(join(dir, "display.json"), "utf8"));
  expect(Object.keys(display).sort()).toEqual(["post_opened", "results_shown"]);
  expect(display.results_shown).toMatchObject({
    results_ui_version: "rubric-copyright-results-v9",
    summary: {
      analysis_version: "copyright-analysis-v5", range_min_pct: 60, range_max_pct: 80, verdict: "mine",
      registration_by_range: "partial", pre_self_pct: STORED_PRE.self_pct, self_vs_range: "similar",
    },
  });
  expect(display.results_shown.summary_sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(display.post_opened).toMatchObject({ results_ui_version: "rubric-copyright-results-v9", summary: null, summary_sha256: null });
  expect(Date.parse(display.post_opened.shown_at)).toBeGreaterThanOrEqual(Date.parse(display.results_shown.shown_at));
  const times = readJsonl(join(dir, "event_times.jsonl"));
  expect(times.map((t) => t.seq)).toEqual(events.map((e) => e.seq));
  expect(times.every((t) => typeof t.received_at === "string")).toBe(true);
  expect(typeof meta.server_git_sha).toBe("string");
  // The live test runs the dev server, which sends no client build info (only the build script does).
  expect(meta).not.toHaveProperty("client_build_git_sha");
  expect(meta).not.toHaveProperty("variant_tree_sha256");
  expect(["server_results_shown_at", "server_post_opened_at", "exposure_uncertain"].map(cell)).toEqual([
    display.results_shown.shown_at, display.post_opened.shown_at, "false",
  ]);

  const s = await serverSession(page, sid);
  expect(s.status).toBe("post_done");
  expect(s.integrity_flags).toEqual([]);
});

test("live: back from PRE to writing is saved, and the records replay (verify-sessions)", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "다시 고치기");
  await write(page);
  await acceptRefine(page);
  await waitSaved(page);
  const sid = sessionId(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  // Before POST the stored POST survey cannot be read (contract 2.16.0: 409 conflict with the status).
  const early = await serverPostSurvey(page, sid);
  expect(early.status).toBe(409);
  expect(early.body.error).toMatchObject({ code: "conflict", details: { status: "submitted" } });
  // PRE cannot be read before it is saved either (contract 2.21.0).
  const earlyPre = await serverPreSurvey(page, sid);
  expect(earlyPre.status).toBe(409);
  expect(earlyPre.body.error).toMatchObject({ code: "conflict", details: { status: "submitted" } });
  await page.getByRole("button", { name: SCREEN.preBack }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 끝.");
  await waitSaved(page);
  await finishResearchFlow(page);

  const { exportDir, resultDir } = exportAndVerify();
  const result = JSON.parse(readFileSync(join(resultDir, `${sid}.json`), "utf8"));
  expect(result.status).toBe("verified");
  const meta = JSON.parse(readFileSync(join(exportDir, "member3", sid, "meta.json"), "utf8"));
  expect(meta.reopen_count).toBe(1);
  expect(meta.reopens).toHaveLength(1);
  expect(meta.reopens[0].via).toBe("button");
  expect(meta.final_seq).toBeGreaterThan(meta.reopens[0].final_seq);
  expect(meta.final_text).toContain("끝.");

  const s = await serverSession(page, sid);
  expect(s.status).toBe("post_done");
  expect(s.reopen_count).toBe(1);
  expect(s.integrity_flags).toEqual([]);
});

// New sessions store results v9 (meta.json check above). Sessions of the earlier rubric-copyright
// screens (v1–v8, still open when this screen replaced them) keep the survey items of their screen
// (no reason tags or AI share; a written reason; the sentence before the guess), no PRE on the
// results (② is left out and PRE is never read), the solo sentence of their buttons.yaml (no
// {{text_chars}} before v4, no {{form}} before v5) and the word-mark note of their prov rule (the
// narrower one from v8). Checked by answering the version lookup as an older version
// (results-version.ts).
async function storedAs(page: Page, older: string) {
  await page.route(/\/sessions\/[^/?]+\?include_results_ui_version=true$/, async (route) => {
    const resp = await route.fetch();
    const body = await resp.json();
    expect(body.results_ui_version).toBe("rubric-copyright-results-v9");
    await route.fulfill({ response: resp, json: { ...body, results_ui_version: older } });
  });
}

for (const [older, note, provNote] of [
  ["rubric-copyright-results-v8", SCREEN.soloNote, SCREEN.provNote],
  ["rubric-copyright-results-v4", SCREEN.soloNoteV4, SCREEN.provNoteOld],
  ["rubric-copyright-results-v3", SCREEN.soloNoteOld, SCREEN.provNoteOld],
] as const) {
  test(`live: a session stored as ${older} keeps its survey items, solo sentence and word-mark note, and sees no PRE on the results`, async ({ page }) => {
    await storedAs(page, older);
    const preReads: string[] = [];
    page.on("request", (r) => {
      if (/\/survey\/pre$/.test(r.url()) && r.method() === "GET") preReads.push(r.url());
    });
    await login(page, "dev-member3");
    await startWriting(page, "예전 세션");
    await write(page);
    await waitSaved(page);
    await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
    await answerEarlierPre(page, { pct: 90, reason: "거의 내가 썼다", guess: "전체 인정", ownership: 5 });
    const solo = page.getByRole("region", { name: SCREEN.soloHeading });
    await expect(solo).toContainText(note, { timeout: 15_000 });
    if (note !== SCREEN.soloNote) await expect(solo).not.toContainText(SCREEN.soloNote);
    await expect(solo.getByRole("figure", { name: SCREEN.soloAi })).toBeVisible();
    await expect(page.getByText(provNote)).toBeAttached();
    await expect(page.getByText(provNote === SCREEN.provNote ? SCREEN.provNoteOld : SCREEN.provNote)).toHaveCount(0);
    // No ② (the PRE readback is for results v9 and the preview only), and PRE was never read.
    await expect(page.getByRole("heading", { name: SCREEN.compareHeading })).toHaveCount(0);
    await expect(page.getByRole("list", { name: SCREEN.compareList })).toHaveCount(0);
    expect(preReads).toEqual([]);
  });
}

test("live: a results v8 session resumed here answers the v8 POST and stores no new items", async ({ page }) => {
  await storedAs(page, "rubric-copyright-results-v8");
  // Another member than the tests above, so the AI rate limit they used up does not refuse the solo draft.
  await login(page, "dev-member2");
  await startWriting(page, "예전 세션 POST");
  await write(page);
  await waitSaved(page);
  const sid = sessionId(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await answerEarlierPre(page, { pct: 70, reason: "내가 정했다", guess: "일부 인정", ownership: 4 });
  const solo = page.getByRole("region", { name: SCREEN.soloHeading });
  await expect(solo.getByRole("figure", { name: SCREEN.soloAi })).toBeVisible({ timeout: 15_000 });
  await readSolo(page);
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await expect(page.getByRole("group", { name: SCREEN.postReasonGroup })).toHaveCount(0);
  await expect(page.getByLabel(FIXED.ratingNumber(SCREEN.aiPct))).toHaveCount(0);
  await expect(page.getByText(SCREEN.removedGuessNote)).toBeVisible();
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("70");
  await page.getByLabel(SCREEN.earlierPostReason).fill("그대로다");
  await page.getByRole("radiogroup", { name: SCREEN.guessGroup }).getByText("일부 인정", { exact: true }).click();
  await page.getByRole("radiogroup", { name: SCREEN.ownershipGroup }).getByText("4", { exact: true }).click();
  await answerQuadrant(page, "aligned_high");
  await page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup }).getByText("3", { exact: true }).click();
  await page.getByRole("button", { name: SCREEN.postSubmit }).click();
  await expect(page.getByRole("region", { name: SCREEN.quadrantHeading })).toBeVisible({ timeout: 15_000 });
  const pre = await serverPreSurvey(page, sid);
  expect(pre.status).toBe(200);
  expect(pre.body).toMatchObject({ self_pct: 70, reason: "내가 정했다", registration_guess: "partial", ownership: 4 });
  for (const k of ["ai_pct", "coauthor", "reason_tags", "reason_other"]) expect(pre.body).not.toHaveProperty(k);
  const post = await serverPostSurvey(page, sid);
  expect(post.status).toBe(200);
  expect(post.body).toMatchObject({ new_pct: 70, reason: "그대로다", self_quadrant: "aligned_high" });
  for (const k of ["ai_pct", "coauthor", "reason_tags", "reason_other"]) expect(post.body).not.toHaveProperty(k);
});

test("live: a second tab is read-only", async ({ page, context }) => {
  await login(page, "dev-member3");
  await startWriting(page, "두 탭");
  await write(page, "첫 탭에서 쓰는 중이다.");
  await waitSaved(page);

  const second = await context.newPage(); // same storage, its own sessionStorage = its own writer id
  await second.goto(page.url());
  await expect(second.getByText(SCREEN.readonlyNotice)).toBeVisible();
  await expect(editor(second)).toHaveAttribute("contenteditable", "false");
  await expect(second.locator(".tiptap")).toContainText("첫 탭에서 쓰는 중이다.");
});

test("live: refresh keeps the text and the chat history (prompts and cards), and the sequence continues", async ({ page }) => {
  await login(page, "dev-member4");
  await startWriting(page, "새로고침");
  await write(page, "새로고침 전에 쓴 글.");
  const cards = await askChat(page, "새로고침 전에 보낸 요청");
  await waitSaved(page);

  // The first lease request after the refresh fails on the network: editing waits.
  let failed = 0;
  await page.route("**/api/v1/sessions/*/lease", (route) => (failed++ === 0 ? route.abort() : route.continue()));
  await page.reload();
  await expect(editor(page)).toContainText("새로고침 전에 쓴 글.");
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  // The answer cards and the participant's own request come back from the server.
  const answer = page.getByRole("article").last();
  await expect(answer).toContainText("새로고침 전에 보낸 요청");
  await expect(answer.locator("li p")).toHaveText(cards);
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
  expect(failed).toBeGreaterThanOrEqual(2);
  await page.unroute("**/api/v1/sessions/*/lease");
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await insertCard(page, 2);
  await expect(editor(page)).toContainText(cards[2]);
  await waitSaved(page);

  const s = await serverSession(page, sessionId(page));
  expect(s.integrity_flags).toEqual([]);
  expect(s.last_seq).toBeGreaterThanOrEqual(2);
});

test("live: events written offline are all saved after the connection returns", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "오프라인");
  await page.route("**/api/v1/sessions/*/events", (route) => route.abort());
  await write(page, "연결이 끊긴 동안 쓴 글이다.");
  await expect(page.locator(".cw-sync")).toHaveText(FIXED.offline, { timeout: 15_000 });
  await page.unroute("**/api/v1/sessions/*/events");
  await waitSaved(page);

  const title = await page.locator(".cw-sync").getAttribute("title");
  const [acked, made] = (title ?? "").match(/\d+/g)!.map(Number);
  expect(acked).toBe(made);
  const s = await serverSession(page, sessionId(page));
  expect(s.last_seq).toBe(made);
});

test("live: a lost AI response is retried with the same request id", async ({ page }) => {
  await login(page, "dev-member2");
  await startWriting(page, "AI 재시도");
  await write(page, TEXT);
  await waitSaved(page);

  let first = true;
  const ids: string[] = [];
  await page.route("**/api/v1/sessions/*/ai", async (route) => {
    ids.push(JSON.parse(route.request().postData() ?? "{}").request_id);
    if (first) {
      first = false;
      await route.abort(); // the response never arrives (like a backend restart)
    } else {
      await route.continue();
    }
  });
  await page.getByLabel(SCREEN.promptBox).fill("다시 보내질 요청");
  await page.getByRole("button", { name: SCREEN.sendButton }).click();
  await expect(page.getByRole("article")).toHaveCount(1, { timeout: 20_000 });
  expect(ids.length).toBeGreaterThanOrEqual(2);
  expect(new Set(ids).size).toBe(1);
});

test("live: a suggestion left open by a refresh is cleaned up and AI works again", async ({ page }) => {
  await login(page, "dev-member1");
  await startWriting(page, "남은 제안");
  await write(page, TEXT);
  await waitSaved(page);
  await selectStart(page, 3);
  await page.getByLabel(SCREEN.refineBox).fill("짧게");
  await page.getByRole("button", { name: SCREEN.refineButton, exact: true }).click();
  await expect(page.locator(".cw-diff-ins")).toContainText("[다듬음]");
  const sid = sessionId(page);
  expect((await serverSession(page, sid)).active_suggestion?.status).toBe("pending");

  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await waitSaved(page);
  expect((await serverSession(page, sid)).active_suggestion).toBeNull();

  await acceptRefine(page); // a new request is accepted
  await waitSaved(page);
  expect((await serverSession(page, sid)).integrity_flags).toEqual([]);
});

// Slow (the lease is 60 s): run with E2E_SLOW=1 pnpm e2e rubric-copyright. Codex review, lease gap.
test("live (slow): a lease regained after another tab wrote restarts from the server's text", async ({
  page,
  context,
}) => {
  test.skip(!process.env.E2E_SLOW, "set E2E_SLOW=1 to run (about 3 minutes)");
  test.setTimeout(300_000);
  await login(page, "dev-member3");
  await startWriting(page, "lease 공백");
  await write(page, "첫 탭에서 쓴 글.");
  await waitSaved(page);

  // Tab A: after a refresh its lease requests keep failing on the network.
  await page.route("**/api/v1/sessions/*/lease", (route) => route.abort());
  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");

  // Tab B takes over once A's old lease runs out, writes, and closes.
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(editor(other)).toHaveAttribute("contenteditable", "true", { timeout: 120_000 });
  await editor(other).click();
  await other.keyboard.press(DOC_END);
  await other.keyboard.insertText(" 둘째 탭에서 쓴 글.");
  await waitSaved(other);
  await other.close();
  await page.waitForTimeout(65_000); // B's lease runs out

  // A gets the lease back: it must notice B's events and start again from the server's text.
  await page.unroute("**/api/v1/sessions/*/lease");
  await expect(editor(page)).toContainText("둘째 탭에서 쓴 글.", { timeout: 30_000 });
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 다시 첫 탭.");
  await waitSaved(page);
  const s = await serverSession(page, sessionId(page));
  expect(s.integrity_flags).toEqual([]);
});

// Slow: run with E2E_SLOW=1. Codex review: offline edits must not be spliced onto another tab's text.
test("live (slow): edits made offline while another device wrote are dropped and flagged, not spliced", async ({
  page,
  browser,
}) => {
  test.skip(!process.env.E2E_SLOW, "set E2E_SLOW=1 to run (about 3 minutes)");
  test.setTimeout(360_000);
  await login(page, "dev-member3");
  await startWriting(page, "오프라인 분기");
  await write(page, "처음 글.");
  await waitSaved(page);

  // Tab A goes offline (events and lease), keeps typing: these events stay unsent.
  await page.route("**/api/v1/sessions/*/events", (route) => route.abort());
  await page.route("**/api/v1/sessions/*/lease", (route) => route.abort());
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 오프라인에서 쓴 글.");
  await expect(page.locator(".cw-sync")).toHaveText(FIXED.offline, { timeout: 15_000 });

  // Device B (its own browser storage, so A's unsent events stay on A) takes over after A's
  // lease runs out, writes the same seq numbers, and closes. (A second tab in the same browser
  // would pick up A's unsent events from the shared storage instead, which is fine.)
  const device = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: "ko-KR" });
  const other = await device.newPage();
  await login(other, "dev-member3");
  await other.goto(page.url());
  await expect(editor(other)).toHaveAttribute("contenteditable", "true", { timeout: 120_000 });
  await expect(editor(other)).not.toContainText("오프라인에서 쓴 글.");
  await editor(other).click();
  await other.keyboard.press(DOC_END);
  await other.keyboard.insertText(" 둘째 탭에서 쓴 글.");
  await waitSaved(other);
  await device.close();
  await page.waitForTimeout(65_000);

  // A comes back: it starts again from the server's text (B's), not A's offline steps on top of it.
  // The first lease after A's reload fails too: the recovery note must still reach the server.
  await page.unroute("**/api/v1/sessions/*/events");
  await page.unroute("**/api/v1/sessions/*/lease");
  let leases = 0;
  await page.route("**/api/v1/sessions/*/lease", (route) => (++leases === 2 ? route.abort() : route.continue()));
  await expect(editor(page)).toContainText("둘째 탭에서 쓴 글.", { timeout: 60_000 });
  await expect(editor(page)).not.toContainText("오프라인에서 쓴 글.");
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 다시 첫 탭.");
  await waitSaved(page);
  const s = await serverSession(page, sessionId(page));
  expect(leases).toBeGreaterThanOrEqual(3);
  expect(s.integrity_flags).toEqual(["client_recovery"]); // the dropped offline edits, no seq_conflict
});

// #124: retries and records that a lost response or a slow load used to drop.
test("live: a PRE and a POST saved whose response was lost move on when sent again (#124)", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "끊긴 응답");
  await write(page);
  await waitSaved(page);
  const sid = sessionId(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  // The server stores PRE, then the browser loses the answer (once); the next try gets 409 + status.
  let lostPre = false;
  await page.route(`**/api/v1/sessions/${sid}/survey/pre`, async (route) => {
    if (route.request().method() !== "POST" || lostPre) return route.continue();
    lostPre = true;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await answerPre(page, { pct: 80, reasons: ["wrote_most"], note: "대부분 직접 썼다", guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 }, false);
  await page.getByRole("button", { name: SCREEN.preDone }).click();
  const resultsHeading = page.getByRole("heading", { name: FIXED.resultsTitle });
  // The lost answer shows the connection error (unless a retry already moved on); then send again.
  const lostPreError = page.getByText("서버에 연결하지 못했어요. 다시 눌러 주세요.").first();
  await expect(resultsHeading.or(lostPreError)).toBeVisible({ timeout: 15_000 });
  if (!(await resultsHeading.isVisible())) await page.getByRole("button", { name: SCREEN.preDone }).click();
  await expect(resultsHeading).toBeVisible({ timeout: 15_000 });
  expect(lostPre).toBe(true);
  expect((await serverPreSurvey(page, sid)).status).toBe(200);

  const solo = page.getByRole("region", { name: SCREEN.soloHeading });
  await expect(solo.getByRole("figure", { name: SCREEN.soloAi })).toBeVisible({ timeout: 15_000 });
  await readSolo(page);
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  let lostPost = false;
  await page.route(`**/api/v1/sessions/${sid}/survey/post`, async (route) => {
    if (route.request().method() !== "POST" || lostPost) return route.continue();
    lostPost = true;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
  await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("75");
  await answerReasons(page, SCREEN.postReasonGroup, ["wrote_most"]);
  await answerCopyright(page, "불인정", 3);
  await answerAiShare(page, 40, 3);
  await answerSoloDifference(page, 4);
  await answerQuadrant(page, "aligned_high");
  await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  const done = page.getByRole("heading", { name: SCREEN.doneHeading });
  // The lost answer shows the connection error (unless a retry already moved on); then send again.
  const lostPostError = page.getByText("서버에 연결하지 못했어요. 다시 눌러 주세요.").first();
  await expect(done.or(lostPostError)).toBeVisible({ timeout: 15_000 });
  if (!(await done.isVisible())) await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
  await expect(done).toBeVisible({ timeout: 15_000 });
  expect(lostPost).toBe(true);
  expect((await serverPostSurvey(page, sid)).status).toBe(200);
});

test("live: leaving the results before they settle still records results_shown; a failed AI list blocks POST until it loads (#124)", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "느린 결과");
  await write(page);
  await waitSaved(page);
  const sid = sessionId(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  // ② (the PRE values) loads slowly, so the results screen has not settled when the participant
  // leaves it. ③'s answer is lost on the way back (the server keeps the draft): ③ shows its error,
  // which does not hold 후속 평가하기 (rehearsal 2026-12-01: only a shown draft waits for
  // "읽어봤어요"). Then the AI list (GET .../ai) fails on the POST screen until fixed.
  let slowPre = true;
  await page.route(`**/api/v1/sessions/${sid}/survey/pre`, async (route) => {
    if (route.request().method() === "GET" && slowPre) {
      slowPre = false;
      await new Promise((r) => setTimeout(r, 30_000));
    }
    return route.continue().catch(() => undefined);
  });
  let lostSolo = false;
  await page.route(`**/api/v1/sessions/${sid}/ai`, async (route, request) => {
    // The only AI request on the results screen is ③'s draft.
    if (request.method() !== "POST" || lostSolo) return route.fallback();
    lostSolo = true;
    await route.fetch();
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "test" } }) });
  });
  let failAi = false;
  await page.route(`**/api/v1/sessions/${sid}/ai`, async (route) => {
    if (route.request().method() !== "GET" || !failAi) return route.fallback();
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "test" } }) });
  });
  const shown = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith(`/sessions/${sid}/display`)
    && (r.postDataJSON() as { kind?: string }).kind === "results_shown", { timeout: 15_000 });
  await answerPre(page, { pct: 80, reasons: ["wrote_most"], note: "대부분 직접 썼다", guess: "일부 인정", ownership: 4, aiPct: 30, coauthor: 2 });
  await expect(page.getByText("AI가 쓴 글을 가져오지 못했어요.")).toBeVisible({ timeout: 60_000 });
  expect(lostSolo).toBe(true);
  await expect(page.getByRole("button", { name: SCREEN.reassessButton })).toBeEnabled();
  failAi = true;
  await page.getByRole("button", { name: SCREEN.reassessButton }).click();
  await shown;

  // POST: the list fails -> an error with 다시 불러오기, and the form names the missing item.
  await expect(page.getByText("마지막 문항을 불러오지 못했어요.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup })).toHaveCount(0);
  await expect(page.getByText("두 글이 다르다고 느끼는 정도")).toBeVisible(); // still missing: no submit
  failAi = false;
  // ③'s request goes on after the participant left: wait until the server has the solo draft.
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  await expect.poll(async () => {
    const resp = await page.request.get(`${API}/sessions/${sid}/ai`, { headers: { Authorization: `Bearer ${token}` } });
    const { requests } = await resp.json() as { requests: { phase?: string; status?: string }[] };
    return requests.some((r) => r.phase === "review" && r.status === "panel");
  }, { timeout: 60_000 }).toBe(true);
  await page.getByRole("button", { name: "다시 불러오기" }).click();
  await expect(page.getByText("마지막 문항을 불러오지 못했어요.")).toHaveCount(0);
  // The draft finished only after the participant left ③, so they never saw it: not asked.
  await expect(page.getByText("두 글이 다르다고 느끼는 정도")).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: SCREEN.soloDifferenceGroup })).toHaveCount(0);
});
