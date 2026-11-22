/**
 * Sentence parts of a panel answer (contract 2.15.0). A writer may insert one part of an
 * answer instead of the whole answer; the `outline_copy` event then carries the part's
 * text with `part_index` / `part_count`, and the server checks the text is exactly that part
 * of the stored answer (server `app/answer_parts.py` is a line-by-line port of these rules).
 * Pure: the same answer always gives the same parts.
 *
 * Rules: a part ends at a sentence terminator (. ! ? … and their Korean/fullwidth forms,
 * kept with the part, a run like "?!" or "..." stays together, closing quotes/brackets right
 * after it stay too) or at a line break; each part is trimmed and empty parts are dropped.
 */
/**
 * The one fixed answer of an instruction button when the request is not about the writing
 * (server `app/buttons.py` INSTRUCTION_REFUSAL, guard `instruction-guard-v1`). Such an answer is
 * not sentence cards: the screen offers nothing to insert and the copyright analysis does not
 * count it as offered cards. Only the exact sentence (ends trimmed) counts; a model answer that
 * merely resembles it stays an ordinary answer, so coders still see it.
 */
export const INSTRUCTION_REFUSAL = "이 요청은 이 글쓰기와 관련된 것만 도울 수 있어요.";

export function isInstructionRefusal(text: string): boolean {
  return text.trim() === INSTRUCTION_REFUSAL;
}

const PART_RE = /[^.!?…。！？\n]+(?:[.!?…。！？]+["'”’)\]」』]*)?|[.!?…。！？]+["'”’)\]」』]*/gu;

export function splitAnswerParts(text: string): string[] {
  return answerPartRanges(text).map(({ start, end }) => text.slice(start, end));
}

/**
 * Where each part of `splitAnswerParts(text)` sits in `text`: UTF-16 offsets, end exclusive,
 * already trimmed. The copyright analysis uses it to split the final text into sentences
 * with the same rules, keeping each character's provenance.
 */
export function answerPartRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let lineStart = 0;
  for (const line of text.split("\n")) {
    for (const m of line.matchAll(PART_RE)) {
      const raw = m[0];
      const lead = raw.length - raw.trimStart().length;
      const kept = raw.trim().length;
      if (!kept) continue;
      const start = lineStart + m.index! + lead;
      ranges.push({ start, end: start + kept });
    }
    lineStart += line.length + 1;
  }
  return ranges;
}
