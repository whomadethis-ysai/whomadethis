import { expect, test } from "@playwright/test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { publicButtonsJson } from "@whomade/editor-sdk/build";
import * as chapter from "./helpers";
import { SCREEN as chapterScreen } from "./labels";
import * as copyright from "../../rubric-copyright/e2e/helpers";
import { SCREEN as copyrightScreen } from "../../rubric-copyright/e2e/labels";

const labels = ["아이디어와 주제를 내가 정했다", "글의 내용과 흐름을 내가 정했다", "문장을 내가 직접 작성했다",
  "AI가 제안한 내용을 내가 선택했다", "AI가 작성한 내용을 내가 수정했다", "AI가 작성한 부분이 많다", "기타"];

for (const width of [320, 390, 1440]) for (const variant of ["junhyun-review", "rubric-copyright"]) {
  const isChapter = variant === "junhyun-review";
  const ui = isChapter ? chapterScreen : copyrightScreen;
  const helpers = isChapter ? chapter : copyright;
  const study = width === 320;
  test(`${variant} · ${width}px · ${study ? "study" : "local"}`, async ({page}) => {
    const origin = `http://localhost:${isChapter ? 3021 : 3022}`;
    const worker = fork(join(__dirname,"unified-survey-worker.mts"), {
      env: {...process.env, NODE_ENV:"development", NEXT_PUBLIC_UNIFIED_SURVEY_PREVIEW:"1",
        COWRITE_FIXTURE_STUDY:study ? "1" : "0", NEXT_PUBLIC_BUTTONS:publicButtonsJson(join(__dirname,"../..",variant))},
      execArgv:["--import","tsx"],
    });
    await once(worker,"spawn");
    let seq = 0, preCalls = 0, postCalls = 0;
    type MockReply = {value?:unknown; error?:{status:number;code:string}};
    const pending = new Map<number, (r: MockReply) => void>();
    worker.on("message", (message) => {
      if (!message || typeof message !== "object" || !("id" in message) || typeof message.id !== "number") return;
      pending.get(message.id)?.(message as MockReply);
      pending.delete(message.id);
    });
    const mock = (method: string, path: string, body?: unknown) => new Promise<MockReply>(resolve => {
      pending.set(++seq,resolve);
      worker.send({id:seq,method,path,body});
    });
    const errors: string[] = [];
    let failPre = isChapter && width === 390;
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => {
      if(msg.type() !== "error") return;
      if (msg.location().url.includes("/favicon.ico") && msg.text().includes("404")) return;
      if (isChapter && width === 390 && msg.location().url.endsWith("/survey/unified/pre") && msg.text().includes("503")) return;
      errors.push(msg.text());
    });
    await page.route(`${origin}/__e2e/api/v1/**`, async route => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname.slice("/__e2e/api/v1".length);
      if (path.endsWith("/survey/unified/pre")) {
        preCalls++;
        if (failPre) { failPre = false; return route.fulfill({status:503,json:{error:{code:"retry_later"}}}); }
      }
      if (path.endsWith("/survey/unified/post")) postCalls++;
      const result = await mock(req.method(), path + url.search, req.postDataJSON());
      return result.error ? route.fulfill({status:result.error.status,json:{error:result.error}}) : route.fulfill({json:result.value});
    });
    try {
      await page.setViewportSize({width,height:width === 320 ? 720 : width === 390 ? 844 : 900});
      await page.goto(`${origin}/v/${variant}/`);
      await page.getByLabel(ui.tokenLabel).fill("synthetic-local");
      await page.getByRole("button",{name:ui.loginButton}).click();
      await expect(page.getByRole("heading",{name:ui.topicHeading})).toBeVisible();
      const step = (n: number) => expect(page.getByRole("progressbar",{name:`진행 ${n}/4 단계`})).toBeVisible();
      const capture = async (name: string) => {
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
        if (process.env.UNIFIED_SURVEY_CAPTURE) {
          await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0,0); });
          await page.screenshot({path:join(process.env.UNIFIED_SURVEY_CAPTURE,`${variant}-${width}-${name}.png`),fullPage:true,animations:"disabled"});
        }
      };
      await step(1);
      await helpers.startWriting(page);
      await step(1);
      await helpers.write(page, isChapter ? chapter.TEXT.repeat(3) : copyright.TEXT);
      await helpers.waitSaved(page);
      await page.getByRole("button",{name:ui.submitButton,exact:true}).click();
      const next = page.getByRole("button",{name:"다음",exact:true});
      const back = page.getByRole("button",{name:"← 글 다시 고치기"});
      const reasons = page.getByRole("group",{name:"왜 그렇게 생각했나요?"});
      const ownership = page.getByRole("radiogroup",{name:"이 글은 내 글이다"});
      const picks = reasons.getByRole("checkbox");
      await step(2);
      await expect(page.getByRole("heading",{name:"이 글에서 내 기여도는 몇 %라고 생각하나요?"})).toBeVisible();
      await expect(page.getByText("결과를 보기 전에 느낌대로 답해 주세요. 정답은 없어요.")).toBeVisible();
      await expect(page.getByText("member1",{exact:true})).toBeVisible();
      if (study) {
        await expect(back).toHaveCount(0);
        await page.goBack();
        await expect(next).toBeVisible();
      } else {
        await back.click();
        await expect(helpers.editor(page)).toBeVisible();
        await page.getByRole("button",{name:ui.submitButton,exact:true}).click();
        await expect(back).toBeVisible();
      }
      await expect(next).toBeDisabled();
      await expect(ownership.getByRole("radio",{checked:true})).toHaveCount(0);
      await expect(picks).toHaveCount(7);
      for (const [index,label] of labels.entries()) await expect(picks.nth(index)).toHaveAccessibleName(label);
      await expect(page.getByRole("img",{name:"응답 입력 완료"})).toHaveCount(0);
      await capture("pre-empty");
      const number = page.getByRole("spinbutton",{name:"내 기여도 숫자 입력",exact:true});
      const slider = page.getByRole("slider",{name:"내 기여도",exact:true});
      await expect(slider).toHaveAttribute("step","5");
      await expect(slider).toHaveAttribute("aria-valuetext","선택 안 함");
      await slider.press("End");
      await slider.press("ArrowLeft");
      await expect(number).toHaveValue("95");
      for (const [raw, rounded] of [["72","70"],["73","75"],["88","90"],["99","100"]]) {
        await number.fill(raw);
        await expect(number).toHaveValue(raw);
        await number.press("Enter");
        await expect(number).toHaveValue(rounded);
        await expect(slider).toHaveAttribute("aria-valuetext",rounded+"%");
      }
      await number.fill("99");
      await number.press("a");
      await expect(number).toHaveValue("99");
      await number.fill("101");
      await number.blur();
      await expect(number).toHaveAttribute("aria-invalid","true");
      await number.fill("");
      await number.press("Enter");
      await expect(slider).toHaveAttribute("aria-valuetext","선택 안 함");
      await number.fill("72");
      await number.blur();
      await expect(number).toHaveValue("70");
      await picks.nth(0).check();
      await picks.nth(6).check();
      await expect(next).toBeDisabled();
      await expect(page.getByRole("img",{name:"응답 입력 완료"})).toHaveCount(1);
      await page.getByRole("textbox",{name:"기타 이유"}).fill("합성 기타 응답");
      await ownership.getByRole("radio",{name:"4",exact:true}).check();
      if (!isChapter) {
        await copyright.answerAiShare(page, 55, 2);
        await page.getByRole("radio",{name:"일부 인정",exact:true}).check();
      }
      await capture("pre-filled-other");
      await picks.nth(6).uncheck();
      await expect(page.getByRole("textbox",{name:"기타 이유"})).toHaveCount(0);
      await expect(next).toBeEnabled();
      await next.click();
      if (isChapter && width === 390) {
        await expect(page.getByRole("alert").filter({hasText:"저장하지 못했어요."})).toBeVisible();
        await next.click();
      }
      const sid = chapter.sessionId(page);
      if (isChapter) {
        await step(2);
        await expect(page.getByRole("region",{name:"글뭉치별 기여 평가"})).toBeVisible();
        await expect(page.getByRole("progressbar",{name:"진행 3/4 단계"})).toHaveCount(0);
        await capture("chapter-replay");
        expect((await mock("GET",`/sessions/${sid}/survey/pre`)).error?.status).toBe(409);
        await chapter.completeChapter(page);
      }
      await step(3);
      const reassess = page.getByRole("button",{name:ui.reassessButton});
      await reassess.click();
      await step(4);
      const postNumber = page.getByRole("spinbutton",{name:"지금 생각하는 내 기여도 숫자 입력"});
      await expect(postNumber).toHaveValue("");
      await expect(ownership.getByRole("radio",{checked:true})).toHaveCount(0);
      await expect(reasons.getByRole("checkbox",{checked:true})).toHaveCount(0);
      await capture("post-empty");
      await postNumber.fill("88");
      await picks.nth(3).check();
      await page.getByRole("button",{name:"← 결과 다시 보기"}).click();
      await step(3);
      await reassess.click();
      await expect(postNumber).toHaveValue("90");
      await page.reload();
      if (!isChapter) await reassess.click();
      await expect(postNumber).toHaveValue("90");
      await expect(picks.nth(3)).toBeChecked();
      await ownership.getByRole("radio",{name:"2",exact:true}).check();
      if (!isChapter) {
        await copyright.answerAiShare(page, 45, 3);
        await page.getByRole("radio",{name:"전체 인정",exact:true}).check();
        await copyright.answerQuadrant(page,"aligned_high");
        await copyright.answerSoloDifference(page, 4);
      }
      await capture("post-filled");
      const post = page.getByRole("button",{name:"제출하기",exact:true});
      await expect(post).toBeEnabled();
      await postNumber.fill("88");
      if (width === 1440) await page.locator("form").evaluate(form => {
        (form as HTMLFormElement).requestSubmit();
        (form as HTMLFormElement).requestSubmit(); // a second native submit while the save is pending
      });
      else await post.click();
      await expect(page.getByRole("progressbar",{name:"진행 완료"})).toHaveAttribute("aria-valuenow","4");
      if (isChapter) {
        await page.getByRole("button",{name:"작성 전후 평가 비교 보기"}).click();
        await expect(page.getByRole("region",{name:"PRE·POST 비교"})).toContainText(/소유감 변화\s*-2/);
      }
      await capture("done");
      const stored = (await mock("GET",`/sessions/${sid}/survey/post`)).value;
      expect(stored).toMatchObject({new_pct:90,ownership:2,ownership_changed_computed:true,changed_computed:true,
        reason_tags:["selected_ai_content"],survey_version:"common-authorship-v1"});
      expect(stored).not.toHaveProperty("author_claim");
      expect(stored).not.toHaveProperty("reason_other");
      expect(preCalls).toBe(isChapter && width === 390 ? 2 : 1);
      expect(postCalls).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      const exited = once(worker,"exit");
      worker.disconnect();
      await exited;
    }
  });
}
