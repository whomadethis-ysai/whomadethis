/** Synthetic CALL rows for the proposed v7 coverage policy. No worker or transport runs here. */
export const slots = ["nova:1", "nova:2", "deepseek:1", "deepseek:2"] as const;
type Slot = typeof slots[number];
type Outcome = "verified" | "transport_error" | "invalid_format" | "invalid_citation";
export type SyntheticCall = { chapter: string; slot: Slot; attempt: 1 | 2; outcome: Outcome };

export function coveragePercent(chapters: readonly string[], calls: readonly SyntheticCall[]) {
  const covered = new Set(calls.filter(call => call.outcome === "verified").map(call => call.chapter));
  return Math.round(100 * chapters.filter(chapter => covered.has(chapter)).length / (chapters.length + 1));
}

export function proposedAdditionalSlots(chapter: string, calls: readonly SyntheticCall[], canStart: boolean) {
  const rows = calls.filter(call => call.chapter === chapter);
  if (!canStart || rows.some(row => row.outcome === "verified") ||
      !slots.every(slot => rows.some(row => row.slot === slot && row.attempt === 1))) return [];
  return slots.filter(slot => !rows.some(row => row.slot === slot && row.attempt === 2));
}
