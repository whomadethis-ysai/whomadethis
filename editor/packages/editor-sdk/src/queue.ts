import { ApiError, NetworkError, api } from "./api";
import { eventContentHash } from "./hash";
import type { CowriteEvent, SyncState } from "./types";

const FLUSH_INTERVAL_MS = 2000;
const FLUSH_AT_COUNT = 50;
const MAX_BATCH_EVENTS = 90;
const MAX_BATCH_BYTES = 900_000;
const MAX_BACKOFF_MS = 30_000;

export const queueKey = (sid: string) => `cowrite:queue:${sid}`;
const recoveryKey = (sid: string) => `cowrite:recovery:${sid}`;

export interface RecoveryNote {
  /** Local id, to remove the note once its event is stored on the server (not sent). */
  id: string;
  reason: string;
  detail: string;
}

/**
 * Keep a client_recovery note in browser storage until this tab can record it (it needs the
 * lease). Saved before the lost events are cleared, so a failed lease or a reload never hides
 * the loss from the research record.
 */
export function saveRecoveryNote(sid: string, note: RecoveryNote): boolean {
  // localStorage first; if it is full, sessionStorage (its own space, kept across reloads of
  // this tab). false only when neither can keep it: the caller then keeps it another way.
  for (const store of [() => localStorage, () => sessionStorage]) {
    try {
      const s = store();
      const list = JSON.parse(s.getItem(recoveryKey(sid)) ?? "[]") as RecoveryNote[];
      list.push(note);
      s.setItem(recoveryKey(sid), JSON.stringify(list));
      return true;
    } catch {
      /* try the next one */
    }
  }
  return false;
}

/** Saved recovery notes (both stores). They stay saved until `removeRecoveryNotes`. */
export function peekRecoveryNotes(sid: string): RecoveryNote[] {
  const out: RecoveryNote[] = [];
  for (const store of [() => localStorage, () => sessionStorage]) {
    try {
      const list = JSON.parse(store().getItem(recoveryKey(sid)) ?? "[]") as RecoveryNote[];
      if (Array.isArray(list)) out.push(...list.filter((n) => !out.some((o) => o.id === n.id)));
    } catch {
      /* nothing kept there */
    }
  }
  return out;
}

/** Remove notes whose client_recovery events the server has stored. */
export function removeRecoveryNotes(sid: string, ids: string[]): void {
  for (const store of [() => localStorage, () => sessionStorage]) {
    try {
      const s = store();
      const list = JSON.parse(s.getItem(recoveryKey(sid)) ?? "[]") as RecoveryNote[];
      const keep = Array.isArray(list) ? list.filter((n) => !ids.includes(n.id)) : [];
      if (keep.length) s.setItem(recoveryKey(sid), JSON.stringify(keep));
      else s.removeItem(recoveryKey(sid));
    } catch {
      /* nothing kept there */
    }
  }
}

export interface QueueStatus {
  state: SyncState;
  ackedSeq: number;
  unsent: number;
  error: string | null;
  /** Set when another tab holds the session (409 lease_held). */
  leaseUntil: string | null;
}

/** Read a saved queue. Returns null when it is missing, and "corrupt" when it cannot be trusted. */
export function loadSavedQueue(sid: string): CowriteEvent[] | null | "corrupt" {
  let raw: string | null;
  try {
    raw = localStorage.getItem(queueKey(sid));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const events = JSON.parse(raw) as CowriteEvent[];
    if (!Array.isArray(events)) return "corrupt";
    for (const e of events) {
      if (eventContentHash(e) !== e.content_sha256) return "corrupt";
    }
    return events;
  } catch {
    return "corrupt";
  }
}

/**
 * First seq where saved events differ from what the server stored at the same seq
 * (`serverHashes`: seq → content_sha256). null when every shared seq holds the same event.
 */
export function firstDivergence(saved: CowriteEvent[], serverHashes: Map<number, string>): number | null {
  for (const e of saved) {
    const stored = serverHashes.get(e.seq);
    if (stored !== undefined && stored !== e.content_sha256) return e.seq;
  }
  return null;
}

/**
 * Sends events in seq order. An event stays in the queue (and in localStorage)
 * until the server confirms it. Only the server's committed sequence counts as saved.
 */
export class EventQueue {
  private pending: CowriteEvent[] = [];
  private ackedSeq = 0;
  private inflight: Promise<void> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private retryAt = 0;
  private backoffMs = 1000;
  private status: QueueStatus = { state: "synced", ackedSeq: 0, unsent: 0, error: null, leaseUntil: null };
  /**
   * localStorage is full. Editing stops (state "conflict"), but the events already in memory,
   * including the storage_full record, are still sent so the server keeps them.
   */
  private storageFull = false;
  /** A send failed for good after storage filled up: stop sending too. */
  private halted = false;
  /** Sending is paused while the editor checks the server after getting the lease back. */
  private held = false;

  constructor(
    private readonly sessionId: string,
    private _clientId: string,
    private readonly onChange: (status: QueueStatus) => void,
    private readonly onLeaseLost: (leaseUntil: string | null) => void,
    private readonly onStorageFull: () => void,
    /** The server accepted a batch sent at `sentAt` (it also extends this tab's lease). */
    private readonly onAccepted: (sentAt: number) => void = () => {},
  ) {}

  /** This tab's id for the server (the lease holder). Changes when the lease comes back after a gap. */
  get clientId(): string {
    return this._clientId;
  }

  set clientId(id: string) {
    this._clientId = id;
  }

  /** Start after resume: the server already has 1..ackedSeq; `pending` are this tab's unsent events. */
  init(ackedSeq: number, pending: CowriteEvent[]): void {
    this.ackedSeq = ackedSeq;
    this.pending = pending.filter((e) => e.seq > ackedSeq);
    this.persist();
    this.update({ state: this.pending.length ? "pending" : "synced" });
  }

  start(): void {
    this.interval ??= setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  get acked(): number {
    return this.ackedSeq;
  }

  /** Unsent events exist that browser storage could not keep (storage full): a reload loses them. */
  get memoryOnly(): boolean {
    return this.storageFull && this.pending.length > 0;
  }

  get unsent(): number {
    return this.pending.length;
  }

  get state(): SyncState {
    return this.status.state;
  }

  push(event: CowriteEvent): void {
    this.pending.push(event);
    this.persist();
    if (this.status.state === "synced") this.update({ state: "pending" });
    else this.update({});
    if (this.pending.length >= FLUSH_AT_COUNT) void this.flush();
  }

  /** Mark the record broken: stop sending and editing. */
  fail(message: string): void {
    if (this.storageFull) this.halted = true;
    this.update({ state: "conflict", error: message });
  }

  /**
   * Pause or resume sending without changing what the writer sees. Used while checking that
   * nobody else wrote during a lease gap, so a stale event never reaches the server first.
   */
  hold(on: boolean): void {
    this.held = on;
    if (!on) void this.flush();
  }

  setReadonly(leaseUntil: string | null): void {
    this.update({ state: "readonly", leaseUntil });
  }

  resumeWriting(): void {
    if (this.status.state === "readonly") {
      this.update({ state: this.pending.length ? "pending" : "synced", leaseUntil: null });
    }
  }

  /** Send everything now and wait until the server has confirmed it all. */
  async drain(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.pending.length > 0 && Date.now() < deadline) {
      if (this.status.state === "conflict" || this.status.state === "readonly") return false;
      this.retryAt = 0;
      await this.flush();
      if (this.pending.length > 0) await new Promise((r) => setTimeout(r, 300));
    }
    return this.pending.length === 0;
  }

  flush(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (this.held) return Promise.resolve();
    const s = this.status.state;
    const draining = this.storageFull && !this.halted;
    if ((s === "conflict" && !draining) || s === "readonly" || this.pending.length === 0) return Promise.resolve();
    if (Date.now() < this.retryAt) return Promise.resolve();
    this.inflight = this.sendOnce().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private batch(maxEvents = MAX_BATCH_EVENTS): CowriteEvent[] {
    const out: CowriteEvent[] = [];
    let bytes = 0;
    for (const event of this.pending) {
      const size = JSON.stringify(event).length + 1;
      if (out.length >= maxEvents || (out.length > 0 && bytes + size > MAX_BATCH_BYTES)) break;
      out.push(event);
      bytes += size;
    }
    return out;
  }

  private maxEvents = MAX_BATCH_EVENTS;

  private async sendOnce(): Promise<void> {
    const events = this.batch(this.maxEvents);
    const sentAt = Date.now();
    try {
      const { last_seq } = await api.postEvents(this.sessionId, this.clientId, this.ackedSeq, events);
      this.ackedSeq = last_seq;
      this.onAccepted(sentAt);
      this.pending = this.pending.filter((e) => e.seq > last_seq);
      this.persist();
      this.backoffMs = 1000;
      this.maxEvents = MAX_BATCH_EVENTS;
      // After storage filled up the state stays "conflict" (editing stopped) while sending.
      this.update(this.storageFull ? {} : { state: this.pending.length ? "pending" : "synced", error: null });
    } catch (e) {
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        this.retryAt = Date.now() + this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
        this.update(this.storageFull ? {} : { state: "offline" });
        return;
      }
      if (!(e instanceof ApiError)) return this.fail("기록을 보내지 못했어요.");
      switch (e.code) {
        case "seq_gap": {
          const expected = Number(e.details.expected_base_seq);
          // Resend only if this tab still holds every event after `expected`.
          if (this.pending.length && this.pending[0].seq <= expected + 1) {
            this.ackedSeq = expected;
            this.pending = this.pending.filter((ev) => ev.seq > expected);
            return;
          }
          return this.fail("서버와 기록 순서가 맞지 않아 편집을 멈췄어요.");
        }
        case "payload_too_large":
          if (events.length === 1) return this.fail("기록 하나가 너무 커서 보낼 수 없어요.");
          this.maxEvents = Math.max(1, Math.floor(events.length / 2));
          return;
        case "unauthorized":
          // Keep the queue; it continues after logging in again.
          this.retryAt = Date.now() + 5000;
          if (!this.storageFull) this.update({ state: "offline", error: "로그인이 필요해요." });
          return;
        case "lease_held":
          this.update({ state: "readonly", leaseUntil: (e.details.lease_until as string) ?? null });
          this.onLeaseLost((e.details.lease_until as string) ?? null);
          return;
        case "session_closed":
          return this.fail("이미 제출된 글이에요.");
        case "seq_conflict":
          return this.fail("기록 충돌: 이 글은 분석에서 제외될 수 있어요.");
        default:
          return this.fail(`기록 저장 실패 (${e.code}). 이 글은 분석에서 제외될 수 있어요.`);
      }
    }
  }

  private persist(): void {
    try {
      if (this.pending.length) localStorage.setItem(queueKey(this.sessionId), JSON.stringify(this.pending));
      else localStorage.removeItem(queueKey(this.sessionId));
    } catch (e) {
      if (e instanceof DOMException && e.name === "QuotaExceededError") {
        // Only the first time: recording storage_full pushes an event, which lands here again.
        if (this.storageFull) return;
        this.storageFull = true;
        this.update({ state: "conflict", error: "브라우저 저장 공간이 부족해 편집을 멈췄어요." });
        this.onStorageFull();
        void this.flush();
      }
    }
  }

  private update(patch: Partial<QueueStatus>): void {
    this.status = { ...this.status, ...patch, ackedSeq: this.ackedSeq, unsent: this.pending.length };
    this.onChange(this.status);
  }
}
