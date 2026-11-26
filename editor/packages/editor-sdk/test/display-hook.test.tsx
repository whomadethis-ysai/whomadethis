// @vitest-environment jsdom
/**
 * useRecordDisplay (contract 2.27.0): sends when the input is first given, again when the summary
 * changes (the values shown after a retry), never twice for the same summary, and asks again later
 * after a request that failed by network.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkError, api } from "../src/api";
import { resetDisplayRecords, useRecordDisplay, type DisplayInput } from "../src/display";
import type { DisplayRecord } from "../src/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VERSION = "rubric-copyright-results-v9";
const RECORD: DisplayRecord = { kind: "results_shown", results_ui_version: VERSION, shown_at: "2026-11-25T01:00:00Z", summary_sha256: null };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetDisplayRecords();
});

function mount(sid: string) {
  let set: (input: DisplayInput | null) => void = () => undefined;
  function Probe({ input }: { input: DisplayInput | null }) {
    useRecordDisplay(sid, "results_shown", input);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  set = (input) => root.render(createElement(Probe, { input }));
  return { set, unmount: () => root.unmount() };
}

describe("useRecordDisplay", () => {
  it("waits for input, sends each distinct summary once", async () => {
    const spy = vi.spyOn(api, "recordDisplay").mockResolvedValue(RECORD);
    const probe = mount("h1");
    await act(async () => probe.set(null));
    expect(spy).not.toHaveBeenCalled();
    await act(async () => probe.set({ resultsUiVersion: VERSION, summary: { analysis: "error" } }));
    // A new object with the same values sends nothing.
    await act(async () => probe.set({ resultsUiVersion: VERSION, summary: { analysis: "error" } }));
    expect(spy).toHaveBeenCalledTimes(1);
    // After a retry the screen shows the values: sent as well.
    await act(async () => probe.set({ resultsUiVersion: VERSION, summary: { analysis: "done", range_min_pct: 40 } }));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][1]).toMatchObject({ summary: { analysis: "done", range_min_pct: 40 } });
    act(() => probe.unmount());
  });

  it("asks again later after a network failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const spy = vi.spyOn(api, "recordDisplay").mockRejectedValue(new NetworkError());
    const probe = mount("h2");
    await act(async () => probe.set({ resultsUiVersion: VERSION, summary: { a: 1 } }));
    // The SDK's own retries (1, 3, 10 s), then the hook's next round 30 s later.
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(spy).toHaveBeenCalledTimes(4);
    spy.mockResolvedValue(RECORD);
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(spy).toHaveBeenCalledTimes(5);
    await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
    expect(spy).toHaveBeenCalledTimes(5);
    act(() => probe.unmount());
  });

  it("does not ask again after a refusal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { ApiError } = await import("../src/api");
    const spy = vi.spyOn(api, "recordDisplay").mockRejectedValue(new ApiError(409, "conflict", "x", {}));
    const probe = mount("h3");
    await act(async () => probe.set({ resultsUiVersion: VERSION, summary: { a: 1 } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(200000); });
    expect(spy).toHaveBeenCalledTimes(1);
    act(() => probe.unmount());
  });
});
