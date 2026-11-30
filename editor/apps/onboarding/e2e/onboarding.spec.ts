import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { ConsentRecord, OnboardingRecord, OnboardingVariant } from "@whomade/editor-sdk";
import { methods, mockConsent, writingOrder } from "../app/content";

const base = "http://localhost:3017";
const onboardingURL = base + "/onboarding/";
const version = "study-consent-v4";
const digest = createHash("sha256").update(mockConsent).digest("hex");
const officialText = readFileSync("../../../contract/consent/study-consent-v4.txt", "utf8");
const officialDigest = createHash("sha256").update(officialText).digest("hex");
const officialURL = onboardingURL.replace(":3017", ":3018");
const order = ["rubric-copyright", "junhyun-review"] as const;
// Public editor paths (SDK PUBLIC_VARIANT_PATHS), written out so a change shows up here too.
const PUBLIC_VARIANT_PATHS = { "rubric-copyright": "chat", "junhyun-review": "continue" } as const;

function emptyState(): { consent: ConsentRecord | null; onboarding: OnboardingRecord | null } {
  return {consent:null, onboarding:null};
}

async function mockAPI(page: Page, state = emptyState(), expectedDigest = digest) {
  const calls: string[] = [];
  const faults: {saveConsent: boolean; saveChoice: boolean; holdConsent?: Promise<void>} = {saveConsent:false, saveChoice:false};
  const otherState = emptyState();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("request", (request) => {
    if (!["localhost:3017", "localhost:3018"].includes(new URL(request.url()).host)) {
      errors.push("Unexpected external request");
    }
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && !/Failed to load resource:.*(?:401|403|409|503)/.test(msg.text())) errors.push(msg.text());
  });
  await page.route("**/__onboarding_test__/api/v1/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const path = pathname.split("/api/v1")[1];
    const method = request.method();
    calls.push(`${method} ${path}`);
    const error = (status: number, code: string) => route.fulfill({ status, json: { error: { code } } });
    const account = await request.headerValue("authorization");
    if (account !== "Bearer synthetic-onboarding" && account !== "Bearer synthetic-other") return error(401, "unauthorized");
    const memberId = account === "Bearer synthetic-onboarding" ? "fixture-user1" : "fixture-user2";
    const records = memberId === "fixture-user1" ? state : otherState;
    if (path === "/me") return route.fulfill({json:{member_id:memberId}});
    if (path === "/participant/consent" && method === "GET") {
      expect(searchParams.get("consent_version")).toBe(version);
      return route.fulfill({ json: records });
    }
    if (path === "/participant/consent" && method === "PUT") {
      expect(request.postDataJSON()).toEqual({ consent_version: version, consent_text_sha256: expectedDigest, agreed: true });
      if (faults.saveConsent) return error(503, "retry_later");
      await faults.holdConsent;
      records.consent ??= { consent_version: version, consent_text_sha256: expectedDigest, agreed_at: new Date().toISOString() };
      return route.fulfill({ json: records.consent });
    }
    if (path === "/participant/onboarding" && method === "PUT") {
      const body = request.postDataJSON();
      expect(records.consent).not.toBeNull();
      expect(body.consent_version).toBe(version);
      expect([...body.display_order].sort()).toEqual([...order].sort());
      expect(body.display_order).toContain(body.chosen_variant);
      expect(Date.parse(body.shown_at)).toBeLessThanOrEqual(Date.parse(body.chosen_at));
      if (faults.saveChoice) return error(503, "retry_later");
      if (records.onboarding && (body.chosen_variant !== records.onboarding.chosen_variant ||
        String(body.display_order) !== String(records.onboarding.display_order))) return error(409, "conflict");
      records.onboarding ??= { ...body, received_at: new Date().toISOString() };
      return route.fulfill({ json: records.onboarding });
    }
    errors.push(`${method} ${path} unexpected`);
    return error(404, "not_found");
  });
  return { calls, errors, faults, state };
}

async function capture(page: Page, name: string) {
  if (process.env.ONBOARDING_CAPTURES) {
    await page.evaluate(() => { window.getSelection()?.removeAllRanges(); window.scrollTo(0, 0); });
    await page.screenshot({ path: resolve(process.env.ONBOARDING_CAPTURES, `${name}.png`), fullPage: true, animations: "disabled", style: "nextjs-portal { display: none; }" });
  }
}

async function checkLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  );
}

async function checkTextContrast(page: Page) {
  const ratio = await page.getByRole("main").getByRole("heading", {level:1}).evaluate((element) => {
    const srgb = (css: string) => css.match(/[\d.]+/g)?.map(Number) ?? [];
    const luminance = (values: number[]) => values.slice(0,3).reduce((sum,value,index) => {
      const x = value / 255;
      return sum + (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4) * [0.2126,0.7152,0.0722][index];
    },0);
    let candidate: Element | null = element;
    let surface = [255,255,255];
    while (candidate) {
      const bg = srgb(getComputedStyle(candidate).backgroundColor);
      if (bg.length >= 3 && (bg[3] === undefined || bg[3] === 1)) { surface = bg; break; }
      candidate = candidate.parentElement;
    }
    const text = luminance(srgb(getComputedStyle(element).color));
    const bg = luminance(surface);
    return (Math.max(text,bg) + .05)/(Math.min(text,bg) + .05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

async function signIn(page: Page, code = "synthetic-onboarding") {
  await page.getByLabel("참여 코드").pressSequentially(code);
  await page.getByRole("button", { name: "들어가기" }).click();
}

async function agree(page: Page) {
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "동의하고 계속" }).click();
  await expect(page.getByRole("heading", { name: "글쓰기 방식을 선택해 주세요" })).toBeVisible();
}

const browserCases = [
  { width: 320, height: 720, method: "rubric-copyright", count: 4, name: "대화형 글쓰기", random: .75 },
  { width: 390, height: 844, method: "junhyun-review", count: 6, name: "이어쓰기형 글쓰기", random: .25 },
  { width: 320, height: 720, method: "junhyun-review", count: 6, name: "이어쓰기형 글쓰기", random: .75 },
  { width: 390, height: 844, method: "rubric-copyright", count: 4, name: "대화형 글쓰기", random: .25 },
] as const;

for (const entry of browserCases) {
  test(`${entry.width}px: ${entry.name} 전체 흐름, 순서 유지 및 최초 선택 복원`, async ({ page }) => {
    await page.setViewportSize({ width: entry.width, height: entry.height });
    const mock = await mockAPI(page);
    await page.goto(onboardingURL);
    await expect(page.getByLabel("참여 코드")).toBeVisible();
    expect(mock.calls).toEqual([]);
    await capture(page, `${entry.width}-01-login`);

    await signIn(page);
    await expect(page.getByRole("heading", { name: "연구 참여 안내" })).toBeVisible();
    await expect(page.getByText("국외 클라우드", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "동의하고 계속" }).click();
    await expect(page.getByRole("checkbox")).toBeFocused();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("동의 항목");
    expect(mock.calls).not.toContain("PUT /participant/consent");
    if (entry.width === 390) await capture(page, "390-02a-consent-error");
    await page.getByRole("checkbox").check();
    await page.getByRole("checkbox").uncheck();
    await capture(page, `${entry.width}-02-consent`);
    await agree(page);

    const radios = page.getByRole("radio");
    const firstOrder = await radios.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    expect([...firstOrder].sort()).toEqual([...order].sort());
    const visibleOrder = writingOrder(order, entry.random);
    expect(visibleOrder).toEqual(entry.random < .5 ? [...order].reverse() : [...order]);
    await page.evaluate(({ version, visibleOrder }) => {
      const key = `cowrite:onboarding-display:${version}:fixture-user1`;
      const record = JSON.parse(sessionStorage.getItem(key) ?? "null");
      sessionStorage.setItem(key, JSON.stringify({ ...record, display_order: visibleOrder }));
    }, { version, visibleOrder });
    await page.reload();
    await expect(radios).toHaveCount(2);
    expect(await radios.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(visibleOrder);
    await expect(page.getByRole("button", { name: "다음" })).toBeDisabled();
    const boxes = await page.getByTestId("writing-choice").evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
    expect(boxes[0]).toBe(boxes[1]);
    const alignments = await page.getByTestId("writing-choice").evaluateAll((cards) => cards.map((card) => {
      const radio = card.querySelector("input")?.getBoundingClientRect();
      const title = card.querySelector("strong")?.getBoundingClientRect();
      const image = card.querySelector('[role="img"]')?.getBoundingClientRect();
      return !!radio && !!title && !!image && Math.abs(radio.y - title.y) < 10 && image.y >= title.bottom;
    }));
    expect(alignments).toEqual([true, true]);
    await checkLayout(page);
    await checkTextContrast(page);
    await capture(page, `${entry.width}-03-choice`);

    await page.reload();
    await expect(page.getByRole("radio")).toHaveCount(2);
    expect(await page.getByRole("radio").evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(visibleOrder);
    await page.getByRole("radio", { name: entry.name }).check();
    await page.getByRole("button", { name: "다음" }).click();
    await expect(page.getByRole("status").filter({ hasText: /^안내 / })).toHaveText(`안내 1 / ${entry.count}`);
    // Contract 2.31.0: with the first choice stored, coming back offers both methods again (same
    // order, nothing picked) and picking one stores nothing new.
    await page.reload();
    await expect(page.getByText("같은 참여 코드로 두 방식 모두, 여러 편 쓸 수 있어요.", { exact: false })).toBeVisible();
    expect(await page.getByRole("radio").evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(visibleOrder);
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
    const stored = structuredClone(mock.state.onboarding);
    await page.getByRole("radio", { name: entry.name }).check();
    await page.getByRole("button", { name: "다음" }).click();
    await expect(page.getByRole("status").filter({ hasText: /^안내 / })).toHaveText(`안내 1 / ${entry.count}`);
    expect(mock.state.onboarding).toEqual(stored);
    await expect(page.getByRole("button", { name: "이전" })).toBeDisabled();
    await expect(page.getByRole("main").getByRole("img")).toHaveAccessibleName(/.+/);
    await expect(page.getByRole("main").getByRole("img").getByRole("button")).toHaveCount(0);
    await checkLayout(page);
    await capture(page, `${entry.width}-04-${entry.method}-tutorial`);
    for (let i = 2; i <= entry.count; i++) {
      await page.getByRole("button", { name: "다음" }).click();
      await expect(page.getByRole("status").filter({ hasText: /^안내 / })).toHaveText(`안내 ${i} / ${entry.count}`);
      await expect(page.getByRole("heading", { level: 2 })).toBeFocused();
      await checkLayout(page);
    }
    await capture(page, `${entry.width}-05-${entry.method}-start`);
    expect(mock.state.onboarding?.chosen_variant).toBe(entry.method);
    await page.route(`**/v/${PUBLIC_VARIANT_PATHS[entry.method]}/`, (route) => route.fulfill({ body: "<title>Editor destination test</title>" }));
    await page.getByRole("button", { name: "시작" }).click();
    await expect(page).toHaveURL(new RegExp(`/v/${PUBLIC_VARIANT_PATHS[entry.method]}/$`));
    expect(mock.calls.some((call) => call.includes("/sessions"))).toBe(false);
    expect(mock.errors).toEqual([]);
  });
}

test("실패 재시도, 중복 방지, 409 뒤에도 고른 방식으로 진행하고 최초 선택은 서버 기록", async ({ page, context }) => {
  await page.setViewportSize({width:390,height:844});
  const mock = await mockAPI(page);
  await page.goto(onboardingURL);
  await page.getByLabel("참여 코드").pressSequentially("synthetic-invalid");
  await page.getByRole("button", { name: "들어가기" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("참여 코드를 확인");
  await signIn(page);
  await expect(page.getByRole("checkbox")).toBeVisible();
  mock.faults.saveConsent = true;
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "동의하고 계속" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("동의를 저장하지");
  mock.faults.saveConsent = false;
  await page.getByRole("button", { name: "동의하고 계속" }).dblclick();
  await expect(page.getByRole("radio")).toHaveCount(2);
  expect(mock.calls.filter((call) => call === "PUT /participant/consent")).toHaveLength(2);
  await page.getByRole("radio", { name: "대화형 글쓰기" }).check();
  mock.faults.saveChoice = true;
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("방식을 저장하지");
  mock.faults.saveChoice = false;
  const other = await context.newPage();
  await mockAPI(other, mock.state);
  await other.goto(onboardingURL);
  await other.getByRole("radio", { name: "이어쓰기형 글쓰기" }).check();
  await other.getByRole("button", { name: "다음" }).click();
  await expect(other.getByRole("heading", {name:"글의 재료 준비하기"})).toBeVisible();
  const original = structuredClone(mock.state);
  await other.close();
  await page.getByRole("button", { name: "다음" }).click();
  // The other tab stored the first choice; this tab still goes on with its own pick (2.31.0).
  await expect(page.getByRole("heading", { name: "AI에게 요청하기" })).toBeVisible();
  expect(mock.state.onboarding?.chosen_variant).toBe("junhyun-review" satisfies OnboardingVariant);
  expect(mock.state).toEqual(original);
  await capture(page,"390-choice-conflict");
  for (let i = 0; i < 3; i++) await page.getByRole("button", {name:"다음"}).click();
  const editorURL = base + "/v/chat/";
  await page.route(editorURL, route => route.fulfill({body:"Editor destination"}));
  await page.getByRole("button", {name:"시작", exact:true}).click();
  await expect(page).toHaveURL(editorURL);
  expect(mock.errors).toEqual([]);
});

test("참여 거절은 쓰기 요청 없이 종료", async ({ page }) => {
  const mock = await mockAPI(page);
  await page.goto(onboardingURL + "?stage=tutorial");
  await expect(page.getByLabel("참여 코드")).toBeVisible();
  expect(mock.calls).toEqual([]);
  await page.goto(onboardingURL);
  await signIn(page);
  await page.getByRole("button", { name: "참여하지 않기" }).click();
  await expect(page.getByRole("heading", { name: "참여하지 않으셔도 괜찮아요." })).toBeVisible();
  expect(mock.calls.every((call) => call.startsWith("GET "))).toBe(true);
  expect(mock.errors).toEqual([]);
});

for (const width of [320, 390, 1440]) {
  test(`승인 원문·헤더·동의 해시 ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height:width >= 1440 ? 900 : 844});
    const mock = await mockAPI(page, emptyState(), officialDigest);
    await page.goto(officialURL);
    await signIn(page);
    const nav = page.getByRole("navigation", {name:"CoWrite"});
    await expect(nav.getByText("CoWrite", {exact:true})).toBeVisible();
    await expect(nav.getByText("fixture-user1", {exact:true})).toBeVisible();
    const logout = nav.getByRole("button", {name:"나가기"});
    await expect(logout).toBeVisible();
    const bounds = await logout.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(24);
    expect(bounds?.width).toBeGreaterThanOrEqual(24);
    await expect(page.getByText(/초안 — 승인 전 문구|합성 테스트 동의문입니다/)).toHaveCount(0);
    const [summary, detailsAndAgreement] = officialText.split("\n\n## 자세한 연구 안내\n");
    const [details, agreement] = detailsAndAgreement.split("\n\n## 동의 확인\n");
    for (const section of summary.split("\n\n")) {
      const [heading, ...paragraph] = section.split("\n");
      await expect(page.getByRole("heading", {name:heading.slice(3), exact:true})).toBeVisible();
      await expect(page.getByText(paragraph.join("\n"), {exact:true})).toBeVisible();
    }
    await expect(page.getByRole("checkbox", {name:agreement.trim(), exact:true})).not.toBeChecked();
    await checkLayout(page);
    await capture(page, `approved-${width}-consent`);
    await page.getByText("자세한 연구 안내", {exact:true}).click();
    await expect(page.getByText(details, {exact:true})).toBeVisible();
    await checkLayout(page);
    if (width === 390) await capture(page, "approved-390-details");
    await agree(page);
    expect(mock.state.consent?.consent_text_sha256).toBe(officialDigest);
    await checkLayout(page);
    if (width === 390) await capture(page, "approved-390-choice");
    expect(mock.errors).toEqual([]);
  });
}

test("승인 빌드에서도 서버에 저장된 다른 해시는 차단", async ({ page }) => {
  const state = emptyState();
  state.consent = { consent_version: version, consent_text_sha256: "a".repeat(64), agreed_at: new Date().toISOString() };
  const mock = await mockAPI(page, state, officialDigest);
  await page.goto(officialURL);
  await signIn(page);
  await expect(page.getByRole("heading", { name: "아직 연구에 참여할 수 없어요" })).toBeVisible();
  expect(mock.calls).toEqual(["GET /me", "GET /participant/consent"]);
  expect(mock.errors).toEqual([]);
});

for (const [width, height, font] of [[1440, 900, 16], [844, 390, 16], [320, 720, 32]]) {
  test(`${width}×${height}, 루트 ${font}px에서 참여 화면과 튜토리얼 레이아웃`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const mock = await mockAPI(page);
    await page.goto(onboardingURL);
    if (font === 32) await page.addStyleTag({ content: "html { font-size: 32px !important; }" });
    await checkLayout(page);
    await signIn(page);
    await expect(page.getByRole("checkbox")).toBeVisible();
    await checkLayout(page);
    await agree(page);
    await checkLayout(page);
    await page.getByRole("radio", { name: "이어쓰기형 글쓰기" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("radio", { name: "이어쓰기형 글쓰기" })).toBeChecked();
    await page.getByRole("button", { name: "다음" }).click();
    const announcement = page.getByRole("status").filter({ hasText: /^안내 / });
    await expect(announcement).toHaveText("안내 1 / 6");
    await checkTextContrast(page);
    const next = page.getByRole("button", { name: "다음" });
    await expect(next).toBeVisible();
    if (font === 16) {
      const before = await next.boundingBox();
      const beforeY = await next.evaluate((button) => button.getBoundingClientRect().top + scrollY);
      expect(before?.height).toBeGreaterThanOrEqual(45);
      await next.click();
      await expect(announcement).toHaveText("안내 2 / 6");
      expect(await next.evaluate((button) => button.getBoundingClientRect().top + scrollY)).toBeCloseTo(beforeY, 0);
    }
    await checkLayout(page);
    expect(mock.errors).toEqual([]);
  });
}

test("계정 ID, 나가기, 다른 계정 동의 체크와 선택 초안 격리", async ({page}) => {
  const mock = await mockAPI(page);
  await page.goto(onboardingURL);
  await signIn(page);
  await expect(page.getByRole("navigation").getByText("fixture-user1")).toBeVisible();
  await agree(page);
  await page.getByRole("radio", {name:"이어쓰기형 글쓰기"}).check();
  await page.getByRole("button", {name:"나가기"}).click();
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("cowrite:onboarding-display:")))).toEqual([]);
  await signIn(page,"synthetic-other");
  await expect(page.getByRole("navigation").getByText("fixture-user2")).toBeVisible();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", {name:"나가기"}).click();
  await signIn(page);
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio", {name:"이어쓰기형 글쓰기"})).not.toBeChecked();
  await expect(page.getByRole("button", {name:"다음"})).toBeDisabled();
  expect(mock.state.consent).not.toBeNull();
  expect(mock.calls.filter(call => call === "PUT /participant/consent")).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

test("동일 문서의 persisted pageshow가 에디터 이동 잠금을 해제", async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  const mock = await mockAPI(page, emptyState(), officialDigest);
  await page.goto(officialURL);
  await signIn(page);
  await agree(page);
  await page.getByRole("radio", {name:methods["rubric-copyright"].name}).check();
  await page.getByRole("button", {name:"다음"}).click();
  for (let i = 0; i < 3; i++) await page.getByRole("button", {name:"다음"}).click();
  const original = structuredClone(mock.state);
  const editorURL = base.replace(":3017", ":3018") + "/v/chat/";
  let navigations = 0;
  // A 204 navigation retains the same Document and React refs, like BFCache restoration.
  await page.route(editorURL, route => {
    navigations++;
    return route.fulfill({status:204});
  });
  const start = page.getByRole("button", {name:"시작", exact:true});
  const request = () => page.waitForResponse(response => response.url() === editorURL && response.status() === 204, {timeout:10_000});
  const first = request();
  await start.click({noWaitAfter:true});
  await first;
  await expect(page).toHaveURL(officialURL);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted:false})));
  const duplicate = page.waitForRequest(editorURL, {timeout:700}).catch(() => null);
  await start.click({noWaitAfter:true});
  expect(await duplicate).toBeNull();
  expect(navigations).toBe(1);

  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted:true})));
  await expect(page.getByText(methods["rubric-copyright"].name, {exact:true})).toBeVisible();
  await expect(start).toBeEnabled();
  const restored = request();
  await start.click({noWaitAfter:true});
  await restored;
  await expect(page).toHaveURL(officialURL);
  expect(navigations).toBe(2);
  expect(mock.state).toEqual(original);
  expect(mock.calls.filter(call => call.startsWith("PUT "))).toEqual(["PUT /participant/consent", "PUT /participant/onboarding"]);
  await capture(page, "approved-390-pageshow");
  expect(mock.errors).toEqual([]);
});

test("나가기 전 시작한 동의 저장이 다른 계정 화면으로 반영되지 않는다", async ({page}) => {
  const mock = await mockAPI(page);
  let release!: () => void;
  mock.faults.holdConsent = new Promise(resolve => { release = resolve; });
  try {
    await page.goto(onboardingURL);
    await signIn(page);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", {name:"동의하고 계속"}).click();
    await expect.poll(() => mock.calls.includes("PUT /participant/consent")).toBe(true);
    await page.getByRole("button", {name:"나가기"}).click();
    await signIn(page,"synthetic-other");
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    release();
    await expect.poll(() => mock.state.consent !== null).toBe(true);
    await expect(page.getByRole("navigation").getByText("fixture-user2")).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(0);
    await expect(page.getByRole("checkbox")).not.toBeChecked();
  } finally {
    release();
  }
});

test("사용법에서 뒤로 가면 방식 선택으로, 단계마다 맨 위에서 테두리 없이 시작", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mock = await mockAPI(page);
  await page.goto(onboardingURL);
  await signIn(page);
  await agree(page);
  await expect(page.getByRole("radio")).toHaveCount(2);
  // The page moves focus to <main> for screen readers, without a visible ring (rehearsal 2026-11-30).
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("MAIN");
  expect(await page.locator("main").evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
  await page.getByRole("radio", { name: "이어쓰기형 글쓰기" }).check();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("heading", { name: "이렇게 사용해요" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  // Back returns to the method choice, not to the page before the onboarding.
  await page.goBack();
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page).toHaveURL(onboardingURL);
  await page.getByRole("radio", { name: "대화형 글쓰기" }).check();
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("heading", { name: "AI에게 요청하기" })).toBeVisible();
  expect(mock.state.onboarding?.chosen_variant).toBe("junhyun-review" satisfies OnboardingVariant);
  expect(mock.errors).toEqual([]);
});
