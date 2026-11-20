import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../src/api";
import { ERROR_FALLBACK_KO, ERROR_MESSAGES_KO, NETWORK_ERROR_KO, errorMessage } from "../src/errors";

/** junhyun-review ChapterReview's errorMessage before it moved to the SDK (verbatim copy, the pin). */
function legacyChapterReviewMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      ai_in_progress: "AI 응답을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
      retry_later: "서버가 기록을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
      review_conflict: "이미 저장한 평가와 달라서 바꿀 수 없어요. 저장 상태를 다시 확인해 주세요.",
      manifest_conflict: "확정한 글뭉치 분석과 달라요. 기존 기록은 바꾸지 않고 평가를 멈췄어요.",
      manifest_missing: "확정한 글뭉치 분석을 찾지 못했어요. 다시 시도해 주세요.",
      unauthorized: "로그인 정보를 확인해 주세요.",
      forbidden: "이 기록을 열 권한이 없어요. 로그인 정보를 확인해 주세요.",
      review_required: "모든 글뭉치의 평가를 먼저 저장해 주세요.",
    };
    return messages[error.code] ?? "요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
  }
  if (error instanceof Error && /[가-힣]/.test(error.message)) return error.message;
  return "서버에 연결하거나 기록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
}

// What ChapterReview now calls (variants/junhyun-review/app/ChapterReview.tsx).
const UNREACHABLE = "서버에 연결하거나 기록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
const chapterReviewMessage = (e: unknown) =>
  errorMessage(e, { fallback: "요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.", network: UNREACHABLE, unexpected: UNREACHABLE });

const LISTED = ["ai_in_progress", "retry_later", "review_conflict", "manifest_conflict", "manifest_missing", "unauthorized", "forbidden", "review_required"];

describe("errorMessage", () => {
  it("gives ChapterReview's exact old sentence for every code it listed and every non-API error", () => {
    const cases: unknown[] = [
      ...LISTED.map((code) => new ApiError(409, code, "english server text")),
      new ApiError(500, "llm_error", "x"),
      new ApiError(400, "made_up_code", "x"),
      new NetworkError("Failed to fetch"),
      new NetworkError("연결 끊김"),
      new Error("최종 문서의 재생이나 지문 검증에 실패해 평가를 멈췄어요."),
      new Error("plain english"),
      "a string",
      null,
      undefined,
    ];
    for (const e of cases) expect(chapterReviewMessage(e)).toBe(legacyChapterReviewMessage(e));
    for (const code of LISTED) expect(ERROR_MESSAGES_KO[code]).toBe(legacyChapterReviewMessage(new ApiError(400, code, "")));
  });

  it("uses the table, then the fallback, for API errors", () => {
    expect(errorMessage(new ApiError(409, "session_closed", "closed"))).toBe("이미 제출된 글이에요.");
    expect(errorMessage(new ApiError(409, "baseline_required", ""))).toBe("먼저 인간 초안을 확정해 주세요.");
    expect(errorMessage(new ApiError(500, "unknown_thing", "boom"))).toBe(ERROR_FALLBACK_KO);
    expect(errorMessage(new ApiError(500, "unknown_thing", "boom"), { fallback: "따로" })).toBe("따로");
    // Not inherited object keys.
    expect(errorMessage(new ApiError(500, "toString", ""))).toBe(ERROR_FALLBACK_KO);
  });

  it("has a sentence for the common codes", () => {
    for (const code of ["conflict", "baseline_required", "lease_held", "session_closed", "unsynced_events", "rate_limited", "payload_too_large", "channel_mismatch", "invalid_request"]) {
      expect(ERROR_MESSAGES_KO[code], code).toMatch(/[가-힣]/);
    }
    expect(Object.isFrozen(ERROR_MESSAGES_KO)).toBe(true);
  });

  it("network, Korean pass-through, other errors and overrides", () => {
    expect(errorMessage(new NetworkError("Failed to fetch"))).toBe(NETWORK_ERROR_KO);
    expect(errorMessage(new NetworkError("Failed to fetch"), { network: "망" })).toBe("망");
    expect(errorMessage(new Error("한국어 문장이에요."))).toBe("한국어 문장이에요.");
    expect(errorMessage(new Error("english"))).toBe(ERROR_FALLBACK_KO);
    expect(errorMessage(new Error("english"), { fallback: "대신" })).toBe("대신");
    expect(errorMessage(new Error("english"), { fallback: "대신", unexpected: "그 밖" })).toBe("그 밖");
    expect(errorMessage(new ApiError(409, "conflict", ""), { overrides: { conflict: "이미 제출했어요." } })).toBe("이미 제출했어요.");
    expect(errorMessage(new ApiError(409, "session_closed", ""), { overrides: { conflict: "x" } })).toBe("이미 제출된 글이에요.");
  });
});
