import { expect, test, type Locator } from "@playwright/test";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import type { JudgeResults } from "@whomade/editor-sdk";
import type { JudgePreparation as Preparation } from "@whomade/editor-sdk";
import { installCompatMock, startCompatMock } from "./compat-mock";
import { watchBrowserErrors } from "./browser-errors";
import { chooseAuthorClaim, completeChapter, login, sessionId, startWriting, TEXT, waitSaved, write } from "./helpers";
import { coveragePercent, proposedAdditionalSlots, slots, type SyntheticCall } from "./judge-preparation-fixture";
import { FIXED, SCREEN } from "./labels";

test.use({baseURL: "http://localhost:3003/v/junhyun-review/"});

const chapters = ["C01", "C02", "C03", "C04", "C05"];
const preparationChunk = /\/_next\/static\/chunks\/[^/]*JudgePreparation[^/]*\.js(?:\?|$)/i;
const deadline = "2030-01-01T00:05:00Z";
const verified = (chapter: string): SyntheticCall => ({chapter, slot: slots[0], attempt: 1, outcome:"verified"});

test("v7 proposal fixture counts covered Chapters once and keeps the final step for done", () => {
  const expected = [[0, 50], [0, 33, 67], [0, 25, 50, 75], [0, 20, 40, 60, 80], [0, 17, 33, 50, 67, 83]];
  for (let n = 1; n <= chapters.length; n++) {
    const units = chapters.slice(0, n);
    expect(Array.from({length:n+1}, (_, c) => coveragePercent(units, units.slice(0, c).map(verified))))
      .toEqual(expected[n-1]);
  }
  const zero: SyntheticCall[] = slots.map((slot, i) => ({
    chapter: chapters[0], slot, attempt:1,
    outcome: i === 0 ? "invalid_format" : i === 1 ? "invalid_citation" : "transport_error",
  }));
  const four = slots.map(slot => ({...verified(chapters[0]), slot}));
  expect(coveragePercent(chapters, four)).toBe(coveragePercent(chapters, four.slice(0, 1)));
  expect(coveragePercent(chapters, zero)).toBe(0);
  expect(proposedAdditionalSlots(chapters[0], zero.slice(0, 3), true)).toEqual([]);
  expect(proposedAdditionalSlots(chapters[0], zero, false)).toEqual([]);
  expect(proposedAdditionalSlots(chapters[0], zero, true)).toEqual(slots);
  expect(proposedAdditionalSlots(chapters[0], [verified(chapters[0]), ...zero.slice(1)], true)).toEqual([]);
  const priorTry: SyntheticCall = {...zero[0], attempt:2};
  expect(proposedAdditionalSlots(chapters[0], [...zero, priorTry], true)).toEqual(slots.slice(1));
  const additional = zero.map((call): SyntheticCall => ({...call, attempt:2}));
  expect(proposedAdditionalSlots(chapters[0], [...zero, ...additional], true)).toEqual([]);
  expect(coveragePercent(chapters, [...zero, ...additional])).toBe(0);
  expect(coveragePercent(chapters, [...zero, ...additional.slice(1), {...priorTry, outcome:"verified"}])).toBe(17);
});

for (const [width, arm, consent, ending] of [
  [320, "B", true, "deadline"], [390, "B", true, "complete"], [390, "B", true, "partial"],
  [1440, "A", true, "failed"], [1440, "A", true, "complete"], [320, "B", true, "failed"], [1440, "A", false, "without-consent"],
] as const) {
  test(`isolated V1 preparation ${width}px ${arm} ${ending}`, async ({page}) => {
    test.setTimeout(ending === "complete" ? 240_000 : 120_000);
    const backend = await startCompatMock(arm);
    const {errors} = watchBrowserErrors(page);
    let polls = 0, active = 0, maxActive = 0, faults = 0;
    let lastPolledSid: string | undefined;
    let status: Preparation["status"] = "waiting";
    let documentChapters: string[] = [];
    let calls: SyntheticCall[] = [];
    let overrideProgress: number | undefined;
    let requestDelay = 0;
    let doneAt = 0, firstOfficialAt = 0;
    const started: number[] = [];
    const durations: number[] = [];
    const requested: string[] = [];
    const holdModule = arm === "B" && ending === "complete";
    let moduleRequests = 0;
    let releaseModule!: () => void;
    const moduleGate = new Promise<void>(resolve => { releaseModule = resolve; });
    let releaseReceipt!: () => void;
    const receiptGate = new Promise<void>(resolve => { releaseReceipt = resolve; });
    try {
      await page.setViewportSize({width, height:width === 320 ? 720 : width === 390 ? 844 : 900});
      const mock = await installCompatMock(page, backend);
      await page.route(preparationChunk, async route => {
        moduleRequests++;
        if (holdModule) await moduleGate;
        await route.continue();
      });
      await page.route("**/__e2e/api/v1/sessions/*/judge-exposure", async route => {
        await receiptGate;
        await route.fallback(); // Existing Mock validates and stores the receipt.
      });
      await page.exposeBinding("syntheticPreparation", async (_source, sid: string): Promise<Preparation | {status:"unknown-test"} | {status:"waiting"; deadline_at: string}> => {
        lastPolledSid = sid;
        polls++;
        const start = performance.now();
        started.push(start);
        const response = status === "done" ? {status} : {
          status, deadline_at:deadline, progress_percent:overrideProgress ?? coveragePercent(documentChapters, calls),
        };
        const latency = requestDelay;
        maxActive = Math.max(maxActive, ++active);
        try {
          if (latency) await delay(latency);
          if (faults > 0) {
            faults--;
            // Missing and out-of-range progress must enter the same retry path as a 503.
            if (faults === 2) return {status:"waiting", deadline_at:deadline};
            if (faults === 1) throw Error("synthetic 503 retry_later");
            return arm === "A" ? {status:"unknown-test"} : {status:"waiting", deadline_at:deadline, progress_percent:100};
          }
          if (response.status === "done" && !doneAt) doneAt = performance.now();
          return response;
        } finally {
          durations.push(performance.now() - start);
          active--;
        }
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
        if (/\/(metrics|judge-results|judge-exposure)$/.test(path)) {
          if (!firstOfficialAt) firstOfficialAt = performance.now();
          requested.push(path.split("/").at(-1)!);
        }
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
      const writeAndReview = async (fiveChapters = false) => {
        if (consent) await page.getByLabel("기계 평가 공개에 동의합니다").check();
        await startWriting(page);
        const id = sessionId(page);
        expect(mock.creation?.judge_disclosure_consent === true).toBe(consent);
        const text = fiveChapters ? TEXT.repeat(3) + TEXT.slice(0, 110) : TEXT.replaceAll(".", "").repeat(3) + ".";
        await write(page, text);
        await waitSaved(page);
        await page.getByRole("button", {name:SCREEN.submitButton, exact:true}).click();
        await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
        await page.getByLabel(SCREEN.preReason).fill("작성 과정에 대한 합성 사전 응답입니다.");
        await chooseAuthorClaim(page);
        const before = polls;
        await page.getByRole("button", {name:SCREEN.preDone}).click();
        expect(polls).toBe(before);
        const navigation = page.getByRole("navigation", {name:"평가할 글뭉치 선택"});
        await expect(navigation.getByRole("button")).toHaveCount(fiveChapters ? 5 : 1, {timeout:15_000});
        const state = await backend.request("GET", `/sessions/${id}/chapters`, undefined) as {
          manifest: {chapters: {chapter_id:string}[]};
        };
        documentChapters = state.manifest.chapters.map(chapter => chapter.chapter_id);
        await completeChapter(page);
        return id;
      };
      await login(page);
      const sid = await writeAndReview(ending === "complete");
      const waiting = page.getByRole("heading", {name:"결과를 준비하고 있어요"});
      const result = page.getByRole("heading", {name:FIXED.resultsTitle});
      const panel = page.getByRole("region", {name:"독립 기계 평가"});
      const post = page.getByRole("button", {name:SCREEN.reassessButton, exact:true});
      const stage = (step: number) => page.getByRole("progressbar", {name:`진행 ${step}/4 단계`, exact:true});
      if (consent) {
        if (holdModule) {
          await expect.poll(() => moduleRequests, {timeout:15_000}).toBeGreaterThan(0);
          await expect(page.getByLabel("평가 준비를 불러오는 중이에요.")).toBeVisible();
          await expect(stage(2)).toBeVisible();
          await expect(result).toHaveCount(0);
          expect(polls).toBe(0);
          expect(requested).toEqual([]);
          releaseModule();
        }
        await expect(waiting).toBeVisible({timeout:15_000});
        await expect(stage(2)).toHaveAttribute("aria-valuetext", "자기평가·글뭉치 평가");
        await expect.poll(() => polls).toBeGreaterThan(0);
        await expect(result).toHaveCount(0);
        expect(requested).toEqual([]);
        await expect(page.getByText("작성하신 글과 응답을 정리하고 있습니다.", {exact:true})).toBeVisible();
        await expect(page.getByText("준비가 끝나면 자동으로 다음 화면으로 이동합니다.", {exact:true})).toBeVisible();
        const progress = page.getByRole("progressbar", {name:"결과 준비 진행률"});
        const showPercent = (value: number) => expect(progress).toHaveAttribute("aria-valuenow", String(value));
        await showPercent(0);
        await expect(panel).toHaveCount(0);
        if (arm === "B" && ending === "complete") await capture("proposal-00");
        if (ending === "complete") {
          await expect.poll(() => started.length).toBeGreaterThanOrEqual(3);
          for (const interval of [started[1] - started[0], started[2] - started[1]]) {
            expect(interval).toBeGreaterThanOrEqual(990);
            expect(interval).toBeLessThan(2_800); // distinguishes an explicit 1 s from the 3 s component default
          }
          requestDelay = 1_200;
          calls = documentChapters.slice(0, 2).map(verified);
          await showPercent(33);
          expect(maxActive).toBe(1);
          expect(Math.max(...durations)).toBeGreaterThanOrEqual(1_190);
          requestDelay = 0;
          if (arm === "B") await capture("proposal-33");
        }
        if (ending === "deadline" || ending === "complete") {
          await page.reload();
          await expect(waiting).toBeVisible({timeout:15_000});
          expect(await page.evaluate(id => sessionStorage.getItem("cowrite:test-judge-wait:" + id), sid)).toBe("1");
          if (ending === "complete") {
            await showPercent(33);
            if (arm === "B") await capture("proposal-restored");
            calls = documentChapters.map(verified);
            await showPercent(83);
            if (arm === "B") await capture("proposal-83");
            const before = polls;
            overrideProgress = 33;
            await expect.poll(() => polls).toBeGreaterThan(before + 1);
            await showPercent(83);
            overrideProgress = undefined;
          }
        }
        if (ending === "deadline") {
          await page.evaluate(() => {
            Object.defineProperty(document, "hidden", {value:true, configurable:true});
            document.dispatchEvent(new Event("visibilitychange"));
          });
          const before = polls;
          // Intentionally wait longer than the configured polling interval.
          await delay(1_250);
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
          const retryStarts = started.slice(-3);
          expect(retryStarts[1] - retryStarts[0]).toBeGreaterThanOrEqual(1_990);
          expect(retryStarts[2] - retryStarts[1]).toBeGreaterThanOrEqual(3_990);
          if (arm === "A") await capture("proposal-retry");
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
        if (ending === "partial") {
          // A zero-coverage Chapter can gain its first verified slot in the proposed second round.
          calls = [{...verified(documentChapters[0]), attempt:2}];
          await showPercent(50);
        }
        const captureTerminal = arm === "B" && ending === "complete";
        if (captureTerminal) {
          await page.clock.install();
          await page.clock.pauseAt(new Date(Date.now() + 2_000));
        }
        status = "done";
        if (captureTerminal) {
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await showPercent(100);
          expect(requested).toEqual([]);
          const terminalPolls = polls;
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await capture("proposal-done");
          await page.clock.runFor(499);
          expect(requested).toEqual([]);
          expect(polls).toBe(terminalPolls);
          await page.clock.runFor(1);
          await page.clock.resume();
        }
        await expect(result).toBeVisible({timeout:15_000});
        expect(doneAt).toBeGreaterThan(0);
        if (!captureTerminal) expect(firstOfficialAt - doneAt).toBeGreaterThanOrEqual(480);
        console.log("Judge preparation checks", JSON.stringify({arm, ending, polls, maxActive,
          longestRequestMs:Math.round(Math.max(...durations)), officialDelayMs:Math.round(firstOfficialAt - doneAt),
          firstPollIntervalsMs:started.slice(1, 3).map((value, index) => Math.round(value - started[index]))}));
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
        else if (arm === "B" && ending === "complete") await capture("ready-resumed");
        if (arm === "B" && (ending === "complete" || ending === "partial")) await capture("official", panel.getByRole("heading").first());
        if (arm === "B" && ending === "failed") await capture("proposal-no-success", panel.getByRole("heading").first());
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
        expect(moduleRequests).toBe(0);
        expect(requested).not.toContain("judge-results");
        expect(requested).not.toContain("judge-exposure");
      }
      await expect(stage(3)).toBeVisible();
      await post.click();
      await expect(stage(4)).toBeVisible();
      await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("70");
      await page.getByLabel(SCREEN.postReason).fill("공개 이후 입력한 합성 응답입니다.");
      await chooseAuthorClaim(page);
      await page.getByRole("button", {name:SCREEN.postSubmit, exact:true}).click();
      await expect(page.getByRole("heading", {name:SCREEN.doneHeading})).toBeVisible();
      await expect(page.getByRole("progressbar", {name:"진행 완료", exact:true})).toBeVisible();
      if (arm === "A" && ending === "complete") {
        await page.getByRole("button", {name:"새 글 쓰기", exact:true}).click();
        status = "waiting";
        calls = [];
        const nextSid = await writeAndReview();
        expect(nextSid).not.toBe(sid);
        await expect.poll(() => lastPolledSid).toBe(nextSid);
        await expect(page.getByRole("progressbar", {name:"결과 준비 진행률"})).toHaveAttribute("aria-valuenow", "0");
        await expect(result).toHaveCount(0);
      }
      expect(errors).toEqual([]);
    } finally {
      releaseModule();
      releaseReceipt();
      await backend.close();
    }
  });
}
