import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { expectProvenanceHidden } from "@whomade/editor-sdk/testing";
import {
  TEXT, candidates, chooseAuthorClaim, completeChapter, fitForSubmission, login, sessionId, startWriting, toEnd, waitSaved, write,
} from "./helpers";
import { FIXED, SCREEN } from "./labels";

const root = resolve(__dirname, "../../../..");
const api = `http://127.0.0.1:${process.env.W08_API_PORT}/api/v1`;
const run = promisify(execFile);
async function fixture(operation: string, member: string, sid: string, ...args: string[]) {
  const {stdout} = await run("uv", ["run", "--no-sync", "python", "-m", "tests.judge_v7_live", operation, member, sid, ...args],
    {cwd: join(root, "server/backend"), timeout: 60_000});
  return stdout.trim();
}

const v7 = "junhyun-review-pilot-chapter-judge-ab-v7";
const consentVersion = "study-consent-v1";
const textDigest = createHash("sha256").update(readFileSync(join(root, "contract/consent/study-consent-v1.txt"))).digest("hex");

for (const {member, arm, ending, width} of [
  {member:"member2", arm:"B", ending:"complete", width:390},
  {member:"member1", arm:"A", ending:"complete", width:1440},
  {member:"member3", arm:"B", ending:"partial", width:768},
  {member:"member3", arm:"B", ending:"deadline", width:320},
  {member:"member4", arm:"A", ending:"deadline", width:390},
  {member:"member4", arm:"A", ending:"v6", width:390},
  {member:"member4", arm:"A", ending:"no-consent", width:390},
  ...(process.env.W08_WITH_RUNNER === "1" ? [{member:"member2", arm:"B", ending:"runner", width:390} as const] : []),
] as const) {
  test(`loopback v7 preparation ${arm} ${ending} at ${width}px`, async ({page, context}) => {
    const actualV7 = ending !== "v6" && ending !== "no-consent";
    const consented = ending !== "no-consent";
    const headers = {Authorization: `Bearer dev-${member}`};
    await page.setViewportSize({width, height:844});
    let sid: string;
    const endpoint = (path: string) => `${api}/sessions/${sid}/${path}`;
    const checkToken = await page.request.get(api + "/health");
    expect((await checkToken.json()).contract_version).toBe("2.29.0");
    const consent = await page.request.put(api + "/participant/consent", {headers, data:{
      consent_version: consentVersion, consent_text_sha256: textDigest, agreed: true,
    }});
    expect(consent.ok()).toBe(true);
    const choice = await page.request.put(api + "/participant/onboarding", {headers, data:{
      consent_version: consentVersion, display_order: ["rubric-copyright", "junhyun-review"], chosen_variant:"junhyun-review",
    }});
    expect(choice.ok()).toBe(true);
    // Only select the approved version in the creation request. All replies come from FastAPI.
    if (actualV7) await page.route("**/api/v1/sessions", async route => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      const data = request.postDataJSON();
      expect(data.judge_disclosure_consent).toBe(true);
      return route.continue({postData: {...data, results_ui_version: v7}});
    });
    const seenPreparation: {status: string; progress_percent?: number}[] = [];
    const requested: string[] = [];
    const polls: number[] = [];
    let active = 0, peak = 0;
    const pollsInFlight = new Set();
    page.on("request", req => {
      const path = new URL(req.url()).pathname.split("/").at(-1)!;
      if (path === "judge-preparation" && req.method() === "POST") {
        expect(req.postDataJSON()).toEqual({});
        polls.push(performance.now());
        pollsInFlight.add(req);
        peak = Math.max(peak, ++active);
      }
      if (req.method() !== "OPTIONS" && ["metrics", "judge-results", "judge-exposure", "display", "post"].includes(path)) requested.push(path);
    });
    const finished = (req: unknown) => { if (pollsInFlight.delete(req)) active--; };
    page.on("requestfinished", finished);
    page.on("requestfailed", finished);
    const unreadReplies: string[] = [];
    page.on("response", res => {
      if (res.ok() && res.request().method() === "POST" && res.url().endsWith("/judge-preparation")) {
        void res.json().then(reply => seenPreparation.push(reply)).catch(error => {
          // Chromium discards response bodies from a document that is being reloaded.
          if (!String(error).includes("No resource with given identifier found")) unreadReplies.push(String(error));
        });
      }
    });
    await login(page, `dev-${member}`);
    if (consented) await page.getByLabel("기계 평가 공개에 동의합니다").check();
    await startWriting(page);
    sid = sessionId(page);
    await write(page, TEXT.repeat(3) + TEXT.slice(0, 72));
    if (ending === "complete" || ending === "runner") {
      await toEnd(page);
      await page.keyboard.press("Tab");
      await expect(candidates(page).getByRole("option").first()).toBeVisible({timeout:25_000});
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(candidates(page)).toHaveCount(0);
      await fitForSubmission(page);
      await expectProvenanceHidden(page);
    }
    await waitSaved(page);
    await page.getByRole("button", {name:SCREEN.submitButton, exact:true}).click();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("60");
    await page.getByLabel(SCREEN.preReason).fill("브라우저 리허설의 합성 응답입니다.");
    await chooseAuthorClaim(page);
    await page.getByRole("button", {name:SCREEN.preDone}).click();
    const review = page.getByRole("region", {name:"글뭉치별 기여 평가"});
    await expect(review).toBeVisible({timeout:25_000});
    const manifest = await (await page.request.get(endpoint("chapters"), {headers})).json();
    expect(manifest.manifest.chapters).toHaveLength(5);
    expect(JSON.parse(await fixture("job", member, sid))).toEqual({present:actualV7});
    expect(polls).toHaveLength(0);
    if (actualV7) {
      const early = await page.request.post(endpoint("judge-preparation"), {headers, data:{}});
      expect(early.status()).toBe(409);
      expect((await early.json()).error).toMatchObject({code:"review_required", details:{locked_by:["chapter_review"]}});
    }
    // Inject only fault responses; the normal waiter always uses the real FastAPI route.
    const cors = {"access-control-allow-origin": `http://localhost:${process.env.W08_WEB_PORT}`};
    if (ending === "partial") await page.route("**/judge-preparation", route => route.fulfill({
      status:409, headers:cors, json:{error:{code:"wrong_protocol", details:{}}},
    }), {times:1});
    if (ending === "deadline" && arm === "B") await page.route("**/judge-preparation", route => route.fulfill({
      status:503, headers:cors, json:{error:{code:"retry_later", details:{}}},
    }), {times:3});
    let staleMetrics = 0;
    if (ending === "complete" && arm === "B") await page.route("**/metrics", async route => {
      staleMetrics++;
      await route.fulfill({status:409, headers:cors, json:{error:{code:"judge_preparing", details:{}}}});
    }, {times:1});
    await completeChapter(page);

    const result = page.getByRole("heading", {name:FIXED.resultsTitle});
    const waiting = page.getByRole("heading", {name:"결과를 준비하고 있어요"});
    const progress = page.getByRole("progressbar", {name:"결과 준비 진행률"});
    const percent = (value: number) => expect(progress).toHaveAttribute("aria-valuenow", String(value), {timeout:15_000});
    let waitingTab: typeof page | undefined;
    if (actualV7) {
      if (ending === "partial" || (ending === "deadline" && arm === "B")) {
        await expect(page.getByText("결과 준비 상태를 확인하지 못했어요.")).toBeVisible({timeout:20_000});
        const before = polls.length;
        expect(before).toBe(ending === "partial" ? 1 : 3);
        expect(requested).toEqual([]);
        await page.getByRole("button", {name:"다시 확인하기"}).click();
      }
      await expect(waiting).toBeVisible();
      await percent(0);
      expect(requested).toEqual([]);
      const tooEarly = await page.request.get(endpoint("metrics"), {headers});
      expect(tooEarly.status()).toBe(409);
      expect((await tooEarly.json()).error.code).toBe("judge_preparing");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const showTerminal = async (publish: () => Promise<unknown>) => {
        // Record the actual DOM update so Playwright polling cannot skip the 500 ms frame.
        await progress.evaluate(element => {
          const root = document.documentElement;
          delete root.dataset.w08Terminal;
          const observer = new MutationObserver(() => {
            if (element.getAttribute("aria-valuenow") === "100") {
              root.dataset.w08Terminal = "100";
              observer.disconnect();
            }
          });
          observer.observe(element, {attributes:true, attributeFilter:["aria-valuenow"]});
        });
        await Promise.all([
          expect(page.locator("html")).toHaveAttribute("data-w08-terminal", "100", {timeout:60_000}),
          publish(),
        ]);
      };
      if (ending === "complete") {
        for (const [index, value] of [17, 33, 50, 67, 83].entries()) {
          const response = JSON.parse(await fixture("advance", member, sid, String(index*4), String(index*4 + 1)));
          expect(response.coverage).toBe(index + 1);
          await percent(value);
          if (value === 33 && arm === "B") {
            waitingTab = await context.newPage();
            await waitingTab.goto(page.url());
            await waitingTab.getByRole("button", {name:/모든 글뭉치 평가를 마치고 결과 보기|평가 완료 · 결과 보기/}).click();
            await expect(waitingTab.getByRole("progressbar", {name:"결과 준비 진행률"}))
              .toHaveAttribute("aria-valuenow", "33");
            await expect(waitingTab.getByRole("heading", {name:FIXED.resultsTitle})).toHaveCount(0);
          }
          if (value === 33 || value === 83) {
            await page.reload();
            await percent(value);
          }
        }
        // A second slot in the first Chapter must preserve 83 before terminal publication.
        expect(JSON.parse(await fixture("advance", member, sid, "1", "2")).coverage).toBe(5);
        await percent(83);
        expect(seenPreparation.every(reply => reply.status === "waiting")).toBe(true);
        expect(requested).toEqual([]);
        // Fill the remaining slots using their existing call builders.
        await fixture("advance", member, sid, "2", "4", "5", "8", "9", "12", "13", "16", "17", "20");
        await showTerminal(() => fixture("publish", member, sid, "20"));
      } else if (ending === "runner") {
        let execution = "";
        await showTerminal(async () => {
          execution = await fixture("runner", member, sid);
        });
        expect(JSON.parse(execution.split("\n").at(-1)!)).toMatchObject({invokes:20, records:20});
        console.log(execution);
      } else if (ending === "partial") {
        await fixture("advance", member, sid, "0", "1");
        await percent(17);
        await showTerminal(() => fixture("publish", member, sid, "1"));
      } else {
        await showTerminal(() => fixture("deadline", member, sid));
      }
      await expect(result).toBeVisible({timeout:20_000});
      // The worker E2E (python -m judge_worker --once) keeps a screenshot when a folder is given.
      if (ending === "runner" && process.env.W08_SCREENSHOT_DIR) {
        await page.screenshot({path: join(process.env.W08_SCREENSHOT_DIR, `v7-runner-${width}.png`), fullPage: true});
      }
      expect(seenPreparation.some(state => state.status === "done")).toBe(true);
      if (waitingTab) {
        await expect(waitingTab.getByRole("heading", {name:FIXED.resultsTitle})).toBeVisible();
        expect(staleMetrics).toBe(1);
        expect(seenPreparation.filter(state => state.status === "done")).toHaveLength(2);
        await waitingTab.close();
        await page.bringToFront();
      }
      expect(peak).toBe(1);
      expect(unreadReplies).toEqual([]);
      for (const state of seenPreparation) {
        expect(Object.keys(state).sort()).toEqual(state.status === "done" ? ["status"]
          : ["deadline_at", "progress_percent", "status"]);
      }
    } else {
      await expect(result).toBeVisible({timeout:20_000});
      expect(polls).toHaveLength(0);
    }

    const post = page.getByRole("button", {name:SCREEN.reassessButton});
    await expect(post).toBeEnabled({timeout:30_000});
    const judgePanel = page.getByRole("region", {name:"독립 기계 평가"});
    if (consented && arm === "B") await expect(judgePanel).toBeVisible();
    else await expect(judgePanel).toHaveCount(0);
    const first = consented ? await (await page.request.get(endpoint("judge-results"), {headers})).json() : null;
    if (first) {
      expect(first.arm).toBe(arm);
      expect(first.status).toBe(arm === "A" ? "facts_only" : ending === "deadline" ? "unavailable" : "available");
    }
    const served = await (await page.request.get(endpoint("").slice(0, -1), {headers})).json();
    expect(served.metrics_first_served_at).toBeTruthy();
    await page.reload();
    await expect(post).toBeEnabled({timeout:20_000});
    const other = await context.newPage();
    await other.goto(page.url());
    await expect(other.getByRole("heading", {name:FIXED.resultsTitle})).toBeVisible({timeout:25_000});
    await other.close();
    await page.bringToFront();
    if (first) expect(await (await page.request.get(endpoint("judge-results"), {headers})).json()).toEqual(first);
    await post.click();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("65");
    await page.getByLabel(SCREEN.postReason).fill("브라우저 리허설의 합성 사후 응답입니다.");
    await chooseAuthorClaim(page);
    await page.getByRole("button", {name:SCREEN.postSubmit, exact:true}).click();
    await expect(page.getByRole("heading", {name:SCREEN.doneHeading})).toBeVisible();
    await Promise.all([
      page.waitForResponse(res => res.ok() && res.request().method() === "POST" &&
        res.url().endsWith("/display") && res.request().postDataJSON()?.kind === "comparison_shown", {timeout:30_000}),
      page.getByRole("button", {name:"작성 전후 평가 비교 보기"}).click(),
    ]);
    const final = await (await page.request.get(endpoint("").slice(0, -1), {headers})).json();
    expect(final.metrics_first_served_at).toBe(served.metrics_first_served_at);
    expect(final.status).toBe("post_done");
    if (actualV7) {
      const exported = await fixture("audit", member, sid);
      const directory = join(exported, member, sid);
      const disclosure = JSON.parse(readFileSync(join(directory, "judge_disclosure.json"), "utf8"));
      expect(disclosure.EXPOSURE.display_sha256).toBe(first.display_sha256);
      expect(disclosure.WAIT).toBeTruthy();
      const display = JSON.parse(readFileSync(join(directory, "display.json"), "utf8"));
      expect(display.results_shown).toBeTruthy();
      expect(display.post_opened).toBeTruthy();
      expect(display.comparison_shown).toBeTruthy();
      const output = join(process.env.W08_RUN_DIR!, `replay-${sid}`);
      mkdirSync(output, {mode:0o700});
      await run("pnpm", ["verify-sessions", "--input", exported, "--output", output], {cwd:join(root, "editor"), timeout:60_000});
      const audit = JSON.parse(readFileSync(join(output, `${sid}.json`), "utf8"));
      expect(audit.status).toBe("verified");
      expect(audit.protocol_audit?.status).toBe("verified");
      console.log(JSON.stringify({arm, ending, width, polls:polls.length, peak, replay:audit.status}));
    }
  });
}
