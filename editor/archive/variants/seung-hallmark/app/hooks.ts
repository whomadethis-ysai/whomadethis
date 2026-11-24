import { provenanceCounts, type CowriteEvent, type VariantHooks } from "@whomade/editor-sdk";

/**
 * HaLLMark measures (Hoque et al., CHI 2024, 5.8), from the final document and the events.
 * Shown on the results screen as "변형 자체 지표"; the server's metrics stay the official numbers.
 *
 * - ai_written_pct / ai_influenced_pct / human_pct: share of characters (no spaces) — paper
 *   Figure 6A ("% text written by AI", "% text influenced by AI")
 * - labels_added / labels_removed / labels_linked: the writer's own "AI-influenced" labels
 *   (linked = tied to a prompt)
 * - card_inserts: answers put into the text from a prompt card
 * - redo: "다시 받기" on a card
 * - view_changes: column show/hide (paper 5.8.6: writers switched views while writing)
 * - inspections: timeline tiles clicked
 * Prompt counts by category (Figure 6B) need the AI requests, so they are shown in the
 * "HaLLMark 기록" section, not here.
 */
export const variantHooks: VariantHooks = {
  computeMetrics: (doc: unknown, events: CowriteEvent[]) => {
    const c = provenanceCounts(doc);
    const pct = (n: number) => (c.total ? Math.round((n / c.total) * 1000) / 10 : null);
    const labels = events.filter((e) => e.type === "label_mark");
    return {
      formula_version: "hallmark-1",
      ai_written_pct: pct(c.ai),
      ai_influenced_pct: pct(c.influenced),
      human_pct: pct(c.human),
      labels_added: labels.filter((e) => e.payload.action === "add").length,
      labels_removed: labels.filter((e) => e.payload.action === "remove").length,
      labels_linked: labels.filter((e) => e.payload.action === "add" && e.payload.suggestion_id).length,
      card_inserts: events.filter((e) => e.type === "outline_copy").length,
      redo: events.filter((e) => e.type === "x_hm_redo").length,
      view_changes: events.filter((e) => e.type === "x_hm_view").length,
      inspections: events.filter((e) => e.type === "x_hm_inspect").length,
    };
  },
};
