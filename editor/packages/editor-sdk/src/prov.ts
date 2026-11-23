import { Mark, mergeAttributes } from "@tiptap/core";
import { Mark as PMMark, type MarkType, type Node as PMNode } from "@tiptap/pm/model";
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

/** Marks a trimmed (unchanged) part had before the step, in final-document positions. */
interface Restore {
  from: number;
  to: number;
  marks: readonly PMMark[];
}

interface Changes {
  /** Ranges the user typed (the changed middle of each step), in final-document positions. */
  inserted: [number, number][];
  /** Where AI text of a suggestion was changed: [final position, suggestion_id]. */
  hits: [number, string][];
  /** Unchanged parts of a replaced range: they keep the old document's marks. */
  restore: Restore[];
  /** Pasted ranges: they keep their own marks and are not "remaining" AI text. */
  pasted: [number, number][];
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

function aiIdsIn(doc: PMNode, type: MarkType, from: number, to: number): Set<string> {
  const ids = new Set<string>();
  if (to <= from) return ids;
  doc.nodesBetween(from, to, (node) => {
    const m = node.isText ? type.isInSet(node.marks) : null;
    if (m?.attrs.origin === "ai" && m.attrs.suggestion_id) ids.add(m.attrs.suggestion_id as string);
  });
  return ids;
}

function hasText(doc: PMNode, from: number, to: number): boolean {
  let found = false;
  if (to > from)
    doc.nodesBetween(from, to, (node) => {
      if (node.isText) found = true;
      return !found;
    });
  return found;
}

/** Text of an inline range inside one textblock (one character per inline leaf), else null. */
function inlineText(doc: PMNode, from: number, to: number): string | null {
  const $from = doc.resolve(from);
  if (!$from.parent.isTextblock || to > $from.end()) return null;
  return doc.textBetween(from, to, "", "￼");
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Length of the common start and end of the old and new text of a replace (UTF-16 units,
 * the same units as document positions), not splitting a surrogate pair.
 *
 * When the change is a pure insert or delete next to the same characters (a composing
 * syllable `바` re-read away next to an AI `바`), several places fit equally well. Then the
 * one at the writer's cursor before the change (`pref`, an offset into the old text) wins:
 * a deletion that ends there (Backspace, an IME composition going away), else one that
 * starts there, else the place nearest to it; an insertion at the cursor.
 */
function commonParts(oldText: string, newText: string, pref: number): { pre: number; suf: number } {
  const lo = oldText.length;
  const ln = newText.length;
  const min = Math.min(lo, ln);
  let pre = 0;
  while (pre < min && oldText.charCodeAt(pre) === newText.charCodeAt(pre)) pre++;
  let suf = 0;
  while (suf < min && oldText.charCodeAt(lo - 1 - suf) === newText.charCodeAt(ln - 1 - suf)) suf++;
  if (pre + suf > min) {
    // Every k in [min - suf, pre] splits the texts into a common start k, a common end
    // min - k and a changed middle of |lo - ln| characters in the longer text.
    const low = min - suf;
    const fits = (k: number) => k >= low && k <= pre;
    const near = (k: number) => Math.max(low, Math.min(pre, k));
    const d = Math.abs(lo - ln);
    let k = lo > ln ? (fits(pref - d) ? pref - d : fits(pref) ? pref : near(pref - d)) : near(pref);
    if (k > 0 && k < min && isHigh(oldText.charCodeAt(k - 1))) k = fits(k - 1) ? k - 1 : k + 1;
    return { pre: k, suf: min - k };
  }
  if (pre > 0 && pre < min && isHigh(oldText.charCodeAt(pre - 1))) pre--;
  suf = Math.min(suf, min - pre);
  if (suf > 0 && suf < min - pre && isLow(oldText.charCodeAt(lo - suf))) suf--;
  return { pre, suf };
}

function collectChanges(transactions: readonly Transaction[], type: MarkType, oldState: EditorState): Changes {
  // The writer's cursor before each transaction: it places an ambiguous change (commonParts).
  let cursor = oldState.selection.head;
  let inserted: [number, number][] = [];
  let hits: [number, string][] = [];
  let restore: Restore[] = [];
  let pasted: [number, number][] = [];
  for (const tr of transactions) {
    const meta = tr.getMeta(COWRITE_META) as { type?: string } | undefined;
    const paste = meta?.type === "paste_internal";
    const skip =
      !tr.docChanged ||
      (meta && !paste) || // AI accept, card insert, AI-influence label: the SDK set the marks
      tr.getMeta(humanProvKey) ||
      isHistoryTransaction(tr); // undo/redo restores the marks it had (SPEC 7.5 cases 7, 10)
    // Earlier results move with this transaction's changes.
    const m = tr.mapping;
    inserted = inserted.map(([a, b]) => [m.map(a, -1), m.map(b, 1)]);
    hits = hits.map(([p, id]) => [m.map(p), id]);
    restore = restore.map((r) => ({ ...r, from: m.map(r.from, 1), to: m.map(r.to, -1) }));
    pasted = pasted.map(([a, b]) => [m.map(a, 1), m.map(b, -1)]);
    const cursorBefore = cursor;
    cursor = tr.selection.head;
    if (skip) continue;
    tr.steps.forEach((step, i) => {
      const before = tr.docs[i];
      const after = i + 1 < tr.docs.length ? tr.docs[i + 1] : tr.doc;
      const rest = tr.mapping.slice(i + 1);
      const pref = tr.mapping.slice(0, i).map(cursorBefore);
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        // What actually changed: a replace that re-writes characters it already had (the
        // browser re-reading a composing IME node, or typing over a character with the same
        // one) changes only the middle. Overwriting with identical characters is no change.
        let pre = 0;
        let suf = 0;
        if (!paste && oldEnd > oldStart && newEnd > newStart) {
          const oldText = inlineText(before, oldStart, oldEnd);
          const newText = inlineText(after, newStart, newEnd);
          if (oldText !== null && newText !== null) ({ pre, suf } = commonParts(oldText, newText, pref - oldStart));
        }
        // The unchanged parts keep the old document's marks (a DOM re-read may carry stale ones).
        const keepOld = (oldFrom: number, oldTo: number, shift: number) => {
          before.nodesBetween(oldFrom, oldTo, (node, pos) => {
            if (!node.isInline) return;
            const a = Math.max(oldFrom, pos) + shift;
            const b = Math.min(oldTo, pos + node.nodeSize) + shift;
            restore.push({ from: rest.map(a, 1), to: rest.map(b, -1), marks: node.marks });
          });
        };
        if (pre > 0) keepOld(oldStart, oldStart + pre, newStart - oldStart);
        if (suf > 0) keepOld(oldEnd - suf, oldEnd, newEnd - oldEnd);
        const oldFrom = oldStart + pre;
        const oldTo = oldEnd - suf;
        const newFrom = newStart + pre;
        const newTo = newEnd - suf;
        const at: [number, number] = [rest.map(newFrom, -1), rest.map(newTo, 1)];
        // AI characters deleted or typed over: that AI text was changed.
        for (const id of aiIdsIn(before, type, oldFrom, oldTo)) hits.push([at[0], id], [at[1], id]);
        if (newTo > newFrom) {
          if (paste) pasted.push([rest.map(newFrom, 1), rest.map(newTo, -1)]);
          else inserted.push(at);
          // Characters (not only a paragraph break) put strictly inside one suggestion's text.
          // Only a pure insert: typing over the writer's own text between two cards of one
          // answer changes no AI character (AI characters typed over are counted above).
          const left = oldTo === oldFrom ? aiIdNear(before, type, oldFrom, -1) : null;
          if (left && left === aiIdNear(before, type, oldTo, 1) && hasText(after, newFrom, newTo)) {
            hits.push([at[0], left], [at[1], left]);
          }
        }
      });
    });
  }
  return {
    inserted: inserted.filter(([a, b]) => b > a),
    hits,
    restore: restore.filter((r) => r.to > r.from),
    pasted: pasted.filter(([a, b]) => b > a),
  };
}

/** Replace the marks of [from, to) in `tr` with `marks` where they differ. */
function setMarks(tr: Transaction, from: number, to: number, marks: readonly PMMark[]) {
  const doc = tr.doc;
  const ops: [number, number, readonly PMMark[]][] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline || PMMark.sameSet(node.marks, marks)) return;
    ops.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize), node.marks]);
  });
  for (const [a, b, current] of ops) {
    for (const m of current) if (!m.isInSet(marks)) tr.removeMark(a, b, m);
    for (const m of marks) if (!m.isInSet(current)) tr.addMark(a, b, m);
  }
}

/**
 * The contiguous runs of `id` in the textblock around `pos` that touch `pos`. Pasted ranges
 * break runs (they are not the remaining text of the suggestion).
 */
function runsAt(doc: PMNode, type: MarkType, pos: number, id: string, pasted: [number, number][]): [number, number][] {
  const $pos = doc.resolve(Math.max(0, Math.min(doc.content.size, pos)));
  const block = $pos.parent;
  if (!block.isTextblock) return [];
  const start = $pos.start();
  const cuts = new Set<number>();
  for (const [a, b] of pasted) cuts.add(a).add(b);
  const runs: { from: number; to: number; id: string | null }[] = [];
  block.forEach((child, offset) => {
    const m = child.isText ? type.isInSet(child.marks) : null;
    const childId = m?.attrs.origin === "ai" ? (m.attrs.suggestion_id as string) : null;
    const from = start + offset;
    const end = from + child.nodeSize;
    const points = [from, ...[...cuts].filter((c) => c > from && c < end).sort((x, y) => x - y), end];
    for (let k = 0; k + 1 < points.length; k++) {
      const [a, b] = [points[k], points[k + 1]];
      const inPaste = pasted.some(([pa, pb]) => a >= pa && b <= pb);
      const segId = inPaste ? null : childId;
      const last = runs[runs.length - 1];
      if (last && last.id === segId && last.to === a) last.to = b;
      else runs.push({ from: a, to: b, id: segId });
    }
  });
  return runs.filter((r) => r.id === id && r.from <= pos && pos <= r.to).map((r) => [r.from, r.to]);
}

/**
 * Keeps the provenance rules of SPEC 7.5 for the user's own edits:
 * - typed text is always `origin: human` (even inside an AI span, where ProseMirror
 *   would otherwise copy the AI mark), with `after_ai: true` when it touches AI text;
 * - only what a step actually changed counts: a replace's characters that stay the same
 *   (common start and end, e.g. the browser re-reading a composing Korean IME text node)
 *   keep their old marks, so overwriting with identical characters is no change. When
 *   repeated characters make the place of an insert or delete ambiguous, the writer's
 *   cursor decides (a composing syllable that goes away is the one before the cursor);
 * - AI text gets `edited: true` only when its characters changed: AI characters deleted or
 *   typed over (also by a paste over them), or characters inserted (also pasted, with
 *   nothing selected) strictly between two characters of the same suggestion. Typing at an
 *   edge of AI text, a paragraph break, typing over the writer's own text between two cards
 *   of one answer, or deleting the writer's own text next to AI text does not mark it;
 * - `edited` goes to the contiguous run of that suggestion at that place in the same
 *   paragraph, not to every span of the suggestion in the document.
 * The fix-up runs as an appended transaction, so its mark steps are recorded in the
 * same event as the edit that caused them and replay reproduces the marks.
 */
function humanProvenancePlugin(type: MarkType) {
  return new Plugin({
    key: humanProvKey,
    appendTransaction(transactions, oldState: EditorState, state: EditorState) {
      const { inserted, hits, restore, pasted } = collectChanges(transactions, type, oldState);
      if (inserted.length === 0 && hits.length === 0 && restore.length === 0) return null;
      const size = state.doc.content.size;
      const clamp = (p: number) => Math.max(0, Math.min(size, p));
      const tr = state.tr;

      for (const r of restore) setMarks(tr, clamp(r.from), clamp(r.to), r.marks);

      // Edited runs, on the document with the old marks back.
      const flag: [number, number][] = [];
      const seen = new Set<string>();
      for (const [pos, id] of hits) {
        for (const run of runsAt(tr.doc, type, clamp(pos), id, pasted)) {
          const key = `${run[0]}:${run[1]}`;
          if (!seen.has(key)) seen.add(key), flag.push(run);
        }
      }
      for (const [from, to] of flag) {
        const ops: [number, number, PMMark][] = [];
        tr.doc.nodesBetween(from, to, (node, pos) => {
          if (!node.isText) return;
          const m = type.isInSet(node.marks);
          if (!m || m.attrs.origin !== "ai" || m.attrs.edited) return;
          ops.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize), m]);
        });
        for (const [a, b, m] of ops) {
          tr.removeMark(a, b, type);
          tr.addMark(a, b, type.create({ ...m.attrs, edited: true }));
        }
      }

      // Human marks go last so they win over the edited-run update above.
      for (const [rawFrom, rawTo] of inserted) {
        const from = clamp(rawFrom);
        const to = clamp(rawTo);
        const doc = tr.doc;
        const touching =
          aiIdNear(doc, type, from, -1) !== null || aiIdNear(doc, type, to, 1) !== null || aiIdsIn(doc, type, from, to).size > 0;
        const want: ProvAttrs = { ...HUMAN, after_ai: touching };
        const ops: [number, number][] = [];
        doc.nodesBetween(from, to, (node: PMNode, pos: number) => {
          if (!node.isText) return;
          const current = type.isInSet(node.marks);
          if (current && sameAttrs(current.attrs, want)) return;
          ops.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize)]);
        });
        for (const [a, b] of ops) {
          tr.removeMark(a, b, type);
          tr.addMark(a, b, type.create(want));
        }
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
