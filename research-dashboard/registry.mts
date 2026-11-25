export const REGISTRY_VERSION = "research-registry-v2";
export const STATUS_LABELS = {
  AVAILABLE:"분석 가능", PARTIAL:"일부 분석 가능", NOT_COLLECTED:"미수집",
  NOT_INSTRUMENTED:"계측 미구현", DESIGN_PENDING:"설계 대기", APPROVAL_PENDING:"승인 대기",
  DEPENDENCY_PENDING:"선행 작업 대기", INSUFFICIENT_SAMPLE:"표본 부족",
  VALIDATION_FAILED:"검증 실패", NOT_APPLICABLE:"적용 대상 아님", UNKNOWN:"확인 필요",
} as const;
export type Status = keyof typeof STATUS_LABELS;
export type Design = "DEFINED" | "DESIGN_PENDING" | "UNKNOWN";
export type Approval = "DOCUMENTED" | "APPROVAL_PENDING" | "UNKNOWN";
export type MappingState = "ORIGINAL" | "SCHEMA_ONLY" | "NO_SCHEMA" | "VALIDATION_FAILED" | "TRANSFORMED" | "PROXY_INVALID";
export type Mapping = { variable: string; source: string; schema: "exists" | "absent" | "proxy"; field: string };
export type Chart = { id:string; title:string; variables:string; unit:string; gap?:Status };
export interface ResearchArea {
  id:string; name:string; question:string; unit:string; instrumented:string; missing:string; why:string;
  design: Design; approval: Approval; dependencies:string[]; designRequirements:string[]; next:string;
  interpretation:string; source:string; mappings:Mapping[]; charts:Chart[];
}

const m = (variable:string, source:string, field:string, schema:Mapping["schema"]="exists"):Mapping => ({variable,source,field,schema});
const c = (id:string,title:string,variables:string,unit:string,gap?:Status):Chart => ({id,title,variables,unit,gap});
const root = "https://github.com/whomadethis-ysai/whomadethis";
const doc = (file:string) => `${root}/blob/b256d8367b6f6956b6bd1b0c9b70768db89417af/editor/scripts/experiments/issue15/${file}.md`;

export const REGISTRY: ResearchArea[] = [
  {
    id:"R01",name:"작성 행위와 기록 기반 기여",question:"인간과 AI는 실제 작성 과정에서 어떤 행동을 했는가?",unit:"세션 · 사건 · 글뭉치",
    instrumented:"직접 입력, AI 요청·결정, 수정·삭제, 복사·이동, Undo/Redo, 최종본 출처와 Chapter Replay가 기록됩니다.",
    missing:"기록에 남지 않는 아이디어 형성, 검증되지 않은 사건의 출처",why:"사건 로그로 관찰할 수 있는 행동만 집계합니다. 제출하지 않았거나 Replay 검증에 실패한 기록은 본 분석에서 제외합니다.",
    design:"DEFINED",approval:"DOCUMENTED",dependencies:[],designRequirements:["이벤트와 선택한 후보를 원본 로그 및 UTF-16 위치로 연결","잔존 출처와 제거·수정 사건을 별도 집계"],
    next:"완료 세션과 사건 수를 확인한 후 참가자 탐색기에서 대표·예외 Replay를 대조합니다.",
    interpretation:"텍스트 출처와 human_pct는 기록 기반 지표입니다. 창작 기여의 크기로 해석하지 않습니다.",source:doc("CHAPTER_IMPLEMENTATION"),
    mappings:[m("작성 행동","events.jsonl", "events"),m("AI 요청·결정","ai.jsonl", "requests"),m("최종본 출처","metrics.json → text_source", "metrics"),m("Chapter Replay","chapter_manifest.json + events.jsonl", "chapters")],
    charts:[c("actions","작성 행동 분포","직접 입력·수락·거절·수정·삭제·이동·Undo/Redo","건"),c("funnel","요청에서 결정·수정까지","AI 요청·수락·거절·수정","건"),c("provenance","최종본에 남은 글자","사람·AI 출처 글자","자")],
  },
  {
    id:"R02",name:"체감 기여도와 전후 변화",question:"사람은 자신의 기여를 얼마나 느끼고, 결과를 본 뒤 판단이 바뀌는가?",unit:"완결 세션 · PRE/POST 쌍",
    instrumented:"동일 핵심 질문의 기여율·이유와 결과 UI 버전, 공개 시각을 기록합니다.",missing:"유효한 PRE–POST 쌍, 어떤 화면을 실제로 확인했는지에 대한 자료",
    why:"미제출 설문과 공개 기록 누락은 분모에 별도로 표시합니다. 결과 공개 방식의 효과 식별에는 별도 비교 조건이 필요합니다.",
    design:"DEFINED",approval:"DOCUMENTED",dependencies:[],designRequirements:["같은 세션의 PRE와 POST 연결","화면 버전과 실제 공개 확인 분리","사유는 맥락과 함께 질적으로 검토"],
    next:"결측 분모와 결과 버전을 확인하고 참가자 탐색기에서 변화 이유를 읽습니다.",interpretation:"전후 변화는 관찰된 변화이며 공개의 독립 효과를 의미하지 않습니다.",source:doc("ROLE_AUTHORSHIP_RUBRIC_V2"),
    mappings:[m("기여율·이유","surveys.json → pre.self_pct, post.new_pct, reason","surveys"),m("실제 공개·화면 버전","meta.json / judge_disclosure.json → EXPOSURE / display.json → results_shown","exposure")],
    charts:[c("prepost","PRE/POST 자기 기여율 분포","같은 세션의 PRE·POST","쌍"),c("delta","개인별 변화 방향","POST − PRE; 감소·유지·증가","세션"),c("reasons","판단 이유 검토","PRE·POST 이유 원문","세션")],
  },
  {
    id:"R03",name:"저자 주장과 소유감의 문턱",question:"어느 수준의 기여에서 자신을 저자로 주장하는가?",unit:"참가자 · 설문 쌍 · 글뭉치",
    instrumented:"Chapter v2의 저자 주장 응답과 글뭉치 소유감, 역할 및 이유를 연결할 수 있습니다.",missing:"문턱을 검증할 충분한 독립 참가자와 사전 추정 계획",
    why:"50%는 확정된 임계값이 아닙니다. 반복 세션은 독립 관측을 늘리지 않으며 v1에는 v2 주장 문항이 없습니다.",
    design:"DESIGN_PENDING",approval:"UNKNOWN",dependencies:[],designRequirements:["주장 분류와 소유감의 분석 단위 사전 결정","응답 구간별 참가자 수 및 필요 표본 검토","낮은 기여율의 주장 및 높은 기여율의 비주장 사례 검토"],
    next:"주장 전이의 분모를 검토하고 문턱 모형·표본 요건을 사전에 확정합니다.",interpretation:"저자 주장과 소유감은 서로 다른 응답입니다. 법적 판단에 사용할 임계값을 도출하지 않습니다.",source:doc("ROLE_AUTHORSHIP_RUBRIC_V2"),
    mappings:[m("저자 주장·기여율","surveys.json → author_claim, self_pct, new_pct","claims"),m("소유감·역할","chapter_reviews.json → ownership / meta.json → study_role","chapters")],
    charts:[c("claims","저자 주장 전이","PRE → POST 저자 주장","쌍"),c("threshold","저자 주장 문턱 추정","독립 참가자·연속 기여율·주장","참가자","DESIGN_PENDING"),c("claimBands","기여율 구간과 저자 주장","PRE 기여율과 저자 주장","세션")],
  },
  {
    id:"R04",name:"기여의 종류와 소유감",question:"내용·구성·표현·단어 가운데 어떤 종류의 기여가 소유감 및 저자성 인식과 관련되는가?",unit:"글뭉치 · 참가자",
    instrumented:"내용·아이디어, 구성·전개, 문장·표현, 단어의 자기평가와 별도 소유감·이유가 저장됩니다.",missing:"승인된 관계 추정 계획과 충분한 독립 참가자; 참가자가 직접 정한 작업 단위와 자동 Chapter 경계의 차이 검증",
    why:"AI 영향도는 소유감과 다른 서열척도입니다. 원 Proposal·HW4에는 기여 종류와 참가자 주도 작업 단위가 강조되지만, 현재 Chapter는 자동 분할입니다. 원문 PDF는 GitHub 저장소 밖에서 대조했습니다.",
    design:"DEFINED",approval:"DOCUMENTED",dependencies:[],designRequirements:["개별 차원과 소유감의 분모를 분리","글뭉치가 참가자 안에 반복되는 구조 반영","판단 불가와 해당 없음 보존","HW4의 참가자 지정 작업 단위와 현행 자동 Chapter 분할의 차이·연구적 한계를 별도 기록"],
    next:"차원·소유감 교차 분포를 확인하고 역할별 대표 사례와 이유를 대조합니다.",interpretation:"1–5점은 서열척도이며 기여율이나 소유감의 대체값으로 환산하지 않습니다.",source:doc("ROLE_AUTHORSHIP_RUBRIC_V2"),
    mappings:[m("네 차원·소유감·이유","chapter_reviews.json → ratings, ownership, reason","chapters"),m("관련 기록·역할","chapter_manifest.json / events.jsonl / meta.json","role")],
    charts:[c("dimensions","네 차원 자기평가","내용·구성·표현·단어 점수 및 예외","글뭉치"),c("ownership","소유감 분포","소유감 1–5","글뭉치"),c("ownerDimension","차원 점수와 소유감의 교차 분포","차원별 AI 영향도 × 소유감","글뭉치")],
  },
  {
    id:"R05",name:"세 가지 작성 역할",question:"작성 역할을 달리하면 행동과 체감 저자성이 달라지는가?",unit:"참가자 · 역할 · 세션",
    instrumented:"free, AI 아이디어, 인간 아이디어 조건의 배정과 역할 프롬프트 버전을 기록합니다.",missing:"역할 지시를 실제로 실행했는지 따로 확인한 준수 평가",
    why:"역할 배정만으로 작성 행동을 확인할 수 없습니다. 실제 제안, 수락·수정과 역할 지시를 함께 검토해야 합니다.",
    design:"DEFINED",approval:"DOCUMENTED",dependencies:[],designRequirements:["배정·프롬프트 버전·실제 요청 행동 연결","프롬프트 버전·실험 버전 분리","반복 참가자를 별도 보고","#55의 창작 과제 전환은 팀 확정 전 제안: 채택 시 질문·프로토콜 버전과 기존 성찰 세션을 분리"],
    next:"역할별 관측과 프롬프트 버전을 확인하고 준수 판정 기준을 사전 확정합니다.",interpretation:"행동 차이는 역할 조작의 준수를 확인하기 위한 기술통계입니다.",source:doc("ROLE_CONDITIONS_APPROVAL"),
    mappings:[m("역할과 실제 프롬프트","meta.json → study_role, role_prompt_version","role"),m("행동 및 체감","events.jsonl / surveys.json / chapter_reviews.json","events")],
    charts:[c("roles","역할별 작성 행동·설문","역할 × 입력·수락·소유감·기여 변화·저자 주장","세션·글뭉치"),c("compliance","역할 조작 준수 판정","참가자 행동·프롬프트·사전 규칙","참가자","DESIGN_PENDING")],
  },
  {
    id:"R06",name:"기계평가 공개 효과",question:"독립적인 LLM 평가 공개가 PRE–POST 저자성 인식을 바꾸는가?",unit:"공개 범위별 참가자 첫 등록과 완결 쌍",
    instrumented:"#53은 영속 A/B 배정, 부분 Judge 슬롯, 실제 공개 영수증과 UI 버전을 구현했습니다.",missing:"연구 승인·실모델 실행 확인과 완료·이탈을 포함한 A/B 자료",
    why:"#53의 로컬 검증은 합성 Mock입니다. 공급한 Export에 완결 쌍·실제 공개·시험 조건이 있는지 별도로 검증합니다.",
    design:"DEFINED",approval:"APPROVAL_PENDING",dependencies:["#52 파일럿 Preview 검증","#53 노출 조건 승인"],
    designRequirements:["A/B가 같은 사실과 Replay를 공유","무작위 배정자 전체와 완결 쌍 분모 구분","실패·미실행·Mock·실모델 및 영수증 시각 분리"],
    next:"승인 후 배정자·이탈·공개 영수증과 PRE/POST가 들어 있는 검증 Export를 수집합니다.",
    interpretation:"완료자 비교에는 선택 편향이 있을 수 있습니다. 렌더링 영수증은 독해·이해를 입증하지 않습니다.",source:`${root}/pull/53`,
    mappings:[m("A/B·역할","meta.json → judge_arm, judge_disclosure_scope, study_role","arm"),m("실제 Judge 공개","judge_disclosure.json → EXPOSURE/RESULT","judgeExposure"),m("전후 변화·이유","surveys.json → PRE/POST","surveys")],
    charts:[c("rq1","A/B PRE–POST와 변화량 차이","같은 공개 범위의 첫 등록·완전쌍","참가자"),c("rq1People","개인별 변화와 이유","배정·PRE/POST·저자 주장·이유","참가자"),c("armAudit","배정·완료·결측·실제 공개","A/B × 전체 배정/완료/확인","참가자")],
  },
  {
    id:"R07",name:"사람과 LLM의 판단 차이",question:"동일 글뭉치의 네 차원 AI 영향도를 사람과 LLM은 얼마나 다르게 평가하는가?",unit:"글뭉치 · 차원 · 모델 · 반복",
    instrumented:"#53 Runner와 근거 검증은 동결된 동일 자료로 Nova 2 Lite 및 DeepSeek V3.2를 두 번씩 평가합니다.",missing:"별도 승인된 실모델 관측, 평가 근거 및 충분한 반복; 전체 기여율 합계 가설을 위한 비교 가능한 별도 측정",
    why:"실제 모델 호출 승인과 품질 검증은 별도입니다. 사람의 전체 자기 기여율(0-100%)과 Judge의 차원별 AI 영향도(1-5점)는 더하거나 100% 초과 여부를 판정할 수 없습니다. 부분 결과와 판단 불가를 숫자로 대체하지 않습니다.",
    design:"DEFINED",approval:"APPROVAL_PENDING",dependencies:["승인된 Bedrock 검증","#53 Judge 및 감사 산출물"],
    designRequirements:["같은 동결 Chapter 네 차원과 일치 여부 검증","모델과 반복 4개 유지","숫자 비교 분모와 실패·불확실·해당 없음 별도 기록","#55의 100% 초과 가설은 현재 척도로 계산 불가: 비교 가능한 전체 기여율 문항·측정 설계와 승인 필요"],
    next:"검증된 결과와 원래 Runner의 비공개 세부 기록을 보존하고 모델·반복별로 비교합니다.",interpretation:"모델 판단은 객관적 정답이 아니며 네 점수를 하나의 합의 점수로 합치지 않습니다.",source:doc("JUDGE_COMPARISON_V1"),
    mappings:[m("사람 점수","chapter_reviews.json → ratings","chapters"),m("모델·반복·근거·실패","judge_disclosure.json → RESULT.projection","judge")],
    charts:[c("judgeScores","모델·반복별 네 차원과 사람 점수","모델 × 반복 × 차원 × 상태","평가"),c("agreement","반복·모델·사람 간 일치도","숫자 쌍의 분모·정확 일치·차이","쌍"),c("judgeStatus","불확실 응답과 호출 상태","모델 × 성공·실패·미실행","호출")],
  },
  {
    id:"R08",name:"노력과 참여 행동",question:"작업에 쏟은 노력과 참여 행동은 소유감에 어떻게 연결되는가?",unit:"참가자 · 세션",
    instrumented:"입력·수정·AI 요청과 결정, 사건 시각은 관측할 수 있습니다.",missing:"주관적 노력·난이도·통제감, 유휴 시간을 제거한 작업 시간",
    why:"별도 노력·통제감 문항을 확인하지 못했습니다. 사건 시각은 활성 작업 시간이나 인지 노력의 직접 기록이 아닙니다.",
    design:"DESIGN_PENDING",approval:"UNKNOWN",dependencies:[],designRequirements:["노력 자기평가 필요성·척도·측정 시점","난이도와 통제감 문항","유휴 시간, 다중 탭, 휴식의 계측 규칙"],
    next:"행동량 기술통계를 검토한 후 재현 가능한 활성시간 규칙과 노력 문항을 설계합니다.",
    interpretation:"타이핑·편집량으로 노력이나 집중도를 추정하지 않습니다.",source:doc("EVALUATOR_PROTOCOL"),
    mappings:[m("입력·편집·검토","events.jsonl / ai.jsonl","events"),m("주관적 노력과 통제감","별도 설문 필요","effort","absent"),m("인지적 노력","입력 글자 수의 대체 해석","effort","proxy")],
    charts:[c("participation","관찰된 작성 참여 행동","입력·수정·검토 사건","건"),c("effort","주관적 노력과 소유감","노력·난이도·통제감 × 소유감","참가자","NOT_INSTRUMENTED")],
  },
  {
    id:"R09",name:"보상 분배와 공정성",question:"인간과 AI의 공동창작 보상 100을 나눌 때 무엇을 공정하다고 판단하는가?",unit:"참가자 · 배분 과제",
    instrumented:"기존 PRE의 자기 기여율·저자 주장·이유가 프로젝트의 일부 질문을 다룹니다.",missing:"독립적인 보상 분배 문항, 배분 비율·이유, 실제 또는 가상 보상 조건",
    why:"HW4 원문에는 보상 100의 독립 배분 과제가 제안돼 있습니다. 그러나 현행 PRE의 자기 기여율·판단 이유는 금전적 보상 배분 응답이 아니며, 독립 보상 문항은 구현 근거가 없습니다.",
    design:"DESIGN_PENDING",approval:"APPROVAL_PENDING",dependencies:["HW4 원문과 별도 문항 연구 승인"],designRequirements:["별도 보상 문항 채택 여부","실제·가상 보상 조건과 배분 입력 형식","측정 시점과 기존 기여율 문항의 순서효과"],
    next:"연구팀이 보상 조건과 문항 도입 여부를 결정한 뒤 실제 참가자 설문을 검증합니다.",interpretation:"자기 기여율에서 금전적 보상 배분을 추론하지 않습니다.",source:doc("ROLE_AUTHORSHIP_RUBRIC_V2"),
    mappings:[m("독립 보상 배분","승인된 별도 설문 필요","reward","absent"),m("자기 기여율","surveys.json → pre.self_pct","surveys","proxy")],
    charts:[c("reward","인간–AI 보상 배분 분포","인간 배분·AI 배분·판단 이유·보상 조건","참가자","NOT_INSTRUMENTED")],
  },
  {
    id:"R10",name:"사용자 기준선과 개인차",question:"참가자의 사전 특성과 글쓰기 성향에 따라 저자성 인식이 달라지는가?",unit:"가명 참가자 · 반복 방문",
    instrumented:"가명 참가자·세션 식별과 일부 프로토콜의 글쓰기 초안 기준선이 있습니다.",missing:"최초 설문, 약 100자 기준선의 실제 수집 확인, AI 경험·성향, 동의 범위",
    why:"HW4 원문에는 첫 설문과 약 100자 자기소개 기반 문장 패턴 참고 계획이 있습니다. 현재 구현 및 유지·변경·철회 결정은 별도 확인이 필요합니다. 기존 초안 기준선은 개인차의 직접 측정과 구분합니다.",
    design:"DESIGN_PENDING",approval:"UNKNOWN",dependencies:["Proposal·HW4 원문 및 변경 결정 확인"],designRequirements:["첫 방문과 반복 참여의 정의","개인정보 최소수집·동의·보존 기간·익명화","문장 패턴 분석과 별도 자기보고의 타당성"],
    next:"초기 문서와 승인 기록을 확인해 유지·변경·철회 여부를 Registry에 근거와 함께 기록합니다.",
    interpretation:"수집하지 않은 AI 경험이나 글쓰기 성향을 행동으로부터 추정하지 않습니다.",source:doc("CHAPTER_MVP"),
    mappings:[m("반복 방문","meta.json → member_id, session_id","participant"),m("첫 설문·AI 사용 성향","별도 승인 자료 필요","baseline","absent")],
    charts:[c("repeat","참가자별 반복 참여","가명 ID별 세션 수","참가자"),c("baseline","사전 특성과 저자성 인식","최초 설문·기준선·저자 주장","참가자","NOT_INSTRUMENTED")],
  },
  {
    id:"R11",name:"기여 기록 공개와 투명성",question:"출처 색상·Replay·상세 기록의 공개 방식은 참가자의 판단에 어떤 영향을 주는가?",unit:"작성 기록 공개 조건 · 참가자",
    instrumented:"결과 UI 버전과 #52 파일럿 Replay·상세 로그가 구현됐으며 PRE/Chapter/POST를 연결할 수 있습니다.",
    missing:"색상·Replay·상세 로그별 실제 열람, 노출 시각·순서와 달라지는 요소의 독립 통제",
    why:"저장 UI 버전은 각 상호작용의 실제 열람을 보장하지 않습니다. R06의 기계평가 공개 무작위 배정은 Replay의 독립 실험과 구별합니다.",
    design:"DESIGN_PENDING",approval:"APPROVAL_PENDING",dependencies:["#52 파일럿 검증·팀장 승인"],designRequirements:["색상·Replay·기록 버튼별 노출 이벤트","동일 사실 정보에서 공개 방식만 조작","설문 순서 및 읽기 이해 별도 계측"],
    next:"파일럿 UI 버전과 실제 화면을 확인한 뒤 조건 비교 및 필요한 노출 로그를 승인받습니다.",
    interpretation:"현재 기록으로 공개 방식의 독립 인과 효과를 식별하지 않습니다.",source:`${root}/pull/52`,
    mappings:[m("저장 화면 버전","meta.json → results_ui_version","uiVersion"),m("각 요소 열람·이해","개별 노출 계측 필요","replayVisibility","absent")],
    charts:[c("uiVersions","기록 공개 UI 버전","완결 세션의 저장된 화면 버전","세션"),c("transparencyEffect","출처 표시와 Replay의 독립 효과","무작위 UI 공개 방식 × 노출 × 인식","참가자","DESIGN_PENDING")],
  },
  {
    id:"R12",name:"연구의 종합 해석",question:"공동창작에서 사람과 AI의 기여 귀속 및 소유감에 관해 현재 무엇을 말할 수 있는가?",unit:"연구 영역 · 평가 가능한 증거",
    instrumented:"검증된 행동·설문·평가와 설계 공백을 근거별로 나란히 정리할 수 있습니다.",
    missing:"영역 간 상충 결과의 해석, 별도 인간 연구 검증, 11/17 회의의 창작 과제·후속 연구 범위에 대한 팀 합의",
    why:"합성 검증, 관찰 자료, 무작위 비교는 서로 다른 증거입니다. 자료가 없는 영역의 결론은 보류합니다.",
    design:"DEFINED",approval:"UNKNOWN",dependencies:["R01–R11의 검증 및 해석 확인","#55의 제안·제외·팀 합의 상태 확인"],
    designRequirements:["확인 결과·탐색 관찰·가설·상충 결과를 구분","검증·미해결·해석 한계를 근거에 연결","법적 귀속 판단과 분리","#55의 창작 과제는 팀 확정 전 제안, 독립 초안 비교는 이번 스터디 구현 제외로 구분"],
    next:"커버리지·설계 공백 보고서와 #55의 제안·제외 상태를 함께 검토하고 다음 연구의 승인·계측 순서를 정합니다.",
    interpretation:"연구 점수는 법적 저작권·권리 귀속 판단을 하지 않습니다.",source:doc("RESEARCH_REPORT"),
    mappings:[m("검증된 연구 결과","R01–R11의 근거·감사·상태","synthesis")],
    charts:[c("synthesis","영역별 해석 가능 범위","검증·탐색·미수집·미해결","영역")],
  },
];
