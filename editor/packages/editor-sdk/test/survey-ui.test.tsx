// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { INDEPENDENT_POST_UI_VERSION, usesIndependentSurveys } from "../src/chapter-review";
import { useResearchFlow } from "../src/flow";
import { VARIANT } from "../src/session";
import type { SessionState } from "../src/types";
import { PercentField } from "../src/ui/components";
import { CowriteProviders } from "../src/ui/providers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

describe("PercentField first keyboard input", () => {
  it.each([
    ["range", 1, undefined, "ArrowRight", null],
    ["range", 5, undefined, "ArrowRight", null],
    ["range", 5, "min", "ArrowRight", 0],
    ["range", 5, "min", "Home", 0],
    ["range", 5, "min", "End", 100],
    ["text", 5, "min", "ArrowUp", 0],
    ["text", 5, "min", "Home", 0],
    ["text", 5, "min", "End", 100],
    ["text", 1, undefined, "ArrowUp", null],
  ] as const)("%s: %i%% step, firstKey=%s, %s selects %s", (type, step, firstKey, key, expected) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const change = vi.fn();
    const render = (value: number | null) => act(() => root.render(
      createElement(CowriteProviders, null, createElement(PercentField, {
        label: "기여도", step, value, firstKey, onChange: change,
      })),
    ));
    try {
      render(null);
      const slider = container.querySelector<HTMLInputElement>('[type="range"]')!;
      const control = container.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
      expect(slider.step).toBe(String(step));
      expect(slider.getAttribute("aria-valuetext")).toBe("선택 안 함");
      expect(change).not.toHaveBeenCalled();
      control.focus();
      act(() => control.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true})));
      if (expected !== null) {
        expect(change).toHaveBeenCalledExactlyOnceWith(expected);
        render(expected);
      } else {
        expect(change).not.toHaveBeenCalled();
        expect(container.textContent).toContain("처음 값은 막대를 누르거나 숫자로 입력해 고르세요.");
      }
      expect(slider.getAttribute("aria-valuetext")).toBe(expected === null ? "선택 안 함" : `${expected}%`);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

describe("useResearchFlow POST recovery", () => {
  it.each([
    ["revealed", INDEPENDENT_POST_UI_VERSION, "session-1", true, "post"],
    ["revealed", INDEPENDENT_POST_UI_VERSION, "other-session", true, "results"],
    ["revealed", INDEPENDENT_POST_UI_VERSION, "session-1", false, "results"],
    ["revealed", "older-ui", "session-1", true, "results"],
    ["post_done", INDEPENDENT_POST_UI_VERSION, "session-1", true, "done"],
  ] as const)("%s/%s with history %s and opt-in %s opens %s", async (status, version, marked, enabled, expected) => {
    history.replaceState({"cowrite-post-view": marked}, "", "/?sid=session-1");
    vi.spyOn(api, "getSession").mockResolvedValue({
      status, variant: VARIANT, results_ui_version: version,
    } as SessionState);
    vi.spyOn(api, "me").mockResolvedValue({member_id: "member1"});
    localStorage.setItem("cowrite:token", "synthetic-token");
    let screen = "";
    function Probe() {
      screen = useResearchFlow(enabled ? usesIndependentSurveys : undefined).screen.name;
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Probe)));
      expect(screen).toBe(expected);
    } finally {
      act(() => root.unmount());
    }
  });
});
