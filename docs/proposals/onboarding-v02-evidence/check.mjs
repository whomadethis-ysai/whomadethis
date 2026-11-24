import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../editor/variants/_template/package.json", import.meta.url));
const { chromium, expect } = require(process.env.PLAYWRIGHT_PATH || "@playwright/test");
const prototype = new URL("../onboarding-prototype.html", import.meta.url);
const output = process.argv[2] ? resolve(process.argv[2]) : null;
if (output) await mkdir(output, { recursive: true });

const chat = "rubric-copyright";
const continuation = "junhyun-review";
const lessons = {
  [chat]: ["AI에게 요청하기", "문장 가져오기", "글 다듬기", "글 완성하기"],
  [continuation]: ["AI 이어쓰기 요청하기", "제안 고르기", "직접 수정하기", "글 완성하기"],
};
const browser = await chromium.launch({ channel: "chrome" });
console.log(`Chrome ${browser.version()} · ${fileURLToPath(prototype)}`);

async function fit(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  for (const button of await page.getByRole("button").all()) {
    const box = await button.boundingBox();
    const width = await page.evaluate(() => innerWidth);
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
    assert.equal(await button.evaluate(el => el.scrollHeight <= el.clientHeight + 1), true);
  }
}
async function screenshot(page, name) {
  if (!output || !name) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({path: resolve(output, name + ".png"), fullPage: true, animations: "disabled"});
}
async function fullFlow({ width, height, variant, roll, capture, zoom = 1, touch = false, keyboard = false }) {
  const ctx = await browser.newContext({viewport:{width, height}, hasTouch:touch, isMobile:touch, deviceScaleFactor:1, locale:"ko-KR"});
  const page = await ctx.newPage();
  const errors = [];
  const unexpected = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  page.on("request", request => {
    if (request.resourceType() !== "document" || request.url() !== prototype.href) unexpected.push(request.url());
  });
  await page.addInitScript(sample => {
    Math.random = () => window.name === "reload" ? 1 - sample : sample;
    window.previewEntries = [];
    document.addEventListener("cowrite:onboarding-preview", event => window.previewEntries.push(event.detail));
  }, roll);
  const order = () => page.locator('input[type="radio"]').evaluateAll(inputs => inputs.map(input => input.value));
  const click = locator => touch ? locator.tap() : locator.click();
  const next = page.getByRole("button", {name:"다음", exact:true});
  const consent = page.getByRole("button", {name:"동의하고 계속"});
  const previous = page.getByRole("button", {name:"이전", exact:true});
  const select = id => click(page.locator(`.choice:has(input[value="${id}"]) .choice-title`));
  const verifyConsent = async () => {
    await expect(page.getByRole("heading", {name:"연구 참여 안내"})).toBeVisible();
    await expect(consent).toBeDisabled();
    await expect(page.getByRole("checkbox")).not.toBeChecked();
  };
  const expectedOrder = roll < .5 ? [chat, continuation] : [continuation, chat];
  try {
    await page.goto(prototype.href);
    assert.deepEqual(await order(), expectedOrder);
    await page.evaluate(() => { window.name="reload"; });
    await page.reload();
    assert.deepEqual(await order(), expectedOrder);
    if (zoom !== 1) await page.evaluate(scale => { document.documentElement.style.fontSize = `${16 * scale}px`; }, zoom);
    await expect(page.getByRole("radio", {checked:true})).toHaveCount(0);
    await expect(next).toBeDisabled();
    const cards = await page.locator(".choice").evaluateAll(nodes => nodes.map(node => ({
      width:node.getBoundingClientRect().width,height:node.getBoundingClientRect().height,
    })));
    assert.ok(Math.abs(cards[0].width-cards[1].width) <= 1 && Math.abs(cards[0].height-cards[1].height) <= 1);
    await expect(page.getByText("분량 120–700자", {exact:true})).toBeVisible();
    await expect(page.getByText("분량 400–700자", {exact:true})).toBeVisible();
    await fit(page);
    if (capture === "welcome") await screenshot(page, `welcome-${width}`);

    if (keyboard) {
      await page.keyboard.press("Tab");
      const first = page.getByRole("radio").first();
      await expect(first).toBeFocused();
      assert.equal(await first.evaluate(el => el.matches(":focus-visible") &&
        getComputedStyle(el.closest("label")).outlineStyle === "solid"), true);
      await page.keyboard.press("Space");
      await expect(first).toBeChecked();
      await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("radio").last()).toBeChecked();
      await page.keyboard.press("Tab");
      await expect(next).toBeFocused();
      await page.keyboard.press("Enter");
    } else {
      await select(variant);
      await expect(page.getByRole("radio", {checked:true})).toHaveCount(1);
      await click(next);
    }

    await verifyConsent();
    await expect(page.getByText(/작성한 글, 선택한 부분, AI에게 보낸 요청이 미국 클라우드/)).toBeVisible();
    await expect(page.getByRole("heading", {name:"참여는 자유롭습니다"})).toBeVisible();
    await fit(page);
    if (capture === "welcome") await screenshot(page, `consent-${width}`);
    await click(page.getByText("상세 동의서", {exact:true}));
    await expect(page.getByText(/정식 동의서 원문은 승인 대기 중/)).toBeVisible();
    const agree = page.getByRole("checkbox");
    await click(agree);
    await expect(consent).toBeEnabled();
    await click(agree);
    await expect(consent).toBeDisabled();

    await click(previous);
    assert.deepEqual(await order(), expectedOrder);
    await select(variant === chat ? continuation : chat);
    await click(next);
    await verifyConsent();
    await page.goBack();
    assert.deepEqual(await order(), expectedOrder);
    await select(variant);
    await click(next);
    await verifyConsent();
    await click(page.getByRole("button", {name:"참여하지 않기"}));
    await expect(page.getByRole("heading", {name:"참여를 종료했어요"})).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.previewEntries), []);

    await click(page.getByRole("button", {name:"처음 화면으로"}));
    assert.deepEqual(await order(), expectedOrder);
    await expect(next).toBeDisabled();
    await select(variant);
    await click(next);
    await verifyConsent();
    await click(agree);
    await click(consent);
    await expect(page.getByRole("heading", {name:"이렇게 사용해요"})).toBeFocused();
    await expect(previous).toBeDisabled();

    const cardTitles = page.getByRole("heading", {level:2});
    const dot = page.locator(".dot");
    await expect(dot).toHaveCount(lessons[variant].length);
    const pagerY = await page.locator(".pager").evaluate(el => el.getBoundingClientRect().y + window.scrollY);
    if (capture) await screenshot(page, `${variant === chat ? "chat" : "continue"}-${width}`);

    for (const [i, title] of lessons[variant].entries()) {
      await expect(cardTitles).toHaveCount(1);
      await expect(cardTitles).toHaveText(title);
      await expect(page.locator("#card-position")).toContainText(`${i+1} / ${lessons[variant].length}`);
      await expect(dot.nth(i)).toHaveClass("dot current");
      const circles = await dot.evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node,"::before");
        return {size:parseFloat(style.width), color:style.backgroundColor};
      }));
      for (const [j, circle] of circles.entries()) {
        assert.equal(circle.color, j === i ? "rgb(25, 85, 189)" : "rgb(147, 158, 174)");
        if (j !== i) assert.ok(circle.size < circles[i].size);
      }
      await fit(page);
      const currentY = await page.locator(".pager").evaluate(el => el.getBoundingClientRect().y + window.scrollY);
      assert.ok(Math.abs(pagerY-currentY)<=1);
      if (i === 1) {
        await click(previous);
        await expect(cardTitles).toHaveText(lessons[variant][0]);
        await click(next);
      }
      if (i < lessons[variant].length - 1) await click(next);
    }
    const start = page.getByRole("button", {name:"시작", exact:true});
    await expect(start).toBeEnabled();
    assert.deepEqual(await page.evaluate(() => window.previewEntries), []);
    await click(start);
    await expect(start).toBeDisabled();
    assert.deepEqual(await page.evaluate(() => window.previewEntries), [{variant, status:"entry-preview"}]);
    await expect(page.locator("#handoff")).toBeFocused();
    assert.equal(page.url(), prototype.href);
    assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage)), ["wmt-onboarding-v02-order"]);
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}×${height} · ${variant} · text ${zoom*100}% · ${touch?"touch":keyboard?"keyboard + mouse":"mouse"}`);
  } finally {
    await ctx.close();
  }
}

try {
  await fullFlow({width:320,height:720,variant:chat,roll:.25,touch:true,capture:"welcome"});
  await fullFlow({width:320,height:720,variant:continuation,roll:.75,touch:true,capture:"tutorial"});
  await fullFlow({width:390,height:844,variant:continuation,roll:.75,touch:true,capture:"welcome"});
  await fullFlow({width:390,height:844,variant:chat,roll:.25,touch:true,capture:"tutorial"});
  await fullFlow({width:1440,height:900,variant:chat,roll:.25,keyboard:true});
  await fullFlow({width:740,height:360,variant:continuation,roll:.75,touch:true});
  await fullFlow({width:320,height:720,variant:continuation,roll:.75,zoom:2,keyboard:true});
} finally {
  await browser.close();
}
