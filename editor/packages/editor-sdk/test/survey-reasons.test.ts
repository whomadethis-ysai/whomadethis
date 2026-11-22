/**
 * PRE/POST items of contract 2.21.0 (seungwoo-rubric-copyright): ai_pct, coauthor, reason_tags,
 * reason_other; survey.getPre; the mock stores them like the server (tests/test_survey_reasons.py).
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockRequest } from "../src/mock";
import { survey } from "../src/session";
import { REASON_OTHER_MAX_CHARS, REASON_TAGS, trimReasonOther } from "../src/types";
import { mockSubmit } from "./mock-submit";

afterEach(() => vi.unstubAllGlobals());

function stub(replies: Record<string, unknown[]>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname.replace(/^\/api\/v1/, "");
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = replies[`${method} ${path}`]?.shift();
    if (body === undefined) throw new Error(`unexpected ${method} ${path}`);
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}

describe("reason codes", () => {
  it("are the server's ReasonTag, in order", () => {
    const py = readFileSync(new URL("../../../../server/backend/app/routes/surveys.py", import.meta.url), "utf8");
    const block = /ReasonTag = Literal\[([^\]]*)\]/.exec(py)?.[1] ?? "";
    expect([...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])).toEqual(REASON_TAGS);
    expect(py).toContain(`REASON_OTHER_MAX = ${REASON_OTHER_MAX_CHARS}`);
  });
});

describe("trimReasonOther", () => {
  it("trims JS whitespace plus Python's extra whitespace (server REASON_OTHER_TRIM), nothing else", () => {
    // Server tests/test_survey_reasons.py checks the Python side: str.isspace() plus U+FEFF.
    const pythonOnly = new Set([0x1c, 0x1d, 0x1e, 0x1f, 0x85]);
    for (let c = 0; c <= 0xffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      const ch = String.fromCodePoint(c);
      const trimmed = /\s/u.test(ch) || pythonOnly.has(c);
      expect(trimReasonOther(`${ch}가${ch}`), c.toString(16)).toBe(trimmed ? "가" : `${ch}가${ch}`);
    }
    expect(trimReasonOther("\ufeff\x85 가 나\u3000\x1f")).toBe("가 나");
  });
});

describe("survey helpers", () => {
  it("send the new items only when given, in server names", async () => {
    const calls = stub({
      "POST /sessions/s1/survey/pre": [{ status: "pre_done" }, { status: "pre_done" }],
      "POST /sessions/s1/survey/post": [{ status: "post_done" }],
    });
    await survey.submitPre("s1", { selfPct: 50, reason: "판단" });
    await survey.submitPre("s1", { selfPct: 50, reason: "", aiPct: 0, coauthor: 2, reasonTags: ["edited_ai", "other"], reasonOther: "기타" });
    await survey.submitPost("s1", { changed: false, newPct: 50, reason: "", liked: "", disliked: "", aiPct: 30, coauthor: 5, reasonTags: ["wrote_most"] });
    expect(calls[0].body).toEqual({ self_pct: 50, reason: "판단" });
    expect(calls[1].body).toEqual({ self_pct: 50, reason: "", ai_pct: 0, coauthor: 2, reason_tags: ["edited_ai", "other"], reason_other: "기타" });
    expect(calls[2].body).toMatchObject({ ai_pct: 30, coauthor: 5, reason_tags: ["wrote_most"] });
    expect(calls[2].body).not.toHaveProperty("reason_other");
  });

  it("getPre reads the stored PRE survey", async () => {
    const stored = { self_pct: 50, reason: "", ai_pct: 10, reason_tags: ["idea_topic"] };
    const calls = stub({ "GET /sessions/s1/survey/pre": [stored] });
    expect(await survey.getPre("s1")).toEqual(stored);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /sessions/s1/survey/pre"]);
  });
});

describe("mock storage (server surveys.py)", () => {
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(150) }] }] };
  async function submitted() {
    const { session_id } = (await mockRequest("POST", "/sessions", { topic: "주제", variant: "seungwoo-rubric-copyright", submit_min_chars: 120, submit_max_chars: 700 })) as { session_id: string };
    const url = `/sessions/${session_id}`;
    await mockSubmit(url, doc);
    return url;
  }

  it("stores PRE in the server's field order with reason_other trimmed, and compares POST", async () => {
    const url = await submitted();
    await mockRequest("POST", `${url}/survey/pre`, { reason_other: "  내 경험 ", reason_tags: ["wrote_most", "other"], self_pct: 60, reason: "", coauthor: 2, ai_pct: 30 });
    const pre = await mockRequest("GET", `${url}/survey/pre`);
    expect(pre).toEqual({ self_pct: 60, reason: "", ai_pct: 30, coauthor: 2, reason_tags: ["wrote_most", "other"], reason_other: "내 경험" });
    expect(Object.keys(pre as object)).toEqual(["self_pct", "reason", "ai_pct", "coauthor", "reason_tags", "reason_other"]);
    await mockRequest("GET", `${url}/metrics`);
    await mockRequest("POST", `${url}/survey/post`, { changed: false, new_pct: 60, reason: "더", liked: "", disliked: "", ai_pct: 30, coauthor: 4, reason_tags: ["edited_ai"] });
    const post = (await mockRequest("GET", `${url}/survey/post`)) as Record<string, unknown>;
    expect(post).toMatchObject({ ai_pct: 30, coauthor: 4, reason_tags: ["edited_ai"], ai_pct_changed_computed: false, coauthor_changed_computed: true });
    expect(post).not.toHaveProperty("reason_other");
    // PRE stays readable after POST.
    expect(await mockRequest("GET", `${url}/survey/pre`)).toEqual(pre);
  });

  it("keeps a PRE without the new items as before", async () => {
    const url = await submitted();
    await mockRequest("POST", `${url}/survey/pre`, { self_pct: 60, reason: "판단" });
    expect(await mockRequest("GET", `${url}/survey/pre`)).toEqual({ self_pct: 60, reason: "판단" });
  });

  it("refuses GET pre before PRE with the status", async () => {
    const url = await submitted();
    await expect(mockRequest("GET", `${url}/survey/pre`)).rejects.toMatchObject({ status: 409, code: "conflict", details: { status: "submitted" } });
  });
});
