import type { CowriteEvent } from "./types";

export interface KeywordSeed {
  protocol: "keyword-adoption-v1" | "keyword-adoption-v2" | "keyword-chapter-v1" | "keyword-chapter-v2";
  /** Only in opt-in v2: role emphasis assigned before writing, not proof of actual behavior. */
  study_role?: "free" | "ai_ideas_human_writes" | "human_ideas_ai_writes";
  question: string;
  keywords: string[];
  intent: string;
}
export const SEED_QUESTION = "최근 내 생각을 바꾼 작은 순간은 무엇인가요?";
export const ADOPTION_RUBRIC = [
  {id: "content", label: "주제·핵심 내용", hint: "AI가 새로 제안한 주장·관점·소재"},
  {id: "structure", label: "전개 방식", hint: "AI가 제안한 순서·논리 관계·서사 전개"},
  {id: "expression", label: "표현·관용어구", hint: "AI가 제안한 비유·문구·관용 표현"},
  {id: "word", label: "단어", hint: "AI가 제안한 개별 어휘"},
] as const;
export type AdoptionDimension = typeof ADOPTION_RUBRIC[number]["id"];
export type AdoptionRating = "1" | "2" | "3" | "4" | "5" | "uncertain" | "not_applicable";
export const ADOPTION_OPTIONS: ReadonlyArray<{value: AdoptionRating; label: string}> = [
  {value:"1",label:"1 — 반영 없음"}, {value:"2",label:"2 — 소폭 반영"},
  {value:"3",label:"3 — 부분 반영"}, {value:"4",label:"4 — 대부분 반영"},
  {value:"5",label:"5 — 거의 그대로 반영"},
  {value:"uncertain",label:"판단 불가"}, {value:"not_applicable",label:"해당 없음"},
];
export interface AdoptionResponse {
  seq: number; event_id: string; end_seq?: number; rubric_version: "adoption-v1";
  ratings: Record<AdoptionDimension, AdoptionRating>;
  ownership: number; reason: string;
}
export interface AdoptionTarget {seq: number; event_id: string; suggestion_id: string | null; end_seq?: number}
export interface AdoptionState {
  seed: KeywordSeed; targets: AdoptionTarget[]; responses: AdoptionResponse[];
  complete: boolean; revealed: boolean; selection_policy: "accepted-even-v1" | "accepted-episode-v2";
}
/** Match the server's frozen-document selection; never select based on assessment scores. */
export function adoptionTargets(events: CowriteEvent[], requests?: ReadonlyArray<{base_seq:number}>, finalSeq?: number): AdoptionTarget[] {
  let accepted = events.filter((e) => e.type === "ai_accept" && Array.isArray(e.payload.steps)
    && e.payload.steps.length > 0 && Number((e.payload.chars as {inserted?:number})?.inserted ?? 0) > 0);
  if (accepted.length > 5) accepted = Array.from({length:5}, (_,i) => accepted[Math.floor(i*(accepted.length-1)/4)]);
  const targets: AdoptionTarget[] = accepted.map((e) => ({seq:e.seq,event_id:e.event_id,suggestion_id:typeof e.payload.suggestion_id === "string" ? e.payload.suggestion_id : null}));
  if (requests !== undefined) {
    if (finalSeq === undefined) throw new Error("episode selection requires finalSeq");
    for (const target of targets) {
      // A request past finalSeq points at events never committed: not a boundary (the server flags the session).
      const boundaries = requests.filter(r => r.base_seq >= target.seq && r.base_seq <= finalSeq).map(r => r.base_seq);
      target.end_seq = boundaries.length ? Math.min(...boundaries) : finalSeq;
    }
  }
  return targets;
}
export function validAdoption(value: unknown): value is AdoptionResponse {
  if (!value || typeof value !== "object") return false;
  const v = value as AdoptionResponse;
  return (Object.keys(v).length === 6 || (Object.keys(v).length === 7 && v.end_seq !== undefined))
    && (v.end_seq === undefined || (Number.isInteger(v.end_seq) && v.end_seq >= v.seq)) && v.rubric_version === "adoption-v1" && Number.isInteger(v.seq) && v.seq > 0 && typeof v.event_id === "string"
    && Number.isInteger(v.ownership) && v.ownership >= 1 && v.ownership <= 5
    && typeof v.reason === "string" && !!v.reason.trim() && v.reason.length <= 2000
    && !!v.ratings && Object.keys(v.ratings).length === 4
    && ADOPTION_RUBRIC.every(({id}) => ADOPTION_OPTIONS.some((o) => o.value === v.ratings[id]));
}

export function validKeywordSeed(value: unknown): value is KeywordSeed {
  if (!value || typeof value !== "object") return false;
  const v = value as KeywordSeed;
  return (v.protocol === "keyword-chapter-v2"
      ? Object.keys(v).length === 5 && ["free", "ai_ideas_human_writes", "human_ideas_ai_writes"].includes(v.study_role ?? "")
      : Object.keys(v).length === 4)
    && ["keyword-adoption-v1", "keyword-adoption-v2", "keyword-chapter-v1", "keyword-chapter-v2"].includes(v.protocol)
    && [v.question,v.intent].every((s) => typeof s === "string" && !!s.trim() && s.length <= 1000)
    && Array.isArray(v.keywords) && v.keywords.length >= 1 && v.keywords.length <= 8
    && v.keywords.every((s) => typeof s === "string" && !!s.trim() && s.trim().length <= 100)
    && new Set(v.keywords.map((s) => s.trim())).size === v.keywords.length;
}
