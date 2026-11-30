import { describe, expect, it } from "vitest";
import {
  ONBOARDING_BASE_PATH,
  PUBLIC_VARIANT_PATHS as BUILD_PATHS,
  variantBasePath,
  variantMainPath,
} from "../build/buttons-env.mjs";
import { ONBOARDING_VARIANTS, PUBLIC_VARIANT_PATHS, STUDY_ONBOARDING_PATH, studyOnboardingPath } from "../src";

describe("public study paths (lead decision 2026-11-30)", () => {
  it("build helper and runtime use the same table, one public name per study editor", () => {
    expect({ ...BUILD_PATHS }).toEqual({ ...PUBLIC_VARIANT_PATHS });
    expect(Object.keys(PUBLIC_VARIANT_PATHS).sort()).toEqual([...ONBOARDING_VARIANTS].sort());
    for (const name of Object.values(PUBLIC_VARIANT_PATHS)) {
      // A variant id always has a hyphen (or is _template), so a public name never shadows one.
      expect(name).toMatch(/^[a-z]+$/);
    }
    expect(`${ONBOARDING_BASE_PATH}/`).toBe(STUDY_ONBOARDING_PATH);
  });

  it("main builds use the public name, previews and other variants keep the variant id", () => {
    expect(variantBasePath("junhyun-review", {})).toBe("/v/continue");
    expect(variantBasePath("rubric-copyright", {})).toBe("/v/chat");
    expect(variantBasePath("_template", {})).toBe("/v/_template");
    expect(variantMainPath("seung-wmt")).toBe("/v/seung-wmt");
    expect(variantBasePath("rubric-copyright", { COWRITE_PREVIEW_VERSION: "try-1" })).toBe("/p/rubric-copyright/try-1");
  });

  it("onboarding links: shared onboarding, editors by public name, previews only to themselves", () => {
    expect(studyOnboardingPath(undefined, "junhyun-review", "")).toBe("/onboarding/");
    expect(studyOnboardingPath("junhyun-review", "", "")).toBe("/v/continue/");
    expect(studyOnboardingPath("rubric-copyright", "", "")).toBe("/v/chat/");
    expect(studyOnboardingPath(undefined, "rubric-copyright", "try-1")).toBeNull();
    expect(studyOnboardingPath("rubric-copyright", "rubric-copyright", "try-1")).toBe("/p/rubric-copyright/try-1/");
    expect(studyOnboardingPath("junhyun-review", "rubric-copyright", "try-1")).toBeNull();
    expect(studyOnboardingPath("rubric-copyright", "rubric-copyright", "Bad")).toBeNull();
    expect(studyOnboardingPath("toString" as never, "", "")).toBeNull();
  });
});
