import { describe, expect, it, vi } from "vitest";
import { ATTEMPT_STALE_MS, LEASE_SAFE_MS, LeaseKeeper, REQUEST_TIMEOUT_MS, type LeaseDeps } from "../src/lease";
import type { SyncState } from "../src/types";

/** A promise the test resolves or rejects by hand, to control the order of answers. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function setup() {
  let clock = 1_000_000;
  const held: boolean[] = [];
  const queue = {
    acked: 5,
    state: "synced" as SyncState,
    holding: false,
    hold(on: boolean) {
      this.holding = on;
      held.push(on);
    },
    setReadonly() {
      this.state = "readonly";
    },
  };
  const recorder = {
    recording: false,
    setEnabled(on: boolean) {
      this.recording = on;
    },
  };
  const leaseCalls: ReturnType<typeof deferred<unknown>>[] = [];
  const serverCalls: ReturnType<typeof deferred<number>>[] = [];
  const d: LeaseDeps = {
    lease: () => {
      const x = deferred<unknown>();
      leaseCalls.push(x);
      return x.promise;
    },
    serverLastSeq: () => {
      const x = deferred<number>();
      serverCalls.push(x);
      return x.promise;
    },
    newClientId: vi.fn(),
    queue,
    recorder,
    leaseHeldUntil: (e) => ((e as { held?: string }).held !== undefined ? (e as { held: string }).held : undefined),
    setRecording: vi.fn(),
    reload: vi.fn(),
    retry: vi.fn(),
    waiting: vi.fn(),
    acquired: vi.fn(),
    now: () => clock,
  };
  const keeper = new LeaseKeeper(d);
  const tick = (ms: number) => (clock += ms);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { keeper, d, queue, recorder, leaseCalls, serverCalls, tick, flush };
}

/** The first lease: since the page may have loaded an old document, the server is checked once. */
async function firstLease(t: ReturnType<typeof setup>) {
  const p = t.keeper.acquire();
  t.leaseCalls[t.leaseCalls.length - 1].resolve({});
  await t.flush();
  t.serverCalls[t.serverCalls.length - 1].resolve(t.queue.acked);
  expect(await p).toBe(true);
}

describe("lease keeper (SPEC 5.5)", () => {
  it("first lease: the server is checked once, then this tab records (Codex review)", async () => {
    const t = setup();
    const p = t.keeper.acquire();
    expect(t.queue.holding).toBe(true);
    t.leaseCalls[0].resolve({});
    await t.flush();
    expect(t.recorder.recording).toBe(false); // not before the check
    t.serverCalls[0].resolve(5);
    expect(await p).toBe(true);
    expect(t.recorder.recording).toBe(true);
    expect(t.queue.holding).toBe(false);
    expect(t.d.acquired).toHaveBeenCalledTimes(1);
  });

  it("one attempt at a time: a second call while the first runs gets the same answer", async () => {
    const t = setup();
    const a = t.keeper.acquire();
    const b = t.keeper.acquire();
    expect(t.leaseCalls).toHaveLength(1);
    t.leaseCalls[0].resolve({});
    await t.flush();
    t.serverCalls[0].resolve(5);
    expect(await a).toBe(true);
    expect(await b).toBe(true);
  });

  it("first request fails: editing waits; when the lease comes, the server is checked first", async () => {
    const t = setup();
    const a = t.keeper.acquire();
    t.leaseCalls[0].reject(new Error("network"));
    expect(await a).toBe(false);
    expect(t.recorder.recording).toBe(false);
    expect(t.d.waiting).toHaveBeenCalled();
    expect(t.d.retry).toHaveBeenCalledWith(null);

    expect(t.queue.holding).toBe(true); // nothing is sent while waiting for the lease
    const b = t.keeper.acquire();
    expect(t.queue.holding).toBe(true); // nor until the check passes
    // A short wait keeps the id: this tab's own old lease may still be valid.
    expect(t.d.newClientId).not.toHaveBeenCalled();
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[0].resolve(5); // nobody else wrote
    expect(await b).toBe(true);
    expect(t.queue.holding).toBe(false);
    expect(t.recorder.recording).toBe(true);
  });

  it("waiting longer than a lease: a new client id, so our old requests still on their way are refused", async () => {
    const t = setup();
    const a = t.keeper.acquire();
    t.leaseCalls[0].reject(new Error("network"));
    await a;
    t.tick(LEASE_SAFE_MS + 1);
    const b = t.keeper.acquire();
    expect(t.d.newClientId).toHaveBeenCalledTimes(1);
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[0].resolve(5);
    expect(await b).toBe(true);
  });

  it("after a long gap: lease ok but the check fails; the retry keeps the new id (Codex review)", async () => {
    const t = setup();
    await firstLease(t);
    t.tick(LEASE_SAFE_MS + 1);
    const b = t.keeper.acquire();
    expect(t.d.newClientId).toHaveBeenCalledTimes(1);
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[1].reject(new Error("network"));
    expect(await b).toBe(false);

    t.tick(5_000); // the retry: same id (the lease we just got is ours), check again
    const c = t.keeper.acquire();
    expect(t.d.newClientId).toHaveBeenCalledTimes(1);
    expect(t.queue.holding).toBe(true);
    t.leaseCalls[2].resolve({});
    await t.flush();
    t.serverCalls[2].resolve(5);
    expect(await c).toBe(true);
    expect(t.queue.holding).toBe(false);
  });

  it("accepted event batches extend the lease: failed renewals alone are not a gap", async () => {
    const t = setup();
    await firstLease(t);
    for (let i = 0; i < 4; i++) t.keeper.extended(t.tick(30_000)); // events keep getting through
    const b = t.keeper.acquire();
    expect(t.d.newClientId).not.toHaveBeenCalled();
    t.leaseCalls[1].resolve({});
    expect(await b).toBe(true);
    expect(t.serverCalls).toHaveLength(1); // only the first lease's check
  });

  it("a late answer to an old batch cannot hide a gap: it counts from when it was sent (Codex review)", async () => {
    const t = setup();
    await firstLease(t);
    const sentAt = t.tick(1_000); // a batch is sent, then the tab is suspended for long
    t.tick(LEASE_SAFE_MS + 60_000);
    t.keeper.extended(sentAt); // its answer arrives only now
    const b = t.keeper.acquire();
    expect(t.d.newClientId).toHaveBeenCalledTimes(1); // still a gap: check, new id
    expect(t.queue.holding).toBe(true);
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[1].resolve(5);
    expect(await b).toBe(true);
  });

  it("a lease answer that took long counts from when the request was sent", async () => {
    const t = setup();
    const a = t.keeper.acquire();
    t.tick(LEASE_SAFE_MS + 1); // the answer is very late
    t.leaseCalls[0].resolve({});
    await t.flush();
    t.serverCalls[0].resolve(5);
    expect(await a).toBe(true);
    const b = t.keeper.acquire(); // right after: the grant is old, so the server is checked
    expect(t.queue.holding).toBe(true);
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[1].resolve(5);
    expect(await b).toBe(true);
  });

  it("after a long gap the id is renewed once, even if a lease answer is lost (Codex review)", async () => {
    const t = setup();
    await firstLease(t);
    t.tick(LEASE_SAFE_MS + 1);
    const b = t.keeper.acquire();
    t.leaseCalls[1].reject(new Error("network")); // the server gave the lease, the answer was lost
    expect(await b).toBe(false);
    t.tick(5_000);
    const c = t.keeper.acquire(); // retry: same new id
    expect(t.d.newClientId).toHaveBeenCalledTimes(1);
    t.leaseCalls[2].resolve({});
    await t.flush();
    t.serverCalls[1].resolve(5);
    expect(await c).toBe(true);

    t.tick(LEASE_SAFE_MS + 1); // a later, separate gap renews again
    const d2 = t.keeper.acquire();
    expect(t.d.newClientId).toHaveBeenCalledTimes(2);
    t.leaseCalls[3].resolve({});
    await t.flush();
    t.serverCalls[2].resolve(5);
    expect(await d2).toBe(true);
  });

  it("a first lease answered very late is checked against the server (Codex review)", async () => {
    const t = setup();
    t.keeper.loaded();
    const a = t.keeper.acquire();
    t.tick(LEASE_SAFE_MS + 60_000); // meanwhile another device may have written
    t.leaseCalls[0].resolve({});
    await t.flush();
    expect(t.queue.holding).toBe(true);
    expect(t.serverCalls).toHaveLength(1);
    t.serverCalls[0].resolve(7);
    expect(await a).toBe(false);
    expect(t.d.reload).toHaveBeenCalled();
    expect(t.recorder.recording).toBe(false);
  });

  it("a first lease is checked even when quick: the loaded document may be old (slow document answer)", async () => {
    const t = setup();
    t.keeper.loaded();
    const a = t.keeper.acquire();
    t.leaseCalls[0].resolve({});
    await t.flush();
    t.serverCalls[0].resolve(7); // another device wrote while the document was on its way
    expect(await a).toBe(false);
    expect(t.d.reload).toHaveBeenCalled();
  });

  it("while the server is checked, recording and editing stop (typing is closed into an event) (Codex review)", async () => {
    const t = setup();
    await firstLease(t);
    expect(t.recorder.recording).toBe(true);
    t.tick(LEASE_SAFE_MS + 1);
    const b = t.keeper.acquire();
    expect(t.recorder.recording).toBe(false); // setEnabled(false) closes the open group
    expect(t.d.setRecording).toHaveBeenLastCalledWith(false);
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[1].resolve(5);
    expect(await b).toBe(true);
    expect(t.recorder.recording).toBe(true);
  });

  it("a check request that never answers times out; the attempt ends and a retry is planned (Codex review)", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const p = t.keeper.acquire();
      t.leaseCalls[0].resolve({});
      await vi.advanceTimersByTimeAsync(0);
      expect(t.serverCalls).toHaveLength(1); // no answer, ever
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
      expect(await p).toBe(false); // the page load is not stuck waiting
      expect(t.d.retry).toHaveBeenCalledWith(null);
      expect(t.queue.holding).toBe(true);
      expect(t.recorder.recording).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("another tab wrote during the gap: reload, never record on the old text", async () => {
    const t = setup();
    const a = t.keeper.acquire();
    t.leaseCalls[0].reject(new Error("network"));
    await a;
    const b = t.keeper.acquire();
    t.leaseCalls[1].resolve({});
    await t.flush();
    t.serverCalls[0].resolve(7);
    expect(await b).toBe(false);
    expect(t.d.reload).toHaveBeenCalled();
    expect(t.recorder.recording).toBe(false);
    expect(t.queue.holding).toBe(true);
  });

  it("a renewal within the server lease length needs no check (this tab's lease is still valid)", async () => {
    const t = setup();
    await firstLease(t);
    t.tick(LEASE_SAFE_MS - 1);
    const b = t.keeper.acquire();
    t.leaseCalls[1].resolve({});
    expect(await b).toBe(true);
    expect(t.serverCalls).toHaveLength(1); // only the first lease's check
    expect(t.d.newClientId).not.toHaveBeenCalled();
  });

  it("lease_held or a failed check keeps sending paused", async () => {
    const t = setup();
    await firstLease(t);
    t.tick(LEASE_SAFE_MS + 1); // a gap: the next renewal must check

    const b = t.keeper.acquire();
    t.leaseCalls[1].reject({ held: "2026-01-01T00:00:00Z" });
    expect(await b).toBe(false);
    expect(t.queue.holding).toBe(true);
    expect(t.queue.state).toBe("readonly");

    const t2 = setup();
    await firstLease(t2);
    t2.tick(LEASE_SAFE_MS + 1);
    const e = t2.keeper.acquire();
    t2.leaseCalls[1].resolve({});
    await t2.flush();
    t2.serverCalls[1].reject(new Error("network"));
    expect(await e).toBe(false);
    expect(t2.queue.holding).toBe(true);
    expect(t2.d.retry).toHaveBeenCalledWith(null);
  });

  it("overlapping renewals (Codex review): a late answer of an old attempt cannot release the check", async () => {
    const t = setup();
    await firstLease(t);

    // Renewal 1 hangs. Renewal 2 starts after the attempt is stale and finds a lease gap.
    const r1 = t.keeper.acquire();
    t.tick(ATTEMPT_STALE_MS + LEASE_SAFE_MS);
    const r2 = t.keeper.acquire();
    expect(t.leaseCalls).toHaveLength(3);
    expect(t.queue.holding).toBe(true);
    t.leaseCalls[2].resolve({});
    await t.flush();
    t.serverCalls[1].reject(new Error("network")); // the check fails: still paused
    expect(await r2).toBe(false);

    // Renewal 1 answers late: ignored, nothing changes.
    t.leaseCalls[1].resolve({});
    expect(await r1).toBe(false);
    expect(t.queue.holding).toBe(true);

    // The next renewal still checks, and only that check releases sending.
    const r3 = t.keeper.acquire();
    t.leaseCalls[3].resolve({});
    await t.flush();
    t.serverCalls[2].resolve(5);
    expect(await r3).toBe(true);
    expect(t.queue.holding).toBe(false);
  });
});
