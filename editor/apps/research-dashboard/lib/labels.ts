/*
 * Page names, filter names and value labels. Copied from research-dashboard/public/app.mjs
 * so both dashboards say the same thing; change them together.
 */
import type { MappingState } from "./types";

export const PAGES = {
  coverage: ["Research Coverage", "R01–R12의 확보된 증거, 설계 공백과 다음 작업을 함께 확인합니다."],
  overview: ["Overview", "완결 세션과 검증된 측정값의 범위를 확인합니다."],
  authorship: ["Authorship & Ownership", "전후 자기 기여율, 저자 주장과 글뭉치 소유감을 연결해 봅니다."],
  disclosure: ["Disclosure Experiment", "공개 범위별 첫 배정, PRE–POST 대응 및 실제 렌더링 기록을 확인합니다."],
  compare: ["Human vs LLM", "네 차원의 사람 평가와 모델별 독립 평가를 확인합니다."],
  writing: ["Writing Roles & Human Contribution", "역할별 행동과 자기평가를 비교하고 확인할 수 없는 노력 측정을 확인합니다."],
  extensions: ["Research Extensions", "지금까지 측정하지 못한 질문과 연구 설계에 필요한 결정을 확인합니다."],
  team: ["팀 공동 개발·저작권 연구", "팀장 구현 #64와 K1–K7 연구 트랙을 R01–R12와 분리합니다."],
  explorer: ["Participant Explorer", "가명 참가자·세션별 최종 글, 편집 및 평가 원본을 확인합니다."],
  audit: ["Data Quality & Audit", "검증, 미완료, 배정, 실험 버전과 분석 제외 사유를 확인합니다."],
} as const satisfies Record<string, readonly [string, string]>;

export type PageKey = keyof typeof PAGES;
export type Target = PageKey | "area" | "detail";

/** Sidebar entries: section, target, visible label (same order and wording as index.html). */
export const NAV: { section: string; items: [PageKey, string][] }[] = [
  {
    section: "연구",
    items: [
      ["coverage", "Research Coverage"],
      ["overview", "Overview"],
      ["authorship", "Authorship & Ownership"],
      ["disclosure", "Disclosure Experiment"],
      ["compare", "Human vs LLM"],
      ["writing", "Writing Roles"],
      ["extensions", "Research Extensions"],
      ["team", "팀 공동 개발 · 저작권 연구"],
    ],
  },
  {
    section: "연구 기록",
    items: [
      ["explorer", "Participant Explorer"],
      ["audit", "Data Quality & Audit"],
    ],
  },
];

export const GROUPS: Partial<Record<Target, string[]>> = {
  authorship: ["R02", "R03", "R04"],
  disclosure: ["R06"],
  compare: ["R07"],
  writing: ["R01", "R04", "R05", "R08"],
  extensions: ["R09", "R10", "R11", "R12"],
};

export const FIELDS = {
  experiment: "실험 ID",
  variant: "변형",
  protocol: "프로토콜",
  area: "연구 영역",
  role: "작성 역할",
  arm: "A/B 집단",
  from: "시작일",
  through: "종료일",
  participant: "참가자",
  session: "세션",
  chapter: "글뭉치",
  model: "모델",
  mode: "Mock / 실모델",
  validation: "검증 상태",
  disclosure: "최초 공개 상태",
  progress: "완료 상태",
  stratum: "비교 코호트",
} as const;

export type FieldKey = keyof typeof FIELDS;

export const MAPPING_LABELS: Record<MappingState, string> = {
  ORIGINAL: "원본 존재",
  SCHEMA_ONLY: "스키마 존재 · 확인된 관측 없음",
  NO_SCHEMA: "스키마 없음",
  VALIDATION_FAILED: "검증 실패",
  TRANSFORMED: "검증 · 분석 변환",
  PROXY_INVALID: "해석상 대체 불가능",
};

const PROGRESS: Record<string, string> = {
  COMPLETE: "완료",
  INCOMPLETE: "진행 중",
  MISSING: "기록 부재",
  ANALYSIS_UNAVAILABLE: "분석 불가",
  VALIDATION_FAILED: "검증 실패",
  UNKNOWN: "확인 필요",
};
export const progressLabel = (value: string) => PROGRESS[value] ?? value;

export const AXES = { content: "내용", structure: "구성", expression: "표현", word: "단어" } as const;
export type Axis = keyof typeof AXES;

const SCORE_LABELS: Record<string, string> = {
  uncertain: "판단 불가",
  not_applicable: "해당 없음",
  succeeded: "성공",
  timeout: "시간 초과",
  failed: "실패",
  invalid_response: "검증 실패",
  missing: "미실행",
};

/** Judge and score codes inside free text, in Korean (same replacement as the vanilla page). */
export const scores = (text: unknown) =>
  String(text).replace(/unverified|no_run|uncertain|not_applicable|succeeded|timeout|failed|invalid_response|missing/g, (key) =>
    key === "unverified" ? "게시 검증 실패 · 실행 확인 불가" : key === "no_run" ? "미게시 · 실행 확인 불가" : SCORE_LABELS[key],
  );

const numberFormat = new Intl.NumberFormat("ko", { maximumFractionDigits: 2 });
export const rounded = (value: number | null) => (value === null ? "—" : numberFormat.format(value));

/** A cohort id is a JSON list of its parts; empty parts are left out. */
export const formatCohort = (value: string) => {
  try {
    return (JSON.parse(value) as unknown[]).filter(Boolean).join(" · ");
  } catch {
    return value;
  }
};
