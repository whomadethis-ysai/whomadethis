import type { CowriteEvent, VariantHooks } from "@whomade/editor-sdk";

/**
 * CoAuthor measures (Lee et al., CHI 2022, 4.1 and 5.2), computed from the recorded events.
 * Shown on the results screen as "변형 자체 지표". The server's metrics (text source ratio,
 * accept rate over all requests, etc.) stay the official numbers.
 *
 * - shown_sets: candidate sets that reached the writer (accepted, dismissed or left open)
 * - accepted: sets where a candidate was chosen; dismissals: times a set was closed without choosing
 * - acceptance_rate: accepted ÷ shown_sets (paper: "acceptance rate")
 * - dismissed_by: why sets were closed (esc, typed, cursor_moved, click_outside, new_request,
 *   typed_while_waiting)
 * - reopened: Shift+Tab reopenings; navigations: ↑↓ moves (paper: suggestion-reopen / up / down)
 * - chosen_index: which position was chosen (0 = first)
 * - ai_inserted_chars: characters inserted from chosen candidates
 */
export const variantHooks: VariantHooks = {
  computeMetrics: (_doc: unknown, events: CowriteEvent[]) => {
    const isContinue = (e: CowriteEvent) => typeof e.payload.candidate_index === "number" || "reason" in e.payload;
    const shown = new Set<string>();
    const dismissedBy: Record<string, number> = {};
    const chosenIndex: Record<string, number> = {};
    let accepted = 0;
    let dismissals = 0;
    let reopened = 0;
    let navigations = 0;
    let aiChars = 0;
    for (const e of events) {
      const id = String(e.payload.suggestion_id ?? "");
      if (e.type === "ai_accept" && typeof e.payload.candidate_index === "number") {
        shown.add(id);
        accepted += 1;
        chosenIndex[e.payload.candidate_index] = (chosenIndex[e.payload.candidate_index] ?? 0) + 1;
        const chars = e.payload.chars as { inserted?: number } | undefined;
        aiChars += chars?.inserted ?? 0;
      } else if (e.type === "ai_reject" && isContinue(e)) {
        shown.add(id);
        dismissals += 1;
        const reason = String(e.payload.reason ?? "unknown");
        dismissedBy[reason] = (dismissedBy[reason] ?? 0) + 1;
      } else if (e.type === "ai_reopen") reopened += 1;
      else if (e.type === "x_ai_navigate") navigations += 1;
    }
    return {
      formula_version: "coauthor-1",
      shown_sets: shown.size,
      accepted,
      dismissals,
      acceptance_rate: shown.size ? Math.round((accepted / shown.size) * 1000) / 1000 : null,
      dismissed_by: dismissedBy,
      reopened,
      navigations,
      chosen_index: chosenIndex,
      ai_inserted_chars: aiChars,
    };
  },
};
