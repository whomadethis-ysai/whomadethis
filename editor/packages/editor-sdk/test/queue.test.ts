// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CowriteEvent } from "../src/types";

const postEvents = vi.fn();
vi.mock("../src/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api")>()),
  api: { postEvents: (...args: unknown[]) => postEvents(...args) },
}));

const { EventQueue } = await import("../src/queue");

const event = (seq: number, type: CowriteEvent["type"] = "human_input"): CowriteEvent =>
  ({ event_id: `e${seq}`, session_id: "s", seq, ts: "t", type, payload: {}, content_sha256: "h" }) as CowriteEvent;

afterEach(() => {
  vi.restoreAllMocks();
  postEvents.mockReset();
});

describe("event queue when browser storage is full", () => {
  it("records storage_full once, stops editing, and still sends what it holds", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    postEvents.mockImplementation(async (_sid, _cid, _base, events: CowriteEvent[]) => ({
      last_seq: events[events.length - 1].seq,
    }));
    const states: string[] = [];
    let full = 0;
    // Like the SDK editor: on storage full it records a client_recovery event into the same queue.
    const queue: InstanceType<typeof EventQueue> = new EventQueue(
      "s",
      "c",
      (st) => states.push(st.state),
      () => {},
      () => {
        full += 1;
        queue.push(event(2, "client_recovery"));
      },
    );
    queue.init(0, []);

    queue.push(event(1));
    await queue.flush();

    expect(full).toBe(1); // no loop: the second quota error is ignored
    expect(postEvents).toHaveBeenCalled();
    const sent = postEvents.mock.calls.flatMap((c) => (c[3] as CowriteEvent[]).map((e) => e.type));
    expect(sent).toEqual(["human_input", "client_recovery"]);
    expect(queue.unsent).toBe(0);
    expect(queue.state).toBe("conflict"); // editing stays stopped
  });

  it("says when unsent events exist only in memory (a reload would lose them)", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    postEvents.mockRejectedValue(new (await import("../src/api")).NetworkError("offline"));
    const queue = new EventQueue("s", "c", () => {}, () => {}, () => {});
    queue.init(0, []);
    queue.push(event(1));
    await queue.flush();
    expect(queue.memoryOnly).toBe(true);
  });

  it("stops sending too when a send fails for good", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const { ApiError } = await import("../src/api");
    postEvents.mockRejectedValue(new ApiError(409, "seq_conflict", "", {}));
    const queue = new EventQueue("s", "c", () => {}, () => {}, () => {});
    queue.init(0, []);
    queue.push(event(1));
    await queue.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
    await queue.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
  });
});

describe("saved queue against the server (another tab wrote meanwhile)", () => {
  it("finds the first seq where the saved events differ from the stored ones", async () => {
    const { firstDivergence } = await import("../src/queue");
    const saved = [1, 2, 3].map((s) => ({ ...event(s), content_sha256: `mine${s}` }));
    expect(firstDivergence(saved, new Map([[1, "mine1"], [2, "mine2"]]))).toBeNull(); // same events
    expect(firstDivergence(saved, new Map([[1, "mine1"], [2, "other2"]]))).toBe(2); // forked at 2
    expect(firstDivergence(saved, new Map())).toBeNull(); // nothing shared
  });
});

describe("recovery notes wait in storage until their events are stored", () => {
  it("saved notes stay (also across reloads) until removed by id", async () => {
    const { saveRecoveryNote, peekRecoveryNotes, removeRecoveryNotes } = await import("../src/queue");
    saveRecoveryNote("s1", { id: "a", reason: "queue_lost", detail: "a" });
    saveRecoveryNote("s1", { id: "b", reason: "queue_corrupt", detail: "b" });
    expect(peekRecoveryNotes("s1").map((n) => n.id)).toEqual(["a", "b"]);
    expect(peekRecoveryNotes("s1").map((n) => n.id)).toEqual(["a", "b"]); // reading does not remove
    removeRecoveryNotes("s1", ["a"]); // its event was stored on the server
    expect(peekRecoveryNotes("s1").map((n) => n.id)).toEqual(["b"]);
    removeRecoveryNotes("s1", ["b"]);
    expect(peekRecoveryNotes("s1")).toEqual([]);
  });
});

describe("recovery note when storage is full", () => {
  it("reports that the note could not be saved", async () => {
    const { saveRecoveryNote } = await import("../src/queue");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(saveRecoveryNote("s2", { id: "x", reason: "queue_lost", detail: "x" })).toBe(false);
  });

  it("falls back to sessionStorage when localStorage is full, and both are read back", async () => {
    const { saveRecoveryNote, peekRecoveryNotes, removeRecoveryNotes } = await import("../src/queue");
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    expect(saveRecoveryNote("s3", { id: "y", reason: "queue_lost", detail: "y" })).toBe(true);
    // still full: removing the note from localStorage must not touch the sessionStorage copy
    removeRecoveryNotes("s3", []);
    vi.restoreAllMocks();
    expect(peekRecoveryNotes("s3")).toEqual([{ id: "y", reason: "queue_lost", detail: "y" }]);
    removeRecoveryNotes("s3", ["y"]);
    expect(peekRecoveryNotes("s3")).toEqual([]);
  });
});
