/** Opt-in document-grounded assessment, separate from per-acceptance `adoption-v1`. */
import type { ChapterManifest, ChapterEvidenceSchema } from "./chapter-analysis";
import type { RatingValue, RubricAnswer } from "./rubric";
export const MAIN_REPLAY_UI_VERSION = "junhyun-review-pilot-chapter-v4";
export const MAIN_JUDGE_UI_VERSION = "junhyun-review-pilot-chapter-judge-b-v4";
export const INVERSE_OWNERSHIP_RUBRIC = "chapter-contribution-ownership-inverse-v2";
export const LEGACY_CHAPTER_RUBRIC = "chapter-contribution-v1";

export const DEFAULTED_POST_UI_VERSION = "junhyun-review-pilot-chapter-v5";
export const AB_JUDGE_UI_VERSION = "junhyun-review-pilot-chapter-judge-ab-v5";

export const INDEPENDENT_POST_UI_VERSION = "junhyun-review-pilot-chapter-v6";
export const INDEPENDENT_JUDGE_UI_VERSION = "junhyun-review-pilot-chapter-judge-ab-v6";
/**
 * Chapter v6 with the automatic Judge wait (contract 2.28.0, study and local only; the pilot keeps
 * -judge-ab-v6): the same surveys, rubric, A/B assignment key and B screen as v6, plus a server
 * Judge JOB at the Chapter freeze and the wait (`api.judgePreparation`, `GET /metrics` 409
 * judge_preparing while it runs).
 */
export const INDEPENDENT_JUDGE_UI_VERSION_V7 = "junhyun-review-pilot-chapter-judge-ab-v7";

export function usesJudgeWait(version: unknown): boolean {
  return version === INDEPENDENT_JUDGE_UI_VERSION_V7;
}

export function usesIndependentSurveys(version: unknown): boolean {
  return version === INDEPENDENT_POST_UI_VERSION || version === INDEPENDENT_JUDGE_UI_VERSION || usesJudgeWait(version);
}

export function usesServerComputedChange(version: unknown): boolean {
  return usesIndependentSurveys(version) || version === DEFAULTED_POST_UI_VERSION || version === AB_JUDGE_UI_VERSION;
}

export function usesBarDotsJudge(version: unknown): boolean {
  return version === AB_JUDGE_UI_VERSION || version === INDEPENDENT_JUDGE_UI_VERSION || usesJudgeWait(version);
}

export function usesPilotChapterUI(version: unknown): boolean {
  return version === MAIN_REPLAY_UI_VERSION || version === MAIN_JUDGE_UI_VERSION || usesServerComputedChange(version);
}

export type ChapterRubricVersion = typeof INVERSE_OWNERSHIP_RUBRIC | typeof LEGACY_CHAPTER_RUBRIC;

export function chapterRubricVersion(ui: unknown): ChapterRubricVersion {
  return usesPilotChapterUI(ui) ? INVERSE_OWNERSHIP_RUBRIC : LEGACY_CHAPTER_RUBRIC;
}

/** Existing sessions use saved META; older contracts implicitly stored v1. */
export function storedChapterRubric(ui: unknown, rubric: unknown): ChapterRubricVersion | null {
  if (rubric === LEGACY_CHAPTER_RUBRIC || rubric === INVERSE_OWNERSHIP_RUBRIC) return rubric;
  return rubric === undefined && !usesIndependentSurveys(ui) ? LEGACY_CHAPTER_RUBRIC : null;
}

/** Common analysis direction: higher values indicate greater perceived ownership. */
export function chapterOwnershipStrength(answer: ChapterResponse): number {
  return answer.rubric_version === INVERSE_OWNERSHIP_RUBRIC ? 6 - answer.ownership : answer.ownership;
}

export const CHAPTER_RUBRIC = [
  {id:"content", label:"핵심 내용", hint:"이 글뭉치의 관점·근거·주제에 AI가 끼친 영향"},
  {id:"structure", label:"전개·구성", hint:"이 글뭉치가 조직되고 전체 글과 연결되는 방식에 끼친 영향"},
  {id:"expression", label:"표현", hint:"비유·문구·문장 구성에 끼친 영향"},
  {id:"word", label:"단어 선택", hint:"최종 어휘에 끼친 영향"},
] as const;
export type ChapterDimension = typeof CHAPTER_RUBRIC[number]["id"];
export type ChapterRatingValue = RatingValue;
export const CHAPTER_OPTIONS: ReadonlyArray<{value:ChapterRatingValue;label:string}> = [
  {value:"1",label:"1 · 영향 없음"},{value:"2",label:"2 · 제한적 영향"},
  {value:"3",label:"3 · 일부 영향"},{value:"4",label:"4 · 큰 영향"},
  {value:"5",label:"5 · 결정적 영향"},{value:"uncertain",label:"판단 불가"},
  {value:"not_applicable",label:"해당 없음"},
];
export interface ChapterResponse extends RubricAnswer<ChapterDimension> {
  chapter_id:string;
  manifest_sha256:string;
  rubric_version:ReturnType<typeof chapterRubricVersion>;
}
export interface ChapterState {
  rubric_version?: ChapterRubricVersion | null;
  manifest:ChapterManifest|null;
  manifest_sha256:string|null;
  evidence_sha256:string|null;
  evidence_schema?:ChapterEvidenceSchema|null;
  evidence_verified:boolean;
  responses:ChapterResponse[];
  complete:boolean;
  revealed:boolean;
  /** Server-computed document-grounded-v1 manifest while PRE is done and nothing is frozen; else null. */
  proposed_manifest?:ChapterManifest|null;
  /** True when the server checked the frozen manifest against its own segmentation; false for older freezes. */
  segmentation_server_checked?:boolean;
}

/**
 * Every chapter of the frozen manifest has a response bound to that manifest's hash
 * (server routes/chapters.py chapter_state). A response for another manifest does not count.
 */
export function chapterComplete(manifest: {chapters: ReadonlyArray<{chapter_id:string}>} | null | undefined,
  manifestSha256: string | null | undefined, responses: ReadonlyArray<{chapter_id:string; manifest_sha256:string}>): boolean {
  if (!manifest || !manifestSha256) return false;
  const ids = new Set(manifest.chapters.map((c) => c.chapter_id));
  const rated = new Set(responses.filter((r) => r.manifest_sha256 === manifestSha256).map((r) => r.chapter_id));
  return rated.size === ids.size && [...ids].every((id) => rated.has(id));
}

/** Shared by the mock freeze path; the server checks actual stored REQ rows. */
export function hasProcessingChapterRequests(requests: Iterable<{status:string}>): boolean {
  return [...requests].some(request=>request.status==="processing");
}
