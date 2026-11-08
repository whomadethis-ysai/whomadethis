import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Inline review of an AI suggestion (SPEC 5.6 step 4): the characters that would be
 * removed are struck through in place, the new characters appear right after them,
 * and a decision bar sits below the paragraph. Nothing here changes the document.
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

function decisionBar(view: SuggestionView): HTMLElement {
  const bar = document.createElement("span");
  bar.className = "cw-review";
  bar.contentEditable = "false";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", `${view.label} 제안`);

  const title = document.createElement("span");
  title.className = "cw-review-label";
  title.textContent = `${view.label} 제안`;

  const accept = document.createElement("button");
  accept.type = "button";
  accept.className = "cw-btn cw-btn-ai cw-review-accept";
  accept.innerHTML = `바꾸기 <kbd>${ACCEPT_SHORTCUT}</kbd>`;
  accept.addEventListener("click", () => view.onAccept());

  const reject = document.createElement("button");
  reject.type = "button";
  reject.className = "cw-btn cw-review-reject";
  reject.innerHTML = "그대로 두기 <kbd>Esc</kbd>";
  reject.addEventListener("click", () => view.onReject());

  bar.append(title, accept, reject);
  return bar;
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
              Decoration.widget(end, () => decisionBar(view), {
                side: 1,
                key: `bar-${view.id}`,
                stopEvent: () => true,
                ignoreSelection: true,
              }),
            );
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});
