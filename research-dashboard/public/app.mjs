const main = document.querySelector("main");
const nav = [...document.querySelectorAll("nav a")];
const pages = {
  coverage:["Research Coverage","R01–R12의 확보된 증거, 설계 공백과 다음 작업을 함께 확인합니다."],
  overview:["Overview","완결 세션과 검증된 측정값의 범위를 확인합니다."],
  authorship:["Authorship & Ownership","전후 자기 기여율, 저자 주장과 글뭉치 소유감을 연결해 봅니다."],
  disclosure:["Disclosure Experiment","공개 범위별 첫 배정, PRE–POST 대응 및 실제 렌더링 기록을 확인합니다."],
  compare:["Human vs LLM","네 차원의 사람 평가와 모델별 독립 평가를 확인합니다."],
  writing:["Writing Roles & Human Contribution","역할별 행동과 자기평가를 비교하고 확인할 수 없는 노력 측정을 확인합니다."],
  extensions:["Research Extensions","지금까지 측정하지 못한 질문과 연구 설계에 필요한 결정을 확인합니다."],
  team:["팀 공동 개발·저작권 연구","팀장 구현 #64와 K1-K7 연구 트랙을 R01-R12와 분리합니다."],
  explorer:["Participant Explorer","가명 참가자·세션별 최종 글, 편집 및 평가 원본을 확인합니다."],
  audit:["Data Quality & Audit","검증, 미완료, 배정, 실험 버전과 분석 제외 사유를 확인합니다."],
};
const groups = {authorship:["R02","R03","R04"],disclosure:["R06"],compare:["R07"],writing:["R01","R04","R05","R08"],extensions:["R09","R10","R11","R12"]};
const fields = {experiment:"실험 ID",variant:"변형",protocol:"프로토콜",area:"연구 영역",role:"작성 역할",arm:"A/B 집단",
  from:"시작일",through:"종료일",participant:"참가자",session:"세션",chapter:"글뭉치",model:"모델",mode:"Mock / 실모델",validation:"검증 상태",disclosure:"최초 공개 상태",progress:"완료 상태",stratum:"비교 코호트"};
const mappingLabels={ORIGINAL:"원본 존재",SCHEMA_ONLY:"스키마 존재 · 확인된 관측 없음",NO_SCHEMA:"스키마 없음",
  VALIDATION_FAILED:"검증 실패",TRANSFORMED:"검증 · 분석 변환",PROXY_INVALID:"해석상 대체 불가능"};
const progressLabel = value => ({COMPLETE:"완료",INCOMPLETE:"진행 중",MISSING:"기록 부재",ANALYSIS_UNAVAILABLE:"분석 불가",
  VALIDATION_FAILED:"검증 실패",UNKNOWN:"확인 필요"}[value] ?? value);
const axes={content:"내용",structure:"구성",expression:"표현",word:"단어"};
const scoreLabels={uncertain:"판단 불가",not_applicable:"해당 없음",succeeded:"성공",timeout:"시간 초과",failed:"실패",invalid_response:"검증 실패",missing:"미실행"};
const scores = text => String(text).replace(/unverified|no_run|uncertain|not_applicable|succeeded|timeout|failed|invalid_response|missing/g,key=>key==="unverified" ? "게시 검증 실패 · 실행 확인 불가" : key==="no_run" ? "미게시 · 실행 확인 불가" : scoreLabels[key]);
let report, loadId = 0;
let keepFiltersOpen = false;
// Hosted mode is the shell built by build-hosted.mts and served by the pilot site under
// /dash/. It shows the lead's shared aggregate snapshot instead of asking a local server:
// no participant or session pages, and only the cohort and area can be switched.
const hosted = document.querySelector('meta[name="dashboard-mode"]')?.content === "hosted";
const SNAPSHOT_API = "/api/v1/research/dashboard", SNAPSHOT_SCHEMA = "research-dashboard-share-v1";
// Same key as the editor SDK, so a teammate who is logged in to a variant is not asked again.
const TOKEN_KEY = "cowrite:token";
let snapshot = null, memoryToken = null;
// Set by "다른 토큰으로 열기": from then on this tab uses the typed token and leaves the
// stored editor login alone, so variant pages do not start recording as another account.
let tabOnly = false;

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name,value] of Object.entries(attributes)) {
    if (value === undefined || value === false || value === null) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2),value);
    else element.setAttribute(name,value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== undefined && child !== null) element.append(child);
  }
  return element;
}
const p = (text,cl) => node("p",{class:cl},text);
const badge = (status,text) => node("span",{"data-state":status,class:"badge"},text ?? report.labels[status] ?? status);
const rounded = value => value === null ? "—" : new Intl.NumberFormat("ko",{maximumFractionDigits:2}).format(value);
const link = (text,href,cl) => node("a",{href,class:cl},text);
const list = values => node("ul",{},values.map(value=>node("li",{},value)));
const dl = entries => node("dl",{class:"compact"},entries.map(([key,value])=>[node("dt",{},key),node("dd",{},value)]));
function stats(entries) {
  return node("div",{class:"stats"},entries.map(([label,value])=>node("div",{class:"stat"},node("strong",{},String(value)),node("span",{},label))));
}

function locationState() {
  const [target,search = ""] = location.hash.slice(1).split("?");
  return {target:Object.hasOwn(pages,target) || ["area","detail"].includes(target) ? target : "coverage",query:new URLSearchParams(search)};
}
function route(target, query = locationState().query) {
  return "#" + target + (query.size ? "?" + query.toString() : "");
}
function refRoute(key) {
  const query = locationState().query;
  query.set("key",key);
  return route("detail",query);
}
function areaRoute(id) {
  const query=locationState().query;
  query.set("area",id);
  return route("area",query);
}
function formatCohort(value) {
  return JSON.parse(value).filter(Boolean).join(" · ");
}

function showFilters(target,query) {
  const box = node("details",{class:"filters",open:keepFiltersOpen},node("summary",{},"필터와 비교 코호트"));
  const filters = (hosted ? ["stratum","area"] : Object.keys(fields)).map(key=>{
    const label = fields[key], current = query.get(key) ?? "";
    if (key === "from" || key === "through") return node("label",{},label,node("input",{name:key,type:"date",value:current}));
    const choices = report.options[key] ?? (key === "stratum" ? report.strata : []);
    const options = choices.map(value=>node("option",{value,selected:value === current || (key === "stratum" && !current && value === report.chosen)},
      key === "stratum" ? formatCohort(value) : key === "validation" ? report.labels[value] : key === "mode" ? scores(value) : value));
    return node("label",{},label,node("select",{name:key},node("option",{value:""},key === "stratum" ? "자동 선택" : "전체"),options));
  });
  const apply = event => {
    event.preventDefault();
    const next = new URLSearchParams();
    for (const [key,value] of new FormData(event.currentTarget)) if (value) next.set(key,value);
    if (target === "detail") next.set("key", query.get("key") ?? "");
    keepFiltersOpen = true;
    const destination = target === "area" && !next.get("area") ? "coverage" : target;
    const hash = route(destination,next);
    if (location.hash !== hash) location.hash = hash;
  };
  box.append(node("form",{onsubmit:apply},filters,
    node("div",{class:"filter-actions"},node("button",{type:"submit"},"적용"),link("초기화",route(target === "area" ? "coverage" : target,new URLSearchParams()),"button"))));
  if (hosted) box.append(p("공유 스냅샷에서는 비교 코호트와 연구 영역만 바꿀 수 있습니다. 다른 필터는 팀장 PC의 로컬 대시보드에서 씁니다.","note"));
  return box;
}

function heading(target, query) {
  const research = target === "area" ? [...report.areas,...(report.teamAreas ?? [])].find(area=>area.id === query.get("area")) : null;
  const [title,description] = research ? [research.name,research.question] : pages[target] ?? ["세션 상세","선택한 세션의 원본 근거입니다."];
  return node("section",{class:"head"},
    research ? p(research.id,"eyebrow") : null,node("h1",{},title),p(description,"lead"),
    node("div",{class:"scope"},node("span",{},report.chosen ? "비교 코호트 · " + formatCohort(report.chosen) : "비교 코호트 없음"),
      node("strong",{},`완료 ${report.totals.complete}세션 · 참가자 ${report.totals.participants}명 · 글뭉치 ${report.totals.chapters}개`)));
}

function dataNotice() {
  const {source} = report;
  if (source.integrity === "VALIDATION_FAILED") return node("div",{class:"notice bad",role:"alert"},
    "Export 분석 차단 · " + source.message);
  if (source.synthetic) return node("div",{class:"notice demo"},"합성 검증 자료 · " +
    (report.totals.complete ? "화면과 계산 테스트용 Mock 관측입니다." : "완결 세션 0건인 검증 시나리오입니다."));
  if (!report.totals.complete) return node("div",{class:"notice"},
    source.integrity === "AVAILABLE" ? "검증된 완료 세션이 없습니다. 연구 질문, 설계와 필요한 수집 항목을 확인할 수 있습니다." : source.message);
  return null;
}

function visibleAreas(query,ids) {
  const collection = query.get("area")?.startsWith("T") ? (report.teamAreas ?? []) : report.areas;
  return collection.filter(area=>(!ids || ids.includes(area.id)) && (!query.get("area") || query.get("area") === area.id));
}

function coverage(query) {
  const areas = visibleAreas(query);
  const by = state=>areas.filter(area=>area.statuses.includes(state)).length;
  return [
    stats([["정의된 연구 영역",areas.length],["분석 가능",by("AVAILABLE")],["일부 분석 가능",by("PARTIAL")],
      ["미수집",by("NOT_COLLECTED")],["설계 대기",by("DESIGN_PENDING")],["승인 대기",by("APPROVAL_PENDING")]]),
    p("데이터, 설계, 승인 상태는 각각 집계합니다. 한 영역이 여러 항목에 포함될 수 있습니다.","note"),
    node("div",{class:"section-title"},node("h2",{},"연구 영역"),p(report.schema,"note")),
    node("div",{class:"cards"},areas.map(area=>node("article",{class:"card","data-area":area.id},
      node("header",{},node("h3",{},node("span",{class:"area-id"},area.id),area.name)),
      p(area.question,"question"),node("div",{class:"badges"},area.statuses.map(status=>badge(status)),badge(area.validation,"검증 · "+report.labels[area.validation])),
      dl([["확보된 증거",area.evidence.join(" · ") || "이 범위에서 확인된 관측 없음"],["구현 확인",area.instrumented],["없는 데이터",area.missing],
        ["이유",area.why],["필요 설계",area.designRequirements[0]],["다음 작업",area.next]]),
      node("footer",{},link("연구 상세",areaRoute(area.id),"button"),link("관련 근거",area.source))))),
  ];
}


function team() {
  return [
    node("section",{class:"panel"},
      node("h2",{},"팀 공동 개발 · 저작권 변형"),
      p("승우님의 K1-K7 아이디어를 팀장이 PR #64에서 구현했습니다. R01-R12의 Chapter/Judge 실험과 다른 연구 조건입니다.","lead"),
      p("rubric-copyright와 미리보기 범위의 seungwoo-rubric-copyright를 각각 선택할 수 있습니다. AI 기여율·공동저자·이유 선택은 미리보기와 rubric-copyright 결과 v9부터만 있습니다. 공식 SDK의 잠정 범위와 초안 비교를 표시하며, K1-K7에는 연결된 코더 시트의 입력만 표시합니다.","note"),
      link("개발 근거 PR #64","https://github.com/whomadethis-ysai/whomadethis/pull/64")),
    node("div",{class:"cards"},(report.teamAreas ?? []).map(a=>node("article",{class:"card","data-area":a.id},
      node("header",{},node("h3",{},node("span",{class:"area-id"},a.id),a.name)),
      p(a.question,"question"),node("div",{class:"badges"},a.statuses.map(status=>badge(status))),
      dl([["구현",a.instrumented],["확보된 증거",a.evidence.join(" · ") || "선택 코호트에 확인된 관측 없음"],
        ["남은 검증",a.missing],["이유",a.why],["다음 단계",a.next]]),
      node("footer",{},link("상세",areaRoute(a.id),"button"),link("근거",a.source))))),
  ];
}

function graph(chart,area) {
  const max = Math.max(1,...chart.rows.flatMap(row=>row.value === null ? [] : [Math.abs(row.value)]));
  const rows = chart.rows.map(row=>node("div",{class:"bar-row"},
    node("div",{class:"bar-anchor"},row.reference ? link(scores(row.label),refRoute(row.reference)) : node("span",{},scores(row.label)),
      row.value === null ? null : node("strong",{},rounded(row.value))),
    row.value === null ? null : node("meter",{min:0,max,value:Math.abs(row.value),class:row.value < 0 ? "negative" : "",
      "aria-label":`${scores(row.label)} ${rounded(row.value)}`}),
    row.detail ? p(row.detail,"note") : null));
  // The shared snapshot leaves out per-session rows and rows without a value.
  const withheld = hosted && chart.withheld
    ? p(`세션별 행과 값이 없는 행 ${chart.withheld}개는 공유용 집계 스냅샷에 포함하지 않습니다.`,"note withheld") : null;
  return node("article",{class:"chart","data-chart":chart.id},
    node("header",{},node("h4",{},chart.title),p([chart.variables,"단위 "+chart.unit,chart.denominator,chart.version].filter(Boolean).join(" · "),"note"),badge(chart.state)),
    rows.length ? [node("div",{class:"rows",tabindex:"0","aria-label":chart.title},rows),withheld]
      : withheld ? node("div",{class:"empty"},node("strong",{},"집계 행이 없어 공유 스냅샷에 표시하지 않습니다."),withheld)
      : node("div",{class:"empty"},node("strong",{},"현재 이 연구 질문에 대한 분석 가능한 자료가 없습니다."),p(chart.missingReason || area.why,"note")),
    node("footer",{},chart.rows.some(row=>row.value !== null)
      ? node("button",{type:"button",onclick:()=>saveGraph(chart)},"그래프 PNG") : p("필요한 변수를 위에 표시했습니다.","note")));
}

function researchArea(area) {
  return node("article",{class:"area","data-area":area.id},
    node("header",{},node("h2",{},node("span",{class:"area-id"},area.id),area.name),p(area.question,"question"),
      node("div",{class:"badges"},area.statuses.map(status=>badge(status)))),
    node("section",{class:"evidence"},node("h3",{},"현재 증거"),p(area.instrumented),p(area.evidence.length ? "확인된 관측 · "+area.evidence.join(" · ") : "선택한 범위에서 확인된 관측이 없습니다.","note")),
    node("h3",{},"분석 및 시각화"),node("div",{class:"charts"},area.charts.map(chart=>graph(chart,area))),
    node("div",{class:"subgrid"},
      node("section",{},node("h3",{},"해석"),p(area.interpretation)),
      node("section",{},node("h3",{},"누락 데이터와 이유"),p(area.missing),p(area.why,"note")),
      node("section",{},node("h3",{},"설계 요구사항"),list(area.designRequirements),p(`설계 ${area.design} · 승인 ${area.approval}`,"note"),
        area.dependencies.length ? p(area.dependencies.join(" / "),"note") : null),
      node("section",{},node("h3",{},"다음 작업"),p(area.next))),
    node("h3",{},"출처와 버전"),p(report.schema+" · "+area.unit,"note"),link("관련 연구 근거",area.source),
    table(["필요 변수","Export 위치 · 추가 자료","상태"],area.mappingStatus.map(item=>
      [item.variable,item.source,mappingLabels[item.state]])));
}

function table(headers,rows) {
  return node("div",{class:"table-wrap"},node("table",{},
    node("thead",{},node("tr",{},headers.map(text=>node("th",{scope:"col"},text)))),
    node("tbody",{},rows.map(row=>node("tr",{},row.map(value=>node("td",{},value)))))));
}
function totals() {
  const t=report.totals;
  return stats([["완결 세션",t.complete],["완결 참가자",t.participants],["글뭉치",t.chapters],["반복 완료 세션",t.repeated],
    ["선택 범위 전체 세션",t.selected],["검증 실패 세션",t.excluded]]);
}
function overview(query) {
  return [totals(),node("section",{class:"panel"},node("h2",{},"실험 및 프로토콜"),
    p("실험 ID, 변형, 프로토콜, 화면·공개 범위, 분석·루브릭·과제 버전과 Judge 방법을 구분합니다. B6 같은 V1 밖 Judge 방법은 따로 된 코호트입니다.","lead"),
    table(["분석 단위","실험 · 변형 · 프로토콜 · 화면 · 공개 범위 · 연구 버전 · Judge 방법(V1 외)"],report.strata.map((value,i)=>[`코호트 ${i+1}`,formatCohort(value)]))),
    node("section",{class:"panel"},node("h2",{},"연구 영역별 측정 범위"),table(["영역","현재 분석 상태","확인된 관측","미해결 항목"],
      visibleAreas(query).map(area=>[link(area.id+" "+area.name,areaRoute(area.id)),badge(area.data),area.evidence.join(" · ") || "없음",area.missing])))];
}
function localOnly() {
  return node("section",{class:"panel","data-local-only":""},node("h2",{},"로컬 대시보드 전용"),
    p("참가자·세션 화면은 공유 스냅샷에 포함하지 않습니다. 가명, 글과 이유가 담긴 원본은 팀장 PC의 로컬 대시보드에서만 볼 수 있습니다."));
}
function explorer() {
  if (hosted) return [totals(),localOnly()];
  const rows = report.sessions.filter(row=>row.integrity === "AVAILABLE");
  return [totals(),node("section",{class:"panel"},node("h2",{},"검증된 세션"),
    rows.length ? table(["참가자","세션","변형","역할","집단","프로토콜","POST"],rows.map(s=>[s.participant,link(s.session,refRoute(s.key)),
      s.variant,s.role,s.arm || "—",s.protocol,s.ready ? "완료" : s.reason]))
      : p("현재 필터에 맞는 검증된 세션이 없습니다.","notice"))];
}
function audit() {
  return [totals(),node("section",{class:"panel"},node("h2",{},"Export 검증"),p(report.source.message),
    p(report.source.anchor ? "Manifest SHA-256 "+report.source.anchor : "신뢰된 Manifest 앵커 없음","note"),
    dl([["중복 검증으로 제외",String(report.totals.duplicates)],
      ["선택 코호트 최초 배정자",String(report.totals.allocated)],["Judge 재참여 세션",String(report.totals.judgeRepeatSessions)],["Judge 독립 검증 실패",String(report.totals.judgeInvalid)],
      ["Judge 최초 영수증 검증 실패",String(report.totals.judgeReceiptInvalid)],
      ["Judge 배정 검증 실패",String(report.totals.judgeEnrollmentInvalid)],
      ["완료 기준","POST 및 PRE/POST 쌍 · 최종 문서와 Replay · 적용되는 글뭉치 감사와 평가"],
      ["제외","검증 실패·미완료를 별도로 표시합니다. 부분 Judge는 RQ2 상태로 유지합니다."]])),
  hosted ? node("section",{class:"panel","data-local-only":""},node("h2",{},"세션별 검증과 제외 사유"),
    p("세션별 표는 공유 스냅샷에 포함하지 않습니다. 위 건수와 각 연구 영역의 검증 상태로 확인하세요.","note"))
  : node("section",{class:"panel"},node("h2",{},"세션별 검증과 제외 사유"),
    table(["세션","실험 · 화면","집단","최초 공개","검증","글뭉치 감사","완료 분류"],report.sessions.map(s=>[
      s.integrity === "AVAILABLE" ? link(s.session,refRoute(s.key)) : s.session,s.experiment+" · "+s.ui,s.arm || "—",
      s.disclosure,badge(s.integrity),s.audit ? s.audit.status : "—",[progressLabel(s.progress),s.reason || (s.judgeError ? "RQ2 결과 검증 실패" : s.judgeReceiptError ? "RQ1 영수증 검증 실패" : s.judgeEnrollmentError ? "RQ1 배정 검증 실패" : "")].filter(Boolean).join(" · ")]))),
  report.source.coder ? node("section",{class:"panel"},node("h2",{},"코더 시트 감사"),
    report.source.coder.error ? p(report.source.coder.error,"notice bad") :
      hosted ? p(`대시보드 검증으로 제외된 코더 행 ${report.source.coder.excludedRows}건 · 세션 ${report.source.coder.excludedSessions}건`) :
      report.source.coder.excluded?.length ? table(["제외 세션","행 수","사유"],
        report.source.coder.excluded.map(entry=>[entry.session,entry.rows,entry.reason])) :
        p("대시보드 검증으로 제외된 코더 행 0건")) : null,
  node("section",{class:"panel"},node("h2",{},"Judge 호출 감사"),
    report.judgeStatuses.length ? table(["모드 · 모델 · 반복 · 상태","호출"],report.judgeStatuses.map(row=>[scores(row.label),String(row.value)]))
      : p("현재 필터에서 확인한 호출 기록이 없습니다.","note")),
  node("section",{class:"panel"},node("h2",{},"계산 근거"),
    list(["PRE–POST는 같은 세션의 공통 문항만 연결합니다.","RQ1은 공개 범위별 첫 배정을 유지하고 완결 쌍과 분모를 구분합니다.",
      "RQ2는 숫자 쌍만 일치도를 계산하고 불확실·해당 없음·실패를 분리합니다.","같은 참가자의 재참여는 고유 참가자 수를 늘리지 않습니다."]))];
}

function chapterTrace(trace,reason) {
  if (!trace || trace.failure || trace.ambiguousSeq !== null) return p(
    trace?.ambiguousSeq ? `Seq ${trace.ambiguousSeq}의 글뭉치 경계를 확인할 수 없습니다. 원본 편집 기록을 확인하세요.` :
      reason || "글뭉치 Replay를 확인할 수 없습니다. 원본 편집 기록을 확인하세요.","note");
  const output = node("div",{class:"replay-text","aria-live":"polite"});
  const selector = node("select",{"aria-label":"글뭉치 Replay 시점"},trace.turns.map((turn,index)=>
    node("option",{value:index},turn.kind === "initial" ? "초기 상태" :
      `${turn.kind === "ai" ? "AI 수락" : "사람 편집"} · Seq ${turn.start_seq}–${turn.end_seq}`)));
  const update = () => {
    const turn = trace.turns[Number(selector.value)];
    output.replaceChildren(...(turn?.parts.map(part=>node("span",{class:part.ai ? "trace-ai" : ""},part.text)) ?? []));
    if (!output.textContent) output.textContent = "초기 상태";
  };
  selector.addEventListener("change",update);
  update();
  return node("details",{},node("summary",{},"글뭉치 누적 Replay"),selector,output);
}

function detail(s) {
  const info = node("section",{class:"panel"},node("h2",{},"세션 "+s.sid),
    dl([["가명",s.member],["실험 · 프로토콜",s.experiment+" · "+s.protocol],["역할 · A/B",s.role+" · "+(s.arm || "—")],
      ["변형",s.variant],["채널",s.channel],["화면 버전",s.ui],["데이터 검증",report.labels[s.integrity]],["완료 분류",progressLabel(s.progress)],["Judge 실행",scores(s.mode)],
      ["Judge 게시",s.publicationEvidence?.published_at ?? (s.publication || "해당 없음")],
      ["RQ2 결과 검증",s.judgeError || "검증 오류 없음"],
      ["RQ1 배정·영수증 검증",s.judgeEnrollmentError || s.judgeReceiptError || "검증 오류 없음"],
      ["최초 표시 SHA-256",s.exposure?.display_sha256 ?? "미기록"],
      ["완료",s.ready ? "POST 완료" : s.reason],["실제 공개",s.exposure ? `${s.exposure.confirmed_at ?? s.exposure.exposed_at ?? s.exposure.shown_at ?? s.exposure.created_at ?? "시각 미기록"} · ${s.exposure.status} · ${s.exposure.mode}` : "확인된 영수증 없음"]]));
  if (s.integrity !== "AVAILABLE") return [info];
  const frames=s.replay ?? [];
  let index=0;
  const frame = node("div",{class:"replay-text","aria-live":"polite"},"초기 문서");
  const label=node("span",{class:"note"},"초기 상태");
  const prev=node("button",{disabled:true,onclick:()=>goto(index-1)},"이전");
  const next=node("button",{disabled:!frames.length,onclick:()=>goto(index+1)},"다음");
  const goto = value => {
    index=Math.min(Math.max(value,0),frames.length);
    const event=frames[index-1];
    label.textContent=event ? `Seq ${event.seq} · ${event.type}` : "초기 상태";
    frame.textContent=event ? event.text : "초기 문서";
    prev.disabled=index === 0;
    next.disabled=index === frames.length;
  };
  return [info,
    node("section",{class:"panel"},node("h2",{},"최종 글과 누적 편집"),node("div",{class:"replay-text"},s.final),
      node("div",{class:"timeline-controls"},prev,next,node("button",{onclick:()=>goto(frames.length)},"마지막"),label),frame),
    node("section",{class:"panel"},node("h2",{},"PRE / POST"),
      table(["단계","자기 기여율","AI 체감 기여율","공동저자","저자 주장","등록 예상","소유감","이유","선택 이유","기타 이유"],[["PRE",s.surveys?.pre?.self_pct,s.surveys?.pre],["POST",s.surveys?.post?.new_pct,s.surveys?.post]]
        .map(([stage,pct,row])=>[stage,pct ?? "—",row?.ai_pct ?? "—",row?.coauthor ?? "—",row?.author_claim ?? "—",row?.registration_guess ?? "—",row?.ownership ?? "—",row?.reason || "—",row?.reason_tags?.join(", ") ?? "—",row?.reason_other ?? "—"]))),
    s.copyright ? copyrightDetail(s) : s.copyrightError ? p(s.copyrightError) : null,
    node("section",{class:"panel"},node("h2",{},"글뭉치 평가 및 판정 근거"),
      (s.chapters ?? []).map((ch,i)=>node("details",{open:i === 0},
        node("summary",{},ch.id+" · 글뭉치 "+(i+1)),p(ch.text),p(ownershipDirection(ch.answer)),
        ch.sha ? p("응답 SHA-256 "+ch.sha,"note") : null,
        chapterTrace(s.chapterReplay?.[ch.id],s.projectionError),
        table(["평가","내용","구성","표현","단어","근거"],
          [["사람",...Object.keys(axes).map(axis=>scores(ch.answer?.ratings?.[axis] ?? "—")),"자기평가 원본"],
          ...(s.judge?.find(row=>row.chapter_id === ch.id)?.calls ?? []).map(call=>[
            `${call.model_id ?? call.model_key} #${call.repeat_index}`, ...Object.keys(axes).map(axis=>scores(call.judgment?.ratings?.[axis] ?? call.status)),
            call.judgment ? list(Object.entries(call.judgment.rationale).map(([axis,reason])=>
              `${axes[axis]} · ${reason.explanation}${reason.quote ? ` · ${reason.evidence_id} “${reason.quote}”` : ""}`)) : scores(call.status)])])))),
    node("section",{class:"panel"},node("h2",{},"원본 기록과 감사"),
      node("details",{},node("summary",{},"이벤트, AI 요청 및 감사 결과"),node("pre",{},JSON.stringify({hashes:s.hashes,events:s.events,requests:s.requests,audit:s.audit,files:s.sources},null,2))))];
}

function copyrightDetail(s) {
  const {analysis, cells, comparison, soloInstructions, formProbes, coderSheets} = s.copyright;
  const coder = new Map(s.coder.map(row=>[row.sentence,row]));
  const unfilled = index => s.coderCoverage && !s.coderCoverage.sentenceIndices.includes(index) ? "행 누락" : "미입력";
  return node("section",{class:"panel"},node("h2",{},"공식 저작권 연구 분석"),
    dl([["기록 당시 분석",s.analysisVersion],["현재 재분석",analysis.schema],["과제 · 루브릭",s.taskVersion+" · "+s.rubricVersion],
      ["잠정 최소–최대",analysis.range ? `${rounded(100*analysis.range.min_ratio)}–${rounded(100*analysis.range.max_ratio)}%` : "분류할 문장 없음"],
      ["K4 힌트",analysis.k4.k4_candidate ? "후보" : "조건 미충족"]]),
    p("연구용 잠정 계산입니다. 코더 판정과 등록 예상은 별도로 기록합니다.","note"),
    s.taskText ? node("details",{},node("summary",{},"기록된 과제 문구"),p(s.taskText),p(s.taskHash || "과제 SHA-256 미기록","note")) : null,
    table(["문장","잠정 분류","수정 근거","코더 1","코더 2"],analysis.sentences.map(row=>[
      row.text,row.category,[...row.edits,...(row.new_in_polish ? ["ai_new_in_polish"] : [])].join(", ") || "—",
      coder.get(row.index)?.coder1 ?? unfilled(row.index),coder.get(row.index)?.coder2 ?? unfilled(row.index),
    ])),
    node("details",{},node("summary",{},"공식 설문 대응과 잠정 비교"),node("pre",{},JSON.stringify({cells,comparison,recordedPostChanges:Object.fromEntries(
      Object.entries(s.surveys?.post ?? {}).filter(([key])=>key.endsWith("_changed_computed") || key==="pct_sum"))},null,2))),
    analysis.solo ? node("details",{},node("summary",{},"AI 단독 초안과 인용 제거 감사"),p(analysis.solo.text),
      node("pre",{},JSON.stringify({overlap:analysis.solo.overlap,subjectiveDifference:cells.solo_difference,
        quoteFilter:soloInstructions[analysis.solo.suggestion_id] ?? "감사 기록 부재",
        formProbe:formProbes[analysis.solo.suggestion_id] ?? "감사 기록 부재"},null,2))) : p("확인된 AI 단독 초안이 없습니다."),
    node("button",{type:"button",onclick:()=>download("copyright-sheet.csv","text/csv;charset=utf-8",coderSheets.sentences)},"공식 코더 입력 시트"),
    node("button",{type:"button",onclick:()=>download("copyright-sessions.csv","text/csv;charset=utf-8",coderSheets.sessions)},"공식 세션 요약 CSV"));
}

function download(name,mime,content) {
  const blob = content instanceof Blob ? content : new Blob([content],{type:mime});
  const url=URL.createObjectURL(blob);
  const a=node("a",{href:url,download:name});
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function saveGraph(chart) {
  const rows=chart.rows.filter(row=>row.value !== null);
  const canvas=node("canvas",{width:1200,height:115+rows.length*34});
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="#f7f9fa";ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle="#16353a";ctx.font="bold 25px sans-serif";ctx.fillText(chart.title,25,41,1140);
  ctx.font="15px sans-serif";ctx.fillText([chart.variables,chart.unit,chart.denominator,chart.version].filter(Boolean).join(" · ")+(report.source.synthetic ? " · 합성 검증 자료" : ""),25,70,1140);
  const max=Math.max(1,...rows.map(row=>Math.abs(row.value)));
  rows.forEach((row,i)=>{
    const y=99+i*34;
    ctx.fillStyle="#264751";ctx.fillText(scores(row.label),25,y,530);ctx.fillText(rounded(row.value),1125,y,60);
    ctx.fillStyle=row.value < 0 ? "#995018" : "#318076";ctx.fillRect(565,y-11,Math.abs(row.value)/max*520,11);
  });
  canvas.toBlob(blob=>{if(blob) download(chart.id+".png","image/png",blob);},"image/png");
}

function exportsFor(kind) {
  const {source,totals,schema,chosen}=report;
  const base={schema,source,totals,cohort:chosen ? JSON.parse(chosen) : null,
    ...(hosted ? {shared:{schema:snapshot.schema,tier:snapshot.tier,built_at:snapshot.built_at,git_sha:snapshot.git_sha,export_anchor:snapshot.export_anchor}} : {})};
  const json=(name,data)=>download(name+".json","application/json",JSON.stringify(data,null,2)+"\n");
  const filtered=locationState().target === "team" ? (report.teamAreas ?? []) : visibleAreas(locationState().query);
  const aggregates=filtered.flatMap(area=>area.charts.flatMap(chart=>chart.rows.filter(row=>row.value !== null && !row.reference)
    .map(row=>({area:area.id,chart:chart.title,label:row.label,value:row.value,unit:chart.unit,denominator:chart.denominator,version:chart.version}))));
  if(kind === "print") return window.print();
  if(kind === "csv"){
    const escape=value=> {
      const raw=String(value);
      const safe=typeof value === "string" && /^[=+@\-\t\r\n]/.test(raw) ? "'"+raw : raw;
      return '"'+safe.replaceAll('"','""')+'"';
    };
    return download("research-analysis.csv","text/csv;charset=utf-8","\ufeff"+
      [["area","chart","label","value","unit","denominator","version","synthetic"],...aggregates.map(row=>[...Object.values(row),source.synthetic])]
        .map(row=>row.map(escape).join(",")).join("\r\n")+"\r\n");
  }
  if(kind === "coverage") return json("research-coverage",{...base,teamAreas:report.teamAreas,areas:report.areas.map(area=>({
    id:area.id,question:area.question,evidence:area.evidence,data:area.data,design:area.design,approval:area.approval,
    validation:area.validation,unresolved:area.missing,source:area.source,
  }))});
  if(kind === "gaps") return json("research-design-gaps",{...base,teamAreas:report.teamAreas,areas:report.areas.map(area=>({
    id:area.id,question:area.question,missing:area.missing,why:area.why,requirements:area.designRequirements,design:area.design,
    approval:area.approval,dependencies:area.dependencies,next:area.next,source:area.source,mappings:area.mappingStatus,
  }))});
  if(kind === "quality" && hosted) return;
  if(kind === "quality") return json("research-data-quality",{...base,sessions:report.sessions,judgeStates:report.judgeStatuses,judgeError:report.judgeError});
  return json("research-summary",{...base,aggregates,rq1:report.rq1});
}
document.querySelectorAll("[data-export]").forEach(button=>button.addEventListener("click",()=>{
  if(report) exportsFor(button.dataset.export);
  document.querySelector(".export-menu").open=false;
}));

function readToken() {
  if (tabOnly) return memoryToken;
  try { return localStorage.getItem(TOKEN_KEY) || memoryToken; } catch { return memoryToken; }
}
function writeToken(token, another = false) {
  memoryToken = token;
  if (another) tabOnly = true;
  if (tabOnly) return;
  try { localStorage.setItem(TOKEN_KEY,token); } catch { /* storage blocked: the token lasts until the tab closes */ }
}
const gates = {
  token:["연구 대시보드 열기","파일럿 접속 토큰을 입력하세요. 토큰은 이 브라우저에만 저장됩니다."],
  unauthorized:["토큰을 확인하세요","토큰이 올바르지 않거나 만료되었습니다. 다시 입력하세요."],
  forbidden:["열람 대상이 아닙니다","이 계정은 연구 대시보드를 볼 수 없습니다. 열람이 필요하면 팀장에게 요청하세요."],
  denied:["접근이 거부되었습니다","이 계정으로는 열 수 없습니다. 팀장에게 문의하세요."],
  empty:["아직 공유된 스냅샷이 없습니다","팀장이 집계 스냅샷을 올리면 이 화면에 표시됩니다."],
  unavailable:["스냅샷을 불러오지 못했습니다","서버가 지금 응답하지 못합니다. 잠시 후 다시 시도하세요."],
  network:["네트워크 오류","서버에 연결하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요."],
  format:["지원하지 않는 스냅샷 형식입니다","페이지를 새로 고쳐도 같으면 팀장에게 알려 주세요."],
};
class GateError extends Error {}
function gate(state, askToken = state === "token" || state === "unauthorized") {
  const [title,text] = gates[state];
  const input = node("input",{type:"password",name:"token",autocomplete:"off",required:true});
  // The account behind the stored token is valid but not allowed here. A second account's
  // token must not replace it: the editor reads the same key.
  const another = state === "forbidden" || state === "denied";
  const open = event => {
    event.preventDefault();
    if (!input.value.trim()) return;
    writeToken(input.value.trim(),another);
    void render();
  };
  return node("section",{class:"panel gate","data-gate":state,role:state === "token" ? null : "alert"},
    node("h1",{},title),p(text,"lead"),
    askToken && (another || tabOnly) ? p("지금 입력하는 토큰은 이 탭에서만 쓰고 저장하지 않습니다. 에디터 로그인(변형 화면의 계정)은 바뀌지 않습니다.","note") : null,
    askToken ? node("form",{onsubmit:open},node("label",{},"접속 토큰",input),node("button",{type:"submit"},"열기"))
      : node("div",{class:"filter-actions"},node("button",{type:"button",onclick:()=>void render()},"다시 시도"),
        state === "forbidden" || state === "denied"
          ? node("button",{type:"button",onclick:()=>main.replaceChildren(gate(state,true))},"다른 토큰으로 열기") : null));
}
async function fetchSnapshot() {
  const token = readToken();
  if (!token) throw new GateError("token");
  // A header value must be visible ASCII; anything else cannot be a token.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new GateError("unauthorized");
  let response;
  try {
    response = await fetch(SNAPSHOT_API,{headers:{Authorization:"Bearer "+token},cache:"no-store"});
  } catch {
    throw new GateError("network");
  }
  if (response.status === 401) throw new GateError("unauthorized");
  if (response.status === 403) {
    const code = await response.json().then(body=>body?.error?.code,()=>null);
    throw new GateError(code === "research_forbidden" ? "forbidden" : "denied");
  }
  if (response.status === 404) throw new GateError("empty");
  if (!response.ok) throw new GateError("unavailable");
  const body = await response.json().catch(()=>null);
  if (body?.schema !== SNAPSHOT_SCHEMA || body.tier !== "aggregate" || !body.labels || !body.reports
    || !Object.hasOwn(body.reports,body.default_stratum)) throw new GateError("format");
  return body;
}
function shareBanner() {
  const built = new Date(snapshot.built_at);
  const when = Number.isNaN(built.getTime()) ? snapshot.built_at
    : new Intl.DateTimeFormat("ko",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Seoul"}).format(built)+" (한국 시간)";
  return node("div",{class:"notice share","data-share":snapshot.tier},node("strong",{},"공유용 집계 스냅샷")," · 생성 ",
    node("time",{datetime:snapshot.built_at},when)," · Export 앵커 ",node("code",{title:snapshot.export_anchor},String(snapshot.export_anchor).slice(0,12)),
    p("참가자·세션별 자료는 들어 있지 않습니다. 원본과 세션 상세는 팀장 PC의 로컬 대시보드에만 있습니다.","note"));
}
async function load(target,query) {
  if (!hosted) return Promise.all([
    fetch("/api/report?"+query).then(checkResponse),
    target === "detail" ? fetch("/api/session?key="+encodeURIComponent(query.get("key") ?? "")).then(checkResponse) : null,
  ]);
  snapshot ??= await fetchSnapshot();
  const wanted = query.get("stratum") ?? "";
  const stratum = wanted && Object.hasOwn(snapshot.reports,wanted) ? wanted : snapshot.default_stratum;
  return [{...snapshot.reports[stratum],labels:snapshot.labels},null];
}

async function render() {
  const id=++loadId;
  const {target,query}=locationState();
  nav.forEach(a=>{
    const key=a.getAttribute("href").slice(1).split("?")[0];
    a.href=route(key,new URLSearchParams([...query].filter(([name])=>!["key","area"].includes(name))));
    a.toggleAttribute("aria-current",false);
    if(key===target || key==="explorer"&&target==="detail" || key==="coverage"&&target==="area") a.setAttribute("aria-current","page");
  });
  try {
    const [result,session]=await load(target,query);
    if(id!==loadId)return;
    report=result;
    document.querySelector("#source-label").textContent=report.source.synthetic ? "합성 Fixture" : report.labels[report.source.integrity];
    const content = target === "coverage" ? coverage(query) : target === "overview" ? overview(query)
      : target === "team" ? team() : target === "audit" ? audit() : target === "explorer" ? explorer()
      : target === "detail" ? (hosted ? [localOnly()] : detail(session))
      : visibleAreas(query,groups[target]).map(researchArea);
    const judgeNotice = target === "disclosure" || target === "compare"
      ? (report.judgeError ? node("div",{class:"notice bad"},report.judgeError) : null) : null;
    main.classList.toggle("research-detail",target === "area");
    main.replaceChildren(...[hosted ? shareBanner() : null,heading(target,query),showFilters(target,query),dataNotice(),judgeNotice,...content].filter(Boolean));
  }catch(error){
    if(id!==loadId)return;
    if(error instanceof GateError) main.replaceChildren(gate(error.message));
    else main.replaceChildren(p(hosted ? "화면을 표시하지 못했습니다. 페이지를 새로 고쳐 주세요."
      : "로컬 자료를 불러오지 못했습니다. 메뉴에서 다른 화면을 선택하거나 서버 연결을 확인하세요.","notice bad"));
  }
}
async function checkResponse(response){
  if(!response.ok)throw Error(String(response.status));
  return response.json();
}
if (hosted) {
  document.querySelector("#mode-label").textContent="파일럿 공유 · 집계 스냅샷";
  document.querySelector("#mode-label").title="화면 버전 "+(document.querySelector('meta[name="dashboard-build"]')?.content ?? "미기록");
  document.querySelector("[data-export=quality]").hidden=true;
  document.querySelector("#export-note").hidden=false;
  main.querySelector("[role=status]").textContent="공유 스냅샷을 불러오는 중입니다.";
}
window.addEventListener("hashchange",()=>{window.scrollTo(0,0);void render();});
void render();

function ownershipDirection(answer) {
  if (!answer || answer.ownership == null) return "소유감 미기록";
  const raw = Number(answer.ownership);
  if (!Number.isInteger(raw) || raw < 1 || raw > 5) return "소유감 검증 필요";
  if (!answer.rubric_version) return `소유감 원점수 ${raw} · 루브릭 방향 미기록`;
  const inverse = answer.rubric_version === "chapter-contribution-ownership-inverse-v2";
  const rawDirection = inverse ? "1=나, 5=AI" : "1=내 글 같지 않음, 5=내 글 같음";
  const normalized = inverse ? 6 - raw : raw;
  return `소유감 원점수 ${answer.ownership} (${rawDirection}) · 분석용 ${normalized} (높을수록 내 글 같음) · ${answer.rubric_version} · ${answer.reason ?? "—"}`;
}
