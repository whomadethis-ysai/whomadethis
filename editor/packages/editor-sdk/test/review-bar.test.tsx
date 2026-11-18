// @vitest-environment jsdom
/**
 * Lifecycle of the review bar portal (suggestion.ts + ui/review-bar.tsx). The bar takes focus and
 * clears the selection when it mounts, so a remount while the same suggestion is shown would
 * steal the writer's input. This renders the real editor inside <CowriteProviders> and checks:
 * same suggestion id -> same bar node across transactions; gone -> no portal left behind;
 * shown again -> the buttons call the newest callbacks.
 */
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuggestionReview, type SuggestionView, suggestionKey } from "../src/suggestion";
import { CowriteProviders } from "../src/ui/providers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let editor: Editor;

function show(view: SuggestionView | null) {
  act(() => {
    editor.view.dispatch(editor.state.tr.setMeta(suggestionKey, view));
  });
}

function view(id: string, onAccept = vi.fn(), onReject = vi.fn()): SuggestionView {
  return { id, delFrom: 1, delTo: 6, insert: "안녕", label: "어휘 변경", onAccept, onReject };
}

/** Lets ReactRenderer's queued portal updates (microtasks) reach the DOM. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(async () => {
  // jsdom has no layout; ProseMirror asks for rects when scrolling the selection into view.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({ extensions: [StarterKit, SuggestionReview], content: "<p>hello world</p>" });
  root = createRoot(host);
  act(() => {
    root.render(createElement(CowriteProviders, null, createElement(EditorContent, { editor })));
  });
  await flush();
});

afterEach(() => {
  act(() => root.unmount());
  editor.destroy();
  host.remove();
});

describe("review bar portal", () => {
  it("keeps one bar per suggestion id across transactions, with focus on 바꾸기", async () => {
    show(view("s1"));
    await flush();
    const bar = host.querySelector(".cw-review");
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("role")).toBe("group");
    expect(bar?.getAttribute("aria-label")).toBe("어휘 변경 제안");
    const accept = bar?.querySelector<HTMLButtonElement>(".cw-review-accept");
    expect(accept?.textContent).toContain("바꾸기");
    expect(document.activeElement).toBe(accept);

    // Transactions that leave the document alone (selection moves) keep the same bar.
    for (const pos of [1, 3, 5]) {
      act(() => {
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
      });
      await flush();
    }
    expect(host.querySelector(".cw-review")).toBe(bar);
    expect(bar?.querySelector(".cw-review-accept")).toBe(accept);

    // Both buttons are Tab stops (no roving tabindex).
    const reject = bar?.querySelector<HTMLButtonElement>(".cw-review-reject");
    expect(accept?.tabIndex).toBe(0);
    expect(reject?.tabIndex).toBe(0);
  });

  it("removes the portal when the suggestion leaves", async () => {
    show(view("s1"));
    await flush();
    expect(host.querySelector(".cw-review")).not.toBeNull();
    show(null);
    await flush();
    expect(host.querySelector(".cw-review")).toBeNull();
    expect(host.querySelector(".cw-review-accept")).toBeNull();
    // ReactRenderer.destroy() removed the portal from EditorContent's registry.
    const registry = (editor as unknown as { contentComponent?: { getSnapshot(): Record<string, unknown> } })
      .contentComponent;
    expect(Object.keys(registry?.getSnapshot() ?? {})).toEqual([]);
  });

  it("calls the newest callbacks when the same id is shown again", async () => {
    const first = view("s1");
    show(first);
    await flush();
    const newer = view("s1");
    show(newer);
    await flush();
    act(() => host.querySelector<HTMLButtonElement>(".cw-review-accept")?.click());
    expect(first.onAccept).not.toHaveBeenCalled();
    expect(newer.onAccept).toHaveBeenCalledTimes(1);
    act(() => host.querySelector<HTMLButtonElement>(".cw-review-reject")?.click());
    expect(newer.onReject).toHaveBeenCalledTimes(1);
  });
});
