/**
 * Korean sentences for API error codes, for screens. UI only: these strings are never recorded.
 * Wording rules: editor/docs/UX-PROPOSAL.md ("오류 문구"). Codes whose meaning depends on the route
 * (conflict) keep a generic sentence; a screen that knows more passes `overrides`.
 */
import { ApiError, NetworkError } from "./api";

export const ERROR_MESSAGES_KO: Readonly<Record<string, string>> = Object.freeze({
  // From junhyun-review ChapterReview (moved here unchanged).
  ai_in_progress: "AI 응답을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
  retry_later: "서버가 기록을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
  review_conflict: "이미 저장한 평가와 달라서 바꿀 수 없어요. 저장 상태를 다시 확인해 주세요.",
  manifest_conflict: "확정한 글뭉치 분석과 달라요. 기존 기록은 바꾸지 않고 평가를 멈췄어요.",
  manifest_missing: "확정한 글뭉치 분석을 찾지 못했어요. 다시 시도해 주세요.",
  unauthorized: "로그인 정보를 확인해 주세요.",
  forbidden: "이 기록을 열 권한이 없어요. 로그인 정보를 확인해 주세요.",
  review_required: "모든 글뭉치의 평가를 먼저 저장해 주세요.",
  // Common codes.
  conflict: "지금 상태에서는 할 수 없는 요청이에요. 새로고침한 뒤 다시 확인해 주세요.",
  baseline_required: "먼저 인간 초안을 확정해 주세요.",
  lease_held: "다른 탭에서 이 글을 쓰고 있어요. 그 탭을 닫으면 잠시 뒤 여기서 이어 쓸 수 있어요.",
  session_closed: "이미 제출된 글이에요.",
  unsynced_events: "저장되지 않은 기록이 있어요. 잠시 후 다시 눌러 주세요.",
  rate_limited: "요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요.",
  payload_too_large: "보내려는 내용이 너무 커서 처리하지 못했어요.",
  channel_mismatch: "다른 버전의 화면에서 시작한 글이에요. 그 화면에서 이어 써 주세요.",
  invalid_request: "요청 내용을 확인하지 못했어요. 새로고침한 뒤 다시 시도해 주세요.",
  consent_required: "연구 참여 동의와 글쓰기 방식 선택을 먼저 마쳐 주세요.",
  // Study: one writing at a time, up to its POST survey (contract 2.31.0).
  session_in_progress: "쓰던 글이 있어요. 그 글을 사후 평가까지 마친 뒤 새 글을 시작할 수 있어요.",
  // GET /metrics of a -judge-ab-v7 session while its preparation runs (contract 2.28.0).
  judge_preparing: "결과를 준비하는 중이에요. 잠시 뒤 다시 확인해 주세요.",
});

/** An ApiError whose code is not in the table (and not in `overrides`). */
export const ERROR_FALLBACK_KO = "요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
/** A NetworkError (no HTTP response). */
export const NETWORK_ERROR_KO = "서버에 연결하지 못했어요. 연결을 확인하고 다시 시도해 주세요.";

export interface ErrorMessageOptions {
  /** For an ApiError code without a sentence (default ERROR_FALLBACK_KO); also the default of `unexpected`. */
  fallback?: string;
  /** For a NetworkError (default NETWORK_ERROR_KO). */
  network?: string;
  /** For any other error without a Korean message (default `fallback`). */
  unexpected?: string;
  /** Screen-specific sentences by code; they win over the table. */
  overrides?: Readonly<Record<string, string>>;
}

const HANGUL = /[가-힣]/;

/**
 * One Korean sentence for an error. ApiError: overrides[code] ?? table[code] ?? fallback.
 * Other errors whose message is already Korean (the SDK's and variants' own) pass through.
 * NetworkError: `network`. Anything else: `unexpected`.
 */
export function errorMessage(error: unknown, opts: ErrorMessageOptions = {}): string {
  const fallback = opts.fallback ?? ERROR_FALLBACK_KO;
  if (error instanceof ApiError) {
    const own = opts.overrides && Object.hasOwn(opts.overrides, error.code) ? opts.overrides[error.code] : undefined;
    const table = Object.hasOwn(ERROR_MESSAGES_KO, error.code) ? ERROR_MESSAGES_KO[error.code] : undefined;
    return own ?? table ?? fallback;
  }
  if (error instanceof Error && HANGUL.test(error.message)) return error.message;
  if (error instanceof NetworkError) return opts.network ?? NETWORK_ERROR_KO;
  return opts.unexpected ?? fallback;
}
