import type { AiRecord, CowriteEvent } from "@whomade/editor-sdk";

/**
 * HaLLMark (Hoque et al., CHI 2024) — screen-side helpers: prompt categories (paper D1),
 * the timeline of writing and prompting (4.2.3), and the document with its highlights.
 */

export type Category = "generate" | "edit";

/** Paper D1: prompts that ask for new text vs. editorial help. Fixed per button id. */
export const CATEGORY: Record<string, Category> = {
  ideas: "generate",
  introduce: "generate",
  elaborate: "generate",
  enumerate: "generate",
  summarize: "generate",
  conclude: "generate",
  paraphrase: "edit",
  grammar: "edit",
};
export const categoryOf = (buttonId: string): Category => CATEGORY[buttonId] ?? "generate";
export const CATEGORY_LABEL: Record<Category, string> = { generate: "생성", edit: "편집" };

export type TimelineItem =
  | { kind: "write"; key: string; seq: number; ts: string }
  | { kind: "prompt"; key: string; record: AiRecord; number: number };

const SENTENCE_END = /[.!?。…]/u;

interface StepJson {
  stepType?: string;
  slice?: { content?: SliceNode[] };
}
interface SliceNode {
  type: string;
  text?: string;
  content?: SliceNode[];
}

/** One grey tile per sentence the writer finished or new line they started (paper: "each time the user writes a new line"). */
function writeTiles(ev: CowriteEvent): number {
  if (ev.type !== "human_input" && ev.type !== "paste_internal") return 0;
  let tiles = 0;
  for (const step of (ev.payload.steps as StepJson[] | undefined) ?? []) {
    if (step.stepType !== "replace") continue;
    const nodes = step.slice?.content ?? [];
    if (nodes.filter((n) => n.type === "paragraph").length >= 2) tiles += 1; // Enter
    const text = nodes
      .flatMap((n) => (n.type === "text" ? [n] : (n.content ?? [])))
      .map((n) => n.text ?? "")
      .join("");
    tiles += (text.match(new RegExp(SENTENCE_END, "gu")) ?? []).length;
  }
  return tiles;
}

/**
 * Writing tiles and prompt tiles in the order they happened. A prompt sits right after the
 * last event the writer had when asking (its base_seq).
 */
export function buildTimeline(events: CowriteEvent[], records: AiRecord[]): TimelineItem[] {
  const rows: { at: number; item: TimelineItem }[] = [];
  for (const ev of events) {
    const n = writeTiles(ev);
    for (let i = 0; i < n; i++) {
      rows.push({ at: ev.seq, item: { kind: "write", key: `w${ev.seq}-${i}`, seq: ev.seq, ts: ev.ts } });
    }
  }
  records.forEach((r, i) => {
    rows.push({ at: r.base_seq + 0.5, item: { kind: "prompt", key: r.suggestion_id, record: r, number: i + 1 } });
  });
  return rows.sort((a, b) => a.at - b.at).map((r) => r.item);
}

/** suggestion_ids put into the text from cards (outline_copy) — "본문에 넣음" on the card. */
export function insertedIds(events: CowriteEvent[]): Set<string> {
  return new Set(
    events.filter((e) => e.type === "outline_copy" || e.type === "ai_accept").map((e) => String(e.payload.suggestion_id)),
  );
}

/** Merge the server's events with live ones (by seq, no duplicates). */
export function mergeEvents(a: CowriteEvent[], b: CowriteEvent[]): CowriteEvent[] {
  const bySeq = new Map<number, CowriteEvent>();
  for (const e of [...a, ...b]) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((x, y) => x.seq - y.seq);
}

export type Source = "human" | "ai" | "influenced";

/** Text runs of a document (ProseMirror JSON) with their source and linked prompt. */
export interface Run {
  text: string;
  source: Source;
  link: string | null;
}

interface DocNode {
  type: string;
  text?: string;
  content?: DocNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

export function docParagraphs(doc: unknown): Run[][] {
  const paragraphs: Run[][] = [];
  const walk = (node: DocNode) => {
    if (node.type === "paragraph") {
      paragraphs.push(
        (node.content ?? [])
          .filter((n) => n.type === "text")
          .map((n) => {
            const prov = n.marks?.find((m) => m.type === "prov")?.attrs ?? {};
            const infl = n.marks?.find((m) => m.type === "influence")?.attrs;
            const source: Source = prov.origin === "ai" ? "ai" : infl ? "influenced" : "human";
            const link = (source === "ai" ? prov.suggestion_id : infl?.suggestion_id) as string | null | undefined;
            return { text: n.text ?? "", source, link: link ?? null };
          }),
      );
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc as DocNode);
  return paragraphs;
}

export function pct(part: number, total: number): number {
  return total ? Math.round((part / total) * 1000) / 10 : 0;
}

export function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
