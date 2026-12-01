"use client";

import { Extension } from "@tiptap/core";
import { Fragment, Slice, type Mark, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { useEditor, type Editor } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, NetworkError, api } from "./api";
import { commonEnds } from "./common-ends";
import { sha256Json, sha256Text } from "./hash";
import { COWRITE_META, HUMAN, type ProvAttrs } from "./prov";
import { LeaseKeeper } from "./lease";
import {
  EventQueue,
  firstDivergence,
  loadSavedQueue,
  queueKey,
  saveRecoveryNote,
  peekRecoveryNotes,
  removeRecoveryNotes,
  type QueueStatus,
  type RecoveryNote,
} from "./queue";
import { EventRecorder, recorderExtension } from "./recorder";
import { SuggestionReview, suggestionKey, type SuggestionView } from "./suggestion";
import { replay } from "./replay";
import type { Baseline } from "./review";
import type { KeywordSeed } from "./adoption";
import { baseExtensions, editorSchema } from "./schema";
import { VARIANT, renewTabClientId, tabClientId } from "./session";
import { baselineMissing, isChapterSession, submitRange } from "./protocols";
import { errorMessage } from "./errors";
import {
  BASELINE_FIRST,
  CHAPTER_HARD_BREAK,
  WAIT_FOR_LEASE,
  buildSubmitChecks,
  chapterParagraphsOk,
  submitBlockReasonOf,
  type SubmitCheck,
} from "./submit-checks";
import type { Button, CowriteEvent, ModelList, ModelOption, SessionState, Suggestion, VariantHooks } from "./types";
import { initialModel, loadModels, nextModelId, storeModel, storedModel, withModel } from "./models";
import { splitAnswerParts } from "./answer-parts";

export const MAX_CHARS = 2000;
const DRAIN_BEFORE_AI_MS = 5000;
const DRAIN_BEFORE_SUBMIT_MS = 30_000;
const SNAPSHOT_EVERY = 50;
const AI_BLOCK_UNSENT = 50;
const EDIT_STOP_UNSENT = 500;
const LEASE_RENEW_MS = 30_000;
const AI_RETRY_MS = 3000;
const AI_RETRY_FOR_MS = 45_000;

/** Text of a selection or document: paragraphs joined by "\n" (same as the server sees). */
export function docText(doc: PMNode, from = 0, to = doc.content.size): string {
  return doc.textBetween(from, to, "\n");
}

/**
 * "\n"-separated text as a slice whose open ends join the paragraphs around the
 * insertion point, so multi-paragraph text keeps its shape.
 */
function paragraphSlice(schema: Schema, text: string, mark: Mark, lead: PMNode | null = null): Slice {
  const paragraphs = text.split("\n").map((line, i) => {
    const nodes = [...(i === 0 && lead ? [lead] : []), ...(line ? [schema.text(line, [mark])] : [])];
    return schema.nodes.paragraph.create(null, nodes.length ? nodes : null);
  });
  return new Slice(Fragment.from(paragraphs), 1, 1);
}

/**
 * True when text put at `pos` would run into the word before it ("않았다.생각보다"): the
 * cursor is not at a paragraph start and the character before it is not whitespace.
 */
function needsLeadSpace(doc: PMNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  if ($pos.parentOffset === 0) return false;
  const before = $pos.nodeBefore;
  if (!before?.isText) return false; // e.g. after a hard break: a line start
  return !/\s/u.test(before.text!.slice(-1));
}

/**
 * The transaction that puts a panel answer (or one sentence part of it, contract 2.15.0) at
 * the selection as AI text, with its `outline_copy` record. null when `partIndex` is not a
 * part of `splitAnswerParts(outline.proposed)`. Pure; useCowriteEditor's insertOutline uses it.
 */
export function outlineInsert(
  state: EditorState,
  outline: Pick<Suggestion, "suggestion_id" | "stage" | "proposed">,
  partIndex?: number,
): { tr: Transaction; text: string; part: { part_index: number; part_count: number } | null } | null {
  let text = outline.proposed;
  let part: { part_index: number; part_count: number } | null = null;
  if (partIndex !== undefined) {
    const parts = splitAnswerParts(outline.proposed);
    if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex >= parts.length) return null;
    text = parts[partIndex];
    part = { part_index: partIndex, part_count: parts.length };
  }
  const mark = state.schema.marks.prov.create({
    origin: "ai",
    suggestion_id: outline.suggestion_id,
    stage: outline.stage,
    edited: false,
    after_ai: false,
  } satisfies ProvAttrs);
  // Sentence parts only (contract 2.15.0): a plain space (the writer's text, not AI) keeps the
  // inserted sentence off the word before it. Whole-answer inserts keep their earlier behaviour
  // for existing variants. Same transaction, so one undo removes both; `text` stays the part
  // itself, which the server checks against the stored answer.
  const lead =
    part !== null && needsLeadSpace(state.doc, state.selection.from) && !/^\s/u.test(text)
      ? state.schema.text(" ", [state.schema.marks.prov.create(HUMAN)])
      : null;
  const tr = state.tr
    .replaceSelection(paragraphSlice(state.schema, text, mark, lead))
    .setMeta(COWRITE_META, {
      type: "outline_copy",
      payload: { suggestion_id: outline.suggestion_id, text, ...(part ?? {}) },
    });
  return { tr, text, part };
}

/** Document position at a string offset of docText(doc, from, to). */
function posAtOffset(doc: PMNode, from: number, to: number, offset: number): number {
  let lo = from;
  let hi = to;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (docText(doc, from, mid).length < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** What this session last put on the clipboard (copy/cut), kept as ProseMirror saw it. */
let lastCopied: { sid: string; text: string; slice: Slice } | null = null;
/** Set during dragstart, so serializing a drag does not overwrite what was copied. */
let draggingOut = false;
const sliceText = (slice: Slice) => slice.content.textBetween(0, slice.content.size, "\n");
const squash = (s: string) => s.replace(/\s+/g, "");
export const PASTE_BLOCKED_NOTICE = "에디터 밖에서 가져온 글은 붙여넣을 수 없어요. 이 에디터 안에서 복사한 글만 붙여넣을 수 있어요.";

/**
 * ProseMirror reads the DOM selection on `selectionchange`, which can land after a fast
 * copy/cut/drag/paste. Its handlers then act on the old selection: an empty one leaves a
 * copy or cut to the browser (a native cut deletes text and nothing is remembered as
 * copied), and a paste lands where the cursor was before. Bring the state in line with
 * what the writer sees first. Selection-only: nothing is recorded.
 */
function syncSelectionFromDom(view: EditorView): void {
  const sel = view.dom.ownerDocument.getSelection();
  if (!sel || !sel.anchorNode || !sel.focusNode) return;
  if (!view.dom.contains(sel.anchorNode) || !view.dom.contains(sel.focusNode)) return;
  try {
    const anchor = view.posAtDOM(sel.anchorNode, sel.anchorOffset);
    const head = view.posAtDOM(sel.focusNode, sel.focusOffset);
    const cur = view.state.selection;
    if (cur.anchor === anchor && cur.head === head) return;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)));
  } catch {
    // A position ProseMirror cannot map (e.g. inside a widget): keep its own selection.
  }
}

export type AiState =
  | { status: "idle"; error?: string; /** Button whose request failed (show the error next to it). */ buttonId?: string }
  /** `continuing`: a continue (Tab) request; the writer can keep typing, which cancels it. */
  | { status: "requesting"; continuing?: boolean }
  /** Continue candidates shown at the cursor (CoAuthor-style). Editing stays on. */
  | {
      status: "choosing";
      suggestion: Suggestion;
      /** Text inserted for each candidate (after the variant's postprocess hook). */
      texts: string[];
      index: number;
      label: string;
    }
  | {
      status: "reviewing";
      suggestion: Suggestion;
      /** Text that will be applied: the server's proposal after the variant's postprocess hook. */
      applied: string;
      /** Label of the button that asked, e.g. "어휘 변경". */
      label: string;
      from: number;
      to: number;
    };

export type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "closed"; session: SessionState } // not writing any more
  | { status: "ready"; session: SessionState };

export interface CowriteEditor {
  baseline: Baseline | null;
  seed: KeywordSeed | null;
  roleGuidance: import("./review").BaselineState["role_guidance"];
  freezingBaseline: boolean;
  freezeBaseline(intent: string): Promise<void>;
  load: LoadState;
  editor: Editor | null;
  sync: QueueStatus;
  localSeq: number;
  ai: AiState;
  /** Characters in the document (code points, whitespace included). */
  charCount: number;
  /** Selected text if it can be sent to an AI button. */
  selectionText: string | null;
  /** Why AI buttons are off right now, or null. */
  aiBlocked: string | null;
  outlines: Suggestion[];
  submitting: boolean;
  /**
   * Ask a button. A button with `instruction: true` needs `options.instruction` (the
   * participant's own request, 1–500 characters after trimming; otherwise nothing is sent);
   * other buttons ignore it. Panel answers land in `outlines`, replace answers in the
   * inline review, as for every button.
   */
  requestAI(button: Button, options?: AiRequestOptions): Promise<void>;
  acceptSuggestion(): void;
  rejectSuggestion(): void;
  /** Continue: insert a candidate at the cursor (default: the highlighted one). */
  chooseCandidate(index?: number): void;
  /** Continue: move the highlight (+1 down, -1 up); recorded as x_ai_navigate. */
  moveCandidate(delta: number): void;
  /** Continue: close the candidates without choosing (recorded, can be reopened). */
  dismissCandidates(reason: "esc" | "typed" | "cursor_moved" | "click_outside" | "new_request"): void;
  /** Continue: show the last dismissed candidates again (Shift+Tab). */
  reopenCandidates(): void;
  /** True when there is a dismissed candidate set that can be reopened. */
  canReopen: boolean;
  /**
   * Insert a panel answer (card) at the cursor as AI text. With `partIndex`, only that part
   * of `splitAnswerParts(answer.proposed)` goes in (recorded with part_index/part_count);
   * an index outside the parts does nothing.
   */
  insertOutline(suggestionId: string, partIndex?: number): void;
  /**
   * Label the selected human-written text "AI-influenced" (the writer's own judgement,
   * HaLLMark). Optionally links an AI request. AI-written text is left as it is. Recorded as
   * a `label_mark` event; ⌘Z undoes it. Returns false if nothing was labelled.
   */
  markInfluence(suggestionId?: string | null): boolean;
  /** Remove the "AI-influenced" label from the selection. Returns false if there was none. */
  clearInfluence(): boolean;
  /** Select the first occurrence of `text` in the document (e.g. to ask again with the same context). */
  selectText(text: string): boolean;
  /** Changes on every document change (text or labels), for live displays. */
  docVersion: number;
  /** Listen to every recorded event (live timelines). Returns an unsubscribe function. */
  onEvent(listener: (event: CowriteEvent) => void): () => void;
  /** Submittable length of this session (stored submit_min_chars/submit_max_chars, else 120-200). */
  submitRange: { min: number; max: number };
  /**
   * Every submit condition in blocking order (length, sync, ai_busy, chapter_paragraphs,
   * baseline, recording), recomputed on document, sync, AI and lease changes.
   */
  submitChecks: ReadonlyArray<SubmitCheck>;
  /** The first failing check's message, or null when submit is allowed. Show it next to the button. */
  submitBlockReason: string | null;
  /** Send every edit, then submit. Resolves true when the server accepted it. */
  submit(): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Short confirmation after accept/reject/insert, cleared after a few seconds. */
  notice: string | null;
  /** Record a variant-defined event `x_<name>` (name ^[a-z0-9_]{1,40}$, payload up to 8 KB). */
  logEvent(name: string, payload: Record<string, unknown>): void;
  /**
   * Pilot-only model picker: models the server offers (empty = off, requests unchanged).
   * Empty until the list arrives; an AI request waits for that first load, so it never goes
   * out without the model the picker is about to show.
   */
  models: ModelOption[];
  /** The chosen model id (sent with every AI request while `models` is non-empty), or null when off. */
  model: string | null;
  /** Choose a model from `models` (remembered in this browser). Unknown ids are ignored. */
  setModel(id: string): void;
  /** Choose the next model in `models`, wrapping around after the last. */
  nextModel(): void;
}

export interface AiRequestOptions {
  /** Instruction buttons only: the participant's request (1–500 characters after trimming). */
  instruction?: string;
}

/** Longest instruction the server accepts (contract 2.15.0). */
export const INSTRUCTION_MAX_CHARS = 500;

/** The trimmed instruction if it can be sent (1–500 code points), else null. */
export function validInstruction(text: string | null | undefined): string | null {
  const trimmed = (text ?? "").trim();
  const n = Array.from(trimmed).length;
  return n >= 1 && n <= INSTRUCTION_MAX_CHARS ? trimmed : null;
}

interface Boot {
  doc: unknown;
  session: SessionState;
  seq: number;
}

export function useCowriteEditor({
  sessionId,
  hooks,
  continueButton,
  reviewEnabled = false,
  scrollMargin,
}: {
  sessionId: string;
  /**
   * Room kept between the caret and the window edges (px): ProseMirror scrolls once the caret comes
   * this close to an edge (scrollThreshold) and then leaves this much room (scrollMargin). Give the
   * height of a bar fixed to the window (e.g. {top: 80, right: 5, bottom: 120, left: 5}) so the
   * line being typed does not end up under it. Left out: ProseMirror's defaults (0 and 5), as before.
   */
  scrollMargin?: number | { top: number; right: number; bottom: number; left: number };
  /** Opt-in draft gate. The session must also opt in at creation. */
  reviewEnabled?: boolean;
  hooks?: VariantHooks;
  /**
   * A button with output "continue". When given, the editor handles the CoAuthor keys:
   * Tab asks, ↑↓ move, Enter inserts, Esc closes, Shift+Tab reopens. Esc then Tab leaves the editor.
   */
  continueButton?: Button | null;
}): CowriteEditor {
  const [seed, setSeed] = useState<KeywordSeed | null>(null);
  const [roleGuidance, setRoleGuidance] = useState<import("./review").BaselineState["role_guidance"]>();
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [freezingBaseline, setFreezingBaseline] = useState(false);
  const freezeInFlight = useRef(false);
  const [clientId] = useState(() => tabClientId(sessionId));
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [boot, setBoot] = useState<Boot | null>(null);
  const [sync, setSync] = useState<QueueStatus>({
    state: "synced",
    ackedSeq: 0,
    unsent: 0,
    error: null,
    leaseUntil: null,
  });
  const [localSeq, setLocalSeq] = useState(0);
  const [ai, setAi] = useState<AiState>({ status: "idle" });
  // Latest values for key and transaction handlers (the editor is created once per session).
  const aiRef = useRef<AiState>(ai);
  aiRef.current = ai;
  const setAiNow = useCallback((next: AiState) => {
    aiRef.current = next;
    setAi(next);
  }, []);
  /** In-flight continue request; typing marks it cancelled. */
  const contReq = useRef<{ id: string; cancelled: boolean } | null>(null);
  /** Last dismissed continue set (Shift+Tab). */
  const lastSet = useRef<{ suggestion: Suggestion; texts: string[]; label: string } | null>(null);
  const [canReopen, setCanReopen] = useState(false);
  // Model picker (off unless the server lists models): fetched once per mount, failure = off.
  // `pick` mirrors the state for requestAI, which reads it after awaiting the load.
  const [models, setModels] = useState<ModelOption[]>([]);
  const [model, setModelState] = useState<string | null>(null);
  const pick = useRef<{ models: ModelOption[]; model: string | null }>({ models: [], model: null });
  const modelsLoaded = useRef<Promise<void>>(Promise.resolve());
  const applyModels = useCallback((list: ModelList) => {
    const chosen = initialModel(list, storedModel());
    pick.current = { models: list.models, model: chosen };
    setModels(list.models);
    setModelState(chosen);
  }, []);
  useEffect(() => {
    let alive = true;
    modelsLoaded.current = loadModels().then((list) => {
      if (alive) applyModels(list);
    });
    return () => {
      alive = false;
    };
  }, [applyModels]);
  const chooseModel = useCallback((id: string) => {
    pick.current = { ...pick.current, model: id };
    setModelState(id);
    storeModel(id);
  }, []);
  const setModel = useCallback(
    (id: string) => {
      if (pick.current.models.some((m) => m.id === id)) chooseModel(id);
    },
    [chooseModel],
  );
  const nextModel = useCallback(() => {
    const id = nextModelId(pick.current.models, pick.current.model);
    if (id !== null) chooseModel(id);
  }, [chooseModel]);
  const continueRef = useRef<Button | null>(continueButton ?? null);
  continueRef.current = continueButton ?? null;
  const keyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  /** Esc (with nothing open) lets the next Tab leave the editor as usual. */
  const escaped = useRef(false);
  const [selectionText, setSelectionText] = useState<string | null>(null);
  const [charCount, setCharCount] = useState(0);
  const [outlines, setOutlines] = useState<Suggestion[]>([]);
  const [rateLimitedUntil, setRateLimitedUntil] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announce = useCallback((text: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(text);
    noticeTimer.current = setTimeout(() => setNotice(null), 6000);
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const lastSnapshotSeq = useRef(0);
  const lastVisibility = useRef<"blur" | "focus" | null>(null);
  const editorRef = useRef<Editor | null>(null);

  const leaseRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Editing is allowed only while this tab records (holds the lease). Otherwise edits made
  // before the lease arrives would be missing from the record.
  const [recording, setRecording] = useState(false);
  // Created once per mounted session (useState, not useMemo: Fast Refresh re-runs memos,
  // which would give the editor and the AI request different recorders).
  const [eventListeners] = useState(() => new Set<(event: CowriteEvent) => void>());
  const [docVersion, setDocVersion] = useState(0);
  const leaseRef = useRef<LeaseKeeper | null>(null);
  const [{ queue, recorder }] = useState(() => {
    const recorder = new EventRecorder(sessionId, (event: CowriteEvent) => {
      queue.push(event);
      setLocalSeq(event.seq);
      eventListeners.forEach((l) => l(event));
    });
    const queue: EventQueue = new EventQueue(
      sessionId,
      clientId,
      setSync,
      (leaseUntil) => {
        recorder.setEnabled(false);
        setRecording(false);
        scheduleLeaseRetry(leaseUntil);
      },
      () => recorder.add("client_recovery", { reason: "storage_full", detail: "localStorage quota" }),
      (sentAt) => leaseRef.current?.extended(sentAt),
    );
    return { queue, recorder };
  });

  // The lease (SPEC 5.5): one attempt at a time; after a gap, the server is checked before
  // recording again. Recovery notes saved at load are recorded once the lease is held.
  const unsavedNotes = useRef<RecoveryNote[]>([]);
  /** Recovery notes recorded on this page: note id → seq of its client_recovery event. */
  const noteSeqs = useRef(new Map<string, number>());
  const [lease] = useState(
    () =>
      new LeaseKeeper({
        lease: () => api.lease(sessionId, queue.clientId),
        newClientId: () => {
          queue.clientId = renewTabClientId(sessionId);
        },
        serverLastSeq: async () => (await api.getSession(sessionId)).last_seq,
        queue,
        recorder,
        leaseHeldUntil: (e) =>
          e instanceof ApiError && e.code === "lease_held" ? ((e.details.lease_until as string) ?? null) : undefined,
        setRecording,
        reload: () => {
          // Notes kept only in memory would be lost by the reload: one more try to store them.
          unsavedNotes.current = unsavedNotes.current.filter((n) => !saveRecoveryNote(sessionId, n));
          // Unsent events that storage could not keep are lost by the reload: note that first.
          if (
            queue.memoryOnly &&
            !saveRecoveryNote(sessionId, {
              id: crypto.randomUUID(),
              reason: "queue_lost",
              detail: `${queue.unsent} unsent events kept only in memory (storage full) were dropped by a reload`,
            })
          ) {
            queue.fail("기록을 브라우저에 저장하지 못해 편집을 멈췄어요. 이 창을 닫지 말고 팀장에게 알려 주세요.");
            return;
          }
          if (unsavedNotes.current.length) {
            // Still not stored anywhere: reloading would hide the loss from the research record.
            queue.fail("기록 복구 정보를 브라우저에 저장하지 못해 편집을 멈췄어요. 이 창을 닫지 말고 팀장에게 알려 주세요.");
            return;
          }
          window.location.reload();
        },
        retry: (until) => scheduleLeaseRetry(until),
        waiting: () => announce(WAIT_FOR_LEASE),
        acquired: () => {
          // Record each saved note once per page; the note itself stays saved until the server
          // has stored its event (removed in the effect on ackedSeq below).
          for (const note of [...peekRecoveryNotes(sessionId), ...unsavedNotes.current]) {
            if (noteSeqs.current.has(note.id)) continue;
            const before = recorder.localSeq;
            recorder.add("client_recovery", { reason: note.reason, detail: note.detail });
            if (recorder.localSeq > before) noteSeqs.current.set(note.id, recorder.localSeq);
          }
        },
      }),
  );
  leaseRef.current = lease;
  const acquireLease = useCallback(() => lease.acquire(), [lease]);


  const acquireRef = useRef(acquireLease);
  acquireRef.current = acquireLease;
  function scheduleLeaseRetry(until: string | null) {
    if (leaseRetry.current) clearTimeout(leaseRetry.current);
    const wait = until ? Math.max(1000, new Date(until).getTime() - Date.now() + 500) : 5000;
    leaseRetry.current = setTimeout(() => void acquireRef.current(), wait);
  }

  // Load: server document (latest snapshot + committed events), then this tab's unsent events.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        lease.loaded(); // a lease gap counts from the start of loading (slow answers included)
        const session = await api.getSession(sessionId);
        if (reviewEnabled) {
          const state = await api.getBaseline(sessionId);
          if (!state.enabled) throw new Error("이 세션은 초안 리뷰를 사용하지 않아요. 새 글로 시작해 주세요.");
          setBaseline(state.baseline);
          setSeed(state.seed ?? null);
          setRoleGuidance(state.role_guidance);
        }
        // Never record a session started in another variant: its events would carry this screen's behaviour.
        if (VARIANT && session.variant !== VARIANT) {
          throw new Error(`이 글은 다른 에디터(${session.variant})에서 시작했어요. 그 에디터에서 이어 써 주세요.`);
        }
        if (session.status !== "writing") {
          if (!cancelled) setLoad({ status: "closed", session });
          return;
        }
        const server = await api.getDoc(sessionId);
        const schema = editorSchema();
        const base = replay(server.events, schema, server.doc, server.snapshot_seq);
        if (base.failedSeq !== null) {
          throw new Error(`서버 기록을 다시 그리지 못했어요 (seq ${base.failedSeq}).`);
        }
        let doc = base.doc;
        const lastSeq = session.last_seq;
        let pending: CowriteEvent[] = [];
        let recovery: { reason: string; detail: string } | null = null;
        const saved = loadSavedQueue(sessionId);
        // The saved queue is not deleted here: queue.init below stores what is kept (and clears
        // the rest). Deleting it now would lose the recovery note if this load is cancelled and
        // runs again (React runs effects twice in development).
        if (saved === "corrupt") {
          recovery = { reason: "queue_corrupt", detail: "saved queue failed hash check" };
        } else if (saved && saved.length) {
          // Saved events the server already has at the same seq must be the same events.
          // If not, another tab wrote meanwhile: this tab's saved events belong to a different
          // version of the text and must not be replayed onto the server's (only seq matched).
          const overlap = saved.filter((e) => e.seq <= lastSeq);
          let diverged: number | null = null;
          if (overlap.length) {
            const hashes = new Map(server.events.map((e) => [e.seq, e.content_sha256]));
            if (overlap.some((e) => !hashes.has(e.seq))) {
              for (const e of (await api.getDoc(sessionId, true)).events) hashes.set(e.seq, e.content_sha256);
            }
            diverged = firstDivergence(overlap, hashes);
          }
          const unsent = diverged === null ? saved.filter((e) => e.seq > lastSeq) : [];
          if (diverged !== null) {
            recovery = {
              reason: "queue_lost",
              detail: `saved queue differs from the server at seq ${diverged} (another tab wrote)`,
            };
          } else if (unsent.length && unsent[0].seq !== lastSeq + 1) {
            recovery = {
              reason: "queue_lost",
              detail: `saved queue starts at ${unsent[0].seq}, server last_seq ${lastSeq}`,
            };
          } else if (unsent.length) {
            const local = replay(unsent, schema, doc.toJSON(), lastSeq);
            if (local.failedSeq === null) {
              doc = local.doc;
              pending = unsent;
            } else {
              recovery = { reason: "queue_corrupt", detail: `unsent seq ${local.failedSeq} failed` };
            }
          }
        }
        if (cancelled) return;
        // Kept until the lease lets this tab record it (queue.init below clears the lost events).
        const note = recovery ? { id: crypto.randomUUID(), ...recovery } : null;
        if (note && !saveRecoveryNote(sessionId, note)) {
          // Storage full: free the space of the queue being dropped anyway, then try again;
          // if that fails too, keep the note in memory until the lease lets us record it.
          try {
            localStorage.removeItem(queueKey(sessionId));
          } catch {
            /* nothing to free */
          }
          if (!saveRecoveryNote(sessionId, note)) unsavedNotes.current.push(note);
        }
        const seq = pending.length ? pending[pending.length - 1].seq : lastSeq;
        recorder.resumeFrom(seq);
        setLocalSeq(seq);
        queue.init(lastSeq, pending);
        lastSnapshotSeq.current = server.snapshot_seq;
        // Record nothing until this tab holds the lease.
        const own = await acquireLease();
        if (cancelled) return;
        // A suggestion left over from before the refresh cannot be shown again (SPEC 5.6).
        const left = session.active_suggestion;
        if (own && left?.status === "pending") {
          recorder.add("ai_stale", {
            suggestion_id: left.suggestion_id,
            base_seq: left.base_seq,
            proposed_sha256: left.proposed_sha256,
            reason: "resumed",
          });
        }
        setBoot({ doc: doc.toJSON(), session, seq });
        setLoad({ status: "ready", session });
        // Answers on cards (output panel) stay after a refresh, newest first.
        api
          .listAI(sessionId)
          .then((list) => {
            if (cancelled) return;
            const panels = list.filter((r) => r.status === "panel" && r.suggestion).map((r) => r.suggestion!);
            if (panels.length) setOutlines(panels.reverse());
          })
          .catch(() => undefined);
        queue.start();
      } catch (e) {
        if (!cancelled)
          setLoad({ status: "error", message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
      queue.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Keep the lease while the tab is open.
  useEffect(() => {
    if (load.status !== "ready") return;
    const t = setInterval(() => {
      if (queue.state !== "conflict") void acquireLease();
    }, LEASE_RENEW_MS);
    return () => clearInterval(t);
  }, [load.status, queue, acquireLease]);

  // Clock for the rate-limit countdown.
  useEffect(() => {
    if (rateLimitedUntil <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [rateLimitedUntil]);

  const guards = useMemo(
    () =>
      Extension.create({
        name: "cowriteGuards",
        addProseMirrorPlugins() {
          return [
            new Plugin({
              key: new PluginKey("cowrite-limit"),
              // The editor never holds more than MAX_CHARS characters (SPEC 7.1).
              filterTransaction: (tr) =>
                !tr.docChanged || Array.from(tr.doc.textContent).length <= MAX_CHARS,
            }),
          ];
        },
      }),
    [],
  );

  const editor = useEditor(
    {
      extensions: [...baseExtensions(), recorderExtension(recorder), guards, SuggestionReview],
      content: boot?.doc as never,
      editable: false,
      immediatelyRender: false,
      editorProps: {
        attributes: { spellcheck: "false" },
        ...(scrollMargin === undefined ? {} : { scrollMargin, scrollThreshold: scrollMargin }),
        handleKeyDown: (_view, event) => keyRef.current(event),
        handleDOMEvents: {
          copy: (view) => (syncSelectionFromDom(view), false),
          cut: (view) => (syncSelectionFromDom(view), false),
          dragstart: (view) => {
            syncSelectionFromDom(view);
            draggingOut = true;
            queueMicrotask(() => (draggingOut = false));
            return false;
          },
        },
        // What ProseMirror actually puts on the clipboard (copy, cut), remembered so only this
        // session's own text can come back in (SPEC 5.10). A drag is checked on drop instead.
        transformCopied: (slice) => {
          if (!draggingOut) lastCopied = { sid: sessionId, text: sliceText(slice), slice };
          return slice;
        },
        // Only text copied inside this session's editor may be pasted (SPEC 5.10).
        handlePaste: (view, event, slice) => {
          syncSelectionFromDom(view);
          const text = event.clipboardData?.getData("text/plain") ?? "";
          const copied = lastCopied;
          const internal = copied?.sid === sessionId && text && squash(text) === squash(copied.text);
          if (!internal || !copied) {
            recorder.add("paste_blocked", { length: Array.from(text).length });
            announce(PASTE_BLOCKED_NOTICE);
            return true;
          }
          // Insert what was copied here, not what the clipboard's HTML parses to (its marks
          // could come from anywhere).
          view.dispatch(
            view.state.tr
              .replaceSelection(copied.slice)
              .setMeta(COWRITE_META, { type: "paste_internal", payload: {} })
              .scrollIntoView(),
          );
          recorder.close();
          return true;
        },
        // Only a drag that started in this editor may drop (SPEC 5.10); anything else dropped
        // in is blocked. A move is a human deletion (like a cut: the AI text left behind is
        // marked edited, and the deleted characters count) followed by the insert as
        // paste_internal with the original marks. Copy (modifier key) is the insert only.
        handleDrop: (view, event, _slice, moved) => {
          const own = view.dragging?.slice;
          const at = own && view.editable ? view.posAtCoords({ left: event.clientX, top: event.clientY }) : null;
          if (!own || !at) {
            recorder.add("drop_blocked", {});
            if (!own) announce(PASTE_BLOCKED_NOTICE);
            return true;
          }
          let target = dropPoint(view.state.doc, at.pos, own) ?? at.pos;
          const { from, to } = view.state.selection;
          if (moved && from < to) {
            if (target > from && target < to) return true; // dropped onto itself: nothing moves
            const del = view.state.tr.delete(from, to);
            view.dispatch(del);
            recorder.close();
            target = del.mapping.map(target);
          }
          view.dispatch(
            view.state.tr
              .replaceRange(target, target, own)
              .setMeta(COWRITE_META, { type: "paste_internal", payload: {} })
              .scrollIntoView(),
          );
          recorder.close();
          return true;
        },
      },
      onCreate: ({ editor }) => {
        editorRef.current = editor;
        setCharCount(Array.from(editor.state.doc.textContent).length);
      },
      onUpdate: ({ editor }) => {
        setCharCount(Array.from(editor.state.doc.textContent).length);
        setDocVersion((v) => v + 1);
      },
      onSelectionUpdate: ({ editor }) => {
        const { from, to } = editor.state.selection;
        const text = docText(editor.state.doc, from, to);
        setSelectionText(from < to && text.trim() ? text : null);
      },
    },
    [boot],
  );

  const tooManyUnsent = sync.unsent > EDIT_STOP_UNSENT;
  const aiAllowsEdit =
    ai.status === "idle" || ai.status === "choosing" || (ai.status === "requesting" && !!ai.continuing);
  const canEdit = !freezingBaseline &&
    !!boot && recording && aiAllowsEdit && !submitting && !tooManyUnsent &&
    (sync.state === "synced" || sync.state === "pending" || sync.state === "offline");

  useEffect(() => {
    editor?.setEditable(canEdit);
  }, [editor, canEdit]);

  // Leaving the tab or window is recorded, not blocked (SPEC 5.10).
  useEffect(() => {
    if (!boot) return;
    const record = (kind: "blur" | "focus") => {
      if (lastVisibility.current === kind) return;
      lastVisibility.current = kind;
      recorder.add(kind, {});
    };
    const onVisibility = () => record(document.visibilityState === "hidden" ? "blur" : "focus");
    const onBlur = () => record("blur");
    const onFocus = () => record("focus");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, [boot, recorder]);

  // A recovery note is removed only once the server has stored its client_recovery event.
  useEffect(() => {
    const done = [...noteSeqs.current].filter(([, seq]) => seq <= sync.ackedSeq).map(([id]) => id);
    if (!done.length) return;
    removeRecoveryNotes(sessionId, done);
    unsavedNotes.current = unsavedNotes.current.filter((n) => !done.includes(n.id));
    for (const id of done) noteSeqs.current.delete(id);
  }, [sync.ackedSeq, sessionId]);

  // Snapshot every SNAPSHOT_EVERY committed events, only when nothing is unsent (SPEC 5.8).
  useEffect(() => {
    if (!editor || !boot) return;
    const acked = sync.ackedSeq;
    if (acked - lastSnapshotSeq.current < SNAPSHOT_EVERY) return;
    if (acked !== recorder.localSeq || sync.unsent > 0) return;
    // Typing still being grouped is already in the document but has no seq yet: a snapshot
    // now would claim seq `acked` for a document that is ahead of it. Wait for a later ack.
    if (recorder.grouping) return;
    const doc = editor.state.doc.toJSON();
    lastSnapshotSeq.current = acked;
    api
      .postSnapshot(sessionId, { client_id: queue.clientId, seq: acked, doc, doc_sha256: sha256Json(doc) })
      .catch(() => {
        lastSnapshotSeq.current = acked - SNAPSHOT_EVERY; // try again next time
      });
  }, [sync.ackedSeq, sync.unsent, editor, boot, recorder, sessionId, queue]);

  const unlock = useCallback((error?: string, buttonId?: string) => {
    setAiNow(error ? { status: "idle", error, buttonId } : { status: "idle" });
  }, [setAiNow]);

  /** Clear a suggestion the server still holds open (after ai_busy or a refresh). */
  const settleLeftover = useCallback(async () => {
    const s = await api.getSession(sessionId).catch(() => null);
    const left = s?.active_suggestion;
    if (left?.status === "pending") {
      recorder.add("ai_stale", {
        suggestion_id: left.suggestion_id,
        base_seq: left.base_seq,
        proposed_sha256: left.proposed_sha256,
        reason: "resumed",
      });
      await queue.drain(DRAIN_BEFORE_AI_MS);
    }
  }, [sessionId, recorder, queue]);

  const requestAI = useCallback(
    async (button: Button, options?: AiRequestOptions) => {
      // Review buttons answer only after PRE (server 409 while writing): never from the editor.
      if (button.phase === "review") return;
      const continuing = button.output === "continue";
      // Instruction buttons never go out without the participant's request (the server would 400).
      const instruction = button.instruction ? validInstruction(options?.instruction) : null;
      if (button.instruction && instruction === null) return;
      // Without the lease nothing is recorded, so AI text must not reach the document either.
      if (!editor || !recorder.recording || freezeInFlight.current || baselineMissing({ reviewEnabled, seed, baseline })) return;
      if (continuing && aiRef.current.status === "choosing") dismissRef.current("new_request");
      else if (aiRef.current.status !== "idle") return;
      const { from, to, head } = editor.state.selection;
      const text = docText(editor.state.doc, from, to);
      const needsSelection = button.input === "selection";
      if (needsSelection && (from >= to || !text.trim())) return;

      // Lock editing so the selected range cannot move while we wait (continue: typing cancels).
      setAiNow({ status: "requesting", continuing });
      recorder.close();
      if (!(await queue.drain(DRAIN_BEFORE_AI_MS))) {
        unlock("저장이 끝나지 않았어요. 잠시 후 다시 눌러 주세요.", button.id);
        return;
      }

      await modelsLoaded.current; // the first list load (quick; failure = off)
      const plain = {
        client_id: queue.clientId,
        button_id: button.id,
        base_seq: recorder.localSeq,
        // continue: the text before the cursor is what gets continued.
        document: continuing ? docText(editor.state.doc, 0, head) : docText(editor.state.doc),
        ...(needsSelection
          ? { selection: { from, to, text }, selection_sha256: sha256Text(text) }
          : {}),
        ...(instruction !== null ? { instruction } : {}),
      };
      let body = withModel({ request_id: crypto.randomUUID(), ...plain }, pick.current.models, pick.current.model);
      let modelRechecked = false;
      if (continuing) contReq.current = { id: body.request_id, cancelled: false };
      const deadline = Date.now() + AI_RETRY_FOR_MS;
      for (;;) {
        try {
          const suggestion = await api.requestAI(sessionId, body);
          if (suggestion.output === "continue") {
            const cancelled = contReq.current?.cancelled ?? false;
            contReq.current = null;
            const cands = suggestion.candidates ?? [];
            if (!cands.length) {
              unlock();
              announce("AI 제안이 없어요. 다시 Tab을 눌러 보세요.");
              return;
            }
            const texts = cands.map((c) =>
              hooks?.postprocess
                ? hooks.postprocess(c.text, { buttonId: suggestion.button_id, stage: suggestion.stage, original: "" })
                : c.text,
            );
            if (texts.some((t, i) => t !== cands[i].text)) {
              recorder.add("x_postprocess", {
                suggestion_id: suggestion.suggestion_id,
                proposed: cands.map((c) => c.text),
                processed: texts,
              });
            }
            const set = { suggestion, texts, label: button.label };
            if (cancelled) {
              // The writer kept typing: the set is recorded as dismissed and can still be reopened.
              recorder.add("ai_reject", {
                suggestion_id: suggestion.suggestion_id,
                base_seq: suggestion.base_seq,
                proposed_sha256: suggestion.proposed_sha256,
                reason: "typed_while_waiting",
              });
              lastSet.current = set;
              setCanReopen(true);
              unlock();
              return;
            }
            setAiNow({ status: "choosing", ...set, index: 0 });
            announce(`제안 ${texts.length}개. ↑↓로 고르고 Enter로 넣어요. Esc로 닫아요.`);
            return;
          }
          if (suggestion.output === "panel") {
            setOutlines((prev) => [suggestion, ...prev]);
            unlock();
            return;
          }
          // The selection must still be exactly what was sent (SPEC 5.6 step 3).
          if (docText(editor.state.doc, from, to) !== suggestion.original) {
            recorder.add("ai_stale", {
              suggestion_id: suggestion.suggestion_id,
              base_seq: suggestion.base_seq,
              proposed_sha256: suggestion.proposed_sha256,
              reason: "selection_changed",
            });
            unlock("글이 바뀌어서 이 제안은 쓸 수 없어요. 다시 눌러 주세요.", button.id);
            return;
          }
          let applied = suggestion.proposed;
          if (hooks?.postprocess) {
            applied = hooks.postprocess(suggestion.proposed, {
              buttonId: suggestion.button_id,
              stage: suggestion.stage,
              original: suggestion.original,
            });
            if (applied !== suggestion.proposed) {
              recorder.add("x_postprocess", {
                suggestion_id: suggestion.suggestion_id,
                proposed: suggestion.proposed,
                processed: applied,
              });
            }
          }
          setAiNow({ status: "reviewing", suggestion, applied, label: button.label, from, to });
          return;
        } catch (e) {
          const typedWhileWaiting = contReq.current?.cancelled ?? false;
          if (!(e instanceof NetworkError || (e instanceof ApiError && (e.code === "ai_in_progress" || e.status === 504))))
            contReq.current = null;
          const retryable =
            e instanceof NetworkError ||
            (e instanceof ApiError && (e.code === "ai_in_progress" || e.status === 504));
          if (retryable && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, AI_RETRY_MS));
            continue;
          }
          if (retryable) {
            recorder.add("ai_error", {
              request_id: body.request_id,
              http_status: e instanceof ApiError ? e.status : 0,
              code: e instanceof NetworkError ? "network" : "timeout",
            });
            unlock("AI 응답을 받지 못했어요. 다시 눌러 주세요.", button.id);
            return;
          }
          if (e instanceof ApiError && e.code === "rate_limited") {
            const sec = Number(e.details.retry_after_sec ?? 60);
            setRateLimitedUntil(Date.now() + sec * 1000);
            setNow(Date.now());
            unlock(`AI를 너무 자주 불렀어요. ${sec}초 뒤에 다시 써 주세요.`, button.id);
            return;
          }
          if (e instanceof ApiError && e.code === "ai_busy") {
            await settleLeftover();
            unlock("이전 제안을 정리했어요. 다시 눌러 주세요.", button.id);
            return;
          }
          // The server may have dropped the picked model since this tab loaded the list (picker
          // turned off, or a rollback to a server without "model"). The 400 created no request;
          // reload the list and, if the model is gone, ask once more as a new request.
          if (e instanceof ApiError && e.status === 400 && e.code === "invalid_request" && "model" in body && !modelRechecked) {
            modelRechecked = true;
            const sent = body.model;
            const list = await loadModels();
            if (!list.models.some((m) => m.id === sent)) {
              applyModels(list);
              body = withModel({ request_id: crypto.randomUUID(), ...plain }, pick.current.models, pick.current.model);
              if (continuing) contReq.current = { id: body.request_id, cancelled: typedWhileWaiting };
              continue;
            }
          }
          const code = e instanceof ApiError ? e.code : "unknown";
          // A known code says what happened instead of "press again" (src/errors.ts); others as before.
          const why = e instanceof ApiError ? errorMessage(e, { fallback: "" }) : "";
          unlock(why ? `AI 제안을 받지 못했어요 (${code}). ${why}` : `AI 제안을 받지 못했어요 (${code}). 다시 눌러 주세요.`, button.id);
          return;
        }
      }
    },
    [editor, recorder, queue, sessionId, unlock, settleLeftover, hooks, setAiNow, announce, reviewEnabled, baseline, seed, applyModels],
  );

  const acceptSuggestion = useCallback(() => {
    if (!editor || ai.status !== "reviewing") return;
    if (!recorder.recording) return announce(WAIT_FOR_LEASE);
    const { suggestion, applied, from, to } = ai;
    const { state } = editor;
    const attrs: ProvAttrs = {
      origin: "ai",
      suggestion_id: suggestion.suggestion_id,
      stage: suggestion.stage,
      edited: false,
      after_ai: false,
    };
    // Only the characters that actually changed become AI text (SPEC 7.5 case 2).
    const { pre, suf } = commonEnds(suggestion.original, applied);
    const a = posAtOffset(state.doc, from, to, pre);
    const b = posAtOffset(state.doc, from, to, suggestion.original.length - suf);
    const middle = applied.slice(pre, applied.length - suf);
    let tr = state.tr;
    if (middle) tr = tr.replaceRange(a, b, paragraphSlice(state.schema, middle, state.schema.marks.prov.create(attrs)));
    else if (b > a) tr = tr.delete(a, b);
    tr.setMeta(COWRITE_META, {
      type: "ai_accept",
      payload: {
        suggestion_id: suggestion.suggestion_id,
        base_seq: suggestion.base_seq,
        proposed_sha256: suggestion.proposed_sha256,
        applied_sha256: sha256Text(applied),
      },
    });
    // Accepting is its own undo step (SPEC 7.5 case 7).
    if (tr.docChanged) editor.view.dispatch(closeHistory(tr));
    else
      recorder.add("ai_accept", {
        suggestion_id: suggestion.suggestion_id,
        base_seq: suggestion.base_seq,
        proposed_sha256: suggestion.proposed_sha256,
        applied_sha256: sha256Text(applied),
        steps: [],
        chars: { inserted: 0, deleted: 0 },
      });
    recorder.close();
    unlock();
    announce("바꿨어요. ⌘Z로 되돌릴 수 있어요.");
    const end = a + (middle ? middle.length + (middle.split("\n").length - 1) : 0);
    editor.commands.focus(Math.min(end, editor.state.doc.content.size));
  }, [editor, ai, recorder, unlock, announce]);

  const rejectSuggestion = useCallback(() => {
    if (ai.status !== "reviewing") return;
    recorder.add("ai_reject", {
      suggestion_id: ai.suggestion.suggestion_id,
      base_seq: ai.suggestion.base_seq,
      proposed_sha256: ai.suggestion.proposed_sha256,
    });
    unlock();
    announce("그대로 뒀어요.");
    editor?.chain().focus().setTextSelection({ from: ai.from, to: ai.to }).run();
  }, [ai, recorder, unlock, announce, editor]);

  // ---------- continue (CoAuthor): choose / move / dismiss / reopen ----------

  const setIds = (sug: Suggestion) => ({
    suggestion_id: sug.suggestion_id,
    base_seq: sug.base_seq,
    proposed_sha256: sug.proposed_sha256,
  });

  const dismissCandidates = useCallback(
    (reason: "esc" | "typed" | "cursor_moved" | "click_outside" | "new_request") => {
      const cur = aiRef.current;
      if (cur.status !== "choosing") return;
      recorder.add("ai_reject", { ...setIds(cur.suggestion), reason });
      lastSet.current = { suggestion: cur.suggestion, texts: cur.texts, label: cur.label };
      setCanReopen(true);
      setAiNow({ status: "idle" });
      if (reason === "esc") announce("제안을 닫았어요. Shift+Tab으로 다시 열 수 있어요.");
    },
    [recorder, setAiNow, announce],
  );
  const dismissRef = useRef(dismissCandidates);
  dismissRef.current = dismissCandidates;

  const reopenCandidates = useCallback(() => {
    const last = lastSet.current;
    if (aiRef.current.status !== "idle" || !last || !recorder.recording) return;
    recorder.add("ai_reopen", setIds(last.suggestion));
    setAiNow({ status: "choosing", ...last, index: 0 });
    announce(`제안 ${last.texts.length}개를 다시 열었어요.`);
  }, [recorder, setAiNow, announce]);

  const moveCandidate = useCallback(
    (delta: number) => {
      const cur = aiRef.current;
      if (cur.status !== "choosing") return;
      const n = cur.texts.length;
      const index = (((cur.index + delta) % n) + n) % n;
      recorder.add("x_ai_navigate", { suggestion_id: cur.suggestion.suggestion_id, index });
      setAiNow({ ...cur, index });
    },
    [recorder, setAiNow],
  );

  const chooseCandidate = useCallback(
    (index?: number) => {
      const cur = aiRef.current;
      if (!editor || cur.status !== "choosing") return;
      if (!recorder.recording) return announce(WAIT_FOR_LEASE);
      const i = index ?? cur.index;
      const text = cur.texts[i];
      const cand = cur.suggestion.candidates?.[i];
      if (text === undefined || !cand) return;
      const { state } = editor;
      const pos = state.selection.to;
      const mark = state.schema.marks.prov.create({
        origin: "ai",
        suggestion_id: cur.suggestion.suggestion_id,
        stage: cur.suggestion.stage,
        edited: false,
        after_ai: false,
      } satisfies ProvAttrs);
      let tr = state.tr.replaceRange(pos, pos, paragraphSlice(state.schema, text, mark));
      const end = pos + text.length + (text.split("\n").length - 1);
      tr = tr.setSelection(TextSelection.create(tr.doc, Math.min(end, tr.doc.content.size)));
      tr.setMeta(COWRITE_META, {
        type: "ai_accept",
        payload: {
          ...setIds(cur.suggestion),
          candidate_index: i,
          candidate_sha256: cand.sha256,
          applied_sha256: sha256Text(text),
        },
      });
      // Settle the state first so the transaction listener does not see "choosing".
      setAiNow({ status: "idle" });
      lastSet.current = null;
      setCanReopen(false);
      editor.view.dispatch(closeHistory(tr).scrollIntoView());
      recorder.close();
      editor.commands.focus();
      announce("넣었어요. ⌘Z로 되돌릴 수 있어요.");
    },
    [editor, recorder, setAiNow, announce],
  );

  // Typing cancels a waiting continue request or closes the candidates; moving the cursor closes them.
  useEffect(() => {
    if (!editor) return;
    const onTx = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
      if (transaction.getMeta(COWRITE_META)?.type === "ai_accept") return;
      const cur = aiRef.current;
      if (transaction.docChanged) {
        if (cur.status === "requesting" && contReq.current) contReq.current.cancelled = true;
        else if (cur.status === "choosing") dismissRef.current("typed");
      } else if (transaction.selectionSet && cur.status === "choosing") {
        dismissRef.current("cursor_moved");
      }
    };
    editor.on("transaction", onTx);
    return () => {
      editor.off("transaction", onTx);
    };
  }, [editor]);

  const requestRef = useRef(requestAI);
  requestRef.current = requestAI;

  // CoAuthor keys (only when the variant passes a continue button).
  keyRef.current = (event: KeyboardEvent): boolean => {
    const btn = continueRef.current;
    if (!btn || event.isComposing || event.keyCode === 229) return false;
    const cur = aiRef.current;
    if (cur.status === "choosing") {
      if (event.key === "ArrowDown") moveCandidate(1);
      else if (event.key === "ArrowUp") moveCandidate(-1);
      else if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) chooseCandidate();
      else if (event.key === "Escape") dismissCandidates("esc");
      else if (event.key === "Tab" && !event.shiftKey) void requestRef.current(btn);
      else if (event.key === "Tab") return true;
      else return false;
      return true;
    }
    if (event.key === "Escape") {
      escaped.current = true;
      return false;
    }
    if (event.key === "Tab") {
      if (escaped.current) {
        escaped.current = false;
        return false; // Esc then Tab: leave the editor (keyboard users are never trapped)
      }
      if (cur.status === "requesting") return true;
      if (event.shiftKey) {
        if (!lastSet.current) return false;
        reopenCandidates();
        return true;
      }
      if (cur.status === "idle") void requestRef.current(btn);
      return true;
    }
    escaped.current = false;
    return false;
  };

  // Show the suggestion in place while it is reviewed; clear it otherwise.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    let view: SuggestionView | null = null;
    if (ai.status === "reviewing") {
      const { suggestion, applied, from, to } = ai;
      const { pre, suf } = commonEnds(suggestion.original, applied);
      const doc = editor.state.doc;
      view = {
        id: suggestion.suggestion_id,
        delFrom: posAtOffset(doc, from, to, pre),
        delTo: posAtOffset(doc, from, to, suggestion.original.length - suf),
        insert: applied.slice(pre, applied.length - suf),
        label: ai.label,
        onAccept: acceptSuggestion,
        onReject: rejectSuggestion,
      };
    }
    if (suggestionKey.getState(editor.state) === null && view === null) return;
    const tr = editor.state.tr.setMeta(suggestionKey, view);
    // While reviewing, the old selection highlight would cover the diff and the buttons:
    // collapse it to the end of the change (the range is kept in `ai` for accept/reject).
    if (view) tr.setSelection(TextSelection.create(editor.state.doc, view.delTo));
    // Focus moves to "바꾸기" when the bar mounts (ui/review-bar.tsx): the bar is a React portal,
    // so it is not in the DOM yet when this dispatch returns.
    editor.view.dispatch(tr);
  }, [editor, ai, acceptSuggestion, rejectSuggestion]);

  // ⌘/Ctrl+Enter accepts, Esc keeps the text as it is (only while reviewing).
  useEffect(() => {
    if (ai.status !== "reviewing") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        rejectSuggestion();
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        acceptSuggestion();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ai.status, acceptSuggestion, rejectSuggestion]);

  const insertOutline = useCallback(
    (suggestionId: string, partIndex?: number) => {
      if (!editor || !canEdit) return;
      const outline = outlines.find((o) => o.suggestion_id === suggestionId);
      if (!outline) return;
      const insert = outlineInsert(editor.state, outline, partIndex);
      if (!insert) return;
      const { tr, part } = insert;
      editor.view.dispatch(closeHistory(tr).scrollIntoView());
      recorder.close();
      editor.commands.focus();
      announce(
        part
          ? "AI 답의 문장을 넣었어요. ⌘Z로 되돌릴 수 있어요."
          : outline.stage === "idea"
            ? "개요를 넣었어요. ⌘Z로 되돌릴 수 있어요."
            : "AI 답을 넣었어요. ⌘Z로 되돌릴 수 있어요.",
      );
    },
    [editor, canEdit, outlines, recorder, announce],
  );

  const changeInfluence = useCallback(
    (add: boolean, suggestionId: string | null): boolean => {
      if (!editor || !canEdit) return false;
      const { state } = editor;
      const { from, to } = state.selection;
      if (from >= to) return false;
      const type = state.schema.marks.influence;
      const prov = state.schema.marks.prov;
      const tr = state.tr;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isText) return;
        const a = Math.max(from, pos);
        const b = Math.min(to, pos + node.nodeSize);
        const current = type.isInSet(node.marks);
        if (!add) {
          if (current) tr.removeMark(a, b, type);
          return;
        }
        // AI-written text is already recorded as AI; the label is for the writer's own text.
        if (prov.isInSet(node.marks)?.attrs.origin === "ai") return;
        if (current?.attrs.suggestion_id === suggestionId) return;
        if (current) tr.removeMark(a, b, type);
        tr.addMark(a, b, type.create({ suggestion_id: suggestionId }));
      });
      if (!tr.docChanged) return false;
      tr.setMeta(COWRITE_META, {
        type: "label_mark",
        payload: { action: add ? "add" : "remove", label: "ai_influenced", suggestion_id: add ? suggestionId : null },
      });
      editor.view.dispatch(closeHistory(tr));
      recorder.close();
      announce(add ? "AI 영향으로 표시했어요. ⌘Z로 되돌릴 수 있어요." : "AI 영향 표시를 지웠어요.");
      return true;
    },
    [editor, canEdit, recorder, announce],
  );
  const markInfluence = useCallback(
    (suggestionId: string | null = null) => changeInfluence(true, suggestionId),
    [changeInfluence],
  );
  const clearInfluence = useCallback(() => changeInfluence(false, null), [changeInfluence]);

  const selectText = useCallback(
    (text: string): boolean => {
      if (!editor || !text) return false;
      const doc = editor.state.doc;
      const size = doc.content.size;
      const offset = docText(doc).indexOf(text);
      if (offset < 0) return false;
      const from = posAtOffset(doc, 0, size, offset);
      const to = posAtOffset(doc, 0, size, offset + text.length);
      editor.chain().focus().setTextSelection({ from, to }).run();
      return docText(editor.state.doc, from, to) === text;
    },
    [editor],
  );

  const onEvent = useCallback(
    (listener: (event: CowriteEvent) => void) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    [eventListeners],
  );

  const freezeBaseline = useCallback(async (intent: string) => {
    if (!editor || !recorder.recording || freezeInFlight.current || !reviewEnabled || baseline) {
      throw new Error("초안을 확정할 수 없어요. 저장 상태를 확인해 주세요.");
    }
    if (!intent.trim() || !editor.state.doc.textContent.trim()) throw new Error("글과 핵심 의도를 먼저 작성해 주세요.");
    freezeInFlight.current = true;
    setFreezingBaseline(true);
    editor.setEditable(false);
    try {
      recorder.close();
      if (!(await queue.drain(DRAIN_BEFORE_SUBMIT_MS))) throw new Error("저장이 끝난 뒤 다시 눌러 주세요.");
      const doc = editor.state.doc.toJSON();
      const frozen = await api.freezeBaseline(sessionId, {
        client_id: queue.clientId, seq: recorder.localSeq, doc, doc_sha256: sha256Json(doc), intent: intent.trim(),
      });
      setBaseline(frozen);
    } finally {
      freezeInFlight.current = false;
      setFreezingBaseline(false);
    }
  }, [editor, recorder, queue, sessionId, reviewEnabled, baseline, seed]);

  const submit = useCallback(async (): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!editor) return { ok: false, message: "에디터가 아직 준비되지 않았어요." };
    if (freezeInFlight.current || baselineMissing({ reviewEnabled, seed, baseline })) return { ok: false, message: BASELINE_FIRST };
    // Only a tab that records (lease held and the server checked) may submit: until then its
    // document may be old, and recovery notes are not recorded yet (they are recorded when the
    // lease comes, then sent by the drain below before the submit).
    if (!recorder.recording) return { ok: false, message: WAIT_FOR_LEASE };
    const chars = Array.from(editor.state.doc.textContent).length;
    const session = load.status === "ready" ? load.session : {};
    const { min: minChars, max: maxChars } = submitRange(session);
    if (chars < minChars || chars > maxChars) {
      return { ok: false, message: `${minChars}-${maxChars}자일 때 제출할 수 있어요 (지금 ${chars}자).` };
    }
    if (isChapterSession(session, seed) && !chapterParagraphsOk(editor.state.doc.toJSON())) {
      return { ok: false, message: CHAPTER_HARD_BREAK };
    }
    setSubmitting(true);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        recorder.close();
        if (!(await queue.drain(DRAIN_BEFORE_SUBMIT_MS))) {
          return { ok: false, message: "저장되지 않은 기록이 있어 제출할 수 없어요. 잠시 후 다시 눌러 주세요." };
        }
        const doc = editor.state.doc.toJSON();
        try {
          await api.submit(sessionId, {
            client_id: queue.clientId,
            final_seq: recorder.localSeq,
            doc,
            doc_sha256: sha256Json(doc),
            text: docText(editor.state.doc),
          });
          queue.stop();
          try {
            localStorage.removeItem(queueKey(sessionId));
          } catch {
            /* ignore */
          }
          return { ok: true };
        } catch (e) {
          if (e instanceof ApiError && e.code === "unsynced_events" && attempt === 0) continue;
          const code = e instanceof ApiError ? e.code : "network";
          // The code stays for support; a known code adds its sentence (src/errors.ts).
          const why = errorMessage(e, { fallback: "", unexpected: "" });
          return { ok: false, message: why ? `제출하지 못했어요 (${code}). ${why}` : `제출하지 못했어요 (${code}).` };
        }
      }
      return { ok: false, message: "제출하지 못했어요." };
    } finally {
      setSubmitting(false);
    }
  }, [editor, recorder, queue, sessionId, reviewEnabled, baseline, seed, load]);

  const logEvent = useCallback(
    (name: string, payload: Record<string, unknown>) => {
      if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new Error(`invalid event name: ${name}`);
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 8192) {
        throw new Error("x_ event payload must be 8 KB or less");
      }
      recorder.add(`x_${name}`, payload);
    },
    [recorder],
  );

  const aiBlocked = freezingBaseline ? "초안을 저장하는 중이에요." : baselineMissing({ reviewEnabled, seed, baseline }) ? BASELINE_FIRST :
    sync.state === "conflict"
      ? "기록 문제로 AI를 쓸 수 없어요."
      : sync.state === "readonly"
        ? "다른 탭에서 쓰는 중이에요."
        : boot && !recording
          ? WAIT_FOR_LEASE
          : sync.unsent > AI_BLOCK_UNSENT
          ? "저장이 밀려 있어요. 연결을 확인해 주세요."
          : rateLimitedUntil > now
            ? `${Math.ceil((rateLimitedUntil - now) / 1000)}초 뒤에 다시 쓸 수 있어요.`
            : null;

  const readySession = load.status === "ready" ? load.session : null;
  const range = useMemo(() => submitRange(readySession ?? {}), [readySession]);
  const chapter = readySession !== null && isChapterSession(readySession, seed);
  const submitChecks = useMemo(
    () =>
      buildSubmitChecks({
        chars: charCount,
        range,
        sync: sync.state,
        aiStatus: ai.status,
        submitting,
        recording,
        baselineMissing: freezingBaseline || baselineMissing({ reviewEnabled, seed, baseline }),
        chapterDoc: chapter && editor ? () => editor.state.doc.toJSON() : null,
      }),
    // docVersion: the chapter check reads the document, which changes without charCount changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [charCount, docVersion, range, sync.state, ai.status, submitting, recording, freezingBaseline, reviewEnabled, seed, baseline, chapter, editor],
  );
  const submitBlockReason = submitBlockReasonOf(submitChecks);

  return {
    baseline,
    seed,
    roleGuidance,
    freezingBaseline,
    freezeBaseline,
    load,
    editor,
    sync,
    localSeq,
    ai,
    charCount,
    selectionText,
    aiBlocked,
    outlines,
    submitting,
    requestAI,
    acceptSuggestion,
    rejectSuggestion,
    chooseCandidate,
    moveCandidate,
    dismissCandidates,
    reopenCandidates,
    canReopen,
    insertOutline,
    markInfluence,
    clearInfluence,
    selectText,
    docVersion,
    onEvent,
    submitRange: range,
    submitChecks,
    submitBlockReason,
    submit,
    logEvent,
    notice,
    models,
    model,
    setModel,
    nextModel,
  };
}
