import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(new URL("../../../editor/variants/_template/package.json", import.meta.url));
const { chromium, expect } = require(process.env.PLAYWRIGHT_PATH || "@playwright/test");
const prototype = new URL("../onboarding-prototype.html", import.meta.url);
const output = process.argv[2] ? resolve(process.argv[2]) : null;
if (output) await mkdir(output, {recursive:true});
const chat = "rubric-copyright";
const continuation = "junhyun-review";
const lessons = {
  [chat]: ["AI에게 요청하기", "문장 가져오기", "글 다듬기", "글 완성하기"],
  [continuation]: ["글의 재료 준비하기", "AI 이어쓰기 요청하기", "제안 고르고 수정하기",
    "문단 나누기", "글 완성하기", "글쓰기 경험 돌아보기"],
};
const browser = await chromium.launch({channel:"chrome"});
console.log("Chrome", browser.version());

async function fit(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  for (const button of await page.getByRole("button").all()) {
    const box = await button.boundingBox();
    const width = await page.evaluate(() => innerWidth);
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
    assert.ok(await button.evaluate(node => node.scrollHeight <= node.clientHeight + 1));
  }
}

async function fullFlow({width, height, variant, roll, capture, largeText = false, touch = false, keyboard = false}) {
  const ctx = await browser.newContext({viewport:{width,height}, hasTouch:touch, isMobile:touch, locale:"ko-KR"});
  const page = await ctx.newPage();
  const errors = [], unexpected = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("request", request => {
    if (request.resourceType() !== "document" || request.url() !== prototype.href) unexpected.push(request.url());
  });
  await page.addInitScript(sample => {
    window.draws = 0;
    Math.random = () => { window.draws += 1; return sample; };
    window.events = [];
    for (const name of ["consent-preview","choice-preview","preview"]) {
      document.addEventListener("cowrite:onboarding-" + name, event => window.events.push({name, detail:event.detail}));
    }
  },roll);
  const logs = () => page.evaluate(() => window.events);
  const draws = () => page.evaluate(() => window.draws);
  const forceScreen = screen => page.evaluate(screen => dispatchEvent(new PopStateEvent("popstate",{state:{screen}})),screen);
  const heading = name => page.getByRole("heading",{name,exact:true});
  const button = name => page.getByRole("button",{name,exact:true});
  const click = element => touch ? element.tap() : element.click();
  const expectedOrder = roll < .5 ? [chat,continuation] : [continuation,chat];
  const order = () => page.getByRole("radio").evaluateAll(inputs=>inputs.map(input=>input.value));
  const select = id => click(page.locator(`.choice:has(input[value="${id}"]) .choice-title`));
  const path = variant === chat ? "chat" : "continue";
  const shot = async name => {
    if (!capture || !output) return;
    await page.evaluate(() => { document.activeElement.blur(); window.scrollTo(0,0); });
    await page.waitForTimeout(280); // Let the Chrome tap highlight fade before capture.
    await page.screenshot({path:resolve(output,`${name}-${width}.png`),fullPage:true,animations:"disabled"});
  };
  const login = async () => {
    const code = page.getByLabel("발급받은 참여 코드");
    await code.fill("demo");
    if (keyboard) await code.press("Enter");
    else await click(button("들어가기"));
    await expect(heading("연구 참여 안내")).toBeFocused();
  };
  const accept = async () => {
    await click(page.getByRole("checkbox"));
    await click(button("동의하고 계속"));
    await expect(heading("글쓰기 방식을 선택해 주세요")).toBeFocused();
  };
  try {
    await page.goto(prototype.href);
    if (largeText) await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    await fit(page);
    for (const screen of ["consent","choice","tutorial"]) {
      await forceScreen(screen);
      await expect(heading("AI와 함께 글을 써 볼까요?")).toBeVisible();
    }
    assert.deepEqual(await logs(),[]);
    assert.equal(await draws(),0);
    if (capture === "common") await shot("login");
    await click(button("들어가기"));
    await expect(page.getByRole("alert")).toContainText("예시 코드");
    await expect(page.getByLabel("발급받은 참여 코드")).toBeFocused();
    await login();
    await forceScreen("tutorial");
    await forceScreen("choice");
    await expect(heading("연구 참여 안내")).toBeVisible();
    assert.equal(await draws(),0);
    assert.deepEqual(await logs(),[]);
    await expect(page.getByText(/AWS의 국외 클라우드에서 처리됩니다/)).toBeVisible();
    await expect(page.getByText(/처리 지역이 고정되지 않습니다/)).toBeVisible();
    await expect(page.getByText(/연구 담당자는 참여 코드와 참여자를 연결할 수 있습니다/)).toBeVisible();
    await expect(page.getByText(/입력한 뒤 지운 내용도 남을/)).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(1);
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await fit(page);
    if (capture === "common") await shot("consent");
    await click(page.getByText("기록 목록과 상세 동의서",{exact:true}));
    for (const wording of [/AI 단독 초안/,/시각이 있는 입력·수정·삭제 기록/,/배정된 작성 역할/,/대응표 보관과 폐기/]) {
      await expect(page.locator("details").getByText(wording)).toBeVisible();
    }
    await click(page.getByRole("checkbox"));
    await click(page.getByRole("checkbox"));
    await click(button("동의하고 계속"));
    await expect(page.getByRole("alert")).toContainText("연구 참여 동의가 필요해요");
    await expect(page.getByRole("checkbox")).toHaveAttribute("aria-invalid","true");
    await expect(page.getByRole("checkbox")).toBeFocused();
    await expect(page.getByRole("radio")).toHaveCount(0);
    assert.deepEqual(await logs(),[]);
    await accept();
    assert.deepEqual(await logs(),[{name:"consent-preview",detail:{status:"consent-preview"}}]);
    assert.equal(await draws(),1);
    assert.deepEqual(await order(),expectedOrder);
    await expect(button("다음")).toBeDisabled();
    await expect(page.getByRole("radio",{checked:true})).toHaveCount(0);
    await forceScreen("tutorial");
    await expect(heading("글쓰기 방식을 선택해 주세요")).toBeVisible();
    assert.equal(await draws(),1);
    const sizes=await page.locator(".choice").evaluateAll(cards=>cards.map(card=>{
      const {width,height}=card.getBoundingClientRect();
      const r=card.querySelector("input").getBoundingClientRect();
      const t=card.querySelector(".choice-title").getBoundingClientRect();
      return {width,height,aligned:Math.abs(r.y+r.height/2-t.y-t.height/2)<1,below:card.querySelector(".mini").getBoundingClientRect().y>t.bottom};
    }));
    assert.ok(Math.abs(sizes[0].width-sizes[1].width)<=1 && Math.abs(sizes[0].height-sizes[1].height)<=1);
    assert.ok(sizes.every(card=>card.aligned && card.below));
    await expect(page.getByText("분량 120–700자",{exact:true})).toBeVisible();
    await expect(page.getByText("분량 400–700자",{exact:true})).toBeVisible();
    await expect(page.getByText(/세 가지 작성 조건 중 하나가 배정되며/)).toBeVisible();
    await fit(page);
    if (capture === "common") await shot("choice");
    if (keyboard) {
      await heading("글쓰기 방식을 선택해 주세요").focus();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("radio").first()).toBeFocused();
      assert.ok(await page.getByRole("radio").first().evaluate(el=>el.matches(":focus-visible")));
      await page.keyboard.press("Space");
      await expect(page.getByRole("radio").first()).toBeChecked();
      await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("radio").last()).toBeChecked();
    }
    await select(variant === chat ? continuation : chat);
    await expect(page.getByRole("radio",{checked:true})).toHaveCount(1);
    await click(button("다음"));
    const choice = (await logs()).at(-1);
    assert.equal(choice.name,"choice-preview");
    assert.deepEqual({...choice.detail,at:undefined},{order:expectedOrder,variant:variant===chat?continuation:chat,at:undefined});
    assert.ok(Number.isFinite(Date.parse(choice.detail.at)));
    await page.goBack();
    assert.deepEqual(await order(),expectedOrder);
    await click(button("이전"));
    await expect(heading("연구 참여 안내")).toBeVisible();
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await page.goForward();
    await expect(heading("연구 참여 안내")).toBeVisible();
    await accept();
    assert.equal(await draws(),1);
    assert.deepEqual(await order(),expectedOrder);
    await expect(button("다음")).toBeDisabled();
    await select(variant);
    await click(button("다음"));
    assert.equal((await logs()).at(-1).detail.variant,variant);
    await expect(heading("이렇게 사용해요")).toBeFocused();
    await expect(button("이전")).toBeDisabled();
    const dots=page.locator(".dot");
    await expect(dots).toHaveCount(lessons[variant].length);
    const pagerY=()=>page.locator(".pager").evaluate(el=>el.getBoundingClientRect().top+scrollY);
    const initialY=await pagerY();
    if (capture) await shot(path);
    for (const [i,title] of lessons[variant].entries()) {
      await expect(heading(title)).toBeVisible();
      await expect(page.getByRole("heading",{level:2})).toHaveCount(1);
      const notes = {
        "문장 가져오기": /커서 위치/,
        "글 다듬기": /바꾸기.*그대로 두기.*제출/,
        "글의 재료 준비하기": /1–8개.*따로 선택.*이번 작성 조건/,
        "AI 이어쓰기 요청하기": /Tab.*계속 입력하면.*취소/,
        "문단 나누기": /Shift\+Enter.*제출이 막힙니다/,
        "글쓰기 경험 돌아보기": /사전 질문.*Replay.*결과.*사후 질문.*비교/,
      };
      if (notes[title]) await expect(page.getByRole("article")).toContainText(notes[title]);
      const figure=page.getByRole("figure",{name:/예시 화면/});
      await expect(figure).toHaveCount(1);
      assert.ok(await figure.evaluate(el=>el.previousElementSibling.tagName==="H2" && el.firstElementChild.getAttribute("aria-hidden")==="true"));
      await expect(figure.getByRole("button")).toHaveCount(0);
      await expect(page.locator("#card-position")).toContainText(`${i+1} / ${lessons[variant].length}`);
      await expect(dots.nth(i)).toHaveClass("dot current");
      const circles=await dots.evaluateAll(items=>items.map(item=>{
        const style=getComputedStyle(item,"::before");
        return {size:parseFloat(style.width), color:style.backgroundColor};
      }));
      for (const [j,circle] of circles.entries()) {
        assert.equal(circle.color,j===i?"rgb(25, 85, 189)":"rgb(147, 158, 174)");
        if (j!==i) assert.ok(circle.size<circles[i].size);
      }
      assert.ok(Math.abs(await pagerY()-initialY)<=1);
      for (const pagerButton of await page.locator(".pager button").all()) {
        assert.ok((await pagerButton.boundingBox()).height>=44);
      }
      await fit(page);
      if (i===1) {
        await click(button("이전"));
        await expect(heading(lessons[variant][0])).toBeVisible();
        await click(button("다음"));
      }
      if (i<lessons[variant].length-1) await click(button("다음"));
    }
    const start=button("시작");
    assert.ok((await logs()).every(event=>event.name!=="preview"));
    if (capture) await shot(path+"-start");
    await click(start);
    await expect(start).toBeDisabled();
    await start.evaluate(el=>el.click());
    assert.deepEqual((await logs()).filter(event=>event.name==="preview").map(event=>event.detail),[{variant,status:"entry-preview"}]);
    await expect(page.locator("#handoff")).toBeFocused();
    assert.equal(page.url(),prototype.href);

    await page.reload();
    await expect(heading("AI와 함께 글을 써 볼까요?")).toBeVisible();
    assert.equal(await draws(),0);
    await login();
    await click(button("참여하지 않기"));
    await expect(heading("참여하지 않으셔도 괜찮아요.")).toBeVisible();
    await expect(page.getByText("이 창을 닫으면 됩니다.",{exact:true})).toBeVisible();
    await expect(page.getByRole("button")).toHaveCount(0);
    await forceScreen("tutorial");
    await expect(heading("AI와 함께 글을 써 볼까요?")).toBeVisible();
    assert.deepEqual(await logs(),[]);
    assert.deepEqual(await page.evaluate(()=>[sessionStorage.length,localStorage.length,document.cookie]),[0,0,""]);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${width}×${height} · ${variant} · ${largeText?"root 32px":"default font"} · ${touch?"touch":keyboard?"keyboard + mouse":"mouse"}`);
  } finally {
    await ctx.close();
  }
}
try {
  await fullFlow({width:320,height:720,variant:chat,roll:.25,touch:true,capture:"common"});
  await fullFlow({width:320,height:720,variant:continuation,roll:.75,touch:true,capture:"tutorial"});
  await fullFlow({width:390,height:844,variant:continuation,roll:.75,touch:true,capture:"common"});
  await fullFlow({width:390,height:844,variant:chat,roll:.25,touch:true,capture:"tutorial"});
  await fullFlow({width:1440,height:900,variant:chat,roll:.25,keyboard:true});
  await fullFlow({width:740,height:360,variant:continuation,roll:.75,touch:true});
  await fullFlow({width:320,height:720,variant:continuation,roll:.75,largeText:true,keyboard:true});
} finally {
  await browser.close();
}
