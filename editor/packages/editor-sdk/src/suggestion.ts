import { type Editor, Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ReactRenderer } from "@tiptap/react";
import { ReviewBar, type ReviewBarProps } from "./ui/review-bar";

/**
 * Inline review of an AI suggestion (SPEC 5.6 step 4): the characters that would be
 * removed are struck through in place, the new characters appear right after them,
 * and a decision bar (Astryx, see ui/review-bar.tsx) sits below the paragraph.
 * Nothing here changes the document.
 */
export interface SuggestionView {
  /** suggestion_id; widget DOM is rebuilt when it changes. */
  id: string;
  /** Range that would be removed (may be empty for a pure insertion). */
  delFrom: number;
  delTo: number;
  /** Text that would be inserted at delTo ("\n" = paragraph break). */
  insert: string;
  /** Button label, e.g. "어휘 변경". */
  label: string;
  onAccept(): void;
  onReject(): void;
}

export const suggestionKey = new PluginKey<SuggestionView | null>("cowrite-suggestion");

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const ACCEPT_SHORTCUT = isMac ? "⌘↵" : "Ctrl+Enter";

/** Mounted review bars by their slot span, so the widget's `destroy` can unmount them. */
const renderers = new WeakMap<Node, ReactRenderer>();

/**
 * The decision bar's place: an empty span named like the group (FIXED reviewGroup). The bar
 * itself is the Astryx <ReviewBar>, rendered into this span by Tiptap's <EditorContent> through a
 * React portal (ReactRenderer), so it shares the variant's Theme context. The widget is keyed by
 * suggestion id, so ProseMirror keeps this span (and the mounted bar, and its focus) across
 * transactions; `destroy` unmounts the bar when the suggestion leaves.
 */
function barSlot(editor: Editor, view: SuggestionView): HTMLElement {
  // Read the current callbacks at click time: the same suggestion can be shown again with newer ones.
  const current = () => suggestionKey.getState(editor.state);
  const renderer = new ReactRenderer(ReviewBar, {
    editor,
    as: "span",
    className: "cw-review",
    props: {
      label: view.label,
      onAccept: () => current()?.onAccept(),
      onReject: () => current()?.onReject(),
    } satisfies ReviewBarProps,
  });
  const slot = renderer.element as HTMLElement;
  slot.contentEditable = "false";
  slot.setAttribute("role", "group");
  slot.setAttribute("aria-label", `${view.label} 제안`);
  renderers.set(slot, renderer);
  return slot;
}

function insertedText(text: string): HTMLElement {
  const ins = document.createElement("ins");
  ins.className = "cw-diff-ins";
  ins.textContent = text;
  return ins;
}

export const SuggestionReview = Extension.create({
  name: "cowriteSuggestionReview",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<SuggestionView | null>({
        key: suggestionKey,
        state: {
          init: () => null,
          apply(tr, value) {
            const meta = tr.getMeta(suggestionKey);
            if (meta !== undefined) return meta as SuggestionView | null;
            return tr.docChanged ? null : value;
          },
        },
        props: {
          decorations(state) {
            const view = suggestionKey.getState(state);
            if (!view) return null;
            const decos: Decoration[] = [];
            if (view.delTo > view.delFrom) {
              decos.push(Decoration.inline(view.delFrom, view.delTo, { class: "cw-diff-del", nodeName: "del" }));
            }
            if (view.insert) {
              decos.push(Decoration.widget(view.delTo, () => insertedText(view.insert), { side: 1, key: `ins-${view.id}` }));
            }
            const end = state.doc.resolve(view.delTo).end();
            decos.push(
              Decoration.widget(end, () => barSlot(editor, view), {
                side: 1,
                key: `bar-${view.id}`,
                // ProseMirror must not take the bar's clicks, keys or focus as editing.
                stopEvent: () => true,
                ignoreSelection: true,
                destroy: (node) => {
                  renderers.get(node)?.destroy();
                  renderers.delete(node);
                },
              }),
            );
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});
