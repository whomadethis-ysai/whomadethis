/** Offline only. Never imported by the participant application. No model calls. */
import canonicalize from "canonicalize";
import {Step} from "@tiptap/pm/transform";
import {chapterEvidence, type ChapterManifest, type ChapterEvidenceSchema, type EvidenceLinkLevel} from "../chapter-analysis";
import {eventContentHash, sha256Json, sha256Text} from "../hash";
import {editorSchema, INITIAL_DOC} from "../schema";
import {DOC_CHANGING, type AiRecord, type CowriteEvent} from "../types";

export interface PacketSource {
  events: readonly CowriteEvent[];
  requests: readonly AiRecord[];
  final_document: unknown;
  manifest: ChapterManifest;
  frozen: {evidence_schema?: ChapterEvidenceSchema; manifest_sha256: string; evidence_sha256: string};
}
export interface BlindExcerpt {
  id: string;
  level: EvidenceLinkLevel;
  kind: "event" | "ai_request" | "snapshot";
  text: string;
  excerpt_sha256: string;
  /** Hash of the allowlisted blind source, NOT of participant-bearing raw JSON. */
  source_sha256: string;
}
export interface BlindPacket {
  schema: "chapter-judge-packet-v1";
  unit_id: string;
  chapter_text: string;
  evidence: BlindExcerpt[];
  packet_sha256: string;
}

/** Obtain this digest from a trusted, independently verified export, outside the packet. */
export function packetSourceDigest(source: PacketSource): string {
  return sha256Json({events: source.events, requests: source.requests,
    final_document: source.final_document, manifest: source.manifest, frozen: source.frozen});
}

// This is a derived copy only. Never write it back to snapshots, logs, or the server.
function blindJSON(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(blindJSON);
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ["type", "text", "content", "marks", "attrs"]) {
    if (!(key in obj)) continue;
    if (key === "marks") {
      const marks = (obj.marks as {type: string}[]).filter(m => m.type !== "influence").map(blindJSON);
      if (marks.length) result.marks = marks;
    } else if (key === "attrs") {
      if (obj.type === "prov") {
        const attrs = obj.attrs as Record<string, unknown>;
        result.attrs = Object.fromEntries(["origin", "suggestion_id", "stage", "edited", "after_ai"].map(k => [k, attrs[k]]));
      }
    } else result[key] = blindJSON(obj[key]);
  }
  return result;
}

function blindStep(json: Record<string, unknown>): unknown | null {
  const mark = json.mark as {type?: string} | undefined;
  if (["addMark", "removeMark"].includes(String(json.stepType)) && mark?.type === "influence") return null;
  const result: Record<string, unknown> = {};
  // Only ProseMirror step fields; never arbitrary payload metadata or labels.
  for (const k of ["stepType", "from", "to", "gapFrom", "gapTo", "insert", "structure", "slice", "mark"]) {
    if (k in json) result[k] = k === "slice" ? blindSlice(json[k]) : k === "mark" ? blindJSON(json[k]) : json[k];
  }
  return result;
}
function blindSlice(value: unknown): unknown {
  const s = value as Record<string, unknown>;
  return {...("content" in s ? {content: blindJSON(s.content)} : {}),
    ...("openStart" in s ? {openStart: s.openStart} : {}), ...("openEnd" in s ? {openEnd: s.openEnd} : {})};
}

function verifiedRequests(source: PacketSource): void {
  for (const req of source.requests) {
    if (req.status === "processing") throw Error("ai_in_progress");
    const s = req.suggestion;
    if (!s) continue;
    if (s.suggestion_id !== req.suggestion_id || s.base_seq !== req.base_seq || s.output !== req.output
      || s.button_id !== req.button_id || s.stage !== req.stage) throw Error("AI response identity mismatch");
    const text = s.output === "continue" ? (s.candidates ?? []).map(c => c.text).join("\n") : s.proposed;
    if (sha256Text(text) !== s.proposed_sha256) throw Error("AI response hash mismatch");
  }
  const requests = new Map(source.requests.map(r => [r.suggestion_id, r]));
  for (const event of source.events) {
    if (!["ai_accept", "outline_copy"].includes(event.type)) continue;
    const req = requests.get(String(event.payload.suggestion_id));
    if (!req?.suggestion) throw Error("acceptance missing AI response");
    const p = event.payload;
    if (req.output === "continue") {
      const index = p.candidate_index;
      const candidate = Number.isSafeInteger(index) ? req.suggestion.candidates?.[index as number] : null;
      if (!candidate || candidate.sha256 !== p.candidate_sha256) throw Error("acceptance candidate mismatch");
    } else if (p.proposed_sha256 != null && p.proposed_sha256 !== req.suggestion.proposed_sha256) {
      throw Error("acceptance response hash mismatch");
    }
  }
}

/** Fail closed before any blind projection. trustDigest is an external integrity anchor. */
export function buildBlindChapterPackets(source: PacketSource, trustDigest: string) {
  if (packetSourceDigest(source) !== trustDigest) throw Error("source integrity anchor mismatch");
  if (source.frozen.evidence_schema !== undefined
    && !["chapter-evidence-v1", "chapter-evidence-v2"].includes(source.frozen.evidence_schema)) throw Error("unsupported evidence schema");
  const original = chapterEvidence(source.events, source.requests, source.final_document,
    source.manifest.final_seq, source.frozen.evidence_schema ?? "chapter-evidence-v1");
  if (sha256Json(original.manifest) !== sha256Json(source.manifest)
    || original.manifest_sha256 !== source.frozen.manifest_sha256
    || sha256Json(original) !== source.frozen.evidence_sha256) throw Error("frozen source mismatch");
  if (!source.events.length) throw Error("session identity unavailable");
  const session = source.events[0].session_id;
  if (source.events.some(e => e.session_id !== session)) throw Error("mixed session events");
  verifiedRequests(source);

  const schema = editorSchema();
  let rawDoc = schema.nodeFromJSON(INITIAL_DOC);
  let blindDoc = schema.nodeFromJSON(INITIAL_DOC);
  const events: CowriteEvent[] = [];
  const seqMap = new Map<number, number>([[0, 0]]);
  const origins = new Map<string, {id: string; sha256: string}>();
  const excluded: string[] = [];
  for (const event of [...source.events].sort((a, b) => a.seq - b.seq)) {
    if (!DOC_CHANGING.has(event.type) && !["paste_blocked", "drop_blocked", "blur", "focus", "ai_reject", "ai_stale",
      "ai_error", "ai_reopen", "client_recovery"].includes(event.type) && !event.type.startsWith("x_")) throw Error("unsupported event type");
    const steps: unknown[] = [];
    if (DOC_CHANGING.has(event.type)) {
      for (const json of event.payload.steps as Record<string, unknown>[]) {
        const applied = Step.fromJSON(schema, json).apply(rawDoc);
        if (!applied.doc || applied.failed) throw Error("original replay failed");
        rawDoc = applied.doc;
        const projected = blindStep(json);
        if (projected) {
          const result = Step.fromJSON(schema, projected).apply(blindDoc);
          if (!result.doc || result.failed) throw Error("blind replay failed");
          blindDoc = result.doc;
          steps.push(projected);
        }
        const projectedDoc = schema.nodeFromJSON(blindJSON(rawDoc.toJSON()));
        if (!blindDoc.eq(projectedDoc)) throw Error("blind projection differs from replay");
      }
    }
    if (event.type === "label_mark" && steps.length) throw Error("label event contains non-label operations");
    if (event.type === "label_mark" || event.type.startsWith("x_")
      || (DOC_CHANGING.has(event.type) && (event.payload.steps as unknown[]).length > 0 && !steps.length)) {
      excluded.push(event.event_id);
      seqMap.set(event.seq, events.length);
      continue;
    }
    const payload: Record<string, unknown> = {};
    if (DOC_CHANGING.has(event.type)) payload.steps = steps;
    // All other event metadata is private. Keep only objective AI decision identities.
    if (event.type.startsWith("ai_") || event.type === "outline_copy") {
      // part_index/part_count: which sentence of a panel answer an outline_copy inserted (2.14.0).
      for (const key of ["suggestion_id", "candidate_index", "candidate_sha256", "proposed_sha256", "part_index", "part_count"]) {
        if (key in event.payload) payload[key] = event.payload[key];
      }
    }
    const base = {event_id: `B${events.length + 1}`, session_id: "blind", seq: events.length + 1,
      ts: "", type: event.type, payload};
    events.push({...base, content_sha256: eventContentHash(base)});
    seqMap.set(event.seq, events.length);
    origins.set(`E:${base.event_id}`, {id: `E:${event.event_id}`, sha256: event.content_sha256});
  }
  const requests: AiRecord[] = source.requests.map(r => ({
    suggestion_id: r.suggestion_id, button_id: r.button_id, stage: r.stage, output: r.output,
    status: r.status, base_seq: seqMap.get(r.base_seq)!, started_at: "", resolved_seq: null,
    context: r.context, model_id: r.model_id ?? null,
    suggestion: r.suggestion ? {
      suggestion_id: r.suggestion.suggestion_id, button_id: r.suggestion.button_id, stage: r.suggestion.stage,
      output: r.suggestion.output, original: r.suggestion.original, proposed: r.suggestion.proposed,
      proposed_sha256: r.suggestion.proposed_sha256, base_seq: seqMap.get(r.suggestion.base_seq)!,
      ...(r.suggestion.candidates ? {candidates: r.suggestion.candidates.map(c => ({text: c.text, sha256: c.sha256}))} : {}),
    } : null,
  })).sort((a, b) => a.base_seq - b.base_seq || a.suggestion_id.localeCompare(b.suggestion_id));
  for (const req of source.requests) origins.set(`R:${req.suggestion_id}`, {id: `R:${req.suggestion_id}`, sha256: sha256Json(req)});
  const blind = chapterEvidence(events, requests, blindDoc.toJSON(), events.length);
  const requestMap = new Map(requests.map(r => [`R:${r.suggestion_id}`, r]));
  const eventMap = new Map(events.map(e => [`E:${e.event_id}`, e]));
  const context = {paragraphs: blindDoc.toJSON().content, chapters: blind.manifest.chapters};
  const excerpts: BlindExcerpt[] = [];
  const citations: {id: string; original_id: string; original_sha256: string; blind_source_sha256: string}[] = [];
  for (const entry of blind.ledger) {
    const object = entry.kind === "event" ? eventMap.get(entry.evidence_id)! : requestMap.get(entry.evidence_id)!;
    // Replay-derived links/reasons come ONLY from blind history, never the original ledger.
    const data = {source: object, chapter_ids: entry.chapter_ids, reason: entry.reason,
      inserted_survives: entry.inserted_survives,
      ...(entry.text_before !== undefined ? {text_before: entry.text_before, text_after: entry.text_after} : {})};
    const text = canonicalize(data)!;
    const sourceHash = sha256Json(object);
    const id = `EV:${entry.evidence_id}`;
    excerpts.push({id, level: entry.level, kind: entry.kind, text,
      excerpt_sha256: sha256Text(text), source_sha256: sourceHash});
    const origin = origins.get(entry.evidence_id)!;
    citations.push({id, original_id: origin.id, original_sha256: origin.sha256, blind_source_sha256: sourceHash});
  }
  const contextText = canonicalize(context)!;
  excerpts.push({id: "EV:document", kind: "snapshot", level: "global", text: contextText,
    excerpt_sha256: sha256Text(contextText), source_sha256: sha256Json(context)});
  citations.push({id: "EV:document", original_id: "final_document", original_sha256: sha256Json(source.final_document),
    blind_source_sha256: sha256Json(context)});
  const packets: BlindPacket[] = blind.manifest.chapters.map(chapter => {
    const evidence = excerpts.map(excerpt => {
      const entry = blind.ledger.find(e => `EV:${e.evidence_id}` === excerpt.id);
      // A structural link to another Chapter must not become eligible evidence for this one.
      return entry && ["direct", "candidate"].includes(excerpt.level) && !entry.chapter_ids.includes(chapter.chapter_id)
        ? {...excerpt, level: "unattributed" as const} : excerpt;
    });
    const body = {schema: "chapter-judge-packet-v1" as const,
      unit_id: `U:${sha256Text(session)}:${chapter.chapter_id}`, chapter_text: chapter.text, evidence};
    return {...body, packet_sha256: sha256Json(body)};
  });
  // This audit MUST NOT be sent to a judge. It binds blinded projections to untouched originals.
  return {packets, audit: {source_sha256: trustDigest, original_manifest_sha256: original.manifest_sha256,
    excluded_event_ids: excluded, citations, packet_sha256s: packets.map(p => p.packet_sha256)}};
}

/** Rebuilding checks both packet sealing and every source/excerpt, including forged/resealed packets. */
export function verifyBlindChapterPacket(packet: BlindPacket, source: PacketSource, trustDigest: string): void {
  const expected = buildBlindChapterPackets(source, trustDigest).packets.find(p => p.unit_id === packet.unit_id);
  if (!expected || sha256Json(expected) !== sha256Json(packet)) throw Error("packet differs from verified source");
}
