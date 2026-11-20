import { describe, expect, it } from "vitest";
import { isChapterSession } from "../src/protocols";
import {
  BASELINE_FIRST,
  CHAPTER_HARD_BREAK,
  WAIT_FOR_LEASE,
  buildSubmitChecks,
  submitBlockReasonOf,
  type SubmitCheckInput,
} from "../src/submit-checks";

const OK: SubmitCheckInput = {
  chars: 150, range: { min: 120, max: 200 }, sync: "synced", aiStatus: "idle",
  submitting: false, recording: true, baselineMissing: false,
};
const reason = (over: Partial<SubmitCheckInput>) => submitBlockReasonOf(buildSubmitChecks({ ...OK, ...over }));

/** The variants' old local rule (_template and junhyun-review Writer.tsx before the SDK had it). */
function legacyVariantReason(count: number, min: number, max: number, state: string, aiStatus: string, submitting: boolean): string | null {
  const writable = state === "synced" || state === "pending" || state === "offline";
  const length = count < min ? `${min - count}자 더 쓰면 제출할 수 있어요.` : count > max ? `${count - max}자를 줄이면 제출할 수 있어요.` : null;
  return length ?? (state === "offline" ? "연결이 돌아오면 제출할 수 있어요." : !writable ? "지금은 제출할 수 없어요." : aiStatus !== "idle" || submitting ? "AI 제안을 먼저 마무리해 주세요." : null);
}

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => ({ type: "doc", content });

describe("buildSubmitChecks", () => {
  it("lists every check in blocking order", () => {
    expect(buildSubmitChecks(OK).map((c) => [c.id, c.ok, c.message])).toEqual([
      ["length", true, null], ["sync", true, null], ["ai_busy", true, null],
      ["chapter_paragraphs", true, null], ["baseline", true, null], ["recording", true, null],
    ]);
  });

  it("default 120/200 boundaries", () => {
    expect(reason({ chars: 119 })).toBe("1자 더 쓰면 제출할 수 있어요.");
    expect(reason({ chars: 120 })).toBeNull();
    expect(reason({ chars: 200 })).toBeNull();
    expect(reason({ chars: 201 })).toBe("1자를 줄이면 제출할 수 있어요.");
  });

  it("adoption-v2 180/200 and Chapter 400/700 ranges", () => {
    expect(reason({ chars: 179, range: { min: 180, max: 200 } })).toBe("1자 더 쓰면 제출할 수 있어요.");
    expect(reason({ chars: 180, range: { min: 180, max: 200 } })).toBeNull();
    expect(reason({ chars: 399, range: { min: 400, max: 700 } })).toBe("1자 더 쓰면 제출할 수 있어요.");
    expect(reason({ chars: 701, range: { min: 400, max: 700 } })).toBe("1자를 줄이면 제출할 수 있어요.");
  });

  it("Chapter: a hard break blocks once the length fits; plain paragraphs pass", () => {
    const text = "가".repeat(250);
    const broken = doc({ type: "paragraph", content: [{ type: "text", text }, { type: "hardBreak" }, { type: "text", text }] });
    const fine = doc(para(text), para(text));
    const chapter = { chars: 501, range: { min: 400, max: 700 } };
    expect(reason({ ...chapter, chapterDoc: () => broken })).toBe(CHAPTER_HARD_BREAK);
    expect(reason({ ...chapter, chapterDoc: () => fine })).toBeNull();
    // Not checked while the length is off (as in submit()), and not at all without chapterDoc.
    let read = 0;
    expect(reason({ ...chapter, chars: 10, chapterDoc: () => (read++, broken) })).toBe("390자 더 쓰면 제출할 수 있어요.");
    expect(read).toBe(0);
    expect(reason({ ...chapter, chapterDoc: null })).toBeNull();
  });

  it("offline, readonly, AI choosing and submitting give the variants' reasons in their order", () => {
    expect(reason({ sync: "offline" })).toBe("연결이 돌아오면 제출할 수 있어요.");
    expect(reason({ sync: "readonly" })).toBe("지금은 제출할 수 없어요.");
    expect(reason({ sync: "conflict" })).toBe("지금은 제출할 수 없어요.");
    expect(reason({ aiStatus: "choosing" })).toBe("AI 제안을 먼저 마무리해 주세요.");
    expect(reason({ submitting: true })).toBe("AI 제안을 먼저 마무리해 주세요.");
    // Length first, then connection, then AI.
    expect(reason({ chars: 0, sync: "offline", aiStatus: "requesting" })).toBe("120자 더 쓰면 제출할 수 있어요.");
    expect(reason({ sync: "offline", aiStatus: "requesting" })).toBe("연결이 돌아오면 제출할 수 있어요.");
  });

  it("matches the variants' old rule whenever the SDK-only checks pass", () => {
    for (const chars of [0, 119, 120, 150, 200, 201])
      for (const sync of ["synced", "pending", "offline", "readonly", "conflict"] as const)
        for (const aiStatus of ["idle", "requesting", "reviewing", "choosing"])
          for (const submitting of [false, true])
            expect(reason({ chars, sync, aiStatus, submitting })).toBe(legacyVariantReason(chars, 120, 200, sync, aiStatus, submitting));
  });

  it("baseline and lease reasons come after the variants' ones", () => {
    expect(reason({ baselineMissing: true })).toBe(BASELINE_FIRST);
    expect(reason({ recording: false })).toBe(WAIT_FOR_LEASE);
    expect(reason({ baselineMissing: true, recording: false })).toBe(BASELINE_FIRST);
    expect(reason({ chars: 10, baselineMissing: true })).toBe("110자 더 쓰면 제출할 수 있어요.");
  });
});

describe("isChapterSession", () => {
  it("prefers the seed's protocol, else the stored 400-700 range", () => {
    const seed = (protocol: string) => ({ protocol });
    expect(isChapterSession({ submit_min_chars: 400, submit_max_chars: 700 }, seed("keyword-chapter-v1"))).toBe(true);
    expect(isChapterSession({}, seed("keyword-chapter-v1"))).toBe(true);
    expect(isChapterSession({ submit_min_chars: 180 }, seed("keyword-adoption-v2"))).toBe(false);
    expect(isChapterSession({ submit_min_chars: 400, submit_max_chars: 700 }, null)).toBe(true);
    expect(isChapterSession({}, null)).toBe(false);
    expect(isChapterSession({ submit_min_chars: 400, submit_max_chars: 700 }, seed("unknown-x"))).toBe(true);
  });
});
