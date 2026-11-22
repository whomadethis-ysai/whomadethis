/**
 * Contract 2.15.0: sentence parts of a panel answer, inserting one part (outline_copy with
 * part_index/part_count), instruction buttons and the copyright-rubric survey items in mock.
 */
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { INSTRUCTION_REFUSAL, isInstructionRefusal, splitAnswerParts } from "../src/answer-parts";
import { outlineInsert, validInstruction } from "../src/editor";
import { sha256Json } from "../src/hash";
import { mockRequest } from "../src/mock";
import { COWRITE_META } from "../src/prov";
import { editorSchema } from "../src/schema";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BUTTONS = JSON.stringify([
    { id: "vocab", label: "어휘 변경", stage: "revision", input: "selection", output: "replace" },
    { id: "ask", label: "AI에게 묻기", stage: "idea", input: "document", output: "panel", instruction: true },
    { id: "polish", label: "이 부분 다듬기", stage: "revision", input: "selection", output: "replace", instruction: true },
  ]);
});

beforeAll(() => { vi.useFakeTimers({ toFake: ["setTimeout"] }); });
afterAll(() => { vi.useRealTimers(); });

describe("splitAnswerParts", () => {
  it("splits at terminators and line breaks, keeps the terminator, trims and drops empties", () => {
    expect(splitAnswerParts("첫 문장이에요. 둘째는요? 셋째!  넷째…")).toEqual(["첫 문장이에요.", "둘째는요?", "셋째!", "넷째…"]);
    expect(splitAnswerParts("한 줄\n\n  다음 줄. ")).toEqual(["한 줄", "다음 줄."]);
    expect(splitAnswerParts("정말요?! 그래요... 끝")).toEqual(["정말요?!", "그래요...", "끝"]);
    expect(splitAnswerParts('"안녕." 그는 말했다.')).toEqual(['"안녕."', "그는 말했다."]);
    // Same as server app/answer_parts.py (JS trim: U+FEFF trimmed, U+001C kept).
    expect(splitAnswerParts("\ufeff가.\x1c")).toEqual(["가.", "\x1c"]);
    expect(splitAnswerParts("It works. Yes!")).toEqual(["It works.", "Yes!"]);
    expect(splitAnswerParts("")).toEqual([]);
    expect(splitAnswerParts("  \n ")).toEqual([]);
  });
  it("every part is a piece of the answer (the server checks the same)", () => {
    const answer = "그 순간 마음 한쪽이 조용히 가벼워졌다. 돌아보면\n그날의 작은 선택이… 많은 것을 바꾸었다!";
    for (const part of splitAnswerParts(answer)) expect(answer.includes(part)).toBe(true);
  });
});

describe("outlineInsert", () => {
  const schema = editorSchema();
  const stateWith = (text: string) => {
    const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) }] });
    const state = EditorState.create({ schema, doc });
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1 + text.length)));
  };
  const outline = { suggestion_id: "s1", stage: "idea" as const, proposed: "첫 문장이에요. 둘째 문장이에요." };

  it("inserts one part as AI text and records part_index/part_count", () => {
    const r = outlineInsert(stateWith("내 글 "), outline, 1)!;
    expect(r.text).toBe("둘째 문장이에요.");
    expect(r.part).toEqual({ part_index: 1, part_count: 2 });
    expect(r.tr.doc.textContent).toBe("내 글 둘째 문장이에요.");
    expect(r.tr.getMeta(COWRITE_META)).toEqual({
      type: "outline_copy",
      payload: { suggestion_id: "s1", text: "둘째 문장이에요.", part_index: 1, part_count: 2 },
    });
    const ai: string[] = [];
    r.tr.doc.descendants((node) => {
      const prov = node.marks.find((m) => m.type.name === "prov");
      if (node.isText && prov?.attrs.origin === "ai") {
        expect(prov.attrs.suggestion_id).toBe("s1");
        ai.push(node.text!);
      }
    });
    expect(ai.join("")).toBe("둘째 문장이에요.");
  });
  it("without a part inserts the whole answer with the old payload", () => {
    const r = outlineInsert(stateWith(""), outline)!;
    expect(r.part).toBeNull();
    expect(r.tr.getMeta(COWRITE_META).payload).toEqual({ suggestion_id: "s1", text: outline.proposed });
  });
  it("puts a plain space before a card that would run into the word before it", () => {
    const r = outlineInsert(stateWith("않았다."), outline, 1)!;
    expect(r.tr.doc.textContent).toBe("않았다. 둘째 문장이에요.");
    // The record is the part itself (the server and mock compare it with the answer).
    expect(r.tr.getMeta(COWRITE_META).payload).toEqual({ suggestion_id: "s1", text: "둘째 문장이에요.", part_index: 1, part_count: 2 });
    const spans: [string, string | undefined][] = [];
    r.tr.doc.descendants((node) => {
      if (node.isText) spans.push([node.text!, node.marks.find((m) => m.type.name === "prov")?.attrs.origin]);
    });
    // The space is the writer's text (human mark, no AI mark); the card stays AI.
    expect(spans.slice(1)).toEqual([[" ", "human"], ["둘째 문장이에요.", "ai"]]);
  });
  it("adds no space at a paragraph start, after whitespace, or for the whole answer at the start", () => {
    expect(outlineInsert(stateWith(""), outline, 0)!.tr.doc.textContent).toBe("첫 문장이에요.");
    expect(outlineInsert(stateWith("내 글 "), outline, 0)!.tr.doc.textContent).toBe("내 글 첫 문장이에요.");
    expect(outlineInsert(stateWith(""), outline)!.tr.doc.textContent).toBe(outline.proposed);
    // Inside a word the space goes before the card only (nothing is added after it).
    const mid = stateWith("가나");
    const before = mid.apply(mid.tr.setSelection(TextSelection.create(mid.doc, 2)));
    expect(outlineInsert(before, outline, 0)!.tr.doc.textContent).toBe("가 첫 문장이에요.나");
  });
  it("ignores an index that is not a part", () => {
    for (const i of [-1, 2, 0.5, Number.NaN]) expect(outlineInsert(stateWith(""), outline, i)).toBeNull();
  });
});

describe("validInstruction", () => {
  it("trims and bounds to 1-500 code points", () => {
    expect(validInstruction("  요청 ")).toBe("요청");
    expect(validInstruction("   ")).toBeNull();
    expect(validInstruction(undefined)).toBeNull();
    expect(validInstruction("가".repeat(500))).toBe("가".repeat(500));
    expect(validInstruction("가".repeat(501))).toBeNull();
    expect(validInstruction("😀".repeat(500))).toHaveLength(1000); // UTF-16 length, 500 code points
  });
});

type Fail = { status: number; code: string };
async function call(method: string, path: string, body?: unknown): Promise<{ ok: true; body: Record<string, unknown> } | ({ ok: false } & Fail)> {
  const settled = mockRequest(method, path, body ?? {}).then(
    (r) => ({ ok: true as const, body: r as Record<string, unknown> }),
    (e: Fail) => ({ ok: false as const, status: e.status, code: e.code }),
  );
  await vi.advanceTimersByTimeAsync(200);
  return settled;
}
async function ok(method: string, path: string, body?: unknown) {
  const r = await call(method, path, body);
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${r.code}`);
  return r.body;
}

describe("mock: instruction buttons and partial inserts", () => {
  async function start() {
    const { session_id } = await ok("POST", "/sessions", { topic: "주제", variant: "_template" });
    const url = `/sessions/${session_id}`;
    await ok("POST", `${url}/lease`, { client_id: "c" });
    return { sid: String(session_id), url, seq: 0 };
  }
  async function send(s: Awaited<ReturnType<typeof start>>, type: string, payload: Record<string, unknown>) {
    s.seq += 1;
    const ev = { event_id: crypto.randomUUID(), session_id: s.sid, seq: s.seq, ts: "2026-11-08T10:00:00.000+09:00", type, payload, content_sha256: `c${s.seq}` };
    await ok("POST", `${s.url}/events`, { client_id: "c", base_seq: s.seq - 1, events: [ev] });
  }
  const flags = async (s: { url: string }) => (await ok("GET", s.url)).integrity_flags;

  it("answers a free prompt with 2-4 sentences, lists the instruction and checks parts", async () => {
    const s = await start();
    const id = crypto.randomUUID();
    const answer = await ok("POST", `${s.url}/ai`, { request_id: id, client_id: "c", button_id: "ask", base_seq: 0, document: "", instruction: "  요청  " });
    const parts = splitAnswerParts(String(answer.proposed));
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.length).toBeLessThanOrEqual(4);
    // Same as the server mock: three sentences from the continuation pool, picked by length 2.
    expect(answer.proposed).toBe("나는 잠시 멈춰 서서 주변을 천천히 둘러보았다. 생각보다 시간이 빠르게 흘러가고 있었다. 그래서 다음에는 조금 다르게 해 보기로 마음먹었다.");
    const { requests } = await ok("GET", `${s.url}/ai`) as { requests: Array<Record<string, unknown>> };
    expect(requests[0].instruction).toBe("요청");

    await send(s, "outline_copy", { suggestion_id: id, text: parts[1], part_index: 1, part_count: parts.length, steps: [] });
    await send(s, "outline_copy", { suggestion_id: id, text: answer.proposed, steps: [] });
    expect(await flags(s)).toEqual([]);
    await send(s, "outline_copy", { suggestion_id: id, text: "답에 없는 말", part_index: 0, part_count: parts.length, steps: [] });
    expect(await flags(s)).toEqual(["ai_conflict"]);
  });

  it.each([
    ["another part's text", (p: string[]) => ({ text: p[2], part_index: 0, part_count: p.length })],
    ["a wrong part count", (p: string[]) => ({ text: p[0], part_index: 0, part_count: p.length + 1 })],
    ["a piece of a part", (p: string[]) => ({ text: p[0].slice(0, 2), part_index: 0, part_count: p.length })],
  ])("flags %s, like the server", async (_name, bad) => {
    const s = await start();
    const id = crypto.randomUUID();
    const answer = await ok("POST", `${s.url}/ai`, { request_id: id, client_id: "c", button_id: "ask", base_seq: 0, document: "", instruction: "요청" });
    await send(s, "outline_copy", { suggestion_id: id, steps: [], ...bad(splitAnswerParts(String(answer.proposed))) });
    expect(await flags(s)).toEqual(["ai_conflict"]);
  });

  it.each([
    { part_index: 3, part_count: 3 },
    { part_index: true, part_count: 3 },
    { part_index: 0 },
    { part_index: 0, part_count: 3, text: "" },
  ])("flags a bad part %o", async (bad) => {
    const s = await start();
    const id = crypto.randomUUID();
    const answer = await ok("POST", `${s.url}/ai`, { request_id: id, client_id: "c", button_id: "ask", base_seq: 0, document: "", instruction: "요청" });
    await send(s, "outline_copy", { suggestion_id: id, text: String(answer.proposed).slice(0, 1), steps: [], ...bad });
    expect(await flags(s)).toEqual(["ai_conflict"]);
  });

  it("rewrites a selection for a replace instruction button and refuses mismatched use", async () => {
    const s = await start();
    const selection = { from: 1, to: 4, text: "가나다" };
    const answer = await ok("POST", `${s.url}/ai`, { request_id: crypto.randomUUID(), client_id: "c", button_id: "polish", base_seq: 0, selection, instruction: "부드럽게" });
    expect(answer).toMatchObject({ output: "replace", original: "가나다", proposed: "[다듬음]가나다" });
    await send(s, "ai_reject", { suggestion_id: answer.suggestion_id, base_seq: 0, proposed_sha256: answer.proposed_sha256 });
    for (const body of [
      { button_id: "polish", selection },
      { button_id: "vocab", selection, instruction: "부드럽게" },
      { button_id: "ask", document: "", instruction: 3 },
    ]) {
      const r = await call("POST", `${s.url}/ai`, { request_id: crypto.randomUUID(), client_id: "c", base_seq: s.seq, ...body });
      expect(r).toMatchObject({ ok: false, status: 400, code: "invalid_request" });
    }
  });

  it("accepts the copyright-rubric survey items", async () => {
    const s = await start();
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(150) }] }] };
    await send(s, "human_input", { steps: [], chars: { inserted: 150, deleted: 0 } });
    await ok("POST", `${s.url}/submit`, { client_id: "c", final_seq: s.seq, doc, doc_sha256: sha256Json(doc), text: "글" });
    expect(await call("POST", `${s.url}/survey/pre`, { self_pct: 1, reason: "r", ownership: 0 })).toMatchObject({ ok: false, code: "invalid_request" });
    await ok("POST", `${s.url}/survey/pre`, { self_pct: 1, reason: "r", registration_guess: "partial", ownership: 3 });
  });
});

describe("instruction refusal", () => {
  it("is the server's INSTRUCTION_REFUSAL, matched exactly after trimming", () => {
    const py = readFileSync(new URL("../../../../server/backend/app/buttons.py", import.meta.url), "utf8");
    expect(py).toContain(`INSTRUCTION_REFUSAL = "${INSTRUCTION_REFUSAL}"`);
    expect(isInstructionRefusal(`\n ${INSTRUCTION_REFUSAL} `)).toBe(true);
    expect(isInstructionRefusal(`${INSTRUCTION_REFUSAL} 다른 말`)).toBe(false);
  });
});
