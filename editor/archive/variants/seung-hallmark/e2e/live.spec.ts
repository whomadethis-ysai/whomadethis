import { execFileSync } from "node:child_process";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  TEXT,
  cards,
  editor,
  insertParaphrase,
  finishResearchFlow,
  login,
  selectStart,
  sessionId,
  startWriting,
  waitSaved,
  write,
} from "./helpers";
import { FIXED, SCREEN } from "./labels";

// Live tests against the local backend (SPEC 9 Playwright "live", V2).
const repo = join(__dirname, "..", "..", "..", "..");
const backend = join(repo, "server", "backend");
const API = "http://localhost:8010/api/v1";

async function serverSession(page: Page, sid: string) {
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  const resp = await page.request.get(`${API}/sessions/${sid}`, { headers: { Authorization: `Bearer ${token}` } });
  return resp.json();
}

async function aiHistory(page: Page, sid: string) {
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  const resp = await page.request.get(`${API}/sessions/${sid}/ai`, { headers: { Authorization: `Bearer ${token}` } });
  return (await resp.json()).requests as { button_id: string; status: string; context: string }[];
}

test("live: full flow with a card insert and an AI-influenced label, then the records replay (verify-sessions)", async ({
  page,
}) => {
  await login(page, "dev-member3");
  await startWriting(page, "검증 흐름");
  await write(page);
  await insertParaphrase(page);
  // The writer's own text → AI-influenced, linked to the prompt (label_mark event with mark steps).
  await editor(page).click();
  await page.keyboard.press(DOC_START);
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
  // Astryx Selector (combobox): open it and pick the first prompt (option 0 is "no prompt").
  await page.getByRole("combobox", { name: SCREEN.linkSelect }).click();
  await page.getByRole("option").nth(1).click();
  await page.getByRole("button", { name: SCREEN.labelButton }).click();
  await expect(page.locator(".tiptap [data-influence]")).toHaveCount(1);
  await waitSaved(page);
  const sid = sessionId(page);
  await finishResearchFlow(page);

  const exportDir = mkdtempSync(join(tmpdir(), "cowrite-export-"));
  const resultDir = mkdtempSync(join(tmpdir(), "cowrite-verify-"));
  execFileSync("uv", ["run", "python", "-m", "scripts.export", "--out", exportDir], { cwd: backend });
  execFileSync("pnpm", ["-s", "verify-sessions", "--input", exportDir, "--output", resultDir], {
    cwd: join(repo, "editor"),
  });
  const result = JSON.parse(readFileSync(join(resultDir, `${sid}.json`), "utf8"));
  expect(result.status).toBe("verified");

  // Moments recorded for the analysis (SPEC 7.8): results shown, POST opened, both before POST submit.
  const surveys = JSON.parse(readFileSync(join(exportDir, "member3", sid, "surveys.json"), "utf8"));
  const post = JSON.stringify(surveys);
  expect(post).toContain("results_shown_at");
  expect(post).toContain("post_opened_at");

  const s = await serverSession(page, sid);
  expect(s.status).toBe("post_done");
  expect(s.integrity_flags).toEqual([]);
  const events = readFileSync(join(exportDir, "member3", sid, "events.jsonl"), "utf8");
  expect(events).toContain('"type":"label_mark"');
  expect(events).toContain('"type":"outline_copy"');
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

test("live: refresh keeps the text, the cards and the highlights, and continues the sequence", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "새로고침");
  await write(page, TEXT);
  await insertParaphrase(page);
  await waitSaved(page);
  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(editor(page)).toContainText("[수정]");
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveCount(1);
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toContainText("본문에 넣음");
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 새로고침 뒤에 이어 쓴 글.");
  await expect(cards(page).first().getByRole("button", { name: SCREEN.insertButton })).toBeEnabled();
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
  await login(page, "dev-member3");
  await startWriting(page, "AI 재시도");
  await write(page, TEXT);
  await waitSaved(page);

  let first = true;
  const ids: string[] = [];
  await page.route("**/api/v1/sessions/*/ai", async (route) => {
    if (route.request().method() !== "POST") return route.continue(); // the prompt history (GET) is not an AI request
    ids.push(JSON.parse(route.request().postData() ?? "{}").request_id);
    if (first) {
      first = false;
      await route.abort(); // the response never arrives (like a backend restart)
    } else {
      await route.continue();
    }
  });
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.paraphraseButton, exact: true }).click();
  await expect(cards(page).first()).toContainText("[수정]", { timeout: 20_000 });
  expect(ids.length).toBeGreaterThanOrEqual(2);
  expect(new Set(ids).size).toBe(1);
  expect(await aiHistory(page, sessionId(page))).toHaveLength(1);
});

test("live: 다시 받기 asks again with the same context; the prompt history lists both", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "다시 받기");
  await write(page, TEXT);
  await waitSaved(page);
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.paraphraseButton, exact: true }).click();
  await expect(cards(page)).toHaveCount(1);

  // Move the cursor away: the card selects its context again before asking.
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await cards(page).first().getByRole("button", { name: SCREEN.redoButton }).click();
  await expect(cards(page)).toHaveCount(2);
  await waitSaved(page);

  const sid = sessionId(page);
  const history = await aiHistory(page, sid);
  expect(history.map((r) => [r.button_id, r.status, r.context])).toEqual([
    ["paraphrase", "panel", TEXT.slice(0, 3)],
    ["paraphrase", "panel", TEXT.slice(0, 3)],
  ]);
  expect((await serverSession(page, sid)).integrity_flags).toEqual([]);
});
