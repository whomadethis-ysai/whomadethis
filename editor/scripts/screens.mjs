/**
 * Screenshots of every screen of a variant in mock mode (lead-owned; compare before/after a UI change).
 *
 *   pnpm screens <variant> [<variant> ...] [--out <dir>]   # default out: editor/out/screens
 *   pnpm screens --all [--out <dir>]
 *
 * Writes <out>/<variant>/<nn>-<screen>-<width>.png at widths 1280 and 390.
 * Uses a mock server already on :3001 if it serves the variant; otherwise starts
 * `pnpm --filter <package> dev:mock` itself and stops it when done.
 * Steps a variant does not have (no 어휘 변경, no model picker, ...) are skipped with a note.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { variantMainPath } from "../packages/editor-sdk/build/buttons-env.mjs";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const variantsDir = join(editor, "variants");
const PORT = 3001;
const WIDTHS = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];
const STEP_TIMEOUT = 10_000;
const IS_MAC = process.platform === "darwin";
const DOC_START = IS_MAC ? "Meta+ArrowUp" : "Control+Home";
const DOC_END = IS_MAC ? "Meta+ArrowDown" : "Control+End";
/** Same text as the e2e helpers: 131 characters, enough to submit (120–200). */
const TEXT =
  "오늘은 친구와 함께 바닷가 마을로 짧은 여행을 떠났다. 아침 기차는 조용했고 창밖으로 논과 산이 천천히 지나갔다. " +
  "도착해서는 시장을 구경하고 따뜻한 국수를 먹었다. 저녁에는 방파제에 앉아 해가 지는 것을 오래 바라보았다.";
/** Fixed numbers so the same screen has the same file name in every variant and run. */
const NN = {
  login: 1,
  topic: 2,
  "writer-empty": 3,
  "writer-text": 4,
  suggestion: 5,
  "coauthor-candidates": 6,
  "hallmark-columns": 7,
  "model-picker": 8,
  "submit-ready": 9,
  pre: 10,
  "adoption-review": 11,
  results: 12,
  post: 13,
  done: 14,
};

// ---------- arguments ----------
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outRoot = resolve(outIdx >= 0 ? args[outIdx + 1] : join(editor, "out", "screens"));
const named = args.filter((a, i) => !a.startsWith("--") && (outIdx < 0 || i !== outIdx + 1));
const all = readdirSync(variantsDir).filter((v) => existsSync(join(variantsDir, v, "package.json")));
const variants = args.includes("--all") ? all : named;
if (!variants.length || variants.some((v) => !all.includes(v))) {
  console.error(`변형 이름을 적어 주세요(또는 --all). 있는 변형: ${all.join(", ")}`);
  process.exit(2);
}

const say = (msg) => console.log(`\x1b[1m[screens]\x1b[0m ${msg}`);

// ---------- mock server ----------
function listening(port) {
  return new Promise((ok) => {
    const s = connect({ port, host: "127.0.0.1" }, () => (s.end(), ok(true)));
    s.on("error", () => ok(false));
  });
}

async function serves(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Returns a stop function (no-op when an existing server was reused). */
async function ensureServer(variant, pkgName, base) {
  if (await listening(PORT)) {
    if (await serves(base)) {
      say(`:${PORT}에 이미 켜진 mock 서버를 씁니다 (${variant})`);
      return async () => {};
    }
    throw new Error(`:${PORT}에 다른 서버가 켜져 있고 ${base}를 열 수 없어요. 그 서버를 끄고 다시 돌려 주세요.`);
  }
  say(`pnpm --filter ${pkgName} dev:mock 시작`);
  const child = spawn("pnpm", ["--filter", pkgName, "dev:mock"], {
    cwd: editor,
    detached: true, // own process group, so the whole tree can be stopped
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
  const stop = async () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
    for (let i = 0; i < 50 && (await listening(PORT)); i++) await new Promise((r) => setTimeout(r, 200));
    if (await listening(PORT)) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
  };
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`dev:mock이 종료됐어요: ${err}`);
    if ((await listening(PORT)) && (await serves(base))) return stop;
    await new Promise((r) => setTimeout(r, 1000));
  }
  await stop();
  throw new Error(`dev:mock이 3분 안에 ${base}를 열지 못했어요: ${err}`);
}

// ---------- one viewport of one variant ----------
async function capture(browser, variant, base, labels, size, notes) {
  const { SCREEN, FIXED } = labels;
  const dir = join(outRoot, variant);
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({ viewport: size, locale: "ko-KR", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT);
  const w = size.width;
  const taken = [];
  const note = (screen, why) => notes.push(`${variant} @${w} ${screen}: ${why.split("\n")[0]}`);

  const settle = async () => {
    // Wait for the save status (when shown) so the indicator is stable, then for fonts.
    const sync = page.locator(".cw-sync");
    if (await sync.count()) await sync.filter({ hasText: /저장됨/ }).waitFor({ timeout: 8_000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await page.waitForTimeout(250);
  };
  const shot = async (screen) => {
    await settle();
    // Hide the Next.js dev indicator: it is not part of the variant's UI.
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
    const file = join(dir, `${String(NN[screen]).padStart(2, "0")}-${screen}-${w}.png`);
    await page.screenshot({ path: file, fullPage: true, animations: "disabled", caret: "hide" });
    taken.push(screen);
  };
  /** Runs one optional step; on failure records a note and returns false. */
  const step = async (screen, fn) => {
    try {
      await fn();
      return true;
    } catch (e) {
      note(screen, `건너뜀 — ${e.message}`);
      return false;
    }
  };
  const has = async (locator) => (await locator.count()) > 0;
  const editorEl = page.locator(".tiptap");
  const selectStart = async (n) => {
    await editorEl.click();
    await page.keyboard.press(DOC_START);
    for (let i = 0; i < n; i++) await page.keyboard.press("Shift+ArrowRight");
  };
  const toEnd = async () => {
    await editorEl.click();
    await page.keyboard.press(DOC_END);
  };

  try {
    // 01 login
    await page.goto(base);
    await page.getByLabel(SCREEN.tokenLabel).waitFor();
    await shot("login");

    // 02 topic
    await page.getByLabel(SCREEN.tokenLabel).fill("anything");
    await page.getByRole("button", { name: SCREEN.loginButton }).click();
    await page.getByRole("heading", { name: SCREEN.topicHeading }).waitFor();
    await shot("topic");

    // 03 writer, empty (junhyun-review asks for keywords and intent too)
    await page.getByLabel(SCREEN.topicLabel).fill("바닷가 여행");
    const extra = [
      ["키워드 (쉼표로 구분, 5개 내외)", "여행, 바다, 친구, 기차, 변화"],
      ["핵심 의도·입장", "여행의 작은 경험이 주는 의미를 전한다"],
    ];
    for (const [label, value] of extra) {
      const f = page.getByLabel(label);
      if (await has(f)) await f.fill(value);
    }
    await page.getByRole("button", { name: SCREEN.startButton }).click();
    await page.waitForFunction(() => document.querySelector(".tiptap")?.getAttribute("contenteditable") === "true");
    await shot("writer-empty");

    // 04 writer with text
    await editorEl.click();
    await page.keyboard.insertText(TEXT);
    await shot("writer-text");

    // 05 suggestion under review (selection button such as 어휘 변경), or a HaLLMark prompt card
    const vocab = SCREEN.vocabButton ? page.getByRole("button", { name: SCREEN.vocabButton }) : null;
    if (vocab && (await has(vocab))) {
      await step("suggestion", async () => {
        await selectStart(3);
        await vocab.click();
        await page.locator(".cw-diff-ins").waitFor();
        await shot("suggestion");
        // Accept it so the results screen has AI text.
        await page.getByRole("button", { name: FIXED.acceptButton }).click();
        await page.locator(".cw-review").waitFor({ state: "detached" });
      });
    } else if (SCREEN.paraphraseButton && SCREEN.cardsRegion) {
      await step("suggestion", async () => {
        const cards = page.getByRole("region", { name: SCREEN.cardsRegion }).getByRole("article");
        const before = await cards.count();
        await selectStart(3);
        await page.getByRole("button", { name: SCREEN.paraphraseButton, exact: true }).click();
        await cards.nth(before).waitFor();
        await shot("suggestion");
        await cards.first().getByRole("button", { name: SCREEN.replaceButton }).click();
        await page.locator('.tiptap span[data-origin="ai"]').first().waitFor();
      });
    } else {
      note("suggestion", "건너뜀 — 선택 버튼(어휘 변경 등)이 없는 변형");
    }

    // 06 CoAuthor candidates (Tab at the end of the text)
    if (SCREEN.candidateList) {
      await step("coauthor-candidates", async () => {
        await toEnd();
        await page.keyboard.press("Tab");
        const list = page.getByRole("listbox", { name: SCREEN.candidateList });
        await list.getByRole("option").first().waitFor();
        await shot("coauthor-candidates");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await list.waitFor({ state: "detached" });
      });
    }

    // 07 HaLLMark columns (editor, prompt cards, history views)
    if (SCREEN.viewsGroup) {
      await step("hallmark-columns", async () => {
        await page.getByRole("group", { name: SCREEN.viewsGroup }).waitFor();
        await shot("hallmark-columns");
      });
    }

    // 08 model picker open (pilot only; renders nothing when the list is empty)
    {
      const picker = page.getByRole("combobox", { name: "AI 모델" });
      if (await has(picker)) {
        await step("model-picker", async () => {
          if ((await picker.evaluate((e) => e.tagName)) === "SELECT") {
            // A native <select> opens an OS popup that screenshots cannot show: capture it focused.
            await picker.focus();
            await shot("model-picker");
            note("model-picker", "네이티브 <select>라 펼친 목록은 찍히지 않음(포커스 상태로 찍음)");
            return;
          }
          await picker.click();
          const option = page.locator('[role="listbox"] [role="option"]:visible').first();
          await option.waitFor();
          await shot("model-picker");
          await page.keyboard.press("Escape");
          await option.waitFor({ state: "detached" }).catch(() => {});
        });
      } else {
        note("model-picker", "건너뜀 — 'AI 모델' 선택칸이 없음");
      }
    }

    // 09 submit-ready
    const submit = page.getByRole("button", { name: SCREEN.submitButton, exact: true });
    await submit.waitFor();
    if (await submit.isDisabled()) note("submit-ready", "제출 버튼이 꺼져 있는 상태로 찍음");
    await submit.scrollIntoViewIfNeeded();
    await shot("submit-ready");

    // 10 PRE, no value yet
    await submit.click();
    await page.getByRole("heading", { name: SCREEN.preHeading }).waitFor();
    await shot("pre");
    await page.getByLabel(FIXED.ratingNumber(SCREEN.preRating)).fill("80");
    await page.getByLabel(SCREEN.preReason).fill("대부분 직접 썼다");
    await page.getByRole("button", { name: SCREEN.preDone }).click();

    // 11 adoption review (junhyun-review) before the results
    const results = page.getByRole("heading", { name: FIXED.resultsTitle });
    const review = page.getByRole("region", { name: "채택도 사후 평가" });
    await Promise.race([results.waitFor(), review.waitFor()]).catch(() => {});
    if (await has(review)) {
      await step("adoption-review", async () => {
        await shot("adoption-review");
        const stages = review.getByRole("navigation").getByRole("button");
        const n = await stages.count();
        for (let i = 0; i < Math.max(n, 1); i++) {
          if (n) await stages.nth(i).click();
          for (const f of await review.getByRole("group", { name: "AI 제안 채택도" }).getByRole("combobox").all())
            await f.selectOption("3");
          await review.getByLabel("이렇게 판단한 이유").fill("내 의도를 유지하면서 제안을 일부 받아들였다");
          await review.getByRole("button", { name: "단계 평가 저장" }).click();
          await review.getByRole("heading", { name: "이 단계의 평가를 저장했어요" }).waitFor();
        }
        await review.getByRole("button", { name: "모든 평가를 마치고 결과 보기" }).click();
      });
    }

    // 12 results
    await results.waitFor();
    await shot("results");

    // 13 POST
    await page.getByRole("button", { name: SCREEN.reassessButton }).click();
    await page.getByText(SCREEN.postUnchanged, { exact: true }).waitFor();
    await shot("post");

    // 14 done
    await page.getByText(SCREEN.postUnchanged, { exact: true }).click();
    await page.getByLabel(FIXED.ratingNumber(SCREEN.postRating)).fill("75");
    await page.getByLabel(SCREEN.postReason).fill("결과가 비슷했다");
    await page.getByRole("button", { name: SCREEN.postSubmit, exact: true }).click();
    await page.getByRole("heading", { name: SCREEN.doneHeading }).waitFor();
    await shot("done");
  } catch (e) {
    note("flow", `중단 — ${e.message}`);
    await page
      .screenshot({ path: join(dir, `99-error-${w}.png`), fullPage: true })
      .catch(() => {});
  } finally {
    await context.close();
  }
  return taken;
}

// ---------- main ----------
const notes = [];
const summary = [];
let failed = false;
for (const variant of variants) {
  const vdir = join(variantsDir, variant);
  const pkgName = JSON.parse(readFileSync(join(vdir, "package.json"), "utf8")).name;
  const base = `http://localhost:${PORT}${variantMainPath(variant)}/`;
  // Labels are TypeScript; Node 24 strips the types on import.
  const labels = await import(pathToFileURL(join(vdir, "e2e", "labels.ts")).href);
  // The variant's own Playwright (same version the e2e uses).
  const { chromium } = createRequire(join(vdir, "package.json"))("@playwright/test");

  let stop = async () => {};
  try {
    stop = await ensureServer(variant, pkgName, base);
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      for (const size of WIDTHS) {
        const taken = await capture(browser, variant, base, labels, size, notes);
        summary.push(`${variant} @${size.width}: ${taken.length}장 — ${taken.join(", ")}`);
      }
    } finally {
      await browser.close();
    }
  } catch (e) {
    failed = true;
    notes.push(`${variant}: ${e.message}`);
  } finally {
    await stop();
  }
}

say(`저장 위치: ${outRoot}`);
for (const s of summary) console.log(`  ${s}`);
if (notes.length) {
  say("메모");
  for (const n of notes) console.log(`  - ${n}`);
}
process.exit(failed ? 1 : 0);
