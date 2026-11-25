import { REASON_OTHER_MAX_CHARS, trimReasonOther } from "./types";

/** Proposed measurement instrument. Enabled only in the isolated development Mock. */
export const UNIFIED_SURVEY_VERSION = "common-authorship-v1";
export const UNIFIED_PRE_TITLE = "이 글에서 내 기여도는 몇 %라고 생각하나요?";
export const UNIFIED_PRE_LEAD = "결과를 보기 전에 느낌대로 답해 주세요. 정답은 없어요.";
export const UNIFIED_REASONS = [
  ["idea_topic_self", "아이디어와 주제를 내가 정했다"],
  ["content_flow_self", "글의 내용과 흐름을 내가 정했다"],
  ["sentences_self", "문장을 내가 직접 작성했다"],
  ["selected_ai_content", "AI가 제안한 내용을 내가 선택했다"],
  ["edited_ai_content", "AI가 작성한 내용을 내가 수정했다"],
  ["many_ai_parts", "AI가 작성한 부분이 많다"],
  ["other", "기타"],
] as const;
export type UnifiedReasonTag = (typeof UNIFIED_REASONS)[number][0];
export type UnifiedAnswers = { reason: string; reason_tags: UnifiedReasonTag[]; reason_other?: string; ownership: number };
export type UnifiedComparison = {
  pre: UnifiedAnswers & { self_pct: number };
  post: UnifiedAnswers & { new_pct: number; changed_computed: boolean; ownership_changed_computed: boolean };
  difference_pp: number;
  ownership_difference: number;
};

export function unifiedSurveyOf(session: object): boolean {
  return unifiedSurveyPreviewEnabled() && "survey_version" in session && session.survey_version === UNIFIED_SURVEY_VERSION;
}

export function roundedSurveyPercent(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100
    ? Math.round(value / 5) * 5 : null;
}

export function validUnifiedReason(tags: readonly unknown[], other: string): boolean {
  const n = Array.from(trimReasonOther(other)).length;
  return tags.length > 0 && new Set(tags).size === tags.length
    && tags.every(tag => UNIFIED_REASONS.some(([id]) => tag === id))
    && (!tags.includes("other") || (n >= 1 && n <= REASON_OTHER_MAX_CHARS));
}

export type UnifiedPre = UnifiedAnswers & {
  self_pct: number;
  registration_guess?: import("./types").RegistrationGuess;
  ai_pct?: number;
  coauthor?: number;
};
export type UnifiedPost = Omit<UnifiedPre, "self_pct"> & {
  new_pct: number;
  liked: string;
  disliked: string;
  results_shown_at?: string;
  post_opened_at?: string;
  self_quadrant?: import("./types").SelfQuadrant;
  solo_difference?: number;
};

/** Preview acceptance rules for the proposed wire fields. The ordinary validators remain separate. */
export function validUnifiedPayload(stage: "pre" | "post", body: Record<string, unknown>, copyright: boolean): boolean {
  const pct = body[stage === "pre" ? "self_pct" : "new_pct"];
  const scale = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5;
  const text = (v: unknown) => typeof v === "string" && Array.from(v).length <= 1000;
  const hasOther = Array.isArray(body.reason_tags) && body.reason_tags.includes("other");
  const allowed = ["reason", "reason_tags", "reason_other", "ownership", stage === "pre" ? "self_pct" : "new_pct",
    ...(copyright ? ["registration_guess", "ai_pct", "coauthor"] : []),
    ...(stage === "post" ? ["liked", "disliked", "results_shown_at", "post_opened_at", ...(copyright ? ["self_quadrant", "solo_difference"] : [])] : [])];
  return Object.keys(body).every(key => allowed.includes(key))
    && roundedSurveyPercent(pct) !== null && roundedSurveyPercent(pct) === pct
    && scale(body.ownership) && text(body.reason)
    && (hasOther ? typeof body.reason_other === "string" : !("reason_other" in body))
    && Array.isArray(body.reason_tags) && validUnifiedReason(body.reason_tags, typeof body.reason_other === "string" ? body.reason_other : "")
    && (!copyright || (["full", "partial", "none"].includes(String(body.registration_guess))
      && roundedSurveyPercent(body.ai_pct) !== null && roundedSurveyPercent(body.ai_pct) === body.ai_pct && scale(body.coauthor)))
    && (stage !== "post" || (text(body.liked) && text(body.disliked) && [body.results_shown_at, body.post_opened_at].every(value => value === undefined || (typeof value === "string" && Number.isFinite(Date.parse(value))))
      && (!copyright || (["aligned_high", "over_attribution", "under_attribution", "aligned_low"].includes(String(body.self_quadrant))
        && (!("solo_difference" in body) || scale(body.solo_difference))))));
}

export function unifiedReasonAnswer({tags, note, other}: {tags: UnifiedReasonTag[]; note: string; other: string}) {
  return {reason: note.trim(), reason_tags: tags, ...(tags.includes("other") ? {reason_other: trimReasonOther(other)} : {})};
}

export function unifiedSurveyPreviewEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_UNIFIED_SURVEY_PREVIEW === "1";
}
