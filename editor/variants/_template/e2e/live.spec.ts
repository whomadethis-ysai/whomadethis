import { execFileSync } from "node:child_process";
import { DOC_END, DOC_START } from "@whomade/editor-sdk/testing";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  TEXT,
  acceptVocab,
  editor,
  finishResearchFlow,
  login,
  selectStart,
  sessionId,
  startWriting,
  waitSaved,
  write,
} from "./helpers";
import { FIXED, SCREEN, literal } from "./labels";

// Live tests against the local backend (SPEC 9 Playwright "live", V2).
const repo = join(__dirname, "..", "..", "..", "..");
const backend = join(repo, "server", "backend");
const API = "http://localhost:8010/api/v1";

async function serverSession(page: Page, sid: string) {
  const token = await page.evaluate(() => localStorage.getItem("cowrite:token"));
  const resp = await page.request.get(`${API}/sessions/${sid}`, { headers: { Authorization: `Bearer ${token}` } });
  return resp.json();
}

test("live: full flow, then the records replay to the same document (verify-sessions)", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "검증 흐름");
  await write(page);
  await acceptVocab(page);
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
});

test("live: back from PRE to writing is saved, and the records replay (verify-sessions)", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "다시 고치기");
  await write(page);
  await acceptVocab(page);
  await waitSaved(page);
  const sid = sessionId(page);
  await page.getByRole("button", { name: SCREEN.submitButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: SCREEN.preHeading })).toBeVisible();
  await page.getByRole("button", { name: SCREEN.preBack }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 끝.");
  await waitSaved(page);
  await finishResearchFlow(page);

  const exportDir = mkdtempSync(join(tmpdir(), "cowrite-export-"));
  const resultDir = mkdtempSync(join(tmpdir(), "cowrite-verify-"));
  execFileSync("uv", ["run", "python", "-m", "scripts.export", "--out", exportDir], { cwd: backend });
  execFileSync("pnpm", ["-s", "verify-sessions", "--input", exportDir, "--output", resultDir], {
    cwd: join(repo, "editor"),
  });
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

test.describe("live: copy, cut and drag inside the editor", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("are saved and replay to the same document (verify-sessions)", async ({ page }) => {
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    const ai = page.locator('.tiptap span[data-origin="ai"]');
    await login(page, "dev-member2");
    await startWriting(page, "붙여넣기 검증");
    await write(page);
    await acceptVocab(page);

    // Copy the AI word, paste it at the end; cut it back out and paste it at the start.
    await ai.first().dblclick();
    await page.keyboard.press(`${mod}+c`);
    await page.keyboard.press(DOC_END);
    await page.keyboard.press(`${mod}+v`);
    await expect(ai).toHaveCount(2);
    await ai.last().dblclick();
    await page.keyboard.press(`${mod}+x`);
    await expect(ai).toHaveCount(1);
    await page.keyboard.press(DOC_START);
    await page.keyboard.press(`${mod}+v`);
    await expect(ai).toHaveText("수정[수정]");

    // Drag the AI text to the end (events sent by hand: headless Chrome starts no native drag).
    await ai.first().dblclick();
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
    await expect(editor(page)).toContainText("바라보았다.수정");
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
    const events = readFileSync(join(exportDir, "member2", sid, "events.jsonl"), "utf8");
    expect(events.match(/"type": ?"paste_internal"/g)?.length).toBe(3);
    expect(events).not.toContain("paste_blocked");
    const s = await serverSession(page, sid);
    expect(s.integrity_flags).toEqual([]);
  });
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

test("live: refresh in the middle keeps the text and continues the sequence", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "새로고침");
  await write(page, "새로고침 전에 쓴 글.");
  await waitSaved(page);

  // The first lease request after the refresh fails on the network: editing must wait
  // (nothing typed then could be recorded), and start once a retry gets the lease.
  let failed = 0;
  await page.route("**/api/v1/sessions/*/lease", (route) =>
    failed++ === 0 ? route.abort() : route.continue(),
  );
  await page.reload();
  await expect(editor(page)).toContainText("새로고침 전에 쓴 글.");
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  // AI is off too (AI text accepted now would be missing from the record), and says why.
  const outline = page.locator('[data-tool="outline"]');
  await expect(outline).toBeDisabled();
  // The reason is the button's description (the hint under it), not part of its name.
  await expect(outline).toHaveAccessibleDescription(literal(FIXED.waitForLease));
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
  await expect(outline).toBeEnabled();
  expect(failed).toBeGreaterThanOrEqual(2);
  await page.unroute("**/api/v1/sessions/*/lease");
  await expect(editor(page)).toContainText("새로고침 전에 쓴 글.");
  await editor(page).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.insertText(" 새로고침 뒤에 이어 쓴 글.");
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
    ids.push(JSON.parse(route.request().postData() ?? "{}").request_id);
    if (first) {
      first = false;
      await route.abort(); // the response never arrives (like a backend restart)
    } else {
      await route.continue();
    }
  });
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.locator(".cw-diff-ins")).toContainText("[수정]", { timeout: 20_000 });
  expect(ids.length).toBeGreaterThanOrEqual(2);
  expect(new Set(ids).size).toBe(1);
});

test("live: a suggestion left open by a refresh is cleaned up and AI works again", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "남은 제안");
  await write(page, TEXT);
  await waitSaved(page);
  await selectStart(page, 3);
  await page.getByRole("button", { name: SCREEN.vocabButton }).click();
  await expect(page.locator(".cw-diff-ins")).toContainText("[수정]");
  const sid = sessionId(page);
  expect((await serverSession(page, sid)).active_suggestion?.status).toBe("pending");

  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await waitSaved(page);
  expect((await serverSession(page, sid)).active_suggestion).toBeNull();

  await acceptVocab(page); // a new request is accepted
  await waitSaved(page);
  expect((await serverSession(page, sid)).integrity_flags).toEqual([]);
});

// Slow (the lease is 60 s): run with E2E_SLOW=1 pnpm e2e _template. Codex review, lease gap.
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
