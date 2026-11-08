import { Mark, mergeAttributes } from "@tiptap/core";
import type { MarkType, Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Stage } from "./types";

/** Meta key on transactions made by the SDK itself (AI accept, outline copy, internal paste). */
export const COWRITE_META = "cowrite";

export interface ProvAttrs {
  origin: "human" | "ai";
  suggestion_id: string | null;
  stage: Stage | null;
  edited: boolean;
  after_ai: boolean;
}

export const HUMAN: ProvAttrs = {
  origin: "human",
  suggestion_id: null,
  stage: null,
  edited: false,
  after_ai: false,
};

const humanProvKey = new PluginKey("cowrite-human-prov");

function sameAttrs(a: Record<string, unknown>, b: ProvAttrs): boolean {
  return (Object.keys(b) as (keyof ProvAttrs)[]).every((k) => a[k] === b[k]);
}

interface Changes {
  /** Ranges the user inserted, in final-document positions. */
  inserted: [number, number][];
  /** Positions where the user deleted text, in final-document positions. */
  deletedAt: number[];
}

function collectChanges(transactions: readonly Transaction[]): Changes {
  let inserted: [number, number][] = [];
  let deletedAt: number[] = [];
  for (const tr of transactions) {
    const skip =
      !tr.docChanged ||
      tr.getMeta(COWRITE_META) ||
      tr.getMeta(humanProvKey) ||
      isHistoryTransaction(tr); // undo/redo restores the marks it had (SPEC 7.5 cases 7, 10)
    // Earlier results move with this transaction's changes.
    inserted = inserted.map(([a, b]) => [tr.mapping.map(a, -1), tr.mapping.map(b, 1)]);
    deletedAt = deletedAt.map((p) => tr.mapping.map(p));
    if (skip) continue;
    tr.steps.forEach((step, i) => {
      const rest = tr.mapping.slice(i + 1);
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        if (newEnd > newStart) inserted.push([rest.map(newStart, -1), rest.map(newEnd, 1)]);
        else if (oldEnd > oldStart) deletedAt.push(rest.map(newStart));
      });
    });
  }
  return { inserted: inserted.filter(([a, b]) => b > a), deletedAt };
}

/** suggestion_id of AI text directly before (side -1) or after (side 1) a position. */
function aiIdNear(doc: PMNode, type: MarkType, pos: number, side: -1 | 1): string | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  const node = side < 0 ? $pos.nodeBefore : $pos.nodeAfter;
  if (!node?.isText) return null;
  const mark = type.isInSet(node.marks);
  return mark?.attrs.origin === "ai" ? (mark.attrs.suggestion_id as string) : null;
}

/**
 * Keeps the provenance rules of SPEC 7.5 for the user's own edits:
 * - typed text is always `origin: human` (even inside an AI span, where ProseMirror
 *   would otherwise copy the AI mark), with `after_ai: true` when it touches AI text;
 * - an AI span the user typed into or deleted from gets `edited: true`.
 * The fix-up runs as an appended transaction, so its mark steps are recorded in the
 * same event as the edit that caused them and replay reproduces the marks.
 */
function humanProvenancePlugin(type: MarkType) {
  return new Plugin({
    key: humanProvKey,
    appendTransaction(transactions, _old, state: EditorState) {
      const { inserted, deletedAt } = collectChanges(transactions);
      if (inserted.length === 0 && deletedAt.length === 0) return null;
      const doc = state.doc;
      const size = doc.content.size;
      const tr = state.tr;
      const editedIds = new Set<string>();

      const humanRanges: [number, number, boolean][] = [];
      for (const [rawFrom, rawTo] of inserted) {
        const from = Math.max(0, rawFrom);
        const to = Math.min(size, rawTo);
        const touching = new Set<string>();
        for (const id of [aiIdNear(doc, type, from, -1), aiIdNear(doc, type, to, 1)]) {
          if (id) touching.add(id);
        }
        doc.nodesBetween(from, to, (node) => {
          const m = node.isText ? type.isInSet(node.marks) : null;
          if (m?.attrs.origin === "ai" && m.attrs.suggestion_id) touching.add(m.attrs.suggestion_id);
        });
        touching.forEach((id) => editedIds.add(id));
        humanRanges.push([from, to, touching.size > 0]);
      }

      for (const pos of deletedAt) {
        for (const id of [aiIdNear(doc, type, pos, -1), aiIdNear(doc, type, pos, 1)]) {
          if (id) editedIds.add(id);
        }
      }

      if (editedIds.size > 0) {
        doc.descendants((node, pos) => {
          if (!node.isText) return;
          const m = type.isInSet(node.marks);
          if (!m || m.attrs.origin !== "ai" || m.attrs.edited) return;
          if (!editedIds.has(m.attrs.suggestion_id)) return;
          const end = pos + node.nodeSize;
          tr.removeMark(pos, end, type);
          tr.addMark(pos, end, type.create({ ...m.attrs, edited: true }));
        });
      }

      // Human marks go last so they win over the edited-span update above.
      for (const [from, to, afterAi] of humanRanges) {
        const want: ProvAttrs = { ...HUMAN, after_ai: afterAi };
        doc.nodesBetween(from, to, (node: PMNode, pos: number) => {
          if (!node.isText) return;
          const start = Math.max(from, pos);
          const end = Math.min(to, pos + node.nodeSize);
          const current = type.isInSet(node.marks);
          if (current && sameAttrs(current.attrs, want) && !editedIds.has(current.attrs.suggestion_id)) return;
          tr.removeMark(start, end, type);
          tr.addMark(start, end, type.create(want));
        });
      }

      if (!tr.docChanged) return null;
      tr.setMeta(humanProvKey, true);
      return tr;
    },
  });
}

/** Provenance mark on every character (shared contract, SPEC 7.5). */
export const Prov = Mark.create({
  name: "prov",
  // Typed text inherits the mark before it, so plain typing after human text needs no
  // extra mark step. Text typed next to AI text inherits the AI mark and the plugin
  // above turns it into human + after_ai.
  inclusive: true,
  excludes: "prov",

  addAttributes() {
    return {
      origin: {
        default: "human",
        parseHTML: (el) => el.getAttribute("data-origin"),
        renderHTML: (attrs) => ({ "data-origin": attrs.origin }),
      },
      suggestion_id: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-suggestion-id"),
        renderHTML: (attrs) =>
          attrs.suggestion_id ? { "data-suggestion-id": attrs.suggestion_id } : {},
      },
      stage: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-stage"),
        renderHTML: (attrs) => (attrs.stage ? { "data-stage": attrs.stage } : {}),
      },
      edited: {
        default: false,
        parseHTML: (el) => el.getAttribute("data-edited") === "true",
        renderHTML: (attrs) => (attrs.edited ? { "data-edited": "true" } : {}),
      },
      after_ai: {
        default: false,
        parseHTML: (el) => el.getAttribute("data-after-ai") === "true",
        renderHTML: (attrs) => (attrs.after_ai ? { "data-after-ai": "true" } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-prov]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-prov": "" }, HTMLAttributes), 0];
  },

  addProseMirrorPlugins() {
    return [humanProvenancePlugin(this.type)];
  },
});

/**
 * The writer's own "AI-influenced" label (HaLLMark, Hoque et al. CHI 2024). Separate from
 * `prov`: the recorded origin never changes, this only says what the writer marked. It may
 * name the AI request the text was influenced by. Not inclusive, so typing at its edges
 * does not extend it. Added and removed only by the SDK (`label_mark` events).
 */
export const Influence = Mark.create({
  name: "influence",
  inclusive: false,

  addAttributes() {
    return {
      suggestion_id: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-influence-id"),
        renderHTML: (attrs) => (attrs.suggestion_id ? { "data-influence-id": attrs.suggestion_id } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-influence]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-influence": "" }, HTMLAttributes), 0];
  },
});
