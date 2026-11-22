/** Display-only projection of the recorded ProseMirror trace onto the final Chapters. */
import type { Node as PMNode } from "@tiptap/pm/model";
import { Step, StepMap } from "@tiptap/pm/transform";
import { chapterManifest, type ChapterManifest } from "./chapter-analysis";
import { eventContentHash, sha256Json, sha256Text } from "./hash";
import { replay } from "./replay";
import { editorSchema } from "./schema";
import { DOC_CHANGING, type AiRecord, type CowriteEvent } from "./types";

export interface ChapterReplayPart { text: string; ai: boolean }
export interface ChapterReplayTurn {
  kind: "initial" | "human" | "ai";
  start_seq: number;
  end_seq: number;
  text: string;
  parts: ChapterReplayPart[];
}
export type ChapterReplay = Record<string, {
  turns: ChapterReplayTurn[];
  ambiguousSeq: number | null;
  failure?: "final_text_mismatch";
}>;
type Range = { from: number; to: number };
type Word = { text: string; suggestionId: string };
type Letter = { word: Word; offset: number };
type StepFrame = { map: StepMap; before: PMNode };
type Frame = { event: CowriteEvent; doc: PMNode; steps: StepFrame[]; letters: Map<number, Letter> };

function remapLetters(letters: Map<number, Letter>, map: StepMap, doc: PMNode) {
  const edited = new Set<Word>();
  map.forEach((oldFrom, oldTo, from, to) => {
    if (from === to) return;
    const left = letters.get(oldFrom - 1), right = letters.get(oldTo);
    // An insertion inside an original word edits it even if that insertion is
    // later undone. Non-space text can also extend a word at its outer edge.
    if (left && (left.word === right?.word || /\S/u.test(doc.textBetween(from, from + 1)))) {
      edited.add(left.word);
    }
    if (right && /\S/u.test(doc.textBetween(to - 1, to))) edited.add(right.word);
  });
  const next = new Map<number, Letter>();
  for (const [pos, letter] of letters) {
    // Both sides of this UTF-16 unit must survive. Matching text from a replacement
    // or paste does not establish identity with the removed original.
    const start = map.mapResult(pos, 1);
    const end = map.mapResult(pos + 1, -1);
    if (!edited.has(letter.word) && !start.deleted && !end.deleted && end.pos === start.pos + 1) {
      next.set(start.pos, letter);
    }
  }
  return next;
}

function selectedText(event: CowriteEvent, request: AiRecord | undefined): string | undefined {
  const suggestion = request?.suggestion;
  if (!request || !suggestion || suggestion.suggestion_id !== event.payload.suggestion_id) return;
  if (event.type === "outline_copy") {
    if (request.output === "panel" && event.payload.text === suggestion.proposed
      && sha256Text(suggestion.proposed) === suggestion.proposed_sha256) return suggestion.proposed;
    return;
  }
  if (request.status !== "accepted" || event.payload.base_seq !== request.base_seq
    || (request.resolved_seq != null && event.seq !== request.resolved_seq)
    || event.payload.proposed_sha256 !== suggestion.proposed_sha256) return;
  if (request.output === "continue") {
    const index = event.payload.candidate_index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return;
    const candidate = suggestion.candidates?.[index];
    if (candidate && event.payload.candidate_sha256 === candidate.sha256
      && sha256Text(candidate.text) === candidate.sha256
      && event.payload.applied_sha256 === candidate.sha256) return candidate.text;
  }
  if (request.output === "replace" && event.payload.applied_sha256 === sha256Text(suggestion.proposed)) {
    return suggestion.proposed;
  }
}

/** Label only candidates proven by an intact acceptance and the saved candidate bytes. */
export function verifiedReplayCandidates(events: readonly CowriteEvent[], requests: readonly AiRecord[]) {
  const continuations = new Map(requests.filter(request => request.output === "continue")
    .map(request => [request.suggestion_id, request]));
  const selected = new Map<string, number>();
  const conflicting = new Set<string>();
  for (const event of events) {
    if (event.type !== "ai_accept") continue;
    const id = String(event.payload.suggestion_id);
    const {content_sha256, ...recorded} = event;
    if (eventContentHash(recorded) !== content_sha256 || !selectedText(event, continuations.get(id))) continue;
    if (selected.has(id)) conflicting.add(id);
    else selected.set(id, event.payload.candidate_index as number);
  }
  for (const id of conflicting) selected.delete(id);
  return selected;
}

function markAccepted(frame: Frame, request: AiRecord | undefined) {
  const chosen = selectedText(frame.event, request);
  if (!chosen || !request) return;
  const changed = frame.steps.filter(step => step.map !== StepMap.empty);
  // An acceptance normally contributes one replacement; the remaining steps may add marks.
  // A compound edit without a unique insertion cannot seed word provenance.
  if (changed.length !== 1) return;
  const ranges: Range[] = [];
  changed[0].map.forEach((_oldFrom, _oldTo, from, to) => {
    if (from < to) ranges.push({ from, to });
  });
  if (ranges.length !== 1) return;
  const { from, to } = ranges[0];
  if (frame.doc.textBetween(from, to, "\n") !== chosen || to - from !== chosen.length) return;
  for (const match of chosen.matchAll(/\S+/gu)) {
    const word = { text: match[0], suggestionId: request.suggestion_id };
    for (let offset = 0; offset < word.text.length; offset++) {
      frame.letters.set(from + match.index + offset, { word, offset });
    }
  }
}

function project(doc: PMNode, ranges: Range[], letters: Map<number, Letter>) {
  const parts: ChapterReplayPart[] = [];
  function append(text: string, ai: boolean) {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.ai === ai) last.text += text;
    else parts.push({ text, ai });
  }
  doc.forEach((paragraph, pos) => {
    const start = pos + 1, end = start + paragraph.content.size;
    const scope = ranges.filter(r => r.from < end && r.to > start);
    if (!scope.length || start === end) return;
    if (parts.length) append("\n", false);
    const text = paragraph.textContent;
    const marks = new Map<number, string>();
    paragraph.forEach((node, offset) => {
      const mark = node.marks.find(m => m.type.name === "prov" && m.attrs.origin === "ai");
      if (!mark) return;
      for (let i = 0; i < node.nodeSize; i++) marks.set(start + offset + i, mark.attrs.suggestion_id);
    });
    // Use a whole whitespace-delimited word (Korean eojeol), including attached punctuation.
    // Tokenize in the full paragraph so a clipped Chapter cannot turn a fragment blue.
    for (const match of text.matchAll(/\s+|\S+/gu)) {
      const first = start + match.index, last = first + match[0].length;
      const letter = letters.get(first);
      for (const range of scope) {
        const from = Math.max(first, range.from), to = Math.min(last, range.to);
        if (from >= to) continue;
        const ai = from === first && to === last && letter?.word.text === match[0]
          && Array.from({ length: to - from }, (_, offset) => {
            const pos = from + offset, current = letters.get(pos);
            return current?.word === letter.word && current.offset === offset
              && marks.get(pos) === letter.word.suggestionId;
          }).every(Boolean);
        append(text.slice(from - start, to - start), ai);
      }
    }
  });
  return parts;
}

function earlierRanges(ranges: Range[], { map, before }: StepFrame): Range[] | null {
  let ambiguous = false;
  map.forEach((oldFrom, oldTo, from, to) => {
    if (oldFrom === oldTo) return;
    const removed = before.textBetween(oldFrom, oldTo);
    if (!removed) return;
    if (from === to && Array.from(removed).length === 1) {
      const start = before.resolve(oldFrom), end = before.resolve(oldTo);
      // A single character at a textblock edge cannot straddle the boundary
      // between two Chapters. Inverse mapping keeps the removed text outside a
      // range that only touches the deletion.
      if (start.sameParent(end) && start.parent.isTextblock
        && (start.parentOffset === 0 || end.parentOffset === end.parent.content.size)) return;
    }
    // An interior deletion at a Chapter boundary can hide text on either
    // side of the old boundary, as can a replacement spanning the boundary.
    const ambiguousAt = (pos: number) => from === to ? from === pos : from < pos && pos < to;
    if (ranges.some(r => ambiguousAt(r.from) || ambiguousAt(r.to))) {
      ambiguous = true;
    }
  });
  if (ambiguous) return null;
  const inverse = map.invert();
  const earlier: Range[] = [];
  for (const range of ranges) {
    const from = inverse.map(range.from, 1), to = inverse.map(range.to, -1);
    if (from >= to) continue;
    const last = earlier.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else earlier.push({ from, to });
  }
  return earlier;
}

function onlyChangedText(frame: Frame, insert: boolean): string | undefined {
  let text: string | undefined;
  let ambiguous = false;
  for (const { map, before } of frame.steps) {
    map.forEach((oldFrom, oldTo, from, to) => {
      const pure = insert ? oldFrom === oldTo && from < to : from === to && oldFrom < oldTo;
      if (!pure || text !== undefined) {
        ambiguous = true;
        return;
      }
      text = insert ? frame.doc.textBetween(from, to, "\n") : before.textBetween(oldFrom, oldTo, "\n");
    });
  }
  return ambiguous ? undefined : text;
}

function crossesMoveBoundary(frame: Frame, ranges: Range[]) {
  if (frame.event.type !== "paste_internal" && frame.event.type !== "undo" && frame.event.type !== "redo") return false;
  // In a compound remove+insert operation the log records positions, not a verified
  // source/destination link. Do not attribute the move to one of several Chapters.
  let removes = false, inserts = false, inside = false, outside = false;
  let scoped = ranges;
  for (const step of [...frame.steps].reverse()) {
    step.map.forEach((oldFrom, oldTo, from, to) => {
      removes ||= oldFrom < oldTo;
      inserts ||= from < to;
      const relevant = scoped.some(r => from < r.to && to > r.from);
      inside ||= relevant;
      outside ||= !scoped.some(r => from >= r.from && to <= r.to);
    });
    scoped = earlierRanges(scoped, step) ?? scoped;
  }
  return removes && inserts && inside && outside;
}

const turn = (kind: ChapterReplayTurn["kind"], seq: number, parts: ChapterReplayPart[]): ChapterReplayTurn =>
  ({ kind, start_seq: seq, end_seq: seq, text: parts.map(p => p.text).join(""), parts });

export function buildChapterReplay(
  events: readonly CowriteEvent[], initialDoc: unknown,
  requests: readonly AiRecord[], manifest: ChapterManifest,
): ChapterReplay {
  const schema = editorSchema();
  const verified = replay(events, schema, initialDoc);
  const withoutText = (value: ChapterManifest) => ({
    ...value, chapters: value.chapters.map(chapter => ({...chapter, text: ""})),
  });
  if (verified.error || events.length !== manifest.final_seq
    || sha256Json(withoutText(chapterManifest(verified.doc.toJSON(), manifest.final_seq))) !== sha256Json(withoutText(manifest))) {
    throw Error("Chapter replay differs from frozen document or manifest");
  }
  const initial = schema.nodeFromJSON(initialDoc);
  const byId = new Map(requests.map(request => [request.suggestion_id, request]));
  let doc = initial, letters = new Map<number, Letter>();
  const frames: Frame[] = [];
  const accepted = new Set<string>();
  for (const [i, event] of events.entries()) {
    const { content_sha256, ...recorded } = event;
    if (event.seq !== i + 1 || eventContentHash(recorded) !== content_sha256) {
      throw Error(`invalid Chapter replay event at seq ${event.seq}`);
    }
    if (!DOC_CHANGING.has(event.type)) continue;
    const steps: StepFrame[] = [];
    for (const raw of (event.payload.steps ?? []) as unknown[]) {
      const step = Step.fromJSON(schema, raw);
      const map = step.getMap(), before = doc;
      const result = step.apply(doc);
      if (!result.doc) throw Error("invalid Chapter replay step");
      doc = result.doc;
      steps.push({ map, before });
      if (map !== StepMap.empty) letters = remapLetters(letters, map, doc);
    }
    if (!steps.length) continue;
    const frame = { event, doc, steps, letters };
    if (event.type === "ai_accept" || event.type === "outline_copy") {
      frame.letters = letters = new Map(letters);
      const id = String(event.payload.suggestion_id);
      if (event.type === "outline_copy" || !accepted.has(id)) {
        markAccepted(frame, byId.get(id));
        if (event.type === "ai_accept") accepted.add(id);
      }
    }
    frames.push(frame);
  }

  const possibleMoves = new Map<number, Frame>();
  for (const [i, frame] of frames.entries()) {
    const prior = frames[i - 1];
    if (frame.event.type !== "paste_internal" || prior?.event.type !== "human_input") continue;
    const added = onlyChangedText(frame, true);
    // The editor logs a drag as two events. Matching text signals a possible move;
    // it does not prove that the paste contains those same source characters.
    if (added && onlyChangedText(prior, false) === added) {
      possibleMoves.set(frame.event.seq, { ...frame, steps: [...prior.steps, ...frame.steps] });
    }
  }

  const single = manifest.chapters.length === 1;
  return Object.fromEntries(manifest.chapters.map(chapter => {
    let ranges: Range[] = chapter.spans.map(s => ({ from: s.from_pm, to: s.to_pm }));
    const pictures: ChapterReplayPart[][] = [];
    const scope = (node: PMNode) => single ? [{ from: 0, to: node.content.size }] : ranges;
    for (const frame of [...frames].reverse()) {
      pictures.push(project(frame.doc, scope(frame.doc), frame.letters));
      if (single) continue;
      if (crossesMoveBoundary(possibleMoves.get(frame.event.seq) ?? frame, ranges)) {
        return [chapter.chapter_id, { turns: [], ambiguousSeq: frame.event.seq }];
      }
      for (const step of [...frame.steps].reverse()) {
        const previous = earlierRanges(ranges, step);
        if (!previous) return [chapter.chapter_id, { turns: [], ambiguousSeq: frame.event.seq }];
        ranges = previous;
      }
    }
    const turns = [turn("initial", 0, project(initial, scope(initial), new Map()))];
    for (const frame of frames) {
      const isAi = frame.event.type === "ai_accept" || frame.event.type === "outline_copy";
      const next = turn(isAi ? "ai" : "human", frame.event.seq, pictures.pop()!);
      const last = turns.at(-1)!;
      if (last.text === next.text && JSON.stringify(last.parts) === JSON.stringify(next.parts)) continue;
      if (last.kind === "human" && next.kind === "human") {
        next.start_seq = last.start_seq;
        turns.pop();
      }
      turns.push(next);
    }
    if (turns.at(-1)?.text !== chapter.text) return [chapter.chapter_id, {
      turns: [], ambiguousSeq: manifest.final_seq || null, failure: "final_text_mismatch",
    }];
    return [chapter.chapter_id, { turns, ambiguousSeq: null }];
  }));
}
