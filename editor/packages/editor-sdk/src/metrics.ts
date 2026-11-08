/**
 * Text-source metrics, formula temp-2 (SPEC 7.6) — same rules as server/backend/app/metrics.py.
 * The server's values are the official ones; the SDK uses this for display/comparison and
 * mock mode. `reqStatuses` are AI suggestion states, which only the server knows for real.
 */
import type { Metrics, Stage, WordOrigin } from "./types";

const STAGES: Stage[] = ["idea", "structure", "sentence", "revision"];
const ABANDONED_LIKE = new Set(["abandoned", "processing", "pending"]);

interface Attrs {
  origin?: string;
  stage?: Stage | null;
  edited?: boolean;
  after_ai?: boolean;
  influenced?: boolean;
}

interface JsonNode {
  type: string;
  text?: string;
  content?: JsonNode[];
  marks?: { type: string; attrs?: Attrs }[];
}

const isSpace = (ch: string) => /\s/u.test(ch);

/** (char, prov attrs) in document order; block boundaries and hardBreak become " ". */
function docChars(doc: JsonNode): [string, Attrs][] {
  const out: [string, Attrs][] = [];
  const walk = (node: JsonNode) => {
    if (node.type === "text") {
      const prov = node.marks?.find((m) => m.type === "prov")?.attrs ?? {};
      // The writer's own "AI-influenced" label (influence mark), kept apart from the origin.
      const attrs = node.marks?.some((m) => m.type === "influence") ? { ...prov, influenced: true } : prov;
      for (const ch of Array.from(node.text ?? "")) out.push([ch, attrs]);
      return;
    }
    if (node.type === "hardBreak") {
      out.push([" ", {}]);
      return;
    }
    for (const child of node.content ?? []) walk(child);
    if (node.type !== "doc") out.push([" ", {}]);
  };
  walk(doc);
  return out;
}

function word(chars: [string, Attrs][]): { text: string; origin: WordOrigin; stage?: Stage } {
  const text = chars.map(([c]) => c).join("");
  const ai = chars.filter(([, a]) => a.origin === "ai").map(([, a]) => a);
  if (ai.length * 2 <= chars.length) return { text, origin: "human" }; // tie -> human
  const counts = new Map<Stage | null | undefined, number>();
  for (const a of ai) counts.set(a.stage, (counts.get(a.stage) ?? 0) + 1);
  let stage: Stage | null | undefined;
  let best = -1;
  for (const [s, n] of counts) if (n > best) [stage, best] = [s, n];
  return { text, origin: ai.some((a) => a.edited) ? "ai_edited" : "ai", stage: stage ?? undefined };
}

function sumChars(
  events: { type: string; payload: Record<string, unknown> }[],
  types: Set<string>,
  fields: ("inserted" | "deleted")[],
): number {
  let total = 0;
  for (const ev of events) {
    if (!types.has(ev.type)) continue;
    const chars = (ev.payload?.chars ?? {}) as Record<string, number>;
    for (const f of fields) total += Number(chars[f] ?? 0) || 0;
  }
  return total;
}

export function computeMetrics(
  doc: unknown,
  events: { type: string; payload: Record<string, unknown> }[],
  reqStatuses: string[] = [],
  verification: Metrics["verification"] = "unverified",
): Metrics {
  const chars = docChars(doc as JsonNode);
  let human = 0;
  let aiChars = 0;
  let aiEdited = 0;
  let humanAfterAi = 0;
  let influenced = 0;
  const byStage = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<Stage, number>;
  for (const [ch, a] of chars) {
    if (isSpace(ch)) continue;
    if (a.origin === "ai") {
      aiChars++;
      if (a.edited) aiEdited++;
      if (a.stage && a.stage in byStage) byStage[a.stage]++;
    } else {
      human++;
      if (a.after_ai) humanAfterAi++;
      if (a.influenced) influenced++;
    }
  }

  const words: ReturnType<typeof word>[] = [];
  let current: [string, Attrs][] = [];
  for (const [ch, a] of [...chars, [" ", {}] as [string, Attrs]]) {
    if (!isSpace(ch)) {
      current.push([ch, a]);
      continue;
    }
    if (current.length) words.push(word(current));
    current = [];
  }
  const weight: Record<WordOrigin, number> = { human: 1, ai_edited: 0.5, ai: 0 };
  const score = words.reduce((s, w) => s + weight[w.origin], 0);
  const humanPct = words.length ? Math.round((score / words.length) * 1000) / 10 : null;

  const count = (k: string) => reqStatuses.filter((s) => s === k).length;
  const accepted = count("accepted");
  const rejected = count("rejected");
  // "dismissed": a continue (CoAuthor) candidate set closed without choosing; counts as not accepted.
  const dismissed = count("dismissed");
  return {
    formula_version: "temp-2",
    label: "텍스트 출처 비율(임시 지표)",
    verification,
    text_source: { human_pct: humanPct, words_total: words.length, words },
    residual: { human_chars: human, ai_chars: aiChars },
    direct_edit: {
      inserted_chars: sumChars(events, new Set(["human_input"]), ["inserted"]),
      deleted_chars: sumChars(events, new Set(["human_input"]), ["deleted"]),
    },
    history: {
      undo_chars: sumChars(events, new Set(["undo"]), ["inserted", "deleted"]),
      redo_chars: sumChars(events, new Set(["redo"]), ["inserted", "deleted"]),
    },
    paste: { internal_chars: sumChars(events, new Set(["paste_internal"]), ["inserted"]) },
    post_ai_edit: { ai_chars_edited: aiEdited, human_chars_after_ai: humanAfterAi },
    self_label: { ai_influenced_chars: influenced },
    ai_suggestions: {
      requested: reqStatuses.length,
      accepted,
      rejected,
      dismissed,
      empty: count("empty"),
      stale: count("stale"),
      failed: count("failed") + count("client_error"),
      abandoned: reqStatuses.filter((s) => ABANDONED_LIKE.has(s)).length,
      panel: count("panel"),
      accept_rate:
        accepted + rejected + dismissed
          ? Math.round((accepted / (accepted + rejected + dismissed)) * 1000) / 1000
          : null,
    },
    by_stage: {
      ai_chars: byStage,
      panel_responses: count("panel"),
      outline_copies: events.filter((e) => e.type === "outline_copy").length,
    },
  };
}

/**
 * Characters (whitespace excluded) by source, for live displays (HaLLMark): AI-written
 * (`prov` origin ai, edited or not), the writer's own text labelled "AI-influenced", and the
 * rest of the writer's text. Same counting as `residual` and `self_label` above.
 */
export function provenanceCounts(doc: unknown): { human: number; ai: number; influenced: number; total: number } {
  let human = 0;
  let ai = 0;
  let influenced = 0;
  for (const [ch, a] of docChars(doc as JsonNode)) {
    if (isSpace(ch)) continue;
    if (a.origin === "ai") ai++;
    else if (a.influenced) influenced++;
    else human++;
  }
  return { human, ai, influenced, total: human + ai + influenced };
}
