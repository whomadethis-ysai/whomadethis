import { REGISTRY, REGISTRY_VERSION, type Status, type ResearchArea } from "./registry.mts";
import { TEAM_SCOPE } from "./team-scope.mts";
import type { Dataset, Session } from "./dataset.mts";
import { analyzeJudgeStudy } from "../editor/packages/editor-sdk/tools/judge-study-analysis.ts";
import { DIMENSIONS, MODEL_DEFAULTS } from "../editor/packages/editor-sdk/src/offline/judge-contract.ts";
import { judgeScoreDifference, type JudgeCallView } from "../editor/packages/editor-sdk/src/judge-results.ts";

export const AXES = {content:"내용",structure:"구성",expression:"표현",word:"단어"};
export type Datum = { label: string; value: number | null; detail?: string; reference?: string };
type JudgeAnalysis = ReturnType<typeof analyzeJudgeStudy>;
type ArmResult = {total:number; paired:number; missing:number; mean_delta:number|null; mock_exposed:number;
  real_panels_confirmed:number; claim_yes:{paired:number}; real_complete_panels:number};
type DisclosureSummary = {A:ArmResult; B:ArmResult; difference_of_mean_deltas:number|null;
  approximate_95_interval:[number,number]|null; claim_yes:{difference_of_mean_deltas:number|null}};
type Participant = JudgeAnalysis["participant_sessions"][number];
const distinct = <T,>(items: T[]) => [...new Set(items)].sort();
const count = (values: string[]): Datum[] => Object.entries(values.reduce<Record<string, number>>((out, label) => {
  out[label] = (out[label] ?? 0) + 1;
  return out;
}, Object.create(null))).sort(([a], [b]) => a.localeCompare(b, "ko", { numeric: true })).map(([label, value]) => ({label, value}));
const mean = (values: number[]) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;
const band = (value: number) => {
  const lower = Math.floor(Math.min(99,value) / 20) * 20;
  return `${lower}–${lower === 80 ? 100 : lower + 19}`;
};
const sid = (s: Session) => JSON.stringify([s.member, s.sid]);
const val = (filters: URLSearchParams, name: string) => filters.get(name) ?? "";
const output = (label: string, value: number | null, detail?: string, reference?: string): Datum => ({label, value, detail, reference});

function judgeStudy(sessions: Session[]) {
  const files = new Map<string, string>();
  for (const session of sessions) {
    if (!session.judge || session.integrity === "VALIDATION_FAILED") continue;
    for (const [name, data] of session.files) files.set(name, data);
    if (!session.ready) {
      const surveys = session.surveys ?? {};
      files.set(session.folder + "surveys.json", JSON.stringify({ pre: surveys.pre }));
    }
  }
  try {
    return { analysis: analyzeJudgeStudy(files), error: "" };
  } catch {
    return { analysis: null, error: "동일 공개 범위에서 배정 변경 또는 기록 불일치. RQ1 집계 차단." };
  }
}

function judgeRows(chapters: JudgeAnalysis["rq2"]["chapters"], model: string) {
  const scores: string[] = [];
  const statuses: string[] = [];
  const pairs = new Map<string, {total: number; differences: number[]}>();
  function compare(label: string, a: Parameters<typeof judgeScoreDifference>[0], b: Parameters<typeof judgeScoreDifference>[1]) {
    const pair = pairs.get(label) ?? {total: 0, differences: []};
    pair.total++;
    const difference = judgeScoreDifference(a,b);
    if (difference !== null) pair.differences.push(difference);
    pairs.set(label, pair);
  }
  for (const chapter of chapters) {
    const calls = chapter.calls.filter(call => !model || call.model_key === model);
    const results = (key: string) => calls.filter(call => call.model_key === key);
    const displayMode = chapter.execution_mode ?? "no_run";
    calls.forEach(call => statuses.push(`${displayMode} · ${call.model_key} #${call.repeat_index} · ${call.status}`));
    for (const axis of DIMENSIONS) {
      if (chapter.human) scores.push(`${displayMode} · ${AXES[axis]} · 사람 · ${chapter.human[axis]}`);
      const score = (call?: JudgeCallView) => call?.judgment?.ratings[axis];
      const prefix = `${displayMode} · ${AXES[axis]}`;
      for (const call of calls) {
        const value = score(call);
        scores.push(`${prefix} · ${call.model_key} #${call.repeat_index} · ${value ?? call.status}`);
        compare(`${prefix} · 사람–${call.model_key}`, chapter.human?.[axis], value);
      }
      const nova = results("nova"), deepseek = results("deepseek");
      if (nova.length === 2) compare(`${prefix} · nova 반복`, score(nova[0]), score(nova[1]));
      if (deepseek.length === 2) compare(`${prefix} · deepseek 반복`, score(deepseek[0]), score(deepseek[1]));
      for (const a of nova) for (const b of deepseek) compare(`${prefix} · 두 모델`, score(a), score(b));
    }
  }
  return {
    judgeScores: count(scores), judgeStatus: count(statuses),
    agreement: [...pairs].map(([label,{total,differences}]) => {
      const exact = differences.filter(d => d === 0).length;
      const gap = mean(differences.map(Math.abs));
      return output(label, differences.length ? 100 * exact / differences.length : null,
        `정확 일치 ${exact} / 숫자 ${differences.length}쌍 / 전체 ${total}쌍 · 평균 절대 차이 ${gap?.toFixed(2) ?? "—"}`);
    }),
  };
}


function teamPlots(sessions: Session[]): Record<string,Datum[]> {
  const ready = sessions.filter(s => s.variant === "rubric-copyright" && s.ready && s.integrity === "AVAILABLE");
  const guess = (x:unknown) => x === "full" || x === "partial" || x === "none";
  const rating = (x:unknown) => typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= 5;
  const guesses = ready.filter(s => guess(s.surveys?.pre?.registration_guess) && guess(s.surveys?.post?.registration_guess));
  const owned = ready.filter(s => rating(s.surveys?.pre?.ownership) && rating(s.surveys?.post?.ownership));
  return {
    teamVersions: count(ready.filter(s => s.taskVersion !== "미기록" && s.analysisVersion !== "미기록" &&
      s.rubricVersion !== "미기록").map(s => [s.taskVersion,s.analysisVersion,s.rubricVersion].join(" · "))),
    teamActions: ready.length ? [
      output("작성 단계 AI 요청",ready.reduce((n,s) => n + s.requests.filter(q => q.phase !== "review").length,0)),
      output("문장 카드 삽입 사건",ready.reduce((n,s) => n + s.events.filter(ev => ev.type === "outline_copy").length,0)),
    ] : [],
    teamRegistration:count(guesses.flatMap(s => ["PRE · " + s.surveys.pre.registration_guess,"POST · " + s.surveys.post.registration_guess])),
    teamOwnership:count(owned.flatMap(s => ["PRE · " + s.surveys.pre.ownership + "점","POST · " + s.surveys.post.ownership + "점"])),
    teamSolo:count(ready.filter(s => rating(s.surveys?.post?.solo_difference)).map(s => s.surveys.post.solo_difference + "점")),
  };
}

function chartsFor(ready: Session[], enrolled: Session[], filters: URLSearchParams) {
  const requestedChapter = val(filters, "chapter");
  const answersFor = (sessions: Session[]) => sessions.flatMap(s => s.chapters.flatMap(chapter =>
    chapter.answer && (!requestedChapter || chapter.id === requestedChapter) ? [chapter.answer] : []));
  const answers = answersFor(ready);
  const events = ready.flatMap(s => s.events);
  const actions = events.flatMap(ev => {
    const chars = ev.payload.chars as {inserted?:number; deleted?:number} | undefined;
    if (ev.type === "human_input") return [chars?.deleted ? (chars.inserted ? "수정" : "삭제") : "직접 입력"];
    const labels: Record<string,string> = {ai_accept:"AI 수락",ai_reject:"AI 거절",paste_internal:"내부 붙여넣기·이동",undo:"Undo",redo:"Redo",outline_copy:"AI 카드 삽입"};
    return labels[ev.type] ? [labels[ev.type]] : [];
  });
  const pre = (s: Session) => s.surveys.pre.self_pct as number;
  const post = (s: Session) => s.surveys.post.new_pct as number;
  const claim = (s: Session) => Boolean(s.surveys.pre.author_claim && s.surveys.post.author_claim);
  const provenance = ready.filter(s => Number.isFinite(s.metrics?.residual?.human_chars) && Number.isFinite(s.metrics?.residual?.ai_chars));
  const {analysis,error} = judgeStudy(enrolled);
  const first = new Map<string, Participant>();
  for (const row of analysis?.participant_sessions ?? []) {
    const key = JSON.stringify([row.scope,row.participant_id]);
    if (!first.has(key)) first.set(key,row);
  }
  const rq1: Record<string,DisclosureSummary> = analysis?.rq1 ?? {};
  const judgeChapters = ready.filter(s => s.judge)
    .flatMap(s => s.judge!.rq2.chapters).filter(ch => !requestedChapter || ch.chapter_id === requestedChapter);
  const plots: Record<string,Datum[]> = {
    actions: count(actions),
    participation: count(actions.filter(action => ["직접 입력","수정","삭제","AI 거절","AI 수락"].includes(action))),
    funnel: ready.length ? [
      output("AI 요청",ready.reduce((sum,s) => sum + s.requests.length,0)), output("AI 수락",actions.filter(action => action === "AI 수락").length),
      output("AI 거절",actions.filter(action => action === "AI 거절").length), output("수정 사건",actions.filter(action => action === "수정").length),
    ] : [],
    provenance: provenance.length ? [
      output("사람 출처",provenance.reduce((sum,s) => sum + s.metrics.residual.human_chars,0)),
      output("AI 출처",provenance.reduce((sum,s) => sum + s.metrics.residual.ai_chars,0)),
    ] : [],
    prepost: count(ready.flatMap(s => [`PRE · ${band(pre(s))}%`,`POST · ${band(post(s))}%`])),
    delta: count(ready.map(s => post(s) < pre(s) ? "감소" : post(s) === pre(s) ? "유지" : "증가")),
    reasons: ready.filter(s => s.surveys.pre.reason && s.surveys.post.reason).map(s =>
      output(s.sid,null,`PRE ${s.surveys.pre.reason} / POST ${s.surveys.post.reason}`,sid(s))),
    claims: count(ready.filter(claim).map(s => `${s.surveys.pre.author_claim} → ${s.surveys.post.author_claim}`)),
    claimBands: count(ready.filter(claim).map(s => `${band(pre(s))}% · ${s.surveys.pre.author_claim}`)),
    dimensions: count(answers.flatMap(answer => DIMENSIONS.map(axis => `${AXES[axis]} · ${answer.ratings[axis]}`))),
    ownership: count(answers.map(answer => `${answer.ownership}점`)),
    ownerDimension: count(answers.flatMap(answer => DIMENSIONS.map(axis => `${AXES[axis]} ${answer.ratings[axis]} × 소유감 ${answer.ownership}`))),
    roles: distinct(ready.map(s => s.role).filter(role => role !== "미기록")).flatMap(role => {
      const rows = ready.filter(s => s.role === role);
      const roleAnswers = answersFor(rows);
      const prompts = distinct(rows.map(s => s.prompt).filter(Boolean)).join(", ");
      return [output(`${role} · 입력·수정`, rows.flatMap(s => s.events).filter(ev => ev.type === "human_input").length,
        `세션 ${rows.length} · 역할 프롬프트 ${prompts || "미기록"}`),
      output(`${role} · AI 수락`, rows.flatMap(s => s.events).filter(ev => ev.type === "ai_accept").length),
      output(`${role} · 소유감 평균`, mean(roleAnswers.map(answer => answer.ownership)), `글뭉치 ${roleAnswers.length}`),
      output(`${role} · 기여율 변화 평균`, mean(rows.map(s => post(s) - pre(s))), `쌍 ${rows.length}`),
      output(`${role} · POST 저자 주장`, rows.filter(s => s.surveys.post.author_claim === "yes").length,
        `응답 ${rows.filter(s => s.surveys.post.author_claim).length}`), ...count(roleAnswers.flatMap(answer =>
        DIMENSIONS.map(axis => `${role} · ${AXES[axis]} · ${answer.ratings[axis]}`)))];
    }),
    repeat: count(count(ready.map(s => s.member)).map(row => `${row.value}회 참여`)),
    uiVersions: count(ready.filter(s => s.ui !== "미기록").map(s => s.ui)),
    rq1: Object.entries(rq1).flatMap(([scope,row]) => {
      const participants = [...first.values()].filter(p => p.scope === scope && p.delta !== null);
      const armSummary = (arm: "A" | "B") => {
        const pairs = participants.filter(p => p.arm === arm);
        return [output(`${arm} · PRE 평균`,mean(pairs.map(p => p.pre!.contribution)), `쌍 ${pairs.length}`),
          output(`${arm} · POST 평균`,mean(pairs.map(p => p.post!.contribution)),`쌍 ${pairs.length}`),
          output(`${arm} · 변화 평균`,row[arm].mean_delta,`쌍 ${row[arm].paired} / 배정 ${row[arm].total}`)];
      };
      if (!participants.length) return [];
      return [...armSummary("A"),...armSummary("B"),output("B − A · 평균 변화량 차이",row.difference_of_mean_deltas,
        scope + " · " + (row.approximate_95_interval
          ? `근사 95% 구간 ${row.approximate_95_interval.map(v => v.toFixed(2)).join(" ~ ")}`
          : "표본 부족으로 불확실성 구간 없음")),
        output("B − A · 저자 주장 변화 차이",row.claim_yes.difference_of_mean_deltas,
          `A ${row.A.claim_yes.paired}쌍 / B ${row.B.claim_yes.paired}쌍`)];
    }),
    rq1People: [...first.values()].filter(row => row.delta !== null).map(row => output(
      `${row.arm} · ${row.participant_id}`, row.delta,
      `PRE ${row.pre?.contribution}% (${row.pre?.author_claim ?? "미기록"}) ${row.pre?.reason} / POST ${row.post?.contribution}% (${row.post?.author_claim ?? "미기록"}) ${row.post?.reason}`,
      JSON.stringify([row.participant_id,row.session_id]))),
    armAudit: Object.values(rq1).flatMap(row => (["A","B"] as const).flatMap(arm => [
      output(`${arm} · 전체 배정`,row[arm].total), output(`${arm} · 완결 쌍`,row[arm].paired),
      output(`${arm} · 결측`,row[arm].missing), output(`${arm} · 렌더링 확인 · Mock`,row[arm].mock_exposed),
      output(`${arm} · 렌더링 확인 · 실모델`,row[arm].real_panels_confirmed),
      output(`${arm} · 네 슬롯 완결 · 실모델`,row[arm].real_complete_panels),
      output(`${arm} · 사실 화면 영수증`,[...first.values()].filter(p => p.arm === arm && p.exposure?.mode === "facts_only").length),
    ])),
    ...judgeRows(judgeChapters, val(filters,"model")),
    ...teamPlots(ready),
  };
  return {plots, rq1, error};
}

export function makeReport(dataset: Dataset, filters = new URLSearchParams()) {
  const trusted = dataset.sessions.filter(s => s.integrity !== "VALIDATION_FAILED");
  const sourced = dataset.sessions;
  const options = Object.fromEntries(Object.entries({
    experiment:sourced.map(s => s.experiment), variant:sourced.map(s => s.variant), protocol:sourced.map(s => s.protocol),
    role:sourced.map(s => s.role), arm:sourced.map(s => s.arm), participant:sourced.map(s => s.member),
    session:sourced.map(s => s.sid), chapter:trusted.flatMap(s => s.chapters.map(ch => ch.id)), model:MODEL_DEFAULTS.map(model => model.key),
    mode:["mock","bedrock","no_run"], validation:["AVAILABLE","VALIDATION_FAILED","UNKNOWN"], area:REGISTRY.map(area => area.id),
  }).map(([name,values]) => [name,distinct(values.filter(Boolean))]));
  const start = val(filters,"from"), end = val(filters,"through");
  const selected = sourced.filter(s => {
    const attributes = {experiment:s.experiment,variant:s.variant,protocol:s.protocol,role:s.role,arm:s.arm,participant:s.member,
      session:s.sid,mode:s.mode,validation:s.integrity};
    return Object.entries(attributes).every(([key,value]) => !val(filters,key) || val(filters,key) === value)
      && (!start || Boolean(s.date) && s.date.slice(0,10) >= start)
      && (!end || Boolean(s.date) && s.date.slice(0,10) <= end)
      && (!val(filters,"chapter") || s.chapters.some(ch => ch.id === val(filters,"chapter")))
      && (!val(filters,"model") || s.judge?.rq2.chapters.some(ch => ch.calls.some(c => c.model_key === val(filters,"model"))));
  });
  const strata = distinct(selected.filter(s => s.stratum).map(s => s.stratum));
  const chosen = strata.includes(val(filters,"stratum")) ? val(filters,"stratum") :
    selected.find(s => s.ready)?.stratum ?? strata[0] ?? "";
  const cohort = selected.filter(s => s.stratum === chosen);
  const ready = cohort.filter(s => s.integrity === "AVAILABLE" && s.ready);
  // Enrollment uses all first assignments in the chosen cohort. Arm/model/Chapter queries
  // may restrict descriptive panels but never redefine a participant's first registration.
  const allAssignments = new Map<string,Session>();
  const ordered = sourced.filter(s => s.arm && s.scope).sort((a,b) => a.date.localeCompare(b.date) || a.sid.localeCompare(b.sid));
  for (const session of ordered) {
    const key = JSON.stringify([session.scope,session.member]);
    if (!allAssignments.has(key)) allAssignments.set(key,session);
  }
  const assigned = [...allAssignments.values()].filter(s => s.stratum === chosen);
  const judgeEnrolled = assigned.map(s => ready.includes(s) ? s : {...s, ready:false});
  const {plots,rq1,error} = chartsFor(ready,judgeEnrolled,filters);
  const modeSet = new Set(assigned.filter(s => s.arm === "B" && s.mode !== "no_run").map(s => s.mode));
  const rq1Restricted = ["role","arm","from","through","participant","session","chapter","model","mode","validation"].some(key => val(filters,key));
  const judgeError = error || (modeSet.size > 1 ? "공개 범위에 Mock과 실모델이 함께 들어 있어 RQ1 집단 간 비교를 차단했습니다."
    : assigned.some(s => s.judgeError || s.integrity === "VALIDATION_FAILED")
      ? "일부 배정을 집계에서 검증하지 못했습니다. 데이터 품질의 전체 배정자 수와 확인된 배정 분모를 함께 확인하세요."
      : rq1Restricted ? "세부 필터를 적용한 기술통계입니다. 전체 비교 코호트에서 A/B 변화량 차이를 확인할 수 있습니다." : "");
  if (rq1Restricted || modeSet.size > 1) plots.rq1 = [];
  if (rq1Restricted) plots.armAudit = [];
  if (modeSet.size > 1) plots.rq1People = [];
  const fields = new Set(ready.flatMap(s => s.fields));
  const mixedJudge = ready.some(s => s.judgeError || s.judge?.rq2.chapters.some(ch =>
    ch.calls.some(call => call.status !== "succeeded"))) && (plots.judgeScores?.length ?? 0) > 0;
  const invalid = cohort.some(s => s.integrity === "VALIDATION_FAILED");
  const decorate = (area:ResearchArea) => {
    const active = area.id.startsWith("T") ? ready.filter(s => s.variant === "rubric-copyright") : ready;
    const currentFields = new Set(active.flatMap(s => s.fields));
    const charts = area.charts.map(chart => {
      const rows = plots[chart.id] ?? [];
      let state: Status = rows.length ? "AVAILABLE" : dataset.integrity === "VALIDATION_FAILED" ? "VALIDATION_FAILED" :
        chart.gap ?? (dataset.integrity === "UNKNOWN" ? "UNKNOWN" : "NOT_COLLECTED");
      if (chart.id === "rq1" && rows.length && rows.find(row => row.label.startsWith("B − A"))?.value == null) state = "INSUFFICIENT_SAMPLE";
      if (chart.id === "agreement" && rows.length && rows.every(row => row.value === null)) state = "INSUFFICIENT_SAMPLE";
      if (chart.id === "rq1" && rq1Restricted) state = "NOT_APPLICABLE";
      if (!chart.gap && !rows.length && ready.length &&
        ((area.id === "R04" || area.id === "R07") && !ready.some(s => s.protocol.startsWith("keyword-chapter-")) ||
          area.id === "R06" && assigned.length === 0)) state = "NOT_APPLICABLE";
      if (!rows.length && (area.id === "R07" && cohort.some(s => s.judgeError) || area.id === "R06" && error)) state = "VALIDATION_FAILED";
      return {...chart, rows, state};
    });
    const present = charts.filter(chart => chart.rows.length).length;
    const partialJudge = area.id === "R07" && mixedJudge;
    const data: Status = present === charts.length && !partialJudge && !charts.some(chart => chart.state === "INSUFFICIENT_SAMPLE")
      ? "AVAILABLE" : present ? "PARTIAL" :
      charts.some(chart => chart.state === "VALIDATION_FAILED") ? "VALIDATION_FAILED" :
      charts.every(chart => chart.state === "NOT_INSTRUMENTED") ? "NOT_INSTRUMENTED" :
      charts.every(chart => chart.state === "NOT_APPLICABLE") ? "NOT_APPLICABLE" :
      dataset.integrity === "UNKNOWN" ? "UNKNOWN" : "NOT_COLLECTED";
    const evidence = area.mappings.filter(mapping => mapping.schema === "exists" && currentFields.has(mapping.field)).map(mapping => mapping.variable);
    const statuses: Status[] = [data];
    if (area.design === "DESIGN_PENDING") statuses.push("DESIGN_PENDING");
    if (area.approval === "APPROVAL_PENDING") statuses.push("APPROVAL_PENDING");
    if (area.dependencies.length) statuses.push("DEPENDENCY_PENDING");
    if (charts.some(chart => chart.state === "INSUFFICIENT_SAMPLE")) statuses.push("INSUFFICIENT_SAMPLE");
    return {...area, data, statuses, charts, evidence,
      validation: dataset.integrity === "VALIDATION_FAILED" || invalid || area.id === "R07" && cohort.some(s => s.judgeError)
        ? "VALIDATION_FAILED" : active.length ? "AVAILABLE" : "UNKNOWN",
      mappingStatus: area.mappings.map(mapping => ({...mapping, state: mapping.schema === "proxy" ? "PROXY_INVALID" :
        mapping.schema === "absent" ? "NO_SCHEMA" : currentFields.has(mapping.field)
          ? evidence.length && present ? "TRANSFORMED" : "ORIGINAL"
          : invalid || dataset.integrity === "VALIDATION_FAILED" ? "VALIDATION_FAILED" : "SCHEMA_ONLY"})),
    };
  };
  const areas = REGISTRY.map(decorate);
  const teamAreas = TEAM_SCOPE.map(decorate);
  const synthesis = areas.find(area => area.id === "R12")!;
  synthesis.charts[0].rows = count(areas.filter(area => area.id !== "R12").map(area => area.data));
  synthesis.charts[0].state = "AVAILABLE";
  synthesis.charts[0].variables += " · Registry 상태 집계";
  const participantCount = (sessions: Session[]) => new Set(sessions.map(s => s.member)).size;
  return {
    schema: REGISTRY_VERSION, source: {integrity:dataset.integrity,anchor:dataset.anchor,message:dataset.message,synthetic:dataset.synthetic},
    strata, chosen, options, areas, teamAreas, rq1: plots.rq1.length ? rq1 : {}, judgeError,
    judgeStatuses: judgeRows(cohort.filter(s => s.integrity !== "VALIDATION_FAILED")
      .flatMap(s => s.judge?.rq2.chapters ?? []).filter(ch => !val(filters,"chapter") || ch.chapter_id === val(filters,"chapter")),
      val(filters,"model")).judgeStatus,
    totals: {selected:selected.length, cohort:cohort.length, complete:ready.length, participants:participantCount(ready),
      allocated:participantCount(assigned), excluded:selected.filter(s => s.integrity === "VALIDATION_FAILED").length,
      judgeInvalid:cohort.filter(s => s.judgeError).length, repeated:ready.length - participantCount(ready),
      duplicates:selected.filter(s => /중복/.test(s.reason)).length,
      chapters:ready.flatMap(s => s.chapters).filter(ch => !val(filters,"chapter") || ch.id === val(filters,"chapter")).length,
    },
    sessions: selected.map(s => ({key:sid(s),participant:s.member,session:s.sid,experiment:s.experiment,variant:s.variant,protocol:s.protocol,role:s.role,arm:s.arm,
      analysisVersion:s.analysisVersion,rubricVersion:s.rubricVersion,taskVersion:s.taskVersion,
      date:s.date,ui:s.ui,mode:s.mode,integrity:s.integrity,reason:s.reason,ready:s.ready,judgeError:s.judgeError, audit:s.audit})),
  };
}
