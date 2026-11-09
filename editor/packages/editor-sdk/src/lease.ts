/**
 * The lease: only the tab holding it records (SPEC 5.5). This class decides when this tab may
 * record again, so that a stale tab never writes on top of another tab's events.
 *
 * - One attempt at a time. A renewal that hangs is superseded after ATTEMPT_STALE_MS, and a
 *   superseded attempt's late answer is ignored (it changes nothing).
 * - After a gap (the first request failed, or no successful renewal for longer than a lease),
 *   another tab may have written: sending stays paused (`queue.hold`) until the lease AND a
 *   check of the server's last_seq both pass. Only that check clears the "needs check" state.
 */
import type { SyncState } from "./types";

/**
 * A gap longer than the server lease (LEASE_SEC = 60) plus a margin. Within it this tab's own
 * lease may still be valid, and no other tab can both take the lease and let it run out.
 */
export const LEASE_SAFE_MS = 65_000;
/** An attempt still running after this long is replaced by a new one. */
export const ATTEMPT_STALE_MS = 15_000;
/** A lease or check request with no answer after this long counts as failed (then retried). */
export const REQUEST_TIMEOUT_MS = 10_000;

/** `p`, or a rejection after `ms` (the request itself may still finish; its answer is ignored). */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

export interface LeaseDeps {
  lease(): Promise<unknown>;
  /** Use a new client id from now on (requests already sent under the old one are then refused). */
  newClientId(): void;
  /** The server's last committed seq (GET /sessions/{sid}). */
  serverLastSeq(): Promise<number>;
  queue: {
    hold(on: boolean): void;
    setReadonly(leaseUntil: string | null): void;
    readonly acked: number;
    readonly state: SyncState;
  };
  recorder: { readonly recording: boolean; setEnabled(on: boolean): void };
  /** `lease_until` when the error is 409 lease_held, else undefined. */
  leaseHeldUntil(error: unknown): string | null | undefined;
  setRecording(on: boolean): void;
  /** Start again from the server's document. */
  reload(): void;
  /** Try again later (at `until`, or soon when null). */
  retry(until: string | null): void;
  /** Tell the writer that editing waits for the lease. */
  waiting(): void;
  /** Called after each successful acquisition (e.g. to send saved recovery notes). */
  acquired(): void;
  now?: () => number;
}

export class LeaseKeeper {
  private inFlight: { promise: Promise<boolean>; at: number } | null = null;
  private generation = 0;
  /**
   * When the request that last confirmed this tab's lease was SENT: a successful lease call
   * (even if the check after it failed) or an accepted event batch (the server extends the
   * lease then). The send time, not the answer time: the server extended the lease at some
   * moment after sending, so a late answer can never make a gap look shorter than it was.
   */
  private lastGrant = 0;
  /**
   * The client id was already renewed for the current gap. Once per gap is enough (only lease
   * requests go out under the new id, sending is held); renewing again on a retry whose answer
   * was lost would collide with the lease the server just gave that new id.
   */
  private renewedForGap = false;
  /** When this tab started waiting for its first lease (0: not waiting). */
  private waitingSince = 0;
  /**
   * The server must be checked before recording. True from the start: the document this page
   * loaded may already be old when the first lease arrives (slow answers, another device), so
   * the first lease is always followed by a check of the server's last_seq.
   */
  private needsCheck = true;

  constructor(private readonly d: LeaseDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  /** Loading starts: count a lease gap from now (for the decision to renew the client id). */
  loaded(): void {
    if (!this.lastGrant && !this.waitingSince) this.waitingSince = this.now();
  }

  /** The server accepted an event batch (sent at `sentAt`), which also extends the lease. */
  extended(sentAt: number): void {
    this.granted(sentAt);
  }

  private granted(sentAt: number): void {
    if (sentAt > this.lastGrant) {
      this.lastGrant = sentAt;
      this.renewedForGap = false;
    }
  }

  /** Get or renew the lease. Resolves true when this tab may record. */
  acquire(): Promise<boolean> {
    const cur = this.inFlight;
    if (cur && this.now() - cur.at < ATTEMPT_STALE_MS) return cur.promise;
    const gen = ++this.generation;
    const promise = this.attempt(gen).finally(() => {
      if (this.generation === gen) this.inFlight = null;
    });
    this.inFlight = { promise, at: this.now() };
    return promise;
  }

  /**
   * While the server is checked: no sending, no recording, no editing. Stopping the recorder
   * closes typing still being grouped into an event, which the queue keeps in storage: if the
   * check then reloads the page, that typing is found as a fork and recorded as lost
   * (client_recovery) instead of vanishing.
   */
  private pauseForCheck(): void {
    this.d.queue.hold(true);
    if (this.d.recorder.recording) {
      this.d.recorder.setEnabled(false);
      this.d.setRecording(false);
    }
  }

  private async attempt(gen: number): Promise<boolean> {
    const { d } = this;
    const since = this.lastGrant || this.waitingSince;
    // Without the lease for longer than a lease: another tab may have taken it, written and
    // let it run out, so the server is checked, and our own old lease has surely ended.
    const longGap = since > 0 && this.now() - since > LEASE_SAFE_MS;
    if (longGap) this.needsCheck = true;
    let check = this.needsCheck;
    // Hold unsent events until we know nobody else wrote; otherwise they could reach the
    // server first and collide with the other tab's events.
    if (check) this.pauseForCheck();
    // After a long gap, also a new client id: any request of ours still on its way from before
    // carries the old id and is refused by the server. (Not after a short gap: our own old lease
    // may still be valid and would refuse the new id.)
    if (longGap && !this.renewedForGap) {
      d.newClientId();
      this.renewedForGap = true;
    }
    const current = () => gen === this.generation;
    const sentAt = this.now();
    try {
      await withTimeout(d.lease(), REQUEST_TIMEOUT_MS);
      if (!current()) return false;
      // The lease is ours (granted after sentAt): a retry of the check below keeps this id.
      this.granted(sentAt);
      this.waitingSince = 0;
      if (d.queue.state === "readonly") {
        // We were read-only (another tab held it): start again from the server's document.
        d.reload();
        return false;
      }
      // The request itself may have taken long (e.g. a first lease answered after minutes):
      // judge the gap again now, and check the server before recording if it became long.
      if (!check && since > 0 && this.now() - since > LEASE_SAFE_MS) {
        this.needsCheck = true;
        check = true;
        this.pauseForCheck();
      }
      if (check) {
        let last: number;
        try {
          last = await withTimeout(d.serverLastSeq(), REQUEST_TIMEOUT_MS);
        } catch {
          // We hold the lease now, so a stale event would be accepted: keep holding, retry.
          if (current()) d.retry(null);
          return false;
        }
        if (!current()) return false;
        if (last !== d.queue.acked) {
          d.reload(); // someone else wrote during the gap
          return false;
        }
        this.needsCheck = false;
        d.queue.hold(false);
      }
      d.recorder.setEnabled(true);
      d.setRecording(true);
      d.acquired();
      return true;
    } catch (e) {
      if (!current()) return false;
      // Sending stays paused: it resumes only after the lease and the server check both pass.
      const until = d.leaseHeldUntil(e);
      if (until !== undefined) {
        d.recorder.setEnabled(false);
        d.setRecording(false);
        d.queue.setReadonly(until);
        d.retry(until);
      } else if (!d.recorder.recording) {
        // Not holding the lease yet (e.g. the first request failed on the network): editing
        // stays off, and the server is checked once the lease comes. Sending waits too.
        this.needsCheck = true;
        if (!this.waitingSince) this.waitingSince = this.now();
        d.queue.hold(true);
        d.waiting();
        d.retry(null);
      } else if (check) {
        d.retry(null); // sending is paused until the check passes: retry soon
      }
      return false;
    }
  }
}
