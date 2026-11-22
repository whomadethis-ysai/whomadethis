// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_VERSION, listModels } from "../src/api";
import { MOCK_MODELS, mockRequest } from "../src/mock";
import {
  MODEL_KEY,
  MODELS_OFF,
  initialModel,
  loadModels,
  nextModelId,
  regionLabel,
  sessionModel,
  storeModel,
  storedModel,
  withModel,
} from "../src/models";
import type { ModelList } from "../src/types";

const LIST: ModelList = {
  models: [
    { id: "global.amazon.nova-2-lite-v1:0", label: "Nova 2 Lite (기본)", provider: "Amazon", region: "ap-northeast-2" },
    { id: "apac.amazon.nova-pro-v1:0", label: "Nova Pro", provider: "Amazon", region: "ap-northeast-2" },
    { id: "deepseek.v3.2", label: "DeepSeek V3.2", provider: "DeepSeek", region: "us-east-1" },
  ],
  default: "apac.amazon.nova-pro-v1:0",
};

function stubFetch(respond: () => Response | Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => respond());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("model list (GET /models)", () => {
  it("contract version is 2.22.0", () => {
    expect(CONTRACT_VERSION).toBe("2.22.0");
  });

  it("listModels asks GET /models and returns the server's list", async () => {
    const fetch = stubFetch(() => new Response(JSON.stringify(LIST), { status: 200 }));
    await expect(listModels()).resolves.toEqual(LIST);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/models$/);
    expect(init?.method).toBe("GET");
  });

  it("loadModels: the feature off on the server gives an empty list", async () => {
    stubFetch(() => new Response(JSON.stringify({ models: [], default: null }), { status: 200 }));
    await expect(loadModels()).resolves.toEqual(MODELS_OFF);
  });

  it.each([
    ["a network failure", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["an old server without the route (404)", () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })],
    ["an odd body", () => new Response(JSON.stringify({ models: "x" }), { status: 200 })],
  ])("loadModels treats %s as off", async (_name, respond) => {
    stubFetch(respond as () => Response);
    await expect(loadModels()).resolves.toEqual(MODELS_OFF);
  });

  it("loadModels drops a default that is not in the list", async () => {
    stubFetch(() => new Response(JSON.stringify({ ...LIST, default: "gone" }), { status: 200 }));
    await expect(loadModels()).resolves.toEqual({
      models: LIST.models.map((m) => ({ ...m, expensive: false })),
      default: null,
    });
  });

  it("loadModels keeps the expensive mark and treats a missing one as false", async () => {
    const models = [{ ...LIST.models[0]!, expensive: true }, LIST.models[1]!];
    stubFetch(() => new Response(JSON.stringify({ models, default: null }), { status: 200 }));
    const got = await loadModels();
    expect(got.models.map((m) => m.expensive)).toEqual([true, false]);
  });
});

describe("chosen model", () => {
  it("uses the stored choice when the server still offers it", () => {
    expect(initialModel(LIST, "deepseek.v3.2")).toBe("deepseek.v3.2");
  });

  it("falls back to the server default when the stored id is unknown or missing", () => {
    expect(initialModel(LIST, "removed.model")).toBe("apac.amazon.nova-pro-v1:0");
    expect(initialModel(LIST, null)).toBe("apac.amazon.nova-pro-v1:0");
  });

  it("falls back to the first model without a default, and to null when off", () => {
    expect(initialModel({ ...LIST, default: null }, "removed.model")).toBe("global.amazon.nova-2-lite-v1:0");
    expect(initialModel(MODELS_OFF, "deepseek.v3.2")).toBeNull();
  });

  it("persists the choice in localStorage under cowrite.model", () => {
    storeModel("deepseek.v3.2");
    expect(window.localStorage.getItem(MODEL_KEY)).toBe("deepseek.v3.2");
    expect(MODEL_KEY).toBe("cowrite.model");
    expect(storedModel()).toBe("deepseek.v3.2");
  });

  it("works when browser storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => storeModel("deepseek.v3.2")).not.toThrow();
    expect(storedModel()).toBeNull();
  });

  it("nextModel goes down the list and wraps around", () => {
    const ids = LIST.models.map((m) => m.id);
    expect(nextModelId(LIST.models, ids[0]!)).toBe(ids[1]);
    expect(nextModelId(LIST.models, ids[1]!)).toBe(ids[2]);
    expect(nextModelId(LIST.models, ids[2]!)).toBe(ids[0]);
    expect(nextModelId(LIST.models, "unknown")).toBe(ids[0]);
    expect(nextModelId([], null)).toBeNull();
  });

  it("region labels", () => {
    expect(regionLabel("ap-northeast-2")).toBe("서울");
    expect(regionLabel("us-east-1")).toBe("미국 동부");
    expect(regionLabel("local")).toBe("local");
  });
});

describe("session model (review requests after writing)", () => {
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
  const rec = (model_id: string | null, phase?: "review") => ({ suggestion_id: "x", model_id, button_id: "b", ...(phase ? { phase } : {}) });
  function serve(requests: unknown[] | Error, list: ModelList = LIST) {
    return stubFetch(() => Promise.reject(new Error("unused"))).mockImplementation(async (url: string) => {
      if (url.endsWith("/models")) return json(list);
      if (requests instanceof Error) throw requests;
      return json({ requests });
    });
  }

  it("is the model of the last writing request the server still offers", async () => {
    serve([rec("deepseek.v3.2"), rec("apac.amazon.nova-pro-v1:0"), rec("global.amazon.nova-2-lite-v1:0", "review"), rec("gone-model")]);
    storeModel("deepseek.v3.2");
    await expect(sessionModel("s1")).resolves.toBe("apac.amazon.nova-pro-v1:0");
  });

  it("falls back to the picker's choice, then the server default", async () => {
    serve([rec("mock")]);
    storeModel("deepseek.v3.2");
    await expect(sessionModel("s1")).resolves.toBe("deepseek.v3.2");
    window.localStorage.clear();
    serve(new Error("offline"));
    await expect(sessionModel("s1")).resolves.toBe("apac.amazon.nova-pro-v1:0");
  });

  it("is null when the picker is off (the request names no model, as before)", async () => {
    serve([rec("deepseek.v3.2")], MODELS_OFF);
    await expect(sessionModel("s1")).resolves.toBeNull();
  });
});

describe("AI request body", () => {
  const body = { request_id: "r1", client_id: "c1", button_id: "vocab", base_seq: 3, document: "글" };

  it("includes model only when the server offers models", () => {
    expect(withModel(body, LIST.models, "deepseek.v3.2")).toEqual({ ...body, model: "deepseek.v3.2" });
  });

  it("is unchanged when the picker is off", () => {
    const out = withModel(body, [], null);
    expect(out).toEqual(body);
    expect("model" in out).toBe(false);
    expect(withModel(body, [], "stale-id")).toEqual(body);
  });
});

describe("mock server models", () => {
  async function newSession() {
    const s = (await mockRequest("POST", "/sessions", { variant: "t", topic: "주제" })) as { session_id: string };
    await mockRequest("POST", `/sessions/${s.session_id}/lease`, { client_id: "c1" });
    return s.session_id;
  }
  const aiBody = (id: string, extra: Record<string, unknown> = {}) => ({
    request_id: id,
    client_id: "c1",
    button_id: "outline",
    base_seq: 0,
    document: "",
    ...extra,
  });

  it("lists two fake models with mock-a as default (Mock B marked expensive)", async () => {
    await expect(mockRequest("GET", "/models", undefined)).resolves.toEqual({
      models: [
        { id: "mock-a", label: "Mock A", provider: "Mock", region: "local" },
        { id: "mock-b", label: "Mock B", provider: "Mock", region: "local", expensive: true },
      ],
      default: "mock-a",
    });
    expect(MOCK_MODELS.default).toBe("mock-a");
  });

  it("accepts a listed model and requests without one", async () => {
    const sid = await newSession();
    await expect(mockRequest("POST", `/sessions/${sid}/ai`, aiBody("a1", { model: "mock-b" }))).resolves.toMatchObject({
      suggestion_id: "a1",
    });
    await expect(mockRequest("POST", `/sessions/${sid}/ai`, aiBody("a2"))).resolves.toMatchObject({ suggestion_id: "a2" });
  });

  it("rejects an unknown model with 400 invalid_request", async () => {
    const sid = await newSession();
    await expect(mockRequest("POST", `/sessions/${sid}/ai`, aiBody("a3", { model: "nope" }))).rejects.toMatchObject({
      status: 400,
      code: "invalid_request",
    });
  });
});
