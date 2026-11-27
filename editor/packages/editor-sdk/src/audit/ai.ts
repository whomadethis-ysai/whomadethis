/**
 * AI record audit of one exported session (check S9), run by verify-sessions after a verified
 * replay. Until now these were checked by hand:
 *
 * - pairing: every RES row (`AI#<id>#RES#<n>`) belongs to a REQ row and an attempt it had; an
 *   answered REQ (it has `response`) has the RES of its attempt without `error_code`; a RES
 *   with `error_code` of the REQ's attempt means that REQ `failed` with the same code; a REQ
 *   `failed` with a model error (anything but `abandoned_processing`, which writes no RES)
 *   has that RES.
 * - response_hash: the stored `proposed_sha256` is the hash of the stored answer (replace and
 *   panel: `proposed`; continue: every candidate's `sha256` and the set "\n".join(texts)).
 * - status: each resolving event (`ai_accept`, `ai_reject`, `ai_stale`) names a REQ of this
 *   session with the same `base_seq` and `proposed_sha256`, and the event at a REQ's
 *   `resolved_seq` is the one that gave it its status (accepted, rejected, stale, dismissed,
 *   client_error). An event the server did not apply (another resolution won) is allowed only
 *   when the session carries the server's `ai_conflict` flag.
 * - accept_text: for each applied `ai_accept`, the text that went in (the answer or chosen
 *   candidate, after `x_postprocess` when there is one) hashes to `applied_sha256`
 *   (and continue: `candidate_sha256` is that candidate's stored hash); before the accept no
 *   character carries the suggestion's AI mark; after it the AI-marked characters of the
 *   suggestion are exactly the changed middle (replace, SPEC 7.5 case 2) or the candidate
 *   (continue), contiguous, with paragraph breaks as "\n".
 *
 * Only hashes and ids go into the result (never participant text). Never throws for a bad
 * session: problems become `status: "failed"` with the first one as `reason`.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { commonEnds } from "../common-ends";
import { sha256Text } from "../hash";
import { applySteps } from "../replay";
import { INITIAL_DOC, editorSchema } from "../schema";
import { DOC_CHANGING, type CowriteEvent } from "../types";
import type { ExportMeta, ReadSessionFile } from "./types";

export const AI_AUDIT_VERSION = 1;

/** One applied ai_accept: hashes of what the document shows before and after it. */
export interface AiAcceptCheck {
  suggestion_id: string;
  seq: number;
  /** sha256 of the AI-marked text of this suggestion right before the accept; null: none. */
  marked_before_sha256: string | null;
  /** sha256 of the AI-marked span right after the accept ("\n" between paragraphs); null: none. */
  marked_after_sha256: string | null;
  /** sha256 of the span the accept should mark (the changed middle or the candidate); null: nothing to mark. */
  expected_marked_sha256: string | null;
  /** sha256 of the text that went in, recomputed from the stored answer (and x_postprocess). */
  applied_sha256: string | null;
  ok: boolean;
}

export interface AiAudit {
  version: number;
  /** skipped: the replay failed, so nothing was recomputed. */
  status: "verified" | "failed" | "skipped";
  reason: string | null;
  /** Each true when that check passed; null when skipped. */
  checks: { pairing: boolean; response_hash: boolean; status: boolean; accept_text: boolean } | null;
  counts: { requests: number; responses: number; accepts: number; flagged_conflicts: number };
  accepts: AiAcceptCheck[];
  /** Every problem (ids, seqs and statuses only), first 50. */
  problems: string[];
}

type Check = keyof NonNullable<AiAudit["checks"]>;
type Row = Record<string, unknown>;

interface Suggestion {
  output?: string;
  original?: unknown;
  proposed?: unknown;
  proposed_sha256?: unknown;
  candidates?: { text?: unknown; sha256?: unknown }[];
}

interface Req {
  id: string;
  row: Row;
  output: string;
  status: string;
  attempt: number;
  base_seq: number | null;
  resolved_seq: number | null;
  response: Suggestion | null;
}

const PROV = "prov";
const MAX_PROBLEMS = 50;
const RESOLVED_BY: Record<string, string> = {
  accepted: "ai_accept",
  rejected: "ai_reject",
  dismissed: "ai_reject",
  stale: "ai_stale",
};
const STATUS_OF: Record<string, (output: string) => string> = {
  ai_accept: () => "accepted",
  ai_reject: (output) => (output === "continue" ? "dismissed" : "rejected"),
  ai_stale: () => "stale",
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The skipped audit of a session whose replay failed. */
export function skippedAiAudit(): AiAudit {
  return {
    version: AI_AUDIT_VERSION, status: "skipped", reason: "replay_failed", checks: null,
    counts: { requests: 0, responses: 0, accepts: 0, flagged_conflicts: 0 }, accepts: [], problems: [],
  };
}

/**
 * The text and position span carrying `prov` AI marks of suggestion `id`, or null when no
 * character does. `contiguous` is false when other text sits between the first and the last
 * marked character.
 */
export function aiMarkedSpan(doc: PMNode, id: string): { text: string; contiguous: boolean } | null {
  let first = -1;
  let last = -1;
  let marked = 0;
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const m = node.marks.find((k) => k.type.name === PROV);
    if (m?.attrs.origin === "ai" && m.attrs.suggestion_id === id) {
      if (first < 0) first = pos;
      last = pos + node.nodeSize;
      marked += node.text!.length;
    }
  });
  if (first < 0) return null;
  let between = 0;
  doc.nodesBetween(first, last, (node, pos) => {
    if (!node.isText) return;
    between += Math.min(last, pos + node.nodeSize) - Math.max(first, pos);
  });
  return { text: doc.textBetween(first, last, "\n"), contiguous: between === marked };
}

/** What an accept marks as AI text: the inserted text without the paragraph breaks at its ends. */
function expectedSpan(inserted: string): string {
  return inserted.replace(/^\n+|\n+$/g, "");
}

export function auditAiRecords(read: ReadSessionFile, meta: ExportMeta): AiAudit {
  const problems: string[] = [];
  const failed = new Set<Check>();
  const problem = (check: Check, text: string) => {
    failed.add(check);
    problems.push(`${check}: ${text}`);
  };
  const flags = Array.isArray(meta.integrity_flags) ? (meta.integrity_flags as unknown[]) : [];
  const conflictFlagged = flags.includes("ai_conflict");
  const events: CowriteEvent[] = (read("events.jsonl") ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const rows: Row[] = (read("ai.jsonl") ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));

  // REQ and RES rows by suggestion id (SK S#<sid>#AI#<id>#REQ | #RES#<attempt>).
  const reqs = new Map<string, Req>();
  const res: { id: string; attempt: number; row: Row }[] = [];
  for (const row of rows) {
    const parts = String(row.SK ?? "").split("#");
    const id = parts[3] ?? "";
    if (parts[4] === "REQ" && parts.length === 5) {
      let response: Suggestion | null = null;
      if (typeof row.response === "string") {
        try {
          response = JSON.parse(row.response) as Suggestion;
        } catch {
          problem("response_hash", `${id} response is not JSON`);
        }
      }
      reqs.set(id, {
        id, row, response,
        output: str(row.output) || "replace",
        status: str(row.status) ?? "",
        attempt: num(row.attempt) ?? 1,
        base_seq: num(row.base_seq),
        resolved_seq: num(row.resolved_seq),
      });
    } else if (parts[4] === "RES" && parts.length === 6 && /^[1-9]\d*$/.test(parts[5])) {
      res.push({ id, attempt: Number(parts[5]), row });
    } else {
      problem("pairing", `unexpected AI row ${parts.slice(3).join("#") || "(no SK)"}`);
    }
  }

  // pairing
  const resOf = (id: string, attempt: number) => res.find((r) => r.id === id && r.attempt === attempt);
  for (const r of res) {
    const req = reqs.get(r.id);
    if (!req) problem("pairing", `RES ${r.id}#${r.attempt} has no REQ`);
    else if (r.attempt > req.attempt) problem("pairing", `RES ${r.id}#${r.attempt} after the REQ's attempt ${req.attempt}`);
    else if (r.attempt === req.attempt && typeof r.row.error_code === "string" &&
      (req.status !== "failed" || req.row.error_code !== r.row.error_code)) {
      problem("pairing", `RES ${r.id}#${r.attempt} has error ${r.row.error_code} but the REQ is ${req.status}`);
    }
  }
  for (const req of reqs.values()) {
    const own = resOf(req.id, req.attempt);
    if (req.response) {
      if (!own) problem("pairing", `REQ ${req.id} has an answer but no RES#${req.attempt}`);
      else if (typeof own.row.error_code === "string") problem("pairing", `REQ ${req.id} has an answer but RES#${req.attempt} is an error`);
    } else if (req.status === "failed" && req.row.error_code !== "abandoned_processing" && !own) {
      problem("pairing", `REQ ${req.id} failed (${String(req.row.error_code)}) without RES#${req.attempt}`);
    }
  }

  // response_hash
  for (const req of reqs.values()) {
    const sg = req.response;
    if (!sg) continue;
    const stored = str(req.row.proposed_sha256);
    if (stored !== sg.proposed_sha256) problem("response_hash", `REQ ${req.id} proposed_sha256 differs from its response`);
    if (req.output === "continue") {
      const cands = Array.isArray(sg.candidates) ? sg.candidates : [];
      const texts = cands.map((c) => str(c.text));
      if (texts.some((t) => t === null)) {
        problem("response_hash", `REQ ${req.id} has a candidate without text`);
        continue;
      }
      cands.forEach((c, i) => {
        if (c.sha256 !== sha256Text(texts[i]!)) problem("response_hash", `REQ ${req.id} candidate ${i} sha256 differs`);
      });
      if (sg.proposed_sha256 !== sha256Text(texts.join("\n"))) problem("response_hash", `REQ ${req.id} candidate set sha256 differs`);
    } else if (typeof sg.proposed === "string") {
      if (sg.proposed_sha256 !== sha256Text(sg.proposed)) problem("response_hash", `REQ ${req.id} proposed_sha256 differs from the proposed text`);
    } else {
      problem("response_hash", `REQ ${req.id} response has no proposed text`);
    }
  }

  // status: resolving events against the REQ rows.
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  let flaggedConflicts = 0;
  const effective = new Set<number>();
  for (const ev of events) {
    if (!(ev.type in STATUS_OF)) continue;
    const id = String(ev.payload.suggestion_id ?? "");
    const req = reqs.get(id);
    const applied = !!req && req.resolved_seq === ev.seq;
    if (applied) {
      effective.add(ev.seq);
      if (req.status !== STATUS_OF[ev.type](req.output)) {
        problem("status", `${ev.type} at seq ${ev.seq} resolved ${id} but the REQ is ${req.status}`);
      }
      if (ev.payload.base_seq !== req.base_seq || ev.payload.proposed_sha256 !== str(req.row.proposed_sha256)) {
        problem("status", `${ev.type} at seq ${ev.seq} names another base_seq or proposed_sha256 than REQ ${id}`);
      }
      continue;
    }
    // Not the event that set the REQ's status: an earlier step of a continue set (dismiss,
    // reopen, accept in turn) or an event the server refused (ai_conflict).
    const earlierContinueStep = !!req && req.output === "continue" && req.resolved_seq !== null &&
      ev.seq < req.resolved_seq && ev.type === "ai_reject";
    if (earlierContinueStep) continue;
    if (conflictFlagged) flaggedConflicts++;
    else problem("status", `${ev.type} at seq ${ev.seq} for ${req ? id : "an unknown request"} was not applied and the session has no ai_conflict flag`);
  }
  for (const req of reqs.values()) {
    const type = RESOLVED_BY[req.status];
    if (type) {
      const ev = req.resolved_seq === null ? undefined : bySeq.get(req.resolved_seq);
      if (!ev || ev.type !== type || ev.payload.suggestion_id !== req.id) {
        problem("status", `REQ ${req.id} is ${req.status} but seq ${req.resolved_seq} is not its ${type}`);
      }
    } else if (req.status === "client_error" && req.resolved_seq !== null) {
      const ev = bySeq.get(req.resolved_seq);
      if (!ev || ev.type !== "ai_error" || ev.payload.request_id !== req.id) {
        problem("status", `REQ ${req.id} is client_error but seq ${req.resolved_seq} is not its ai_error`);
      }
    }
  }

  // accept_text: replay and look at the AI-marked characters around every applied accept.
  const postprocess = new Map<string, { proposed: unknown; processed: unknown }>();
  for (const ev of events) {
    if (ev.type === "x_postprocess") {
      postprocess.set(String(ev.payload.suggestion_id ?? ""), { proposed: ev.payload.proposed, processed: ev.payload.processed });
    }
  }
  const accepts: AiAcceptCheck[] = [];
  const schema = editorSchema();
  let doc = schema.nodeFromJSON(INITIAL_DOC);
  for (const ev of events) {
    const before = doc;
    if (DOC_CHANGING.has(ev.type)) {
      const step = applySteps(doc, schema, (ev.payload.steps as unknown[]) ?? []);
      if (step.error) {
        problem("accept_text", `steps of seq ${ev.seq} do not apply`);
        break;
      }
      doc = step.doc;
    }
    if (ev.type !== "ai_accept" || !effective.has(ev.seq)) continue;
    const id = String(ev.payload.suggestion_id);
    const req = reqs.get(id)!;
    const sg = req.response;
    const check: AiAcceptCheck = {
      suggestion_id: id, seq: ev.seq, marked_before_sha256: null, marked_after_sha256: null,
      expected_marked_sha256: null, applied_sha256: null, ok: true,
    };
    accepts.push(check);
    const bad = (text: string) => {
      check.ok = false;
      problem("accept_text", `ai_accept ${id} at seq ${ev.seq}: ${text}`);
    };
    // The text that went in, from the stored answer and the session's own x_postprocess.
    let applied: string | null = null;
    let original = "";
    const pp = postprocess.get(id);
    if (req.output === "continue") {
      const idx = num(ev.payload.candidate_index);
      const cand = idx === null ? undefined : sg?.candidates?.[idx];
      if (!cand || typeof cand.text !== "string") bad("no stored candidate at candidate_index");
      else {
        if (ev.payload.candidate_sha256 !== cand.sha256) bad("candidate_sha256 is not the stored candidate's hash");
        applied = cand.text;
        if (pp) {
          const processed = Array.isArray(pp.processed) ? pp.processed[idx!] : undefined;
          if (typeof processed === "string") applied = processed;
          else bad("x_postprocess has no text for the chosen candidate");
        }
      }
    } else if (!sg || typeof sg.proposed !== "string") {
      bad("the REQ has no stored answer");
    } else {
      applied = typeof pp?.processed === "string" ? pp.processed : sg.proposed;
      if (pp && typeof pp.processed !== "string") bad("x_postprocess has no processed text");
      original = typeof sg.original === "string" ? sg.original : "";
    }
    const marked = (d: PMNode) => aiMarkedSpan(d, id);
    const was = marked(before);
    check.marked_before_sha256 = was ? sha256Text(was.text) : null;
    if (was) bad("AI text of this suggestion was already in the document");
    const now = marked(doc);
    check.marked_after_sha256 = now ? sha256Text(now.text) : null;
    if (applied === null) continue;
    check.applied_sha256 = sha256Text(applied);
    if (ev.payload.applied_sha256 !== check.applied_sha256) bad("applied_sha256 is not the hash of the text that went in");
    let inserted = applied;
    if (req.output !== "continue") {
      const { pre, suf } = commonEnds(original, applied);
      inserted = applied.slice(pre, applied.length - suf);
    }
    const want = expectedSpan(inserted);
    check.expected_marked_sha256 = want ? sha256Text(want) : null;
    if (now && !now.contiguous) bad("other text sits inside the AI-marked span");
    if (check.marked_after_sha256 !== check.expected_marked_sha256) bad("the AI-marked text differs from the text that went in");
  }

  const checks = {
    pairing: !failed.has("pairing"),
    response_hash: !failed.has("response_hash"),
    status: !failed.has("status"),
    accept_text: !failed.has("accept_text"),
  };
  return {
    version: AI_AUDIT_VERSION,
    status: problems.length ? "failed" : "verified",
    reason: problems[0] ?? null,
    checks,
    counts: { requests: reqs.size, responses: res.length, accepts: accepts.length, flagged_conflicts: flaggedConflicts },
    accepts,
    problems: problems.slice(0, MAX_PROBLEMS),
  };
}
