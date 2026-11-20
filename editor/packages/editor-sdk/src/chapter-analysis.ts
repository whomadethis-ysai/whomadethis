/**
 * Document-grounded review analysis. This module NEVER estimates psychological ownership,
 * creative authorship, or semantic influence. Raw event and AI-request coverage is exhaustive;
 * structural links are explicitly distinguished from unknown/unattributable history.
 *
 * Only call on a submitted, immutable session using GET /doc?from_start=true. The
 * result is a derived, replay-verifiable evidence artifact, not a replacement for logs.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { Step } from "@tiptap/pm/transform";
import { eventContentHash, sha256Json, sha256Text } from "./hash";
import { INITIAL_DOC, editorSchema } from "./schema";
import { DOC_CHANGING, type AiRecord, type CowriteEvent } from "./types";

export const CHAPTER_POLICY = "document-grounded-v1" as const;
export type EvidenceLinkLevel = "direct" | "candidate" | "global" | "unattributed" | "operational";

export interface ChapterSpan {
  paragraph_index: number;
  /** Unicode code-point offsets, end exclusive; not JS UTF-16 indices. */
  start_cp: number;
  end_cp: number;
  /** Derived ProseMirror positions, end exclusive. Never treat these as Python indices. */
  from_pm: number;
  to_pm: number;
}
export interface ChapterUnit {
  chapter_id: string;
  spans: ChapterSpan[];
  text: string;
  text_sha256: string;
  length_cp: number;
}
export interface ChapterManifest {
  schema: "chapter-manifest-v1";
  segmentation_policy: typeof CHAPTER_POLICY;
  final_seq: number;
  final_doc_sha256: string;
  chapters: ChapterUnit[];
  /** Number of code points covered, excludes paragraph separators and empty paragraphs. */
  covered_cp: number;
}
export interface EvidenceEntry {
  evidence_id: string;
  kind: "event" | "ai_request";
  seq: number;
  event_type: string;
  suggestion_id: string | null;
  level: EvidenceLinkLevel;
  chapter_ids: string[];
  /** What the system attests, not a creative attribution or semantic inference. */
  reason: string;
  /** Binds evidence to the unchanged event or the complete exposed request record. */
  source_sha256: string;
  /** Event-inserted text still traceable by position, or null for non-insertion events. */
  inserted_survives: boolean | null;
  /** Replay-derived document text for reviewing edits; never semantic attribution. */
  text_before?: string;
  text_after?: string;
  /** Request metadata, not a per-candidate model certification. Null means not recorded. */
  model_id?: string | null;
  candidate_sha256s?: string[];
}
export type ChapterEvidenceSchema = "chapter-evidence-v1" | "chapter-evidence-v2";
export interface ChapterEvidence {
  schema: ChapterEvidenceSchema;
  manifest: ChapterManifest;
  manifest_sha256: string;
  ledger: EvidenceEntry[];
  coverage: {
    events_expected: number;
    events_accounted: number;
    ai_requests_expected: number;
    ai_requests_accounted: number;
    missing_ids: string[];
  };
  final_ai_chars_by_chapter: Record<string, Record<string, number>>;
  /** Participant-authored influence labels, NOT verified causal or creative attribution. */
  final_self_labeled_influence_by_chapter: Record<string, Record<string, number>>;
}

interface Atom {paragraphIndex: number; start: number; end: number; text: string; length: number; pmStart: number}
interface Paragraph {index: number; text: string; pmStart: number}
interface TrackedRange {id: string; from: number; to: number; disturbed: boolean; alive: boolean}

const cp = (s: string) => Array.from(s).length;
const utf16Offset = (s: string, codepoints: number) => Array.from(s).slice(0, codepoints).join("").length;

function paragraphs(doc: PMNode): Paragraph[] {
  const result: Paragraph[] = [];
  doc.forEach((child, offset, index) => {
    if (child.type.name !== "paragraph") throw new Error("chapter-v1 supports paragraph nodes only");
    child.descendants((node) => {
      if (!node.isText) throw new Error("chapter-v1 does not yet support hardBreak/inline atoms");
    });
    result.push({index, text: child.textContent, pmStart: offset + 1});
  });
  return result;
}

/** Split only at explicit sentence punctuation followed by whitespace. No AI/attribution inputs. */
function sentenceAtoms(p: Paragraph): Atom[] {
  const result: Atom[] = [];
  const chars = Array.from(p.text);
  const text = p.text;
  const endOffsets = new Set<number>();
  const re = /[.!?。！？]+[”’"')\]]*(?:\s+|$)/gu;
  for (const match of text.matchAll(re)) endOffsets.add(cp(text.slice(0, match.index! + match[0].length)));
  endOffsets.add(chars.length);
  let from = 0;
  for (const to of [...endOffsets].sort((a, b) => a - b)) {
    if (to <= from) continue;
    result.push({paragraphIndex: p.index, start: from, end: to, text: chars.slice(from, to).join(""), length: to - from, pmStart: p.pmStart});
    from = to;
  }
  return result;
}

/** Pick adjacent groups by balanced code-point length; no event/AI data influence boundaries. */
function groupAtoms(atoms: Atom[], count: number): Atom[][] {
  if (count >= atoms.length) return atoms.map(a => [a]);
  const pref = [0];
  for (const a of atoms) pref.push(pref.at(-1)! + a.length);
  const ideal = pref.at(-1)! / count;
  const dp: number[][] = Array.from({length: count + 1}, () => Array(atoms.length + 1).fill(Infinity));
  const prev: number[][] = Array.from({length: count + 1}, () => Array(atoms.length + 1).fill(-1));
  dp[0][0] = 0;
  for (let k = 1; k <= count; k++) {
    for (let i = k; i <= atoms.length; i++) {
      for (let j = k - 1; j < i; j++) {
        if (!Number.isFinite(dp[k - 1][j])) continue;
        const length = pref[i] - pref[j];
        const penalty = (length - ideal) ** 2 + (length < 30 ? 2000 : 0);
        const cost = dp[k - 1][j] + penalty;
        if (cost < dp[k][i]) {dp[k][i] = cost; prev[k][i] = j;}
      }
    }
  }
  const groups: Atom[][] = [];
  let i = atoms.length;
  for (let k = count; k > 0; k--) {
    const j = prev[k][i];
    if (j < 0) throw new Error("chapter segmentation failed");
    groups.push(atoms.slice(j, i)); i = j;
  }
  return groups.reverse();
}

export function chapterManifest(docJson: unknown, finalSeq: number): ChapterManifest {
  if (!Number.isSafeInteger(finalSeq) || finalSeq < 0) throw new Error("invalid final_seq");
  const doc = editorSchema().nodeFromJSON(docJson);
  const ps = paragraphs(doc);
  const total = ps.reduce((s, p) => s + cp(p.text), 0);
  if (!total) throw new Error("cannot review an empty document");
  const target = Math.min(5, Math.max(1, Math.round(total / 130)));
  const nonempty = ps.filter(p => p.text.length > 0);
  // Keep paragraphs intact whenever they already provide enough distinct units.
  const atoms: Atom[] = nonempty.length >= target
    ? nonempty.map(p => ({paragraphIndex:p.index, start:0, end:cp(p.text), text:p.text, length:cp(p.text), pmStart:p.pmStart}))
    : nonempty.flatMap(sentenceAtoms);
  const groups = groupAtoms(atoms, Math.min(target, atoms.length));
  const chapters = groups.map((group, idx): ChapterUnit => {
    const spans: ChapterSpan[] = [];
    for (const a of group) {
      const last = spans.at(-1);
      if (last && last.paragraph_index === a.paragraphIndex && last.end_cp === a.start) {
        last.end_cp = a.end;
        last.to_pm = a.pmStart + utf16Offset(ps[a.paragraphIndex].text, a.end);
      } else {
        const t = ps[a.paragraphIndex].text;
        spans.push({
          paragraph_index: a.paragraphIndex, start_cp: a.start, end_cp: a.end,
          from_pm: a.pmStart + utf16Offset(t, a.start),
          to_pm: a.pmStart + utf16Offset(t, a.end),
        });
      }
    }
    const text = spans.map(s => Array.from(ps[s.paragraph_index].text).slice(s.start_cp, s.end_cp).join("")).join("\n");
    return {chapter_id:`C${String(idx+1).padStart(2,"0")}`, spans, text, text_sha256:sha256Text(text), length_cp:group.reduce((s,a)=>s+a.length,0)};
  });
  // Every text code point must belong to exactly one Chapter. Empty paragraphs are allowed.
  for (const p of ps) {
    let covered = 0;
    const entries = chapters.flatMap(ch => ch.spans.filter(s => s.paragraph_index === p.index));
    entries.sort((a,b)=>a.start_cp-b.start_cp);
    for (const span of entries) {
      if (span.start_cp !== covered || span.end_cp < span.start_cp) throw new Error("chapter overlap or gap");
      covered = span.end_cp;
    }
    if (covered !== cp(p.text)) throw new Error("chapter does not cover final document");
  }
  return {schema:"chapter-manifest-v1",segmentation_policy:CHAPTER_POLICY,final_seq:finalSeq,
    final_doc_sha256:sha256Json(doc.toJSON()),chapters,covered_cp:total};
}

function intersects(a: number, b: number, x: number, y: number) {return a < y && x < b;}
function affectedChapters(range: TrackedRange, manifest: ChapterManifest): string[] {
  return manifest.chapters.filter(ch => ch.spans.some(s => intersects(range.from,range.to,s.from_pm,s.to_pm))).map(ch => ch.chapter_id);
}

/**
 * Provenance is evidence for a particular insertion event only when it remains
 * inside that event's replay-tracked range. A suggestion_id can be accepted
 * more than once, so a mark elsewhere in the final document is insufficient.
 */
function eventProvenanceChapters(
  doc: PMNode, ranges: readonly TrackedRange[], manifest: ChapterManifest, suggestionId: string,
): string[] {
  const ids = new Set<string>();
  for (const range of ranges) {
    if (!range.alive) continue;
    doc.descendants((node, pos) => {
      if (!node.isText || !node.marks.some(m => m.type.name === "prov"
        && m.attrs.origin === "ai" && m.attrs.suggestion_id === suggestionId)) return;
      const from = Math.max(pos, range.from);
      const to = Math.min(pos + node.nodeSize, range.to);
      if (from >= to) return;
      for (const chapter of manifest.chapters) {
        if (chapter.spans.some(span => intersects(from, to, span.from_pm, span.to_pm))) {
          ids.add(chapter.chapter_id);
        }
      }
    });
  }
  return [...ids].sort();
}

/** Count surviving final marks only; `influence` is an author self-label, not a causal fact. */
function markedText(doc: PMNode, manifest: ChapterManifest, markName: "prov" | "influence"): Record<string, Record<string,number>> {
  const result: Record<string,Record<string,number>> = Object.fromEntries(manifest.chapters.map(c=>[c.chapter_id,{}]));
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const mark = node.marks.find(m=>m.type.name===markName && (markName!=="prov" || m.attrs.origin==="ai")
      && typeof m.attrs.suggestion_id==="string" && !!m.attrs.suggestion_id);
    if (!mark) return;
    const suggestion = mark.attrs.suggestion_id as string;
    for (const ch of manifest.chapters) {
      for (const span of ch.spans) {
        const from = Math.max(pos, span.from_pm), to = Math.min(pos+node.nodeSize,span.to_pm);
        if (from < to) {
          const n = cp(node.text!.slice(from-pos,to-pos));
          result[ch.chapter_id][suggestion] = (result[ch.chapter_id][suggestion] ?? 0) + n;
        }
      }
    }
  });
  return result;
}

/** Explicit immutable projection. Mutable request status and future API fields are excluded. */
export function chapterRequestSourceHash(req: AiRecord): string {
  return sha256Json({
    suggestion_id:req.suggestion_id, base_seq:req.base_seq, context:req.context,
    model_id:req.model_id??null,
    proposed_sha256:req.suggestion?.proposed_sha256??null,
    candidate_sha256s:req.suggestion?.candidates?.map(c=>c.sha256)??[],
  });
}

/**
 * The AI request behind one evidence entry, for showing what was proposed. An event entry has
 * none (request null). `candidates` is null when the answer had no candidate list (a replace
 * or panel answer), so an empty list from a continue request stays distinguishable.
 */
export function requestEvidence(entry: Pick<EvidenceEntry,"kind"|"suggestion_id">, requests: readonly AiRecord[]):
    {request: AiRecord | null; candidates: string[] | null; proposed: string | null} {
  const request = entry.kind==="ai_request" ? requests.find(r=>r.suggestion_id===entry.suggestion_id) ?? null : null;
  return {request, candidates: request?.suggestion?.candidates?.map(c=>c.text) ?? null, proposed: request?.suggestion?.proposed ?? null};
}

/** Replay result: final document, one ledger entry per event, and every traced insertion range. */
interface InsertionTrace {
  ordered: CowriteEvent[];
  doc: PMNode;
  finalSeq: number;
  entries: Map<string, EvidenceEntry>;
  tracked: TrackedRange[];
}

/**
 * Replay every event from INITIAL_DOC, verifying seq continuity and content hashes, and track each
 * insertion interval through later steps. No manifest, AI request or rating is consulted here.
 */
function traceInsertions(events: readonly CowriteEvent[]): InsertionTrace {
  const schema = editorSchema();
  const ordered = [...events].sort((a,b)=>a.seq-b.seq);
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  let seq = 0;
  const tracked: TrackedRange[] = [];
  const entries = new Map<string, EvidenceEntry>();
  for (const ev of ordered) {
    if (ev.seq !== seq+1) throw new Error(`missing/duplicate seq after ${seq}`);
    const {content_sha256, ...rest} = ev;
    if (eventContentHash(rest) !== content_sha256) throw new Error(`event hash mismatch at ${ev.seq}`);
    seq = ev.seq;
    const id = `E:${ev.event_id}`;
    if (entries.has(id)) throw new Error(`duplicate event_id ${ev.event_id}`);
    const suggestion = typeof ev.payload.suggestion_id === "string" ? ev.payload.suggestion_id : null;
    entries.set(id, {evidence_id:id,kind:"event",seq:ev.seq,event_type:ev.type,suggestion_id:suggestion,
      level:DOC_CHANGING.has(ev.type)?"unattributed":/^(focus|blur|paste_blocked|drop_blocked|client_recovery|x_)/.test(ev.type)?"operational":"unattributed",
      chapter_ids:[],reason:"no final-text linkage established",source_sha256:ev.content_sha256,inserted_survives:null});
    if (!DOC_CHANGING.has(ev.type)) continue;
    const steps = ev.payload.steps;
    if (!Array.isArray(steps)) throw new Error(`steps missing at ${ev.seq}`);
    entries.get(id)!.text_before = doc.textBetween(0,doc.content.size,"\n","\n");
    for (const json of steps) {
      const step = Step.fromJSON(schema, json);
      const map = step.getMap();
      const changes: {oldStart:number;oldEnd:number;newStart:number;newEnd:number}[]=[];
      map.forEach((oldStart,oldEnd,newStart,newEnd)=>changes.push({oldStart,oldEnd,newStart,newEnd}));
      // Old insertion ranges must be mapped through subsequent changes. Any overlapping
      // edit downgrades positional evidence; deletion never silently proves authorship.
      for (const track of tracked) {
        if (!track.alive) continue;
        if (changes.some(c => (c.oldStart < track.to && c.oldEnd > track.from)
            || (c.oldStart===c.oldEnd && c.oldStart>track.from && c.oldStart<track.to))) track.disturbed = true;
        const a = map.map(track.from,1), b = map.map(track.to,-1);
        if (a >= b) {track.alive=false;continue;}
        track.from = a; track.to = b;
      }
      const applied = step.apply(doc);
      if (applied.failed || !applied.doc) throw new Error(`step failed at ${ev.seq}: ${applied.failed}`);
      doc = applied.doc;
      for (const change of changes) {
        if (change.newEnd > change.newStart) tracked.push({id,from:change.newStart,to:change.newEnd,disturbed:false,alive:true});
      }
    }
    entries.get(id)!.text_after = doc.textBetween(0,doc.content.size,"\n","\n");
  }
  return {ordered, doc, finalSeq: seq, entries, tracked};
}

/**
 * Replay the *entire* input. Input events MUST start at seq=1 and have no gaps;
 * `aiRequests` MUST contain the complete request records, even unaccepted ones.
 * No server response or participant rating may be passed into segmentation.
 */
export function chapterEvidence(
  events: readonly CowriteEvent[], aiRequests: readonly AiRecord[],
  finalDocJson: unknown, finalSeq: number,
  evidenceSchema: ChapterEvidenceSchema = "chapter-evidence-v2",
): ChapterEvidence {
  const expected = chapterManifest(finalDocJson, finalSeq);
  const trace = traceInsertions(events);
  if (trace.finalSeq !== finalSeq) throw new Error(`final_seq ${finalSeq} differs from replayed ${trace.finalSeq}`);
  if (sha256Json(trace.doc.toJSON()) !== expected.final_doc_sha256) throw new Error("replayed final document hash differs");
  return linkEvidence(trace, expected, events.length, aiRequests, finalSeq, evidenceSchema);
}

/** Link traced insertions, final marks and AI requests to the manifest's Chapters. */
function linkEvidence(
  {ordered, doc, entries, tracked}: InsertionTrace, expected: ChapterManifest, eventCount: number,
  aiRequests: readonly AiRecord[], finalSeq: number, evidenceSchema: ChapterEvidenceSchema,
): ChapterEvidence {
  const finalAi = markedText(doc,expected,"prov");
  const finalInfluence = markedText(doc,expected,"influence");
  const byEvent = new Map<string,TrackedRange[]>();
  for (const t of tracked) {const group=byEvent.get(t.id)??[]; group.push(t);byEvent.set(t.id,group);}
  for (const entry of entries.values()) {
    const anchors = byEvent.get(entry.evidence_id)??[];
    if (anchors.length) {
      const live = anchors.filter(a=>a.alive && affectedChapters(a,expected).length>0);
      const ids = new Set(live.flatMap(a=>affectedChapters(a,expected)));
      entry.inserted_survives = live.length>0;
      entry.chapter_ids = [...ids].sort();
      if (ids.size) {
        entry.level = live.some(a=>a.disturbed)?"candidate":"direct";
        entry.reason = entry.level==="direct"?"inserted interval traced to final text without overlapping changes":"inserted interval subsequently modified; location only is not proof of origin";
      } else {
        entry.reason="inserted text no longer traceable in final document";
      }
    }
    if (["ai_accept","outline_copy"].includes(entry.event_type) && entry.suggestion_id) {
      const provenance = eventProvenanceChapters(doc, anchors, expected, entry.suggestion_id);
      if (provenance.length) {
        // A source mark can prove this event's insertion only within its own
        // traced range, never within another acceptance of the same suggestion.
        entry.chapter_ids = provenance;
        entry.level = anchors.some(a => a.alive && a.disturbed) ? "candidate" : "direct";
        entry.inserted_survives = true;
        entry.reason = entry.level === "direct"
          ? "AI source mark survives within this acceptance event's traced insertion"
          : "AI source mark survives within a modified insertion; origin of edits unverified";
      } else if (entry.level === "direct") {
        // A position alone cannot certify AI provenance after a mark is lost.
        entry.level = "candidate";
        entry.reason = "insertion position survives, but its AI source mark is not verified";
      }
    }
    if (entry.event_type === "ai_reject" && entry.suggestion_id) {
      const selfLabeled = Object.keys(finalInfluence).filter(ch=>(finalInfluence[ch][entry.suggestion_id!]??0)>0);
      if (selfLabeled.length) {
        entry.chapter_ids = selfLabeled;
        entry.level = "candidate";
        entry.reason="writer explicitly labeled this rejected suggestion as influential; causal attribution unverified";
      }
    }
    if (entry.chapter_ids.length > 1 && entry.level === "direct") {
      // Retain direct cross-Chapter evidence, rather than pretending one owner.
      entry.reason += "; relates to multiple chapters";
    }
  }
  const reqIds = new Set<string>();
  for (const req of aiRequests) {
    if (reqIds.has(req.suggestion_id)) throw new Error(`duplicate AI request ${req.suggestion_id}`);
    reqIds.add(req.suggestion_id);
    for (const candidate of req.suggestion?.candidates??[]) {
      if(sha256Text(candidate.text)!==candidate.sha256) throw new Error(`candidate hash mismatch: ${req.suggestion_id}`);
    }
    if (!Number.isSafeInteger(req.base_seq) || req.base_seq<0 || req.base_seq>finalSeq) throw new Error(`invalid AI request base_seq ${req.suggestion_id}`);
    const accepted = [...entries.values()].filter(e=>["ai_accept","outline_copy"].includes(e.event_type) && e.suggestion_id===req.suggestion_id);
    const selfLabeled = Object.keys(finalInfluence).filter(ch=>(finalInfluence[ch][req.suggestion_id]??0)>0);
    const chapters = [...new Set([...accepted.flatMap(a=>a.chapter_ids),...selfLabeled])].sort();
    entries.set(`R:${req.suggestion_id}`,{evidence_id:`R:${req.suggestion_id}`,kind:"ai_request",seq:req.base_seq,
      event_type:evidenceSchema==="chapter-evidence-v1"?`ai_request:${req.status}`:"ai_request",suggestion_id:req.suggestion_id,
      source_sha256:evidenceSchema==="chapter-evidence-v1"?sha256Json({...req,model_id:req.model_id??null}):chapterRequestSourceHash(req),
      model_id:req.model_id??null,candidate_sha256s:req.suggestion?.candidates?.map(c=>c.sha256)??[],
      level:chapters.length?"candidate":req.context===""?"global":"unattributed",chapter_ids:chapters,
      reason:chapters.length?(selfLabeled.length?"writer labeled AI influence or accepted text survives; no independent semantic causation claim":"request associated with an accepted suggestion; no independent semantic influence claim"):req.context===""?"topic/document request has global scope, without verified Chapter influence":"request retained without final chapter attribution",
      inserted_survives:null});
  }
  // Absence of a request is an integrity error rather than a silent omission.
  for (const e of entries.values()) {
    if (e.kind==="event" && ["ai_accept","outline_copy","ai_reject","ai_stale","ai_reopen"].includes(e.event_type) && e.suggestion_id && !reqIds.has(e.suggestion_id)) {
      throw new Error(`suggestion event lacks AI request: ${e.suggestion_id}`);
    }
  }
  const ledger=[...entries.values()].sort((a,b)=>a.seq-b.seq || a.evidence_id.localeCompare(b.evidence_id));
  const missingIds=[...ordered.map(e=>`E:${e.event_id}`),...aiRequests.map(r=>`R:${r.suggestion_id}`)]
    .filter(id=>!entries.has(id));
  if (missingIds.length || entries.size!==ordered.length+aiRequests.length) throw new Error("ledger coverage mismatch");
  return {schema:evidenceSchema,manifest:expected,manifest_sha256:sha256Json(expected),
    ledger,coverage:{events_expected:eventCount,events_accounted:ledger.filter(l=>l.kind==="event").length,
      ai_requests_expected:aiRequests.length,ai_requests_accounted:ledger.filter(l=>l.kind==="ai_request").length,missing_ids:missingIds},
    final_ai_chars_by_chapter:finalAi,final_self_labeled_influence_by_chapter:finalInfluence};
}
