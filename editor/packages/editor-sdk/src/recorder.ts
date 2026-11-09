import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import { eventContentHash } from "./hash";
import { COWRITE_META } from "./prov";
import type { CowriteEvent, EventType } from "./types";

function codePoints(text: string): number {
  return Array.from(text).length;
}

/**
 * Characters inserted and deleted by a transaction's replace steps (mark steps count 0).
 * Sent as payload.chars because the server cannot replay ProseMirror steps (SPEC 7.6).
 */
function countChars(tr: Transaction): { inserted: number; deleted: number } {
  let inserted = 0;
  let deleted = 0;
  tr.steps.forEach((step, i) => {
    if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) return;
    const before = tr.docs[i];
    const { from, to, slice } = step as unknown as {
      from: number;
      to: number;
      slice: { content: { size: number; textBetween(a: number, b: number, sep: string): string } };
    };
    deleted += codePoints(before.textBetween(from, to, ""));
    inserted += codePoints(slice.content.textBetween(0, slice.content.size, ""));
  });
  return { inserted, deleted };
}

/** Typing within this window is grouped into one human_input event. */
const HUMAN_INPUT_WINDOW_MS = 300;

interface OpenGroup {
  type: EventType;
  root: Transaction;
  steps: unknown[];
  chars: { inserted: number; deleted: number };
  payload: Record<string, unknown>;
  lastAt: number;
}

function localIsoTimestamp(date = new Date()): string {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * Turns every document-changing transaction into an event with a gap-free seq.
 *
 * Every step is kept, including the mark steps that plugins append, so replaying
 * the events from the initial document reproduces the final document with marks.
 */
export class EventRecorder {
  private seq = 0;
  private open: OpenGroup | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private enabled = false;

  constructor(
    private readonly sessionId: string,
    private readonly onEvent: (event: CowriteEvent) => void,
  ) {}

  /** seq of the last event handed to onEvent. */
  get localSeq(): number {
    return this.seq;
  }

  /** True while this tab may record (it holds the lease). */
  get recording(): boolean {
    return this.enabled;
  }

  /**
   * True while typing is still being grouped: the editor's document already has these
   * edits, but they have no seq yet (they become an event when the group closes).
   */
  get grouping(): boolean {
    return this.open !== null;
  }

  /**
   * Only the tab holding the lease records. A read-only tab must not number events,
   * or its seq would collide with the writing tab's.
   */
  setEnabled(enabled: boolean): void {
    if (!enabled) this.close();
    this.enabled = enabled;
  }

  onTransaction(tr: Transaction): void {
    if (!this.enabled || tr.steps.length === 0) return;
    const steps = tr.steps.map((s) => s.toJSON());
    const chars = countChars(tr);
    const appendedTo = tr.getMeta("appendedTransaction") as Transaction | undefined;

    // Steps appended by plugins belong to the event of the transaction that caused them.
    if (appendedTo && this.open && this.open.root === appendedTo) {
      this.open.steps.push(...steps);
      this.addChars(chars);
      this.scheduleClose();
      return;
    }

    const root = appendedTo ?? tr;
    const { type, payload } = this.classify(root);
    const now = Date.now();
    const canMerge =
      type === "human_input" &&
      this.open?.type === "human_input" &&
      now - this.open.lastAt < HUMAN_INPUT_WINDOW_MS;

    if (canMerge && this.open) {
      this.open.steps.push(...steps);
      this.addChars(chars);
      this.open.root = root;
      this.open.lastAt = now;
    } else {
      this.close();
      this.open = { type, root, steps, chars, payload, lastAt: now };
    }
    this.scheduleClose();
  }

  private addChars(c: { inserted: number; deleted: number }): void {
    if (!this.open) return;
    this.open.chars = {
      inserted: this.open.chars.inserted + c.inserted,
      deleted: this.open.chars.deleted + c.deleted,
    };
  }

  /** Continue numbering after events that already exist (resumed session). */
  resumeFrom(seq: number): void {
    this.seq = seq;
  }

  /** Record an event that does not change the document (e.g. ai_reject). */
  add(type: EventType | `x_${string}`, payload: Record<string, unknown>): void {
    if (!this.enabled) return;
    this.close();
    this.emit(type, payload);
  }

  /** Finish the event being collected now. Call before reading localSeq. */
  close(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.open) return;
    const { type, steps, chars, payload } = this.open;
    this.open = null;
    this.emit(type, { ...payload, steps, chars });
  }

  private emit(type: EventType | `x_${string}`, payload: Record<string, unknown>): void {
    this.seq += 1;
    const event = {
      event_id: crypto.randomUUID(),
      session_id: this.sessionId,
      seq: this.seq,
      ts: localIsoTimestamp(),
      type,
      payload,
    };
    this.onEvent({ ...event, content_sha256: eventContentHash(event) });
  }

  private scheduleClose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), HUMAN_INPUT_WINDOW_MS);
  }

  private classify(tr: Transaction): { type: EventType; payload: Record<string, unknown> } {
    const meta = tr.getMeta(COWRITE_META) as
      | { type: EventType; payload: Record<string, unknown> }
      | undefined;
    if (meta) return meta;
    if (isHistoryTransaction(tr)) {
      const history = tr.getMeta("history$") as { redo: boolean } | undefined;
      return { type: history?.redo ? "redo" : "undo", payload: {} };
    }
    return { type: "human_input", payload: {} };
  }
}

const recorderKey = new PluginKey("cowrite-recorder");

/** TipTap extension that feeds every applied transaction to the recorder. */
export function recorderExtension(recorder: EventRecorder) {
  return Extension.create({
    name: "cowriteRecorder",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: recorderKey,
          state: {
            init: () => null,
            // Plugin state.apply sees every transaction, including appended ones, in order.
            apply(tr) {
              recorder.onTransaction(tr);
              return null;
            },
          },
        }),
      ];
    },
  });
}
