import { execFileSync } from "node:child_process";
import { DOC_END } from "@whomade/editor-sdk/testing";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  TEXT,
  acceptContinue,
  candidates,
  editor,
  finishResearchFlow,
  login,
  sessionId,
  startWriting,
  toEnd,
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

test("live: full flow, then the records replay to the same document (verify-sessions)", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "검증 흐름");
  await write(page);
  // CoAuthor: close the list, keep typing, reopen with Shift+Tab, then choose. The server must
  // accept this (text goes in at the cursor) and the records must still replay exactly.
  await toEnd(page);
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).not.toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.type(" 그리고");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator('.tiptap span[data-origin="ai"]')).toHaveCount(1);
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
  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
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
  await toEnd(page);
  await page.keyboard.press("Tab");
  await expect(candidates(page).getByRole("option")).not.toHaveCount(0, { timeout: 20_000 });
  expect(ids.length).toBeGreaterThanOrEqual(2);
  expect(new Set(ids).size).toBe(1);
});

test("live: a suggestion left open by a refresh is cleaned up and AI works again", async ({ page }) => {
  await login(page, "dev-member3");
  await startWriting(page, "남은 제안");
  await write(page, TEXT);
  await waitSaved(page);
  await toEnd(page);
  await page.keyboard.press("Tab");
  await expect(candidates(page)).toBeVisible();
  const sid = sessionId(page);
  expect((await serverSession(page, sid)).active_suggestion?.status).toBe("pending");

  await page.reload();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await waitSaved(page);
  expect((await serverSession(page, sid)).active_suggestion).toBeNull();

  await acceptContinue(page); // a new request is accepted
  await waitSaved(page);
  expect((await serverSession(page, sid)).integrity_flags).toEqual([]);
});
