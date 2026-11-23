import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mockRequest } from "../src/mock";
import { COPYRIGHT_VARIANTS, NO_SEED_SUBMIT, creationAllowed, PROTOCOLS, baselineMissing, isCopyrightVariant, protocolOf, reviewMode, submitRange } from "../src/protocols";
import { SUBMIT_MAX_CHARS, SUBMIT_MIN_CHARS } from "../src/types";
import { mockSubmit } from "./mock-submit";

const IDS = ["keyword-adoption-v1", "keyword-adoption-v2", "keyword-chapter-v1", "keyword-chapter-v2"] as const;
const JR = "junhyun-review";
const PAIRS: Array<[number | undefined, number | undefined]> = [
  [undefined, undefined], [180, undefined], [400, undefined], [undefined, 700], [180, 700], [400, 700],
];
/** Same accepted set as server/backend/tests/test_protocols.py (captured before the table existed). */
const ACCEPTED = new Set([
  "_template|-|false|-|-", "_template|-|true|-|-", `${JR}|-|false|-|-`, `${JR}|-|true|-|-`,
  "_template|keyword-adoption-v1|true|-|-", `${JR}|keyword-adoption-v1|true|-|-`,
  "_template|keyword-adoption-v2|true|-|-", `${JR}|keyword-adoption-v2|true|-|-`,
  `${JR}|keyword-adoption-v2|true|180|-`, `${JR}|keyword-chapter-v1|true|400|700`, `${JR}|keyword-chapter-v2|true|400|700`,
]);
const seed = (protocol: string) => ({ protocol, question: "경험?", keywords: ["변화"], intent: "작은 변화",
  ...(protocol === "keyword-chapter-v2" ? { study_role: "free" } : {}) });

function body(variant: string, protocol: string | undefined, review: boolean, low?: number, high?: number) {
  return {
    variant, topic: "주제",
    ...(review ? { review_enabled: true } : {}),
    ...(protocol ? { keyword_seed: seed(protocol) } : {}),
    ...(protocol === "keyword-chapter-v2" ? { results_ui_version: "results-test-v1" } : {}),
    ...(low !== undefined ? { submit_min_chars: low } : {}),
    ...(high !== undefined ? { submit_max_chars: high } : {}),
  };
}

describe("mock session creation matrix", () => {
  it("accepts exactly the server's combinations", async () => {
    const cases: Array<[string, Record<string, unknown>]> = [];
    for (const variant of ["_template", JR]) for (const protocol of [undefined, ...IDS])
      for (const review of [false, true]) for (const [low, high] of PAIRS)
        cases.push([[variant, protocol ?? "-", review, low ?? "-", high ?? "-"].join("|"), body(variant, protocol, review, low, high)]);
    const results = await Promise.all(cases.map(async ([name, b]) => {
      try { await mockRequest("POST", "/sessions", b); return [name, 200] as const; }
      catch (e) { expect(e).toMatchObject({ status: 400, code: "invalid_request" }); return [name, 400] as const; }
    }));
    expect(new Set(results.filter(([, code]) => code === 200).map(([name]) => name))).toEqual(ACCEPTED);
  });

  it("rejects values outside the schema and an explicit null minimum", async () => {
    for (const extra of [{ submit_min_chars: 175 }, { submit_min_chars: 400, submit_max_chars: 600 },
      { submit_min_chars: null }, { keyword_seed: { ...seed("keyword-adoption-v2"), protocol: "other" } }]) {
      await expect(mockRequest("POST", "/sessions", { ...body(JR, "keyword-adoption-v2", true), ...extra }))
        .rejects.toMatchObject({ status: 400, code: "invalid_request" });
    }
  });
});

describe("protocol table", () => {
  const fixture = JSON.parse(readFileSync(`${process.cwd()}/test/fixtures/protocols.json`, "utf8"));

  it("matches the fixture the server also checks (server/backend/tests/test_protocols.py)", () => {
    expect({ min: SUBMIT_MIN_CHARS, max: SUBMIT_MAX_CHARS }).toEqual(fixture.default_submit);
    expect(Object.values(PROTOCOLS)).toEqual(fixture.protocols);
    expect(Object.keys(PROTOCOLS)).toEqual(IDS);
    expect([...COPYRIGHT_VARIANTS].sort()).toEqual(fixture.copyright_variants);
    expect(NO_SEED_SUBMIT.map((p) => ({ ...p, variants: p.variants ? [...p.variants].sort() : null }))).toEqual(fixture.no_seed_submit);
  });

  it("knows the copyright variants", () => {
    expect(isCopyrightVariant("rubric-copyright")).toBe(true);
    expect(isCopyrightVariant("seungwoo-rubric-copyright")).toBe(true);
    expect(isCopyrightVariant("_template")).toBe(false);
    expect(isCopyrightVariant(undefined)).toBe(false);
  });

  it("finds a seed's protocol and refuses an unknown one", () => {
    expect(protocolOf(null)).toBeNull();
    expect(protocolOf(seed("keyword-chapter-v1"))?.review_kind).toBe("chapter");
    expect(() => protocolOf(seed("keyword-adoption-v9"))).toThrow();
    expect(() => protocolOf(seed("toString"))).toThrow();
  });

  it("reads the stored range, else 120-200", () => {
    expect(submitRange({})).toEqual({ min: 120, max: 200 });
    expect(submitRange({ submit_min_chars: 180 })).toEqual({ min: 180, max: 200 });
    expect(submitRange({ submit_min_chars: 400, submit_max_chars: 700 })).toEqual({ min: 400, max: 700 });
  });

  it("derives the review mode from review_enabled and the seed", () => {
    const s = seed("keyword-adoption-v2");
    expect(reviewMode({ reviewEnabled: false, seed: null })).toBe("none");
    expect(reviewMode({ reviewEnabled: true, seed: null })).toBe("baseline-v1");
    expect(reviewMode({ reviewEnabled: true, seed: s })).toBe("keyword");
    expect(baselineMissing({ reviewEnabled: true, seed: null, baseline: null })).toBe(true);
    expect(baselineMissing({ reviewEnabled: true, seed: null, baseline: { seq: 1 } })).toBe(false);
    expect(baselineMissing({ reviewEnabled: true, seed: s, baseline: null })).toBe(false);
    expect(baselineMissing({ reviewEnabled: false, seed: null, baseline: null })).toBe(false);
  });
});

describe("mock review gates per mode", () => {
  it("blocks AI and submit only in baseline-v1 and opens GET review at the mode's statuses", async () => {
    const make = async (b: Record<string, unknown>) => `/sessions/${((await mockRequest("POST", "/sessions", b)) as { session_id: string }).session_id}`;
    const none = await make(body("_template", undefined, false));
    const base = await make(body("_template", undefined, true));
    const keyword = await make(body(JR, "keyword-adoption-v2", true));
    const ai = { request_id: "r1", button_id: "outline", base_seq: 0 };
    await expect(mockRequest("POST", `${base}/ai`, ai)).rejects.toMatchObject({ status: 409, code: "baseline_required" });
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(150) }] }] };
    await expect(mockSubmit(base, doc)).rejects.toMatchObject({ code: "baseline_required" });
    await expect(mockRequest("POST", `${none}/ai`, ai)).resolves.toBeTruthy();
    await expect(mockRequest("POST", `${keyword}/ai`, { ...ai, request_id: "r2" })).resolves.toBeTruthy();
    await expect(mockRequest("GET", `${none}/baseline`, {})).resolves.toMatchObject({ enabled: false });
    await expect(mockRequest("POST", `${none}/baseline`, {})).rejects.toMatchObject({ code: "review_disabled" });
    await expect(mockRequest("POST", `${keyword}/baseline`, {})).rejects.toMatchObject({ code: "conflict" });
    await mockSubmit(keyword, doc);
    await expect(mockRequest("GET", `${keyword}/review`, {})).rejects.toMatchObject({ code: "conflict" });
    await mockRequest("POST", `${keyword}/survey/pre`, {});
    await expect(mockRequest("GET", `${keyword}/review`, {})).resolves.toHaveProperty("adoption");
    // Like the server's enabled_meta (contract/cases.json review-get-plain); the mock used to say conflict.
    await expect(mockRequest("GET", `${none}/review`, {})).rejects.toMatchObject({ code: "review_disabled" });
  });
});

describe("submit range without a keyword seed", () => {
  const body = (variant: string, min?: number, max?: number) => ({
    variant,
    ...(min !== undefined ? { submit_min_chars: min } : {}),
    ...(max !== undefined ? { submit_max_chars: max } : {}),
  });
  it("only the copyright variants may store 120–700 (server NO_SEED_SUBMIT)", () => {
    expect(creationAllowed(body("rubric-copyright", 120, 700))).toBe(true);
    expect(creationAllowed(body("rubric-copyright"))).toBe(true);
    expect(creationAllowed(body("_template", 120, 700))).toBe(false);
    expect(creationAllowed(body("junhyun-review", 120, 700))).toBe(false);
    expect(creationAllowed(body("rubric-copyright", 120, 699))).toBe(false);
    expect(creationAllowed(body("seungwoo-rubric-copyright", 120, 700))).toBe(true);
    expect(creationAllowed(body("seungwoo-rubric-copyright"))).toBe(true);
    expect(creationAllowed(body("seungwoo-rubric-copyright", 120, 699))).toBe(false);
  });
});
