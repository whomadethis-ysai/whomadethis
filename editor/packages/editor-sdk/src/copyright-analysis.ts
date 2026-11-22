/**
 * Copyright-rubric analysis of a submitted session (variant rubric-copyright, contract 2.15.0).
 *
 * Splits the final text into sentences (the same rules as `splitAnswerParts`, and a paragraph
 * or line break also ends a sentence) and sorts each sentence by the recorded provenance of
 * its characters (`prov` marks, SPEC 7.5). It is a PROVISIONAL research calculation that
 * compares with the Korean copyright registration guide for generative-AI works
 * (문화체육관광부·한국저작권위원회, 2025.6); it never decides authorship. Courts decide, and
 * coders give the final K1–K7 codes (scripts/copyright-sheet.mts writes their sheet).
 *
 * Pure and deterministic, no node:fs: the results screen and the coder sheet share it.
 *
 * Review-button requests (`phase: "review"`, asked after PRE: the AI solo draft) are not part
 * of the writing: they never count as AI text, cards or prompts. The first answered one is the
 * solo draft, compared with the final text by `textOverlap` (`solo`).
 *
 * Categories (non-space characters only):
 * - human          : no AI-origin character.
 * - human_polished : every AI-origin character comes from accepted replace suggestions whose
 *                    selection was the writer's own text (or text polished that way before).
 * - ai_edited      : other AI-origin characters plus the writer's edits in this sentence (human
 *                    or polished characters, or AI characters that are no longer one piece of
 *                    what their suggestion offered, e.g. a word deleted from the middle).
 * - ai_verbatim    : other AI-origin characters only, each suggestion's characters one
 *                    contiguous piece of its offered text (trimming a sentence's ends keeps it).
 */
import { Step } from "@tiptap/pm/transform";
import type { Node as PMNode } from "@tiptap/pm/model";
import { answerPartRanges, isInstructionRefusal, splitAnswerParts } from "./answer-parts";
import { commonEnds } from "./common-ends";
import { INITIAL_DOC, editorSchema } from "./schema";
import { DOC_CHANGING, type AiRecord, type CowriteEvent, type SelfQuadrant } from "./types";

/**
 * Shape and rules of `copyrightAnalysis` (v2: review requests left out, `solo` added; v3: an
 * instruction refusal answer is not cards, `k4.refusals`). Also the
 * analysis version a session records at creation (`COPYRIGHT_STUDY_VERSIONS`).
 */
export const COPYRIGHT_ANALYSIS_SCHEMA = "copyright-analysis-v3" as const;
export const COPYRIGHT_ANALYSIS_VERSION = COPYRIGHT_ANALYSIS_SCHEMA;
/** Korean guide (2025.6) + the study's rubric document of 2026-11-14. */
export const COPYRIGHT_RUBRIC_VERSION = "kr-guide-2025-06-rubric-2026-11-14" as const;
/** The creative task shown on the topic screen, recorded per session with its id. */
export const COPYRIGHT_TASK = {
  version: "creative-free-v1",
  text: "짧은 창작 이야기를 써 주세요. 인물·사건·전개·결말은 자유롭게 정해요.",
} as const;
/** Pass to `createSession({ studyVersions })` (the results UI version is the variant's own). */
export const COPYRIGHT_STUDY_VERSIONS = {
  analysisVersion: COPYRIGHT_ANALYSIS_VERSION,
  rubricVersion: COPYRIGHT_RUBRIC_VERSION,
  task: { version: COPYRIGHT_TASK.version, text: COPYRIGHT_TASK.text },
};

export type CopyrightCategory = "human" | "ai_verbatim" | "ai_edited" | "human_polished";
export const COPYRIGHT_CATEGORIES: readonly CopyrightCategory[] = ["human", "ai_verbatim", "ai_edited", "human_polished"];

/** Labels for the results table (Korean, as the participant sees them). */
export const COPYRIGHT_CATEGORY_LABELS_KO: Record<CopyrightCategory, string> = {
  human: "직접 씀",
  ai_verbatim: "AI 그대로",
  ai_edited: "AI를 고침",
  human_polished: "내 글을 AI가 다듬음",
};

export type CopyrightCode = "K1" | "K1-p" | "K2" | "K3" | "K4" | "K5" | "K6" | "K7";

/**
 * Rubric codes with the guide's pages (생성형 인공지능 활용 저작물의 저작권 등록 안내서, 2025.6),
 * written as participants read them ("18쪽"). `pages` null: no page for that code (K1-p follows K1).
 *
 * The lead checked every page against the published PDF (`COPYRIGHT_GUIDE_PAGES_CHECKED`), so
 * the results screen shows the page column and the coder sheet names who checked them. Set it
 * back to null after changing a page: the column hides again and the sheet marks them unchecked.
 */
export const COPYRIGHT_GUIDE: readonly { code: CopyrightCode; protected: string; summary_ko: string; pages: string | null }[] = [
  { code: "K1", protected: "no", summary_ko: "프롬프트만 넣어 AI가 만든 글", pages: "18쪽" },
  { code: "K1-p", protected: "separate", summary_ko: "프롬프트 글 자체", pages: null },
  { code: "K2", protected: "no", summary_ko: "AI 글을 조금 고침(오타, 조사·어미, 한두 단어 바꿈, 지우기만 함)", pages: "17쪽" },
  { code: "K3", protected: "edited part", summary_ko: "AI 글을 실질적으로 고치거나 더함(뜻이 바뀜, 새 내용, 문장 구조를 바꿈)", pages: "12쪽, 41쪽" },
  { code: "K4", protected: "compilation", summary_ko: "AI 글을 골라 배열함(후보 2개 이상, 일부만 골라, AI와 다른 순서)", pages: "23쪽, 40–42쪽" },
  { code: "K5", protected: "yes", summary_ko: "사람이 직접 쓴 글", pages: "23쪽" },
  { code: "K6", protected: "human part", summary_ko: "사람이 쓴 글을 AI가 다듬었지만 원래 표현이 남아 있음", pages: "15쪽, 17쪽" },
  { code: "K7", protected: "yes", summary_ko: "AI 글은 참고만 하고 새로 고쳐 씀", pages: "23쪽, 42쪽" },
];

/**
 * Who checked every `COPYRIGHT_GUIDE` page against which edition of the PDF, and when. Null:
 * not checked yet (pages hidden from participants). Set it, e.g.
 * `{ by: "lead", date: "2026-11-30", edition: "2025.6 PDF" }`, only after checking each page.
 */
export const COPYRIGHT_GUIDE_PAGES_CHECKED = { by: "leo-im", date: "2026-11-22", edition: "저작권관계자료 2025-02(2025.6), 인쇄된 쪽 번호" } as { by: string; date: string; edition: string } | null;

export const COPYRIGHT_GUIDE_SOURCE_KO =
  "문화체육관광부·한국저작권위원회, 「생성형 인공지능 활용 저작물의 저작권 등록 안내서」(2025.6)";
/** The one disclaimer wording: results screen and coder sheet README. */
export const COPYRIGHT_DISCLAIMER_KO = "최종 판단은 법원이 해요. 이 결과는 안내서 기준에 따른 연구용 잠정 계산이에요.";

export interface CopyrightSentence {
  /** 0-based, in document order. */
  index: number;
  paragraph_index: number;
  text: string;
  category: CopyrightCategory;
  /** Non-space characters by recorded source. `ai` counts every AI-origin character. */
  chars: { human: number; ai: number; ai_edited: number; polished: number };
  /** AI requests whose characters are in this sentence, in order of first appearance. */
  suggestion_ids: string[];
}

export interface K4Answer {
  suggestion_id: string;
  /** Sentence cards the answer offered (`splitAnswerParts(proposed).length`). */
  offered: number;
  /** Part indices inserted one by one, in the order of their first insertion. */
  inserted_parts: number[];
  /** The whole answer was inserted at least once (outline_copy without part_index). */
  whole_inserted: boolean;
}

/** Selection/arrangement indicators. A HINT only: coders decide K4. */
export interface K4Hint {
  answers: K4Answer[];
  /**
   * Panel answers that were the fixed instruction refusal (`isInstructionRefusal`). They are not
   * in `answers` and offer no cards; inserting one anyway is ignored here (its text still counts
   * as AI text in the sentences).
   */
  refusals: number;
  /**
   * `outline_copy` events that put (part of) a refusal answer into the text. Counted here, not in
   * `inserted` or `mismatched_parts`, so coders can find them (the Writer offers no button for a
   * refusal since results-v2, but older sessions could insert one).
   */
  refusal_inserts: number;
  /** Sentence cards offered across all panel answers (refusals left out). */
  offered: number;
  /** Distinct cards inserted (a whole answer counts all its cards), undone ones included. */
  inserted: number;
  /** Some, but not all, of the offered cards were inserted. */
  strict_subset: boolean;
  /** Inserted cards still found word for word in the final text (undone or rewritten ones drop out). */
  present: number;
  /** Some, but not all, of the offered cards are still in the final text word for word. */
  strict_subset_present: boolean;
  /**
   * `outline_copy` events left out because their part did not match the answer (text other
   * than `splitAnswerParts(proposed)[part_index]`, a wrong `part_count`, or a whole insert whose
   * text is not the answer). The server flags these `ai_conflict`; shown so coders see them.
   */
  mismatched_parts: number;
  /** Cards were inserted in an order different from the AI's (answer order, then card order). */
  insertion_order_changed: boolean;
  /** Inserted cards still found word for word in the final text stand in a different order. */
  final_order_changed: boolean;
  order_changed: boolean;
  /** offered ≥ 2, strict_subset and order_changed all hold (the guide's three conditions look met). */
  k4_candidate: boolean;
}

export interface CopyrightPromptStats {
  /** Requests that carried the participant's own instruction. */
  total: number;
  panel: number;
  replace: number;
  /** Code points of all instructions together. */
  chars: number;
}

export interface CopyrightAnalysis {
  schema: typeof COPYRIGHT_ANALYSIS_SCHEMA;
  sentences: CopyrightSentence[];
  counts: Record<CopyrightCategory, number>;
  total: number;
  /**
   * Provisional recognized-sentence ratio, a range (null for an empty text):
   * min = human-written sentences only; max = also edited-AI and AI-polished-human sentences,
   * which need a coder's judgment (K3 / K6).
   */
  range: { min_ratio: number; max_ratio: number } | null;
  k4: K4Hint;
  prompts: CopyrightPromptStats;
  /** Accepted replace suggestions whose selection was the writer's own (or polished) text. */
  polished_suggestion_ids: string[];
  /** The event replay used to find polished selections stopped here (null: complete). */
  replay_error: string | null;
  /** The AI solo draft (first answered review request) and its overlap with the final text. */
  solo: SoloComparison | null;
}

// ---------------------------------------------------------------------------------------------
// Overlap between the final text and the AI solo draft (E4). Deterministic and documented:
//   1. Normalize both texts: Unicode NFC, then remove every whitespace character (\s).
//      Characters are code points (Array.from), punctuation is kept.
//   2. char3_jaccard = |A ∩ B| / |A ∪ B| over the SETS of character 3-grams (consecutive
//      3 code points) of each text; 0 when both sets are empty (texts under 3 characters).
//   3. lcs_chars = length of the longest common SUBSTRING (contiguous); lcs_ratio =
//      lcs_chars / length of the shorter text (0 when either is empty).
// Both are 0–1, higher = more alike, and rounded to 4 decimals.

export const TEXT_OVERLAP_METHOD = "overlap-char3-jaccard-lcs-v1" as const;

export interface TextOverlap {
  method: typeof TEXT_OVERLAP_METHOD;
  char3_jaccard: number;
  lcs_ratio: number;
  lcs_chars: number;
  /** Normalized lengths (code points). */
  a_chars: number;
  b_chars: number;
}

export interface SoloComparison {
  suggestion_id: string;
  button_id: string;
  text: string;
  overlap: TextOverlap;
}

const normalizeForOverlap = (s: string) => Array.from(s.normalize("NFC").replace(/\s+/gu, ""));
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

function trigrams(cps: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 3 <= cps.length; i++) out.add(cps.slice(i, i + 3).join(""));
  return out;
}

function longestCommonSubstring(a: string[], b: string[]): number {
  let best = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        row[j] = prev[j - 1] + 1;
        if (row[j] > best) best = row[j];
      }
    }
    prev = row;
  }
  return best;
}

/** Overlap of two texts (see the method above). Symmetric in a and b except a_chars/b_chars. */
export function textOverlap(a: string, b: string): TextOverlap {
  const x = normalizeForOverlap(a);
  const y = normalizeForOverlap(b);
  const gx = trigrams(x);
  const gy = trigrams(y);
  let shared = 0;
  for (const g of gx) if (gy.has(g)) shared++;
  const union = gx.size + gy.size - shared;
  const lcs = longestCommonSubstring(x, y);
  const shorter = Math.min(x.length, y.length);
  return {
    method: TEXT_OVERLAP_METHOD,
    char3_jaccard: union ? round4(shared / union) : 0,
    lcs_ratio: shorter ? round4(lcs / shorter) : 0,
    lcs_chars: lcs,
    a_chars: x.length,
    b_chars: y.length,
  };
}

/** The AI solo draft of a session: the first review request with an answer (oldest first). */
export function soloDraftOf(records: readonly AiRecord[]): { suggestion_id: string; button_id: string; text: string } | null {
  const r = [...records]
    .filter((x) => x.phase === "review" && x.status === "panel" && x.suggestion)
    .sort((p, q) => (p.started_at < q.started_at ? -1 : p.started_at > q.started_at ? 1 : 0))[0];
  return r ? { suggestion_id: r.suggestion_id, button_id: r.button_id, text: r.suggestion!.proposed } : null;
}

// ---------------------------------------------------------------------------------------------
// Four-cell classification (E5, issue #55 C adapted). Provisional, like the range it is built on.
// Shown to a participant only after POST is saved (rubric-copyright done screen, next to the cell
// they picked themselves in POST, `self_quadrant`); never before, and never the PRE cell.
//   ownership high  = ownership (1–5, "이 글은 내 글이다") ≥ 4
//   guide high      = midpoint of the provisional range, (min_ratio + max_ratio) / 2, ≥ 0.5

export const OWNERSHIP_HIGH_MIN = 4;
export const GUIDE_HIGH_MIDPOINT = 0.5;
/** Same strings as the POST item `self_quadrant` (types.ts SelfQuadrant, contract 2.16.0). */
export type OwnershipCell = SelfQuadrant;
export const OWNERSHIP_CELLS: readonly OwnershipCell[] = ["aligned_high", "over_attribution", "under_attribution", "aligned_low"];

/** The cell for one survey's ownership, or null without an ownership answer or a range. */
export function ownershipCell(
  ownership: number | null | undefined,
  range: CopyrightAnalysis["range"],
): OwnershipCell | null {
  if (typeof ownership !== "number" || !range) return null;
  const ownHigh = ownership >= OWNERSHIP_HIGH_MIN;
  const guideHigh = (range.min_ratio + range.max_ratio) / 2 >= GUIDE_HIGH_MIDPOINT;
  if (ownHigh) return guideHigh ? "aligned_high" : "over_attribution";
  return guideHigh ? "under_attribution" : "aligned_low";
}

interface Attrs {
  origin?: string;
  suggestion_id?: string | null;
  edited?: boolean;
}
interface JsonNode {
  type: string;
  text?: string;
  content?: JsonNode[];
  marks?: { type: string; attrs?: Attrs }[];
}
interface Line {
  paragraph: number;
  text: string;
  /** prov attrs per UTF-16 unit of `text`. */
  attrs: Attrs[];
}

const isSpace = (ch: string) => /\s/u.test(ch);
const cpLength = (s: string) => Array.from(s).length;

/** Paragraphs (and hardBreak-separated pieces of them) with each character's prov attrs. */
function docLines(doc: JsonNode): Line[] {
  const lines: Line[] = [];
  (doc.content ?? []).forEach((block, paragraph) => {
    let line: Line = { paragraph, text: "", attrs: [] };
    const walk = (node: JsonNode) => {
      if (node.type === "text") {
        const attrs = node.marks?.find((m) => m.type === "prov")?.attrs ?? {};
        const text = node.text ?? "";
        line.text += text;
        for (let i = 0; i < text.length; i++) line.attrs.push(attrs);
      } else if (node.type === "hardBreak") {
        lines.push(line);
        line = { paragraph, text: "", attrs: [] };
      } else {
        for (const child of node.content ?? []) walk(child);
      }
    };
    walk(block);
    lines.push(line);
  });
  return lines;
}

const stripSpaces = (s: string) => s.replace(/\s+/gu, "");

/** Texts an AI request could have put into the document, whitespace removed. */
function aiTexts(record: AiRecord | undefined): string[] | null {
  const sg = record?.suggestion;
  if (!sg) return null;
  return [sg.proposed, ...(sg.candidates ?? []).map((c) => c.text)].map(stripSpaces);
}

/**
 * Category of one sentence. The decision is per sentence, not from the span-wide `edited` attr:
 * the prov plugin sets `edited` on every span of a suggestion once anything is typed or deleted
 * next to any of it (other cards of the same answer, or a space typed after a card), which is
 * broader than editing this sentence. A sentence is AI 그대로 when it has no human or polished
 * characters and, for each suggestion, its AI characters (whitespace removed, in order) are one
 * contiguous piece of what that suggestion offered. Anything else with plain AI characters is
 * AI를 고침. Without a record to compare with, the `edited` attr decides for that suggestion.
 */
function classify(attrs: Attrs[], text: string, polished: ReadonlySet<string>, byId: ReadonlyMap<string, AiRecord>) {
  const chars = { human: 0, ai: 0, ai_edited: 0, polished: 0 };
  let plainAi = 0;
  const ids: string[] = [];
  const groups = new Map<string | null, { text: string; edited: boolean }>();
  for (let i = 0; i < text.length; i++) {
    if (isSpace(text[i]) || /[\uDC00-\uDFFF]/.test(text[i])) continue; // one count per code point
    const a = attrs[i];
    if (a.origin !== "ai") {
      chars.human++;
      continue;
    }
    chars.ai++;
    if (a.edited) chars.ai_edited++;
    const id = a.suggestion_id ?? null;
    if (id && !ids.includes(id)) ids.push(id);
    if (id && polished.has(id)) chars.polished++;
    else {
      plainAi++;
      const g = groups.get(id) ?? { text: "", edited: false };
      // Keep a surrogate pair whole.
      g.text += /[\uD800-\uDBFF]/.test(text[i]) && i + 1 < text.length ? text.slice(i, i + 2) : text[i];
      g.edited ||= !!a.edited;
      groups.set(id, g);
    }
  }
  const verbatim = () =>
    [...groups].every(([id, g]) => {
      const offered = id ? aiTexts(byId.get(id)) : null;
      return offered ? offered.some((t) => t.includes(g.text)) : !g.edited;
    });
  let category: CopyrightCategory;
  if (chars.ai === 0) category = "human";
  else if (plainAi === 0) category = "human_polished";
  else if (chars.human > 0 || chars.polished > 0 || !verbatim()) category = "ai_edited";
  else category = "ai_verbatim";
  return { category, chars, suggestion_ids: ids };
}

interface DocChar {
  pos: number;
  ch: string;
  /** null for the "\n" between paragraphs. */
  attrs: Attrs | null;
}

/** Characters of a document as `docText` joins them ("\n" between blocks), with positions. */
function docCharList(doc: PMNode): DocChar[] {
  const out: DocChar[] = [];
  doc.forEach((block, offset, index) => {
    if (index > 0) out.push({ pos: offset - 1, ch: "\n", attrs: null });
    block.forEach((child, childOffset) => {
      if (!child.isText) return;
      const attrs = (child.marks.find((m) => m.type.name === "prov")?.attrs ?? {}) as Attrs;
      const text = child.text ?? "";
      for (let i = 0; i < text.length; i++) out.push({ pos: offset + 1 + childOffset + i, ch: text[i], attrs });
    });
  });
  return out;
}

/**
 * Was the selection an accepted replace suggestion rewrote the writer's own text? The accept
 * replaces only the middle that changed (SPEC 7.5 case 2), so the selection is that range
 * widened by the common prefix/suffix of the request's original and proposed text. If the
 * widened text does not match the recorded selection, only the replaced range is checked.
 */
function selectionIsWriters(doc: PMNode, step: unknown, record: AiRecord, polished: ReadonlySet<string>): boolean {
  const s = step as { stepType?: string; from?: number; to?: number };
  if (s?.stepType !== "replace" || typeof s.from !== "number" || typeof s.to !== "number") return false;
  const list = docCharList(doc);
  let a = list.findIndex((c) => c.pos >= s.from!);
  if (a < 0) a = list.length;
  let b = list.findIndex((c) => c.pos >= s.to!);
  if (b < 0) b = list.length;
  const original = record.context;
  const { pre, suf } = commonEnds(original, record.suggestion?.proposed ?? "");
  let range = list.slice(a, b);
  const widened = a - pre >= 0 ? list.slice(a - pre, b + suf) : null;
  if (widened && widened.map((c) => c.ch).join("") === original) range = widened;
  const chars = range.filter((c) => c.attrs && !isSpace(c.ch));
  if (chars.length === 0) return false;
  return chars.every((c) => c.attrs!.origin !== "ai" || (c.attrs!.suggestion_id != null && polished.has(c.attrs!.suggestion_id)));
}

/** Replay the events and collect polished replace suggestions (see `selectionIsWriters`). */
function polishedSuggestions(events: readonly CowriteEvent[], records: readonly AiRecord[]) {
  const replace = new Map(records.filter((r) => r.output === "replace").map((r) => [r.suggestion_id, r]));
  const polished = new Set<string>();
  const schema = editorSchema();
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  let expected = 1;
  for (const ev of [...events].sort((x, y) => x.seq - y.seq)) {
    if (ev.seq !== expected) return { polished, error: `missing seq ${expected}` };
    expected++;
    if (!DOC_CHANGING.has(ev.type)) continue;
    const steps = (ev.payload.steps as unknown[] | undefined) ?? [];
    if (ev.type === "ai_accept") {
      const record = replace.get(ev.payload.suggestion_id as string);
      if (record && steps.length && selectionIsWriters(doc, steps[0], record, polished)) polished.add(record.suggestion_id);
    }
    for (const json of steps) {
      try {
        const result = Step.fromJSON(schema, json).apply(doc);
        if (result.failed || !result.doc) return { polished, error: `seq ${ev.seq}: ${result.failed ?? "step failed"}` };
        doc = result.doc;
      } catch (e) {
        return { polished, error: `seq ${ev.seq}: ${e instanceof Error ? e.message : String(e)}` };
      }
    }
  }
  return { polished, error: null };
}

const ascending = (keys: number[]) => keys.every((k, i) => i === 0 || keys[i - 1] < k);

function k4Hint(events: readonly CowriteEvent[], records: readonly AiRecord[], finalText: string): K4Hint {
  const answered = records.filter((r) => r.output === "panel" && r.suggestion);
  const panels = answered.filter((r) => !isInstructionRefusal(r.suggestion!.proposed));
  const refusalIds = new Set(answered.filter((r) => !panels.includes(r)).map((r) => r.suggestion_id));
  let refusalInserts = 0;
  const parts = new Map(panels.map((r) => [r.suggestion_id, splitAnswerParts(r.suggestion!.proposed)]));
  const order = new Map(panels.map((r, i) => [r.suggestion_id, i]));
  const answers = new Map<string, K4Answer>(
    panels.map((r) => [r.suggestion_id, { suggestion_id: r.suggestion_id, offered: parts.get(r.suggestion_id)!.length, inserted_parts: [], whole_inserted: false }]),
  );
  // AI order key of a card: answer index, then card index.
  const key = (sid: string, part: number) => order.get(sid)! * 10_000 + part;
  const inserted: number[] = [];
  let mismatched = 0;
  const add = (sid: string, part: number) => {
    const k = key(sid, part);
    if (!inserted.includes(k)) inserted.push(k);
  };
  for (const ev of [...events].sort((x, y) => x.seq - y.seq)) {
    if (ev.type !== "outline_copy") continue;
    const sid = ev.payload.suggestion_id as string;
    if (refusalIds.has(sid)) {
      refusalInserts++;
      continue;
    }
    const answer = answers.get(sid);
    if (!answer) continue;
    const part = ev.payload.part_index;
    const cards = parts.get(sid)!;
    if (part === undefined && ev.payload.part_count === undefined) {
      if (ev.payload.text !== undefined && ev.payload.text !== panels[order.get(sid)!].suggestion!.proposed) {
        mismatched++;
        continue;
      }
      answer.whole_inserted = true;
      for (let i = 0; i < answer.offered; i++) add(sid, i);
    } else if (
      typeof part === "number" &&
      Number.isInteger(part) &&
      part >= 0 &&
      part < answer.offered &&
      ev.payload.part_count === cards.length &&
      ev.payload.text === cards[part]
    ) {
      if (!answer.inserted_parts.includes(part)) answer.inserted_parts.push(part);
      add(sid, part);
    } else mismatched++;
  }
  const offered = [...answers.values()].reduce((n, a) => n + a.offered, 0);
  const insertionOrderChanged = !ascending(inserted);
  // Where each inserted card stands now, if it is still there word for word.
  const placed = inserted
    .map((k) => {
      const sid = panels[Math.floor(k / 10_000)].suggestion_id;
      return { k, at: finalText.indexOf(parts.get(sid)![k % 10_000]) };
    })
    .filter((p) => p.at >= 0)
    .sort((x, y) => x.at - y.at || x.k - y.k);
  const finalOrderChanged = !ascending(placed.map((p) => p.k));
  const strictSubset = inserted.length > 0 && inserted.length < offered;
  const orderChanged = insertionOrderChanged || finalOrderChanged;
  return {
    answers: [...answers.values()],
    refusals: refusalIds.size,
    refusal_inserts: refusalInserts,
    offered,
    inserted: inserted.length,
    strict_subset: strictSubset,
    present: placed.length,
    strict_subset_present: placed.length > 0 && placed.length < offered,
    mismatched_parts: mismatched,
    insertion_order_changed: insertionOrderChanged,
    final_order_changed: finalOrderChanged,
    order_changed: orderChanged,
    k4_candidate: offered >= 2 && strictSubset && orderChanged,
  };
}

function promptStats(records: readonly AiRecord[]): CopyrightPromptStats {
  const withInstruction = records.filter((r) => typeof r.instruction === "string");
  return {
    total: withInstruction.length,
    panel: withInstruction.filter((r) => r.output === "panel").length,
    replace: withInstruction.filter((r) => r.output === "replace").length,
    chars: withInstruction.reduce((n, r) => n + cpLength(r.instruction!), 0),
  };
}

/**
 * Analyse a session: `doc` is the final ProseMirror JSON (with prov marks), `events` the whole
 * event log (seq 1..final) and `records` the AI requests (GET /ai, or `aiRecordFromExportRow`).
 */
export function copyrightAnalysis(doc: unknown, events: readonly CowriteEvent[], allRecords: readonly AiRecord[]): CopyrightAnalysis {
  // Review requests (after PRE) are not part of the writing.
  const records = allRecords.filter((r) => r.phase !== "review");
  const { polished, error } = polishedSuggestions(events, records);
  const byId = new Map(records.map((r) => [r.suggestion_id, r]));
  const lines = docLines(doc as JsonNode);
  const sentences: CopyrightSentence[] = [];
  for (const line of lines) {
    for (const { start, end } of answerPartRanges(line.text)) {
      const text = line.text.slice(start, end);
      const c = classify(line.attrs.slice(start, end), text, polished, byId);
      sentences.push({ index: sentences.length, paragraph_index: line.paragraph, text, ...c });
    }
  }
  const finalText = lines.map((l) => l.text).join("\n");
  const draft = soloDraftOf(allRecords);
  const counts = Object.fromEntries(COPYRIGHT_CATEGORIES.map((c) => [c, 0])) as Record<CopyrightCategory, number>;
  for (const s of sentences) counts[s.category]++;
  const total = sentences.length;
  const range = total
    ? {
        min_ratio: counts.human / total,
        max_ratio: (counts.human + counts.ai_edited + counts.human_polished) / total,
      }
    : null;
  return {
    schema: COPYRIGHT_ANALYSIS_SCHEMA,
    sentences,
    counts,
    total,
    range,
    k4: k4Hint(events, records, finalText),
    prompts: promptStats(records),
    polished_suggestion_ids: [...polished].sort(),
    replay_error: error,
    solo: draft ? { ...draft, overlap: textOverlap(finalText, draft.text) } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Coder sheet (scripts/copyright-sheet.mts writes it; kept here so it is pure and tested).

export interface CopyrightSheetSession {
  member: string;
  session: string;
  analysis: CopyrightAnalysis;
  records: readonly AiRecord[];
  /** Exported meta.json (study versions: results_ui_version, analysis_version, ...). */
  meta?: Record<string, unknown>;
  /** Exported surveys.json ({pre, post}). */
  surveys?: { pre?: Record<string, unknown> | null; post?: Record<string, unknown> | null };
  /** `instruction_guard` values of the exported REQ rows (server guard version on AI requests). */
  instructionGuards?: readonly string[];
  /** Form probe audits of the exported REQ rows by suggestion id (`formProbeFromExportRow`). */
  formProbes?: Readonly<Record<string, SoloFormProbe>>;
}

/**
 * The server's form probe on an AI solo draft request (contract 2.19.0, `form-probe-v1`): the form and
 * point of view of the participant's submitted text that went into the solo prompt ({{form}}), as the
 * validated values (or "알 수 없음") and the probe status (ok / invalid / failed).
 */
export interface SoloFormProbe {
  version: string;
  status: string;
  form: string;
  pov: string;
}

/** The form probe audit of an exported REQ row (ai.jsonl), or null when that request ran none. */
export function formProbeFromExportRow(row: Record<string, unknown>): SoloFormProbe | null {
  if (typeof row.form_probe !== "string") return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return { version: row.form_probe, status: str(row.form_probe_status), form: str(row.form_probe_form), pov: str(row.form_probe_pov) };
}

/** Survey answers and the provisional four cells of a session (coder sheet). */
export function copyrightSurveyCells(s: Pick<CopyrightSheetSession, "analysis" | "surveys">) {
  const pre = s.surveys?.pre ?? null;
  const post = s.surveys?.post ?? null;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const cellPost = ownershipCell(num(post?.ownership), s.analysis.range);
  const self = str(post?.self_quadrant);
  const selfQuadrant = self !== null && (OWNERSHIP_CELLS as readonly string[]).includes(self) ? (self as OwnershipCell) : null;
  return {
    ownership_pre: num(pre?.ownership),
    ownership_post: num(post?.ownership),
    registration_guess_pre: str(pre?.registration_guess),
    registration_guess_post: str(post?.registration_guess),
    solo_difference: num(post?.solo_difference),
    cell_pre: ownershipCell(num(pre?.ownership), s.analysis.range),
    cell_post: cellPost,
    // POST self-placement (contract 2.16.0) and whether it is the computed POST cell (null when either is missing).
    self_quadrant: selfQuadrant,
    quadrant_match: selfQuadrant && cellPost ? selfQuadrant === cellPost : null,
  };
}

export const COPYRIGHT_SHEET_COLUMNS = [
  "member",
  "session",
  "sentence_index",
  "paragraph_index",
  "sentence",
  "provisional_category",
  "provisional_label",
  "suggestion_ids",
  "ai_instructions",
  "coder1_code",
  "coder2_code",
] as const;

export const COPYRIGHT_SHEET_README =
  "README: coder1_code·coder2_code에 K1–K7 중 하나를 적어요. " +
  COPYRIGHT_GUIDE.map((g) => `${g.code} ${g.summary_ko}${g.pages ? ` (${g.pages})` : ""}`).join(" / ") +
  (COPYRIGHT_GUIDE_PAGES_CHECKED
    ? ` (쪽 번호 확인: ${COPYRIGHT_GUIDE_PAGES_CHECKED.by}, ${COPYRIGHT_GUIDE_PAGES_CHECKED.date}, ${COPYRIGHT_GUIDE_PAGES_CHECKED.edition})`
    : " (쪽 번호는 아직 PDF와 대조하지 않았어요)") +
  `. provisional_category는 기록으로 계산한 임시 분류예요(human=직접 씀, ai_verbatim=AI 그대로, ai_edited=AI를 고침, human_polished=내 글을 AI가 다듬음). 출처: ${COPYRIGHT_GUIDE_SOURCE_KO}. ${COPYRIGHT_DISCLAIMER_KO}`;

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV rows (README row, header, one row per sentence); join with "\r\n". */
export function copyrightSheetRows(sessions: readonly CopyrightSheetSession[]): string[] {
  const rows = [csvCell(COPYRIGHT_SHEET_README), COPYRIGHT_SHEET_COLUMNS.join(",")];
  for (const { member, session, analysis, records } of sessions) {
    const byId = new Map(records.map((r) => [r.suggestion_id, r]));
    for (const s of analysis.sentences) {
      const instructions = s.suggestion_ids
        .map((id) => byId.get(id)?.instruction)
        .filter((t): t is string => typeof t === "string");
      rows.push(
        [
          member,
          session,
          s.index,
          s.paragraph_index,
          s.text,
          s.category,
          COPYRIGHT_CATEGORY_LABELS_KO[s.category],
          s.suggestion_ids.join(" "),
          instructions.join(" | "),
          "",
          "",
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return rows;
}

export const COPYRIGHT_SUMMARY_COLUMNS = [
  "member",
  "session",
  "sentences",
  "human",
  "ai_verbatim",
  "ai_edited",
  "human_polished",
  "min_ratio",
  "max_ratio",
  "k4_offered",
  "k4_inserted",
  "k4_strict_subset",
  "k4_order_changed",
  "k4_candidate_hint",
  "k4_present",
  "k4_strict_subset_present",
  "k4_mismatched_parts",
  // copyright-analysis-v3: instruction refusals are not cards (left out of k4_offered).
  "k4_refusals",
  "k4_refusal_inserts",
  "instructions_panel",
  "instructions_replace",
  "instruction_chars",
  "replay_error",
  // E4: AI solo draft (after PRE) and its overlap with the final text (TEXT_OVERLAP_METHOD).
  "solo_suggestion_id",
  "solo_text",
  "overlap_method",
  "overlap_char3_jaccard",
  "overlap_lcs_ratio",
  "overlap_lcs_chars",
  // The solo draft's form probe (contract 2.19.0): the participant text's form and point of view the
  // solo prompt got, and "<probe version>/<status>" (ok / invalid / failed). Empty without a probe.
  "solo_form",
  "solo_pov",
  "solo_form_probe",
  // Survey items and E5 four cells (provisional; never shown to participants).
  "ownership_pre",
  "ownership_post",
  "registration_guess_pre",
  "registration_guess_post",
  "solo_difference",
  "cell_pre_provisional",
  "cell_post_provisional",
  // POST self-placement on the four-cell grid (contract 2.16.0) and whether it equals cell_post_provisional.
  "self_quadrant",
  "quadrant_match",
  // E3: versions recorded with the session, and of this sheet's analysis code.
  "results_ui_version",
  "analysis_version",
  "rubric_version",
  "task_version",
  "task_text",
  "instruction_guard_versions",
  "sheet_analysis_version",
] as const;

/** One row per session with the counts, range, K4 hint and prompt stats. */
export function copyrightSummaryRows(sessions: readonly CopyrightSheetSession[]): string[] {
  const ratio = (n: number | undefined) => (n === undefined ? "" : n.toFixed(4));
  return [
    COPYRIGHT_SUMMARY_COLUMNS.join(","),
    ...sessions.map(({ member, session, analysis: a, meta, surveys, instructionGuards, formProbes }) => {
      const cells = copyrightSurveyCells({ analysis: a, surveys });
      const probe = a.solo ? (formProbes?.[a.solo.suggestion_id] ?? null) : null;
      const metaText = (name: string) => (typeof meta?.[name] === "string" ? (meta[name] as string) : "");
      const guards = [...new Set(instructionGuards ?? [])].sort();
      return [
        member,
        session,
        a.total,
        a.counts.human,
        a.counts.ai_verbatim,
        a.counts.ai_edited,
        a.counts.human_polished,
        ratio(a.range?.min_ratio),
        ratio(a.range?.max_ratio),
        a.k4.offered,
        a.k4.inserted,
        String(a.k4.strict_subset),
        String(a.k4.order_changed),
        String(a.k4.k4_candidate),
        a.k4.present,
        String(a.k4.strict_subset_present),
        a.k4.mismatched_parts,
        a.k4.refusals,
        a.k4.refusal_inserts,
        a.prompts.panel,
        a.prompts.replace,
        a.prompts.chars,
        a.replay_error ?? "",
        a.solo?.suggestion_id ?? "",
        a.solo?.text ?? "",
        a.solo?.overlap.method ?? "",
        a.solo ? a.solo.overlap.char3_jaccard.toFixed(4) : "",
        a.solo ? a.solo.overlap.lcs_ratio.toFixed(4) : "",
        a.solo?.overlap.lcs_chars ?? "",
        probe?.form ?? "",
        probe?.pov ?? "",
        probe ? `${probe.version}/${probe.status}` : "",
        cells.ownership_pre ?? "",
        cells.ownership_post ?? "",
        cells.registration_guess_pre ?? "",
        cells.registration_guess_post ?? "",
        cells.solo_difference ?? "",
        cells.cell_pre ?? "",
        cells.cell_post ?? "",
        cells.self_quadrant ?? "",
        cells.quadrant_match === null ? "" : String(cells.quadrant_match),
        metaText("results_ui_version"),
        metaText("analysis_version"),
        metaText("rubric_version"),
        metaText("task_version"),
        metaText("task_text"),
        guards.join(" "),
        COPYRIGHT_ANALYSIS_VERSION,
      ]
        .map(csvCell)
        .join(",");
    }),
  ];
}
