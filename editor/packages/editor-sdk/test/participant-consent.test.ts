/**
 * Participant consent and onboarding (contract 2.26.0): the SDK calls send the server's paths and
 * bodies, and the mock keeps the server's rules (one consent per version, first onboarding choice
 * wins per consent version, consent_required before a choice, the study's STUDY_VARIANTS check).
 * Status codes shared with the server are in contract/cases.json; study enforcement on
 * POST /sessions (REQUIRED_CONSENT_VERSION) is server-only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, CONTRACT_VERSION, api } from "../src/api";
import { errorMessage } from "../src/errors";
import { sha256Text } from "../src/hash";
import { mockRequest, resetMockParticipant } from "../src/mock";
import { ONBOARDING_VARIANTS, type ConsentRecord, type OnboardingRecord, type ParticipantConsentState } from "../src/types";

const SHA = sha256Text("동의서 본문 (테스트)");
const OTHER_SHA = sha256Text("다른 동의서 본문 (테스트)");
const VERSION = "consent-test-v1";
const ORDER = ["junhyun-review", "rubric-copyright"];

afterEach(() => vi.unstubAllGlobals());

describe("api participant calls", () => {
  function stub(reply: unknown, status = 200) {
    const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(reply), { status });
    }));
    return calls;
  }

  it("GET /participant/consent with the contract header", async () => {
    const calls = stub({ consent: null, onboarding: null });
    await expect(api.getParticipantConsent()).resolves.toEqual({ consent: null, onboarding: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(new URL(calls[0].url).pathname).toBe("/api/v1/participant/consent");
    expect(calls[0].headers["X-Contract-Version"]).toBe(CONTRACT_VERSION);
    expect(calls[0].body).toBeUndefined();
  });

  it("GET /participant/consent?consent_version= when a version is given", async () => {
    const calls = stub({ consent: null, onboarding: null });
    await api.getParticipantConsent(VERSION);
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v1/participant/consent");
    expect(url.searchParams.get("consent_version")).toBe(VERSION);
  });

  it("PUT /participant/consent sends the body as given", async () => {
    const record: ConsentRecord = { consent_version: VERSION, consent_text_sha256: SHA, agreed_at: "2026-11-25T00:00:00Z" };
    const calls = stub(record);
    await expect(api.putParticipantConsent({ consent_version: VERSION, consent_text_sha256: SHA, agreed: true })).resolves.toEqual(record);
    expect(calls[0].method).toBe("PUT");
    expect(new URL(calls[0].url).pathname).toBe("/api/v1/participant/consent");
    expect(calls[0].body).toEqual({ consent_version: VERSION, consent_text_sha256: SHA, agreed: true });
  });

  it("PUT /participant/onboarding sends the body as given; consent_required is an ApiError with a Korean sentence", async () => {
    const body = { consent_version: VERSION, display_order: ORDER, chosen_variant: "rubric-copyright", shown_at: "2026-11-25T09:00:00+09:00" };
    const calls = stub({ error: { code: "consent_required", message: "consent required", details: { consent_version: VERSION } } }, 409);
    const err = await api.putParticipantOnboarding(body).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "consent_required", details: { consent_version: VERSION } });
    expect(errorMessage(err)).toBe("연구 참여 동의와 글쓰기 방식 선택을 먼저 마쳐 주세요.");
    expect(calls[0].method).toBe("PUT");
    expect(new URL(calls[0].url).pathname).toBe("/api/v1/participant/onboarding");
    expect(calls[0].body).toEqual(body);
  });
});

describe("mock participant rules", () => {
  beforeEach(() => resetMockParticipant());
  const fail = (p: Promise<unknown>) => p.then(() => ({ status: 200, code: null }), (e: { status: number; code: string }) => ({ status: e.status, code: e.code }));
  const details = (p: Promise<unknown>) => p.then(() => null, (e: { details?: Record<string, unknown> }) => e.details ?? {});
  const state = (query = "") => mockRequest("GET", `/participant/consent${query}`, undefined) as Promise<ParticipantConsentState>;
  const consent = (body: Record<string, unknown> = {}) =>
    mockRequest("PUT", "/participant/consent", { consent_version: VERSION, consent_text_sha256: SHA, agreed: true, ...body });
  const choose = (body: Record<string, unknown> = {}, environment?: "local" | "pilot" | "study", studyVariants?: string[]) =>
    mockRequest("PUT", "/participant/onboarding", { consent_version: VERSION, display_order: ORDER, chosen_variant: "junhyun-review", ...body }, environment, studyVariants);

  it("starts empty", async () => {
    expect(await mockRequest("GET", "/participant/consent", undefined)).toEqual({ consent: null, onboarding: null });
  });

  it("stores one consent per version; the same version and hash again keeps the first agreed_at", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-25T01:00:00Z"));
      const first = (await consent()) as ConsentRecord;
      // Same keys as the server's consent_record: no `agreed` (only agreements are stored).
      expect(first).toEqual({ consent_version: VERSION, consent_text_sha256: SHA, agreed_at: "2026-11-25T01:00:00.000Z" });
      vi.setSystemTime(new Date("2026-11-25T02:00:00Z"));
      expect(await consent()).toEqual(first);
      expect(await fail(consent({ consent_text_sha256: OTHER_SHA }))).toEqual({ status: 409, code: "conflict" });
      const state = (await mockRequest("GET", "/participant/consent", undefined)) as ParticipantConsentState;
      expect(state).toEqual({ consent: first, onboarding: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a decline and malformed consent bodies without storing anything", async () => {
    for (const body of [
      { agreed: false },
      { agreed: "true" },
      { consent_version: "" },
      { consent_version: "Consent-V1" },
      { consent_version: "a".repeat(65) },
      { consent_text_sha256: SHA.toUpperCase() },
      { consent_text_sha256: SHA.slice(1) },
      { extra: 1 },
    ]) {
      expect(await fail(consent(body)), JSON.stringify(body)).toEqual({ status: 400, code: "invalid_request" });
    }
    expect(await fail(mockRequest("PUT", "/participant/consent", { consent_version: VERSION, consent_text_sha256: SHA }))).toEqual({ status: 400, code: "invalid_request" });
    expect(await mockRequest("GET", "/participant/consent", undefined)).toEqual({ consent: null, onboarding: null });
  });

  it("needs the consent of the same version before a choice (409 consent_required)", async () => {
    expect(await fail(choose())).toEqual({ status: 409, code: "consent_required" });
    await consent({ consent_version: "consent-test-v0" });
    expect(await fail(choose())).toEqual({ status: 409, code: "consent_required" });
    await consent();
    const stored = (await choose({ shown_at: "2026-11-25T09:00:00+09:00" })) as OnboardingRecord;
    expect(stored).toMatchObject({ consent_version: VERSION, display_order: ORDER, chosen_variant: "junhyun-review",
      shown_at: "2026-11-25T09:00:00+09:00", chosen_at: null });
    expect(typeof stored.received_at).toBe("string");
  });

  it("keeps the first choice: identical repeats return it, another order or choice is 409 conflict", async () => {
    await consent();
    const first = await choose({ chosen_at: "2026-11-25T09:01:00+09:00" });
    expect(await choose({ chosen_at: "2026-11-25T09:05:00+09:00" })).toEqual(first);
    expect(await fail(choose({ chosen_variant: "rubric-copyright" }))).toEqual({ status: 409, code: "conflict" });
    expect(await details(choose({ chosen_variant: "rubric-copyright" }))).toEqual({ display_order: ORDER, chosen_variant: "junhyun-review" });
    expect(await fail(choose({ display_order: [...ORDER].reverse() }))).toEqual({ status: 409, code: "conflict" });
    const state = (await mockRequest("GET", "/participant/consent", undefined)) as ParticipantConsentState;
    expect(state.onboarding).toEqual(first);
  });

  it("refuses malformed choices (400) before the consent check", async () => {
    for (const body of [
      { display_order: ["junhyun-review"] },
      { display_order: ["junhyun-review", "junhyun-review"] },
      { display_order: ["junhyun-review", "rubric-copyright", "_template"] },
      { display_order: ["junhyun-review", "_template"] },
      { display_order: ["junhyun-review", "seungwoo-rubric-copyright"] },
      { chosen_variant: "_template" },
      { chosen_variant: 1 },
      { consent_version: "Bad Version" },
      { shown_at: 5 },
      { chosen_at: "" },
      { chosen_at: "later" },
      { shown_at: "2026-11-25" },
      { shown_at: "2026-11-25T10:00:00" },
      { shown_at: "２026-11-25T10:00:00Z" },
      { extra: true },
    ]) {
      expect(await fail(choose(body)), JSON.stringify(body)).toEqual({ status: 400, code: "invalid_request" });
    }
  });

  it("keeps one first choice per consent version; GET returns the onboarding of the consent it returns", async () => {
    await consent();
    const first = await choose();
    const v2 = "consent-test-v2";
    await consent({ consent_version: v2, consent_text_sha256: OTHER_SHA });
    expect((await state()).onboarding).toBeNull();
    const second = await choose({ consent_version: v2, chosen_variant: "rubric-copyright" });
    expect(second).toMatchObject({ consent_version: v2, chosen_variant: "rubric-copyright" });
    expect((await state()).onboarding).toEqual(second);
    expect(await state(`?consent_version=${VERSION}`)).toMatchObject({ consent: { consent_version: VERSION }, onboarding: first });
    expect(await state("?consent_version=consent-test-v9")).toEqual({ consent: null, onboarding: null });
    expect(await fail(state("?consent_version=Bad_Version"))).toEqual({ status: 400, code: "invalid_request" });
    expect(await fail(state("?consent_version="))).toEqual({ status: 400, code: "invalid_request" });
    // The first version's choice is still kept.
    expect(await fail(choose({ chosen_variant: "rubric-copyright" }))).toEqual({ status: 409, code: "conflict" });
  });

  it("checks the shown methods against STUDY_VARIANTS in the study (403, before the consent check)", async () => {
    // The pair itself is fixed in every environment.
    expect(await fail(choose({ display_order: ["rubric-copyright", "my-variant"], chosen_variant: "my-variant" }, "study", ["rubric-copyright", "my-variant"])))
      .toEqual({ status: 400, code: "invalid_request" });
    expect(await fail(choose({}, "study", ["junhyun-review"]))).toEqual({ status: 403, code: "variant_not_allowed" });
    expect(await details(choose({}, "study", ["rubric-copyright"]))).toEqual({ variant: "junhyun-review" });
    expect(await details(choose({}, "study", []))).toEqual({ variant: "junhyun-review" });
    await consent();
    expect(await choose({}, "study", ["_template", ...ONBOARDING_VARIANTS])).toMatchObject({ chosen_variant: "junhyun-review" });
  });

  it("ONBOARDING_VARIANTS are the two study writing methods", () => {
    expect([...ONBOARDING_VARIANTS].sort()).toEqual(["junhyun-review", "rubric-copyright"]);
  });
});
