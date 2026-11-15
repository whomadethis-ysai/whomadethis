/** Presentation-only over-limit highlights; never changes document, marks, provenance or replay steps. */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Count Unicode code points of text nodes (spaces included, paragraph breaks excluded),
 * exactly as SDK charCount and backend doc_char_count. ProseMirror positions are UTF-16
 * code units; compute the crossing offset from the actual string, not the code-point index.
 */
export function overflowDecorations(doc: PMNode, maxChars: number): DecorationSet {
  const decorations: Decoration[] = [];
  let seen = 0;
  doc.descendants((node, position) => {
    if (!node.isText) return;
    const characters = Array.from(node.text ?? "");
    if (seen + characters.length > maxChars) {
      const first = Math.max(0, maxChars - seen);
      const from = position + characters.slice(0, first).join("").length;
      const to = position + node.nodeSize;
      if (from < to) decorations.push(Decoration.inline(from, to, { class: "cw-overflow-text" }));
    }
    seen += characters.length;
  });
  return DecorationSet.create(doc, decorations);
}

/** Opt-in, source-neutral visual feedback. 0 extra steps and 0 persisted attributes. */
export function overflowHighlightExtension(maxChars: number) {
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new Error("invalid overflow threshold");
  return Extension.create({
    name: "cowriteOverflowHighlight",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("cowrite-overflow-highlight"),
          props: { decorations: (state) => overflowDecorations(state.doc, maxChars) },
        }),
      ];
    },
  });
}
