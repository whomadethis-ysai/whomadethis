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
