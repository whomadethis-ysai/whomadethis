// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { revealGateOf, useRevealGate, type RevealGate } from "../src/reveal";
import type { SessionState } from "../src/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

describe("revealGateOf", () => {
  it("maps the session status and results_locked_by", () => {
    expect(revealGateOf({ status: "submitted", results_locked_by: null })).toEqual({ state: "locked", lockedBy: [], revealed: false });
    expect(revealGateOf({ status: "pre_done", results_locked_by: ["chapter_review"] })).toEqual({ state: "locked", lockedBy: ["chapter_review"], revealed: false });
    expect(revealGateOf({ status: "pre_done", results_locked_by: [] })).toEqual({ state: "open", lockedBy: [], revealed: false });
    expect(revealGateOf({ status: "revealed", results_locked_by: [] })).toEqual({ state: "open", lockedBy: [], revealed: true });
  });
});

describe("useRevealGate", () => {
  it("goes loading -> locked -> open after refresh", async () => {
    const replies: Array<Partial<SessionState>> = [
      { status: "pre_done", results_locked_by: ["adoption_review"] },
      { status: "pre_done", results_locked_by: [] },
    ];
    vi.spyOn(api, "getSession").mockImplementation(async () => replies.shift() as SessionState);
    let seen: (RevealGate & { refresh: () => Promise<RevealGate> }) | null = null;
    const states: string[] = [];
    function Probe() {
      seen = useRevealGate("sid-1");
      states.push(seen.state);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(seen!.state).toBe("locked");
    expect(seen!.lockedBy).toEqual(["adoption_review"]);
    let next: RevealGate | undefined;
    await act(async () => { next = await seen!.refresh(); });
    expect(next).toMatchObject({ state: "open", lockedBy: [] });
    expect(seen!.state).toBe("open");
    expect(states[0]).toBe("loading");
    act(() => root.unmount());
  });

  it("returns the persisted UI version on the same session read and refresh", async () => {
    const spy = vi.spyOn(api, "getSession").mockResolvedValueOnce({
      status: "pre_done", results_locked_by: [], results_ui_version: "junhyun-review-pilot-chapter-judge-ab-v7",
    } as SessionState).mockResolvedValueOnce({
      status: "revealed", results_locked_by: [], results_ui_version: "junhyun-review-pilot-chapter-judge-ab-v7",
    } as SessionState);
    let seen: ReturnType<typeof useRevealGate> | undefined;
    function Probe() { seen = useRevealGate("sid-v7", {includeResultsUiVersion:true}); return null; }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(spy).toHaveBeenCalledExactlyOnceWith("sid-v7", {includeResultsUiVersion:true});
    expect(seen).toMatchObject({state:"open", revealed:false, resultsUiVersion:"junhyun-review-pilot-chapter-judge-ab-v7"});
    await act(async () => { expect(await seen!.refresh()).toMatchObject({revealed:true}); });
    expect(spy).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });

  it("a failed refresh keeps the last gate and rejects", async () => {
    const spy = vi.spyOn(api, "getSession").mockResolvedValueOnce({ status: "pre_done", results_locked_by: ["chapter_review"] } as SessionState);
    let seen: (RevealGate & { refresh: () => Promise<RevealGate> }) | null = null;
    function Probe() { seen = useRevealGate("sid-3"); return null; }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    spy.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await expect(seen!.refresh()).rejects.toThrow("offline"); });
    expect(seen!).toMatchObject({ state: "locked", lockedBy: ["chapter_review"] });
    act(() => root.unmount());
  });

  it("reports error when the session cannot be read", async () => {
    vi.spyOn(api, "getSession").mockRejectedValue(new Error("offline"));
    let seen: RevealGate | null = null;
    function Probe() { seen = useRevealGate("sid-2"); return null; }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(seen!.state).toBe("error");
    act(() => root.unmount());
  });
});
