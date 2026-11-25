import { expect, test } from "@playwright/test";
import { join } from "node:path";
import type { JudgeResults } from "@whomade/editor-sdk";
import type { Preparation } from "../app/JudgePreparation";
import { installCompatMock, startCompatMock } from "./compat-mock";
import { watchBrowserErrors } from "./browser-errors";
import { chooseAuthorClaim, completeChapter, login, sessionId, startWriting, TEXT, waitSaved, write } from "./helpers";
import { FIXED, SCREEN } from "./labels";

test.use({baseURL: "http://localhost:3003/v/junhyun-review/"});

for (const [width, arm, consent, terminal] of [
  [320, "B", true, "deadline"],
  [390, "B", true, "published"],
  [1440, "A", true, "failed"],
  [1440, "A", false, "failed"],
] as const) {
  test(`isolated preparation ${width}px ${consent ? arm + " " + terminal : "without consent"}`, async ({page}) => {
    test.setTimeout(120_000);
    const backend = await startCompatMock(arm);
    const {errors} = watchBrowserErrors(page);
    const available = terminal === "published";
    const syntheticAvailable: Extract<JudgeResults, {status:"available"}> = {arm:"B", status:"available", display_sha256:"a".repeat(64),
      is_demo:true, presentation:"bar-dots-v1", chapters:[]};
    let exposure: unknown;
    let polls = 0, active = 0, maxActive = 0;
    let latePublication = false;
    let phase: "pending" | "running" | "validating" | "terminal" | "fault" = "pending";
    const requests: string[] = [];
    try {
      await page.setViewportSize({width, height:width === 320 ? 720 : width === 390 ? 844 : 900});
      await installCompatMock(page, backend);
      // The SDK Mock itself serves A and unavailable B including real receipt checks.
      // For available B only, the private Playwright adapter supplies the frozen
      // projection and enforces its own receipt gate on POST.
      if (available) await page.route("**/__e2e/api/v1/**", async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname.replace("/__e2e/api/v1", "");
        const body = req.postDataJSON();
        if (req.method() === "POST" && path === "/sessions") {
          expect(body.judge_disclosure_consent).toBe(true);
          const result = await backend.request("POST", path, {...body, judge_disclosure_consent:false,
            results_ui_version:"junhyun-review-pilot-chapter-v6"});
          return route.fulfill({json:result});
        }
        if (path.endsWith("/baseline") && req.method() === "GET") {
          const data = await backend.request("GET", path, undefined) as object;
          return route.fulfill({json:{...data, judge_disclosure_active:true}});
        }
        if (path.endsWith("/judge-exposure")) {
          expect(body).toEqual({status:"available", display_sha256:syntheticAvailable.display_sha256});
          expect(exposure ?? body).toEqual(body);
          exposure = body;
          return route.fulfill({json:{confirmed_at:"2026-11-25T00:00:00Z"}});
        }
        if (path.endsWith("/survey/post") && req.method() === "POST") expect(exposure).toBeTruthy();
        return route.fallback();
      });
      await page.exposeBinding("syntheticPreparation", async (_, sid: string): Promise<Preparation> => {
        polls++;
        maxActive = Math.max(maxActive, ++active);
        try {
          if (phase === "fault") throw Error("synthetic connection failure");
          if (phase !== "terminal") return {phase};
          // Freeze the terminal DTO at the adapter. The SDK Mock exposes its
          // display hash only after its real human evaluation/reveal checks.
          await backend.request("GET", `/sessions/${sid}/metrics`, undefined);
          if (available || latePublication) {
            const chapters = await backend.request("GET", `/sessions/${sid}/chapters`, undefined) as {responses:{chapter_id:string}[]};
            syntheticAvailable.chapters = chapters.responses.map(({chapter_id}) => ({chapter_id, calls:
              Array.from({length:4}, () => ({status:"succeeded" as const, ratings:{content:"3",structure:"3",expression:"3",word:"3"}}))}));
            return {phase:"published", display:syntheticAvailable};
          }
          const display = await backend.request("GET", `/sessions/${sid}/judge-results`, undefined) as JudgeResults;
          if (!display.arm || display.status === "available") throw Error("unexpected SDK Mock display");
          return {phase:terminal, display};
        } finally { active--; }
      });
      await page.addInitScript(() => {
        const target = window as unknown as {
          syntheticPreparation: (sid: string) => Promise<Preparation>;
          __cowriteJudgePreparationTest: (sid: string, signal: AbortSignal) => Promise<Preparation>;
        };
        target.__cowriteJudgePreparationTest = sid => target.syntheticPreparation(sid);
      });
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (/\/(metrics|judge-results|judge-exposure)$/.test(path)) requests.push(path.split("/").at(-1)!);
      });
      const capture = async (stage: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        if (process.env.BATCH_UI_CAPTURE) {
          await page.evaluate(async () => {await document.fonts.ready; window.scrollTo(0,0);});
          await page.screenshot({path:join(process.env.BATCH_UI_CAPTURE, `${width}-${arm}-${stage}.png`), animations:"disabled"});
        }
      };
      await login(page);
      if (consent) await page.getByLabel("기계 평가 공개에 동의합니다").check();
      await startWriting(page);
      await write(page, TEXT.repeat(3));
      await waitSaved(page);
      await page.getByRole("button", {name:SCREEN.submitButton, exact:true}).click();
      await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
      await page.getByLabel(SCREEN.preReason).fill("작성 과정에 대한 합성 사전 응답입니다.");
      await chooseAuthorClaim(page);
      await page.getByRole("button", {name:SCREEN.preDone}).click();
      expect(polls).toBe(0);
      await completeChapter(page);
      const waiting = page.getByRole("heading", {name:"결과를 준비하고 있어요"});
      const result = page.getByRole("heading", {name:FIXED.resultsTitle});
      const panel = page.getByRole("region", {name:"독립 기계 평가"});
      if (consent) {
        await expect(waiting).toBeVisible();
        await expect.poll(() => polls).toBeGreaterThan(0);
        await expect(result).toHaveCount(0);
        await expect(panel).toHaveCount(0);
        expect(requests).toEqual([]);
        await capture("waiting");
        const initial = polls;
        phase = "running";
        await expect.poll(() => polls).toBeGreaterThan(initial);
        phase = "validating";
        await page.reload();
        await expect(waiting).toBeVisible();
        await expect(result).toHaveCount(0);
        expect(requests).toEqual([]);
        phase = "fault";
        await expect(page.getByRole("alert").filter({hasText:"결과 준비 상태를 확인하지 못했어요."})).toBeVisible();
        await capture("network-retry");
        expect(requests).toEqual([]);
        phase = "validating";
        await page.getByRole("button", {name:"다시 확인하기"}).focus();
        await page.keyboard.press("Enter");
        await expect(waiting).toBeVisible();
        phase = "terminal"; // no button press or reload is required once the adapter completes
        await expect(waiting).toHaveCount(0);
      }
      await expect(result).toBeVisible();
      const post = page.getByRole("button", {name:SCREEN.reassessButton, exact:true});
      await expect(post).toBeEnabled();
      if (consent) {
        expect(maxActive).toBe(1);
        expect(requests.filter(r => r === "judge-exposure")).toEqual(["judge-exposure"]);
        expect(requests).not.toContain("judge-results");
        if (arm === "A") await expect(panel).toHaveCount(0);
        else if (available) await expect(panel).toContainText("로컬 테스트용 응답입니다.");
        else await expect(panel).toContainText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.");
        await capture(terminal);
        if (arm === "B" && process.env.BATCH_UI_CAPTURE) {
          await panel.locator("h2").scrollIntoViewIfNeeded();
          await panel.evaluate(el => {
            const headerHeight = document.querySelector(".mt-top")?.getBoundingClientRect().height ?? 0;
            window.scrollTo({top: window.scrollY + el.getBoundingClientRect().top - headerHeight - 12, behavior:"instant"});
          });
          await page.screenshot({path:join(process.env.BATCH_UI_CAPTURE, `${width}-${arm}-${terminal}-judge.png`), animations:"disabled"});
        }
        if (arm === "B" && !available) {
          const before = await page.evaluate(sid => localStorage.getItem("cowrite:judge-first-display:" + sid), sessionId(page));
          latePublication = true;
          await page.reload();
          await expect(panel).toContainText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.");
          await expect(post).toBeEnabled();
          const after = await page.evaluate(sid => localStorage.getItem("cowrite:judge-first-display:" + sid), sessionId(page));
          expect(after).toBe(before);
        }
      } else {
        expect(polls).toBe(0);
        expect(requests).not.toContain("judge-results");
        expect(requests).not.toContain("judge-exposure");
      }
      await post.click();
      await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("70");
      await page.getByLabel(SCREEN.postReason).fill("공개 이후 입력한 합성 응답입니다.");
      await chooseAuthorClaim(page);
      await page.getByRole("button", {name:SCREEN.postSubmit, exact:true}).click();
      await expect(page.getByRole("heading", {name:SCREEN.doneHeading})).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await backend.close();
    }
  });
}
