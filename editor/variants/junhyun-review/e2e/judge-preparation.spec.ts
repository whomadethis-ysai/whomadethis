import { expect, test, type Locator } from "@playwright/test";
import { join } from "node:path";
import type { JudgeResults } from "@whomade/editor-sdk";
import type { Preparation } from "../app/JudgePreparation";
import { installCompatMock, startCompatMock } from "./compat-mock";
import { watchBrowserErrors } from "./browser-errors";
import { chooseAuthorClaim, completeChapter, login, sessionId, startWriting, TEXT, waitSaved, write } from "./helpers";
import { FIXED, SCREEN } from "./labels";

test.use({baseURL: "http://localhost:3003/v/junhyun-review/"});

for (const [width, arm, consent, ending] of [
  [320, "B", true, "deadline"], [390, "B", true, "complete"], [390, "B", true, "partial"],
  [1440, "A", true, "failed"], [1440, "A", false, "without-consent"],
] as const) {
  test(`isolated V1 preparation ${width}px ${arm} ${ending}`, async ({page}) => {
    test.setTimeout(120_000);
    const backend = await startCompatMock(arm);
    const {errors} = watchBrowserErrors(page);
    let polls = 0, active = 0, maxActive = 0, faults = 0;
    let status: Preparation["status"] = "waiting";
    const requested: string[] = [];
    let releaseReceipt!: () => void;
    const receiptGate = new Promise<void>(resolve => { releaseReceipt = resolve; });
    try {
      await page.setViewportSize({width, height:width === 320 ? 720 : width === 390 ? 844 : 900});
      const mock = await installCompatMock(page, backend);
      await page.route("**/__e2e/api/v1/sessions/*/judge-exposure", async route => {
        await receiptGate;
        await route.fallback(); // Existing Mock validates and stores the receipt.
      });
      await page.exposeBinding("syntheticPreparation", async (): Promise<Preparation> => {
        polls++;
        maxActive = Math.max(maxActive, ++active);
        try {
          if (faults > 0) { faults--; throw Error("synthetic connection failure"); }
          return {status};
        } finally { active--; }
      });
      await page.addInitScript(() => {
        const target = window as unknown as {
          syntheticPreparation: (sid: string) => Promise<Preparation>;
          __cowriteJudgePreparationTest: (sid: string, signal: AbortSignal) => Promise<Preparation>;
        };
        target.__cowriteJudgePreparationTest = (sid, signal) => new Promise((resolve,reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, {once: true});
          void target.syntheticPreparation(sid).then(resolve,reject)
            .finally(() => signal.removeEventListener("abort", abort));
        });
      });
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (/\/(metrics|judge-results|judge-exposure)$/.test(path)) requested.push(path.split("/").at(-1)!);
      });
      const capture = async (stage: string, anchor?: Locator) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        if (process.env.V1_WAIT_CAPTURE) {
          await page.evaluate(async () => {await document.fonts.ready; window.scrollTo(0,0);});
          if (anchor) await anchor.evaluate(element => {
            window.scrollBy(0, element.getBoundingClientRect().top - 96);
          });
          await page.screenshot({path:join(process.env.V1_WAIT_CAPTURE, `${width}-${arm}-${ending}-${stage}.png`),
            animations:"disabled", style:"nextjs-portal {display:none;}"});
        }
      };
      if (ending === "failed") await page.addInitScript(() => {
        const {getItem, setItem, removeItem} = Storage.prototype;
        Storage.prototype.getItem = function(key) {
          if (key.startsWith("cowrite:test-judge-wait:")) throw Error("synthetic storage read failure");
          return getItem.call(this, key);
        };
        Storage.prototype.setItem = function(key, value) {
          if (key.startsWith("cowrite:test-judge-wait:")) throw Error("synthetic storage write failure");
          setItem.call(this, key, value);
        };
        Storage.prototype.removeItem = function(key) {
          if (key.startsWith("cowrite:test-judge-wait:")) throw Error("synthetic storage remove failure");
          removeItem.call(this, key);
        };
      });
      await login(page);
      if (consent) await page.getByLabel("기계 평가 공개에 동의합니다").check();
      await startWriting(page);
      const sid = sessionId(page);
      expect(mock.creation?.judge_disclosure_consent === true).toBe(consent);
      // One complete Chapter is enough for this gate and still gives four independent slots.
      await write(page, TEXT.replaceAll(".", "").repeat(3) + ".");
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
      const post = page.getByRole("button", {name:SCREEN.reassessButton, exact:true});
      if (consent) {
        await expect(waiting).toBeVisible({timeout:15_000});
        await expect.poll(() => polls).toBeGreaterThan(0);
        await expect(result).toHaveCount(0);
        expect(requested).toEqual([]);
        await expect(page.getByText("작성하신 글과 응답을 정리하고 있습니다. 준비가 끝나면 자동으로 다음 화면으로 이동합니다.", {exact:true})).toBeVisible();
        await expect(page.getByRole("progressbar", {name:"결과 준비 중"})).toBeVisible();
        if (ending === "complete") await capture("waiting");
        if (ending === "deadline" || ending === "complete") {
          await page.reload();
          await expect(waiting).toBeVisible({timeout:15_000});
          expect(await page.evaluate(id => sessionStorage.getItem("cowrite:test-judge-wait:" + id), sid)).toBe("1");
        }
        if (ending === "deadline") {
          await page.evaluate(() => {
            Object.defineProperty(document, "hidden", {value:true, configurable:true});
            document.dispatchEvent(new Event("visibilitychange"));
          });
          const before = polls;
          // Intentionally wait longer than the configured polling interval.
          await new Promise(resolve => setTimeout(resolve, 3_250));
          expect(polls).toBe(before);
          await page.evaluate(() => {
            Object.defineProperty(document, "hidden", {value:false, configurable:true});
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await expect.poll(() => polls).toBeGreaterThan(before);
        }
        if (ending === "complete" || ending === "partial") {
          await backend.seedJudgePublication(sid, ending);
        }
        if (ending === "failed") {
          faults = 3;
          await expect(page.getByRole("alert").filter({hasText:"결과 준비 상태를 확인하지 못했어요."})).toBeVisible({timeout:28_000});
          await capture("network-retry");
          await page.getByRole("button", {name:"다시 확인하기"}).focus();
          await page.keyboard.press("Enter");
          await expect(waiting).toBeVisible({timeout:15_000});
        }
        if (ending === "complete") {
          faults = 1;
          const previousPolls = polls;
          await expect.poll(() => polls, {timeout:12_000}).toBeGreaterThan(previousPolls + 1);
          await expect(waiting).toBeVisible({timeout:15_000});
        }
        expect(requested).toEqual([]);
        if (ending === "partial") await page.evaluate(() => {
          const original = Storage.prototype.setItem;
          Storage.prototype.setItem = function(key,value) {
            if (key.startsWith("cowrite:judge-first-display:")) throw Error("synthetic quota failure");
            original.call(this,key,value);
          };
        });
        status = ending === "complete" || ending === "partial" ? "ready" : "closed";
        await expect(result).toBeVisible({timeout:15_000});
        if (ending !== "failed") expect(await page.evaluate(id => sessionStorage.getItem("cowrite:test-judge-wait:" + id), sid)).toBeNull();
        await expect.poll(() => requested.includes("judge-results")).toBe(true);
        if (ending === "partial") {
          await expect(page.getByText("최초 공개 화면을 브라우저에 보존할 수 없어요.")).toBeVisible();
          expect(requested).not.toContain("judge-exposure");
          await expect(post).toBeDisabled();
          await page.reload();
          await expect(result).toBeVisible({timeout:15_000});
          await expect(waiting).toHaveCount(0);
        }
        const display = await backend.request("GET", `/sessions/${sid}/judge-results`, undefined) as JudgeResults;
        expect(display.arm).toBe(arm);
        if (!display.arm) throw Error("missing Mock assignment");
        await expect(post).toBeDisabled();
        await expect(backend.request("POST", `/sessions/${sid}/survey/post`, {new_pct:70, reason:"합성 응답", author_claim:"yes"}))
          .rejects.toMatchObject({status:409, code:"judge_exposure_required"});
        await expect(backend.request("POST", `/sessions/${sid}/judge-exposure`, {status:display.status, display_sha256:"0".repeat(64)}))
          .rejects.toMatchObject({status:409, code:"judge_result_invalid"});
        const acknowledgement = { status: display.status, display_sha256: display.display_sha256 };
        if (ending === "deadline") {
          await expect(panel).toContainText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.");
          await expect.poll(() => requested.filter(path => path === "judge-exposure").length).toBeGreaterThan(0);
          await capture("unavailable", panel.getByRole("heading").first());
          await backend.seedJudgePublication(sid, "complete");
          expect(await backend.request("GET", `/sessions/${sid}/judge-results`, undefined)).toMatchObject({status: "available"});
        }
        const saved = page.waitForResponse(response =>
          response.request().method() === "POST" && response.url().endsWith("/judge-exposure"));
        releaseReceipt();
        const response = await saved;
        expect(response.status()).toBe(200);
        expect(response.request().postDataJSON()).toEqual(acknowledgement);
        const receipt = await response.json();
        expect(await backend.request("POST", `/sessions/${sid}/judge-exposure`, acknowledgement)).toEqual(receipt);
        await expect(post).toBeEnabled({timeout:15_000});
        await expect(result).toBeVisible({timeout:15_000});
        await expect(waiting).toHaveCount(0);
        await expect(page.getByRole("button", {name:"평가 완료 · 결과 보기", exact:true})).toHaveCount(0);
        expect(maxActive).toBe(1);
        expect(requested).toContain("judge-exposure");
        if (arm === "A") await expect(panel).toHaveCount(0);
        else if (ending === "complete" || ending === "partial") {
          await expect(panel).toContainText("로컬 테스트용 응답입니다.");
          expect(display.status).toBe("available");
          if (display.status !== "available") throw Error("missing Mock projection");
          expect(display.chapters[0].calls.filter(call => call.status === "succeeded")).toHaveLength(ending === "partial" ? 1 : 4);
          if (ending === "partial") await expect(panel).toContainText("평가 실패");
          else await expect(panel.getByText("×4").first()).toBeVisible();
        } else await expect(panel).toContainText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.");
        if (ending === "deadline") await capture("late-publication", panel.getByRole("heading").first());
        else if (ending === "complete") await capture("ready-resumed");
        if (ending === "complete" || ending === "partial") await capture("official", panel.getByRole("heading").first());
        if (arm === "A") await capture("official");
        const before = polls;
        await page.reload();
        await expect(post).toBeEnabled({timeout:15_000});
        await expect(waiting).toHaveCount(0);
        expect(polls).toBe(before);
        expect(await backend.request("GET", `/sessions/${sid}/judge-results`, undefined)).toEqual(display);
        if (ending === "deadline" || ending === "complete") {
          await post.click();
          await page.getByRole("button", {name:/결과 다시 보기/}).click();
          await expect(post).toBeEnabled({timeout:15_000});
          expect(polls).toBe(before);
          expect(await backend.request("POST", `/sessions/${sid}/judge-exposure`, acknowledgement)).toEqual(receipt);
          if (ending === "deadline") {
            await expect(panel).toContainText("이번 결과 화면에 공개된 기계 평가 기록이 없습니다.");
            await capture("post-return", panel.getByRole("heading").first());
          }
          expect(await page.evaluate(id => sessionStorage.getItem("cowrite:test-judge-wait:" + id), sid)).toBeNull();
        }
      } else {
        await expect(post).toBeEnabled({timeout:15_000});
        expect(polls).toBe(0);
        expect(requested).not.toContain("judge-results");
        expect(requested).not.toContain("judge-exposure");
      }
      await post.click();
      await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("70");
      await page.getByLabel(SCREEN.postReason).fill("공개 이후 입력한 합성 응답입니다.");
      await chooseAuthorClaim(page);
      await page.getByRole("button", {name:SCREEN.postSubmit, exact:true}).click();
      await expect(page.getByRole("heading", {name:SCREEN.doneHeading})).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      releaseReceipt();
      await backend.close();
    }
  });
}
