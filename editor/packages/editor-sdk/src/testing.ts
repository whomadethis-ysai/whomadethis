/**
 * Test helpers for variants (Playwright). Owned by the lead, like the rest of the SDK.
 *
 * Research rule 3: while writing, AI text and the writer's text must look the same.
 * `pnpm check` only reads the code, so a style can still slip through (for example opacity
 * on [data-suggestion-id]). This check looks at what the browser actually draws instead.
 */

/** The part of a Playwright `Page` this file needs (the SDK does not depend on Playwright). */
/**
 * Keys that move the caret to the start / end of the document in Chrome.
 * macOS uses Cmd+Up/Down; Linux and Windows (CI runs on Ubuntu) use Ctrl+Home/End.
 */
const IS_MAC = (globalThis as { process?: { platform?: string } }).process?.platform === "darwin";
export const DOC_START = IS_MAC ? "Meta+ArrowUp" : "Control+Home";
export const DOC_END = IS_MAC ? "Meta+ArrowDown" : "Control+End";

export interface PageLike {
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
}

/**
 * Next to the editor, draws the same spans the SDK renders for each kind of text (written,
 * AI, AI then edited, written after AI, marked as AI-influenced) and compares every style a
 * reader could see. Returns the differences in Korean; empty means AI text is not visible.
 */
export function provenanceStyleDiffs(page: PageLike): Promise<string[]> {
  return page.evaluate(() => {
    const editor = document.querySelector(".tiptap");
    if (!editor?.parentElement) return ["에디터(.tiptap)를 찾지 못했어요. 글쓰기 화면에서 불러 주세요."];

    // A copy of the editor element with the same classes and attributes, outside ProseMirror
    // (so nothing is recorded), placed where the same CSS rules apply.
    const probe = editor.cloneNode(false) as HTMLElement;
    probe.removeAttribute("contenteditable");
    probe.setAttribute("aria-hidden", "true");
    probe.style.position = "absolute";
    probe.style.left = "-10000px";
    const p = document.createElement("p");
    probe.append(p);
    editor.parentElement.append(probe);

    const span = (attrs: Record<string, string>, wrapInfluence = false): Element => {
      const s = document.createElement("span");
      s.setAttribute("data-prov", "");
      for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
      s.textContent = "가나다";
      if (!wrapInfluence) return p.appendChild(s);
      const w = document.createElement("span");
      w.setAttribute("data-influence", "");
      w.setAttribute("data-influence-id", "00000000-0000-4000-8000-000000000000");
      w.append(s);
      p.append(w);
      return s;
    };
    const id = "00000000-0000-4000-8000-000000000001";
    const base = span({ "data-origin": "human" });
    const kinds: [string, Element][] = [
      ["AI가 쓴 글", span({ "data-origin": "ai", "data-suggestion-id": id, "data-stage": "sentence" })],
      ["AI 글을 고친 글", span({ "data-origin": "ai", "data-suggestion-id": id, "data-stage": "revision", "data-edited": "true" })],
      ["AI 글 바로 뒤에 쓴 글", span({ "data-origin": "human", "data-after-ai": "true" })],
      ["'AI 영향'으로 표시한 글", span({ "data-origin": "human" }, true)],
    ];
    const PROPS = [
      "color", "background-color", "background-image", "opacity", "visibility", "filter", "mix-blend-mode",
      "font-family", "font-size", "font-weight", "font-style", "font-variant", "letter-spacing", "line-height",
      "text-decoration-line", "text-decoration-style", "text-decoration-color", "text-decoration-thickness",
      "text-underline-offset", "text-shadow", "text-transform", "-webkit-text-stroke-width",
      "-webkit-text-fill-color", "border-top-width", "border-bottom-width", "border-left-width",
      "border-right-width", "border-top-style", "border-bottom-style", "border-top-color", "border-bottom-color",
      "outline-style", "outline-width", "box-shadow", "padding-left", "padding-right", "margin-left",
      "margin-right", "vertical-align", "cursor",
    ];
    const look = (el: Element) => {
      // The influence wrapper counts too: its own styles show around the text.
      const own = getComputedStyle(el);
      const outer = el.parentElement?.hasAttribute("data-influence") ? getComputedStyle(el.parentElement) : null;
      const out: Record<string, string> = {};
      for (const prop of PROPS) {
        out[prop] = own.getPropertyValue(prop);
        if (outer) out[`(바깥) ${prop}`] = outer.getPropertyValue(prop);
      }
      for (const pseudo of ["::before", "::after"]) {
        out[pseudo] = getComputedStyle(el, pseudo).getPropertyValue("content");
        if (outer) out[`(바깥) ${pseudo}`] = getComputedStyle(el.parentElement!, pseudo).getPropertyValue("content");
      }
      return out;
    };
    const plain = look(base);
    const plainOuter: Record<string, string> = {};
    {
      // What a wrapper span without the influence attribute would look like (for the outer styles).
      const w = document.createElement("span");
      p.append(w);
      const cs = getComputedStyle(w);
      for (const prop of PROPS) plainOuter[`(바깥) ${prop}`] = cs.getPropertyValue(prop);
      for (const pseudo of ["::before", "::after"]) {
        plainOuter[`(바깥) ${pseudo}`] = getComputedStyle(w, pseudo).getPropertyValue("content");
      }
    }
    const diffs: string[] = [];
    for (const [name, el] of kinds) {
      const got = look(el);
      for (const [prop, value] of Object.entries(got)) {
        const want = prop.startsWith("(바깥)") ? plainOuter[prop] : plain[prop];
        if (value !== want) diffs.push(`${name}: ${prop}가 내 글과 달라요 (${value} ≠ ${want})`);
      }
    }
    probe.remove();
    return diffs;
  });
}

/**
 * Fails the test when AI text (or any other recorded origin) would look different while
 * writing. Call it on the writing screen. Variants approved to show provenance
 * (`PROVENANCE_VISIBLE` in scripts/check-rules.mjs) do not call it.
 */
export async function expectProvenanceHidden(page: PageLike): Promise<void> {
  const diffs = await provenanceStyleDiffs(page);
  if (diffs.length) {
    throw new Error(
      "[연구] 쓰는 화면에서 AI 글이 내 글과 다르게 보여요. 출처가 보이면 자기평가 연구가 깨져요.\n" +
        "globals.css 등에서 data-origin, data-suggestion-id, data-stage, data-edited, data-after-ai, " +
        "data-influence에 걸린 스타일을 지우세요. 우회하지 말고, 꼭 필요하면 팀장에게 물어보세요.\n" +
        diffs.map((d) => `  - ${d}`).join("\n"),
    );
  }
}

/**
 * Root AGENTS.md 7.6: every screen is drawn inside the Astryx theme, which the variant gets from
 * the SDK's `CowriteProviders` (in `app/providers.tsx`). Without it the SDK's shared UI loses its
 * look. Returns the problems in Korean; empty means the theme is there. Call it on the writing
 * screen. Not yet required in mock.spec.ts (decided when every variant has moved to Astryx).
 */
export function astryxThemeProblems(page: PageLike): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    if (!document.querySelector("[data-astryx-theme]")) {
      out.push("Astryx 테마([data-astryx-theme])가 없어요. app/providers.tsx에서 SDK <CowriteProviders>로 감싸세요.");
      return out;
    }
    for (const [sel, name] of [
      [".cw-sync", "저장 상태(SyncStatus)"],
      [".tiptap", "에디터 본문"],
    ] as const) {
      const el = document.querySelector(sel);
      if (!el) out.push(`${name}(${sel})을 찾지 못했어요. 글쓰기 화면에서 불러 주세요.`);
      else if (!el.closest("[data-astryx-theme]")) out.push(`${name}(${sel})이 Astryx 테마 밖에 그려져 있어요.`);
    }
    return out;
  });
}

/** Fails the test when the writing screen is not drawn inside the Astryx theme (see above). */
export async function expectAstryxTheme(page: PageLike): Promise<void> {
  const problems = await astryxThemeProblems(page);
  if (problems.length) {
    throw new Error("[디자인] 화면이 Astryx 테마 안에 있지 않아요.\n" + problems.map((p) => `  - ${p}`).join("\n"));
  }
}
