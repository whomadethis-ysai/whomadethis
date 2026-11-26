import { REGISTRY, REGISTRY_VERSION, type Status, type ResearchArea } from "./registry.mts";
import { TEAM_SCOPE } from "./team-scope.mts";
import { validSurveyReason, type Dataset, type Session } from "./dataset.mts";
import { analyzeJudgeStudy } from "../editor/packages/editor-sdk/tools/judge-study-analysis.ts";
import { DIMENSIONS, MODEL_DEFAULTS } from "../editor/packages/editor-sdk/src/offline/judge-contract.ts";
import { isCopyrightVariant } from "../editor/packages/editor-sdk/src/protocols.ts";

import { chapterOwnershipStrength } from "../editor/packages/editor-sdk/src/chapter-review.ts";
import { judgeMeasurementScope, SINGLE_ARM_DISCLOSURE_VERSION } from "../editor/packages/editor-sdk/src/judge-results.ts";

export const AXES = {content:"내용",structure:"구성",expression:"표현",word:"단어"};
export type Datum = { label: string; value: number | null; detail?: string; reference?: string };
type JudgeAnalysis = ReturnType<typeof analyzeJudgeStudy>;
type ArmResult = {total:number; paired:number; missing:number; mean_delta:number|null; mock_exposed:number;
  exposed:number; pre_completed?:number; post_completed?:number; unavailable_exposed?:number;
  mock_scores_exposed?:number; real_panels_confirmed:number; claim_yes:{paired:number}; real_complete_panels:number};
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
const reasonText = (survey: { reason?: string; reason_tags?: string[]; reason_other?: string }) =>
  [survey.reason, survey.reason_tags?.join(", "), survey.reason_other].filter(Boolean).join(" · ");
const sid = (s: Session) => JSON.stringify([s.member, s.sid]);
const val = (filters: URLSearchParams, name: string) => filters.get(name) ?? "";
const output = (label: string, value: number | null, detail?: string, reference?: string): Datum => ({label, value, detail, reference});

function judgeStudy(sessions: Session[], kind: "rq1" | "rq2") {
  const files = new Map<string, string>();
  for (const session of sessions) {
    if (session.integrity === "VALIDATION_FAILED" || !(kind === "rq1" ? session.judgeRQ1 : session.judge)) continue;
    for (const [name, data] of session.files) files.set(name, data);
    const path = session.folder + "judge_disclosure.json";
    const records = kind === "rq1" ? session.judgeRQ1 : {RESULT:JSON.parse(files.get(path)!).RESULT};
    files.set(path,JSON.stringify(records));
    if (!session.ready) {
      const pre = session.surveys?.pre;
      files.set(session.folder + "surveys.json",JSON.stringify(
        pre && validSurveyReason(pre,true) ? {pre} : {},
      ));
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
  for (const chapter of chapters) {
    const calls = chapter.calls.filter(call => !model || call.model_key === model);
    const displayMode = chapter.execution_mode ?? "no_run";
    calls.forEach(call => statuses.push(`${displayMode} · ${call.model_key} #${call.repeat_index} · ${call.status}`));
    for (const axis of DIMENSIONS) {
      if (chapter.human) scores.push(`${displayMode} · ${AXES[axis]} · 사람 · ${chapter.human[axis]}`);
      const prefix = `${displayMode} · ${AXES[axis]}`;
      for (const call of calls) {
        const value = call.judgment?.ratings[axis];
        scores.push(`${prefix} · ${call.model_key} #${call.repeat_index} · ${value ?? call.status}`);
      }
    }
  }
  return {judgeScores: count(scores), judgeStatus: count(statuses)};
}

/**
 * Sessions whose screen asked the AI share, co-author and reason items (contract 2.21.0): the
 * seungwoo-rubric-copyright preview and rubric-copyright from results v9. The earlier
 * rubric-copyright screens (results v1–v8, or no version) never asked them.
 */
export function expectsTeamReasonItems(s: Pick<Session,"variant"|"ui">): boolean {
  if (s.variant === "seungwoo-rubric-copyright") return true;
  const n = /^rubric-copyright-results-v(\d+)$/.exec(s.ui)?.[1];
  return s.variant === "rubric-copyright" && n !== undefined && Number(n) >= 9;
}

function teamPlots(sessions: Session[]): Record<string,Datum[]> {
  const study = sessions.filter(s => isCopyrightVariant(s.variant) && s.protocol === "none" && s.integrity !== "VALIDATION_FAILED");
  const ready = study.filter(s => s.ready);
  const guess = (x:unknown) => x === "full" || x === "partial" || x === "none";
  const rating = (x:unknown) => typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= 5;
  const pct = (x:unknown) => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 100;
  const reviewed = ready.filter(s => s.copyright);
  const withLogs = ready.filter(s => s.hasWritingLogs);
  const guesses = ready.filter(s => guess(s.surveys?.pre?.registration_guess) && guess(s.surveys?.post?.registration_guess));
  const owned = ready.filter(s => rating(s.surveys?.pre?.ownership) && rating(s.surveys?.post?.ownership));
  const pair = (field:string,valid:(x:unknown)=>boolean) => ready.filter(s =>
    valid(s.surveys.pre[field]) && valid(s.surveys.post[field]));
  const ai = pair("ai_pct",pct), coauthor = pair("coauthor",rating);
  const solo = reviewed.filter(s => s.soloDraft);
  const sum = (rows:Session[], fn:(s:Session)=>number) => rows.reduce((n,s)=>n+fn(s),0);
  const version = (s:Session) => `기록 ${s.analysisVersion} · 재분석 ${s.copyright?.analysis.schema ?? "없음"}`;
  const valid = `공식 분석 ${reviewed.length} / 완료 ${ready.length}건`;
  return {
    teamVersions: count(study.map(s => [s.variant,s.channel,s.experiment,s.protocol,s.ui,s.taskVersion,version(s),s.rubricVersion].join(" · "))),
    teamActions: withLogs.length ? [
      output("작성 단계 AI 요청",sum(withLogs,s=>s.requests.filter(q=>q.phase !== "review").length),`로그 ${withLogs.length} / 완료 ${ready.length}건`),
      output("평가 단계 AI 요청",sum(withLogs,s=>s.requests.filter(q=>q.phase === "review").length)),
      output("문장 카드 삽입 사건",sum(withLogs,s=>s.events.filter(ev=>ev.type==="outline_copy").length)),
      output("제안 수락 사건",sum(withLogs,s=>s.events.filter(ev=>ev.type==="ai_accept").length)),
      output("직접 수정·삭제 사건",sum(withLogs,s=>s.events.filter(ev=>
        ev.type==="human_input" && Number(ev.payload.chars?.deleted)>0).length)),
      ...(reviewed.length ? [
        output("참가자가 작성한 자유 지시 · 카드",sum(reviewed,s=>s.copyright!.analysis.prompts.panel),valid),
        output("참가자가 작성한 자유 지시 · 다듬기",sum(reviewed,s=>s.copyright!.analysis.prompts.replace),valid),
        output("AI 문장 삭제 분류",sum(reviewed,s=>s.copyright!.analysis.sentences.filter(row=>row.edits.includes("deleted")).length),valid),
      ] : []),
    ] : [],
    teamSurveyCoverage: ready.length ? [
      output("검증된 완료 세션",ready.length),
      output("등록 예상 유효 응답쌍",guesses.length), output("등록 예상 쌍 결측",ready.length-guesses.length),
      output("소유감 유효 응답쌍",owned.length), output("소유감 쌍 결측",ready.length-owned.length),
      ...(ready.some(expectsTeamReasonItems) || ai.length || coauthor.length ? [
        output("AI 기여율 유효 응답쌍",ai.length),output("AI 기여율 쌍 결측",ready.length-ai.length),
        output("공동저자 유효 응답쌍",coauthor.length),output("공동저자 쌍 결측",ready.length-coauthor.length),
      ] : []),
    ] : [],
    teamRegistration:count(guesses.flatMap(s=>["PRE · "+s.surveys.pre.registration_guess,"POST · "+s.surveys.post.registration_guess])),
    teamOwnership:count(owned.flatMap(s=>["PRE · "+s.surveys.pre.ownership+"점","POST · "+s.surveys.post.ownership+"점"])),
    teamAiShare:count(ai.flatMap(s=>[`PRE · ${band(s.surveys.pre.ai_pct)}%`,`POST · ${band(s.surveys.post.ai_pct)}%`])),
    teamCoauthor:count(coauthor.flatMap(s=>[`PRE · ${s.surveys.pre.coauthor}점`,`POST · ${s.surveys.post.coauthor}점`])),
    teamReasons:count(ready.flatMap(s=>["pre","post"].flatMap(stage=>
      (s.surveys[stage]?.reason_tags ?? []).map((tag:string)=>`${stage.toUpperCase()} · ${tag}`)))),
    teamGuide: [
      ...(["min_ratio","max_ratio"] as const).flatMap((key,i)=>{
        const ranges=reviewed.flatMap(s=>s.copyright!.analysis.range ? [100*s.copyright!.analysis.range![key]] : []);
        return ranges.length ? [output(i===0?"잠정 최소 평균":"잠정 최대 평균",mean(ranges),`${ranges.length}세션 · ${valid}`)] : [];
      }),
      ...reviewed.flatMap(s=>{
        const {analysis}=s.copyright!;
        return analysis.range ? [
          output(`${s.sid} · 최소`,100*analysis.range.min_ratio,`${version(s)} · ${analysis.total}문장`,sid(s)),
          output(`${s.sid} · 최대`,100*analysis.range.max_ratio,`${version(s)} · ${analysis.total}문장`,sid(s)),
        ] : [];
      }),
    ],
    teamSentences: reviewed.length ? [
      ...(["human","ai_verbatim","ai_edited","human_polished"] as const).map(category=>
        output(category,sum(reviewed,s=>s.copyright!.analysis.counts[category]),valid)),
      output("다듬기에서 새로 생성된 AI 문장",sum(reviewed,s=>s.copyright!.analysis.sentences.filter(row=>row.new_in_polish).length),valid),
      output("K4 후보 힌트",reviewed.filter(s=>s.copyright!.analysis.k4.k4_candidate).length,valid),
    ] : [],
    teamCoder: count(reviewed.flatMap(s=>s.coder.flatMap(row=>[
      ...(row.coder1 ? [`코더 1 · ${row.coder1}`] : []),
      ...(row.coder2 ? [`코더 2 · ${row.coder2}`] : []),
    ]))),
    teamSolo:count(solo.filter(s=>rating(s.surveys?.post?.solo_difference)).map(s=>s.surveys.post.solo_difference+"점")),
    teamOverlap:[
      ...(["char3_jaccard","lcs_ratio","lcs_chars"] as const).flatMap(key=>solo.length
        ? [output(key+" 평균",mean(solo.map(s=>s.copyright!.analysis.solo!.overlap[key])),`${solo.length} / ${ready.length}세션 · ${solo[0].copyright!.analysis.solo!.overlap.method}`)] : []),
      ...solo.flatMap(s=>{
        const {overlap,suggestion_id}=s.copyright!.analysis.solo!;
        const filter=s.copyright!.sheet.soloInstructions[suggestion_id];
        const detail=`${overlap.method} · ${version(s)} · ${filter ? filter.filter+" (인용 "+filter.quoted+", 제외 "+filter.dropped+")" : "인용 제거 감사 기록 부재"}`;
        return [output(`${s.sid} · 3-gram Jaccard`,overlap.char3_jaccard,detail,sid(s)),
          output(`${s.sid} · 최장 공통 부분 문자열 비율`,overlap.lcs_ratio,detail,sid(s)),
          output(`${s.sid} · 최장 공통 부분 문자열 길이`,overlap.lcs_chars,detail,sid(s))];
      }),
    ],
  };
}

function chartsFor(ready: Session[], enrolled: Session[], cohort: Session[], filters: URLSearchParams) {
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
  const {analysis,error} = judgeStudy(enrolled,"rq1");
  const first = new Map<string, Participant>();
  for (const row of analysis?.participant_sessions ?? []) {
    const key = JSON.stringify([row.scope,row.participant_id]);
    if (!first.has(key)) first.set(key,row);
  }
  const rq1: Record<string,DisclosureSummary> = analysis?.rq1 ?? {};
  const modesByScope = new Map<string, Set<unknown>>();
  for (const session of enrolled) {
    if (!session.scope || session.arm !== "B" || session.disclosure !== "available") continue;
    const scope = judgeMeasurementScope(session.scope, session.ui);
    const modes = modesByScope.get(scope) ?? new Set<unknown>();
    modes.add(session.judgeExposure?.mode);
    modesByScope.set(scope, modes);
  }
  const mixedModes = new Set([...modesByScope].filter(([,modes]) => modes.size > 1).map(([scope]) => scope));
  const scopeLabel = (scope: string, label: string) =>
    Object.keys(rq1).length > 1 ? `${label} · ${scope}` : label;
  const officialRq2 = judgeStudy(ready,"rq2").analysis?.rq2;
  const judgeChapters = officialRq2?.chapters.filter(ch => !requestedChapter || ch.chapter_id === requestedChapter) ?? [];
  const model = val(filters,"model");
  const pairs = {nova_repeat:"nova 반복",deepseek_repeat:"deepseek 반복",between_models:"두 모델",human_nova:"사람–nova",human_deepseek:"사람–deepseek"};
  const agreement = requestedChapter ? [] : Object.entries(officialRq2?.agreement ?? {}).flatMap(([label,row]) => {
    const parts = label.split("/");
    const [mode,axis,comparison] = parts.slice(-3);
    return model && !comparison.includes(model) ? [] : [
      output(`${mode} · ${AXES[axis]} · ${pairs[comparison]}`,row.numeric_pairs ? 100*row.exact_matches/row.numeric_pairs : null,
        `정확 일치 ${row.exact_matches} / 숫자 ${row.numeric_pairs}쌍 / 전체 ${row.total_pairs}쌍 · 평균 절대 차이 ${row.mean_absolute_difference?.toFixed(2) ?? "—"}`),
    ];
  });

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
    reasons: ready.filter(s => reasonText(s.surveys.pre) || reasonText(s.surveys.post)).map(s =>
      output(s.sid,null,`PRE ${reasonText(s.surveys.pre) || "—"} / POST ${reasonText(s.surveys.post) || "—"}`,sid(s))),
    claims: count(ready.filter(claim).map(s => `${s.surveys.pre.author_claim} → ${s.surveys.post.author_claim}`)),
    claimBands: count(ready.filter(claim).map(s => `${band(pre(s))}% · ${s.surveys.pre.author_claim}`)),
    dimensions: count(answers.flatMap(answer => DIMENSIONS.map(axis => `${AXES[axis]} · ${answer.ratings[axis]}`))),
    ownership: count(answers.map(answer => `${chapterOwnershipStrength(answer)}점`)),
    ownerDimension: count(answers.flatMap(answer => DIMENSIONS.map(axis => `${AXES[axis]} ${answer.ratings[axis]} × 소유감 ${chapterOwnershipStrength(answer)}`))),
    roles: distinct(ready.map(s => s.role).filter(role => role !== "미기록")).flatMap(role => {
      const rows = ready.filter(s => s.role === role);
      const roleAnswers = answersFor(rows);
      const prompts = distinct(rows.map(s => s.prompt).filter(Boolean)).join(", ");
      return [output(`${role} · 입력·수정`, rows.flatMap(s => s.events).filter(ev => ev.type === "human_input").length,
        `세션 ${rows.length} · 역할 프롬프트 ${prompts || "미기록"}`),
      output(`${role} · AI 수락`, rows.flatMap(s => s.events).filter(ev => ev.type === "ai_accept").length),
      output(`${role} · 소유감 평균`, mean(roleAnswers.map(chapterOwnershipStrength)), `글뭉치 ${roleAnswers.length}`),
      output(`${role} · 기여율 변화 평균`, mean(rows.map(s => post(s) - pre(s))), `쌍 ${rows.length}`),
      output(`${role} · POST 저자 주장`, rows.filter(s => s.surveys.post.author_claim === "yes").length,
        `응답 ${rows.filter(s => s.surveys.post.author_claim).length}`), ...count(roleAnswers.flatMap(answer =>
        DIMENSIONS.map(axis => `${role} · ${AXES[axis]} · ${answer.ratings[axis]}`)))];
    }),
    repeat: count(count(ready.map(s => s.member)).map(row => `${row.value}회 참여`)),
    uiVersions: count(ready.filter(s => s.ui !== "미기록").map(s => s.ui)),
    rq1: Object.entries(rq1).flatMap(([scope,row]) => {
      if (scope.startsWith(SINGLE_ARM_DISCLOSURE_VERSION + "#") || mixedModes.has(scope)) return [];
      const participants = [...first.values()].filter(p => p.scope === scope && p.delta !== null);
      const armSummary = (arm: "A" | "B") => {
        const pairs = participants.filter(p => p.arm === arm);
        return [output(scopeLabel(scope,`${arm} · PRE 평균`),mean(pairs.map(p => p.pre!.contribution)), `쌍 ${pairs.length}`),
          output(scopeLabel(scope,`${arm} · POST 평균`),mean(pairs.map(p => p.post!.contribution)),`쌍 ${pairs.length}`),
          output(scopeLabel(scope,`${arm} · 변화 평균`),row[arm].mean_delta,`쌍 ${row[arm].paired} / 배정 ${row[arm].total}`)];
      };
      return [...armSummary("A"),...armSummary("B"),output(scopeLabel(scope,"B − A · 평균 변화량 차이"),row.difference_of_mean_deltas,
        scope + " · " + (row.approximate_95_interval
          ? `근사 95% 구간 ${row.approximate_95_interval.map(v => v.toFixed(2)).join(" ~ ")}`
          : !row.A.paired || !row.B.paired ? `유효 완료쌍 부족 (A ${row.A.paired} / B ${row.B.paired})`
            : "표본 부족으로 불확실성 구간 없음")),
        output(scopeLabel(scope,"B − A · 저자 주장 변화 차이"),row.claim_yes.difference_of_mean_deltas,
          `A ${row.A.claim_yes.paired}쌍 / B ${row.B.claim_yes.paired}쌍`)];
    }),
    rq1People: [...first.values()].filter(row => row.delta !== null && !mixedModes.has(row.scope)).map(row => output(
      `${row.arm} · ${row.participant_id}`, row.delta,
      `PRE ${row.pre?.contribution}% (${row.pre?.author_claim ?? "미기록"}) ${row.pre?.reason} / POST ${row.post?.contribution}% (${row.post?.author_claim ?? "미기록"}) ${row.post?.reason}`,
      JSON.stringify([row.participant_id,row.session_id]))),
    armAudit: Object.entries(rq1).flatMap(([scope,row]) => (["A","B"] as const).flatMap(arm => [
      output(scopeLabel(scope,`${arm} · 전체 배정`),row[arm].total),
      output(scopeLabel(scope,`${arm} · PRE 완료`),row[arm].pre_completed ?? null),
      output(scopeLabel(scope,`${arm} · POST 완료`),row[arm].post_completed ?? null),
      output(scopeLabel(scope,`${arm} · 완결 쌍`),row[arm].paired),
      output(scopeLabel(scope,`${arm} · 쌍 결측`),row[arm].missing),
      output(scopeLabel(scope,`${arm} · POST 미완료`),row[arm].post_completed === undefined ? null : row[arm].total - row[arm].post_completed),
      output(scopeLabel(scope,`${arm} · 평가 없음 공개 영수증`),row[arm].unavailable_exposed ?? null),
      output(scopeLabel(scope,`${arm} · 렌더링 확인 · Mock`),row[arm].mock_exposed),
      output(scopeLabel(scope,`${arm} · 숫자 점수 공개 · Mock`),row[arm].mock_scores_exposed ?? null),
      output(scopeLabel(scope,`${arm} · 렌더링 확인 · 실모델`),row[arm].real_panels_confirmed),
      output(scopeLabel(scope,`${arm} · 숫자 점수 공개 · 실모델`),row[arm].mock_scores_exposed === undefined ? null : row[arm].exposed),
      output(scopeLabel(scope,`${arm} · 네 슬롯 완결 · 실모델`),row[arm].real_complete_panels),
      output(scopeLabel(scope,`${arm} · 사실 화면 영수증`),[...first.values()].filter(p => p.scope === scope && p.arm === arm && p.exposure?.mode === "facts_only").length),
    ])),
    ...judgeRows(judgeChapters, model),
    agreement,
    ...teamPlots(cohort),
  };
  return {plots, rq1, error, mixedModes};
}

export function makeReport(dataset: Dataset, filters = new URLSearchParams()) {
  const trusted = dataset.sessions.filter(s => s.integrity !== "VALIDATION_FAILED");
  const sourced = dataset.sessions;
  const options = Object.fromEntries(Object.entries({
    experiment:sourced.map(s => s.experiment), variant:sourced.map(s => s.variant), protocol:sourced.map(s => s.protocol),
    role:sourced.map(s => s.role), arm:sourced.map(s => s.arm), participant:sourced.map(s => s.member),
    session:sourced.map(s => s.sid), chapter:trusted.flatMap(s => s.chapters.map(ch => ch.id)), model:MODEL_DEFAULTS.map(model => model.key),
    mode:["mock","bedrock","no_run","unverified"], validation:["AVAILABLE","VALIDATION_FAILED","UNKNOWN"], area:REGISTRY.map(area => area.id),
    disclosure:sourced.map(s=>s.disclosure), progress:sourced.map(s=>s.progress),
  }).map(([name,values]) => [name,distinct(values.filter(Boolean))]));
  const start = val(filters,"from"), end = val(filters,"through");
  const selected = sourced.filter(s => {
    const attributes = {experiment:s.experiment,variant:s.variant,protocol:s.protocol,role:s.role,arm:s.arm,participant:s.member,
      session:s.sid,mode:s.mode,validation:s.integrity,disclosure:s.disclosure,progress:s.progress};
    return Object.entries(attributes).every(([key,value]) => !val(filters,key) || val(filters,key) === value)
      && (!start || Boolean(s.date) && s.date.slice(0,10) >= start)
      && (!end || Boolean(s.date) && s.date.slice(0,10) <= end)
      && (!val(filters,"chapter") || s.chapters.some(ch => ch.id === val(filters,"chapter")))
      && (!val(filters,"model") || s.judge?.rq2.chapters.some(ch => ch.calls.some(c => c.model_key === val(filters,"model"))));
  });
  const strata = distinct(selected.filter(s => s.stratum).map(s => s.stratum));
  // Test accounts' sessions (META is_test) form their own cohorts and are never the default one.
  const chosen = strata.includes(val(filters,"stratum")) ? val(filters,"stratum") :
    selected.find(s => s.ready && !s.isTest)?.stratum ?? selected.find(s => s.stratum && !s.isTest)?.stratum ??
    selected.find(s => s.ready)?.stratum ?? strata[0] ?? "";
  const cohort = selected.filter(s => s.stratum === chosen);
  const ready = cohort.filter(s => s.integrity === "AVAILABLE" && s.ready);
  // Enrollment uses all first assignments in the chosen cohort. Arm/model/Chapter queries
  // may restrict descriptive panels but never redefine a participant's first registration.
  const allAssignments = new Map<string,Session>();
  const ordered = sourced.filter(s => s.arm && s.scope).sort((a,b) => a.date.localeCompare(b.date) || a.sid.localeCompare(b.sid));
  for (const session of ordered) {
    const key = JSON.stringify([judgeMeasurementScope(session.scope, session.ui),session.member]);
    if (!allAssignments.has(key)) allAssignments.set(key,session);
  }
  const assigned = [...allAssignments.values()].filter(s => s.stratum === chosen);
  const judgeEnrolled = assigned.map(s => ready.includes(s) ? s : {...s, ready:false});
  const {plots,rq1,error,mixedModes} = chartsFor(ready,judgeEnrolled,cohort,filters);
  const scopes = Object.keys(rq1);
  const hasSingleArm = scopes.some(scope => scope.startsWith(SINGLE_ARM_DISCLOSURE_VERSION + "#"));
  const singleArm = scopes.length > 0 && scopes.every(scope => scope.startsWith(SINGLE_ARM_DISCLOSURE_VERSION + "#"));
  const rq1Restricted = ["role","arm","from","through","participant","session","chapter","model","mode","validation","disclosure","progress"].some(key => val(filters,key));
  const judgeError = error || (singleArm ? "B 단일군의 PRE/POST는 기술통계로 확인할 수 있습니다. 집단 간 효과 비교는 적용되지 않습니다." : mixedModes.size ? "Mock과 실모델이 함께 들어 있는 공개 범위에서 집단 간 비교를 차단했습니다."
    : assigned.some(s => !s.judgeRQ1 || s.integrity === "VALIDATION_FAILED")
      ? "일부 배정을 집계에서 검증하지 못했습니다. 데이터 품질의 전체 배정자 수와 확인된 배정 분모를 함께 확인하세요."
      : assigned.some(s=>s.judgeReceiptError)
        ? "검증에 실패한 최초 영수증은 공개 분모에서 제외했습니다. 유효한 배정과 PRE/POST는 유지합니다."
        : rq1Restricted ? "세부 필터를 적용한 기술통계입니다. 전체 비교 코호트에서 A/B 변화량 차이를 확인할 수 있습니다."
          : hasSingleArm ? "B 단일군은 해당 범위의 기술통계로만 집계했습니다." : "");
  if (rq1Restricted) { plots.rq1 = []; plots.armAudit = []; }
  const mixedJudge = ready.some(s => s.judgeError || s.judge?.rq2.chapters.some(ch =>
    ch.calls.some(call => call.status !== "succeeded"))) && (plots.judgeScores?.length ?? 0) > 0;
  const invalid = cohort.some(s => s.integrity === "VALIDATION_FAILED");
  const judgeInvalid = cohort.filter(s => s.judgeError).length;
  const decorate = (area:ResearchArea) => {
    const active = area.id.startsWith("T") ? ready.filter(s => isCopyrightVariant(s.variant)) : ready;
    const coderCoverage = active.flatMap(s=>s.coderCoverage ? [s.coderCoverage] : []);
    const coderMissing = coderCoverage.reduce((n,row)=>n+row.expected-row.supplied,0);
    const coderBlank = coderCoverage.reduce((n,row)=>n+row.unfilled,0);
    const currentFields = new Set(active.flatMap(s => s.coder.length ? [...s.fields,"coder"] : s.fields));
    const charts = area.charts.map(chart => {
      const rows = plots[chart.id] ?? [];
      let state: Status = rows.length ? "AVAILABLE" : dataset.integrity === "VALIDATION_FAILED" ? "VALIDATION_FAILED" :
        chart.gap ?? (dataset.integrity === "UNKNOWN" ? "UNKNOWN" : "NOT_COLLECTED");
      if (chart.id === "rq1" && rows.length && !rows.some(row => row.label.startsWith("B − A · 평균 변화량 차이") && row.value !== null)) state = "INSUFFICIENT_SAMPLE";
      if (chart.id === "agreement" && rows.length && rows.every(row => row.value === null)) state = "INSUFFICIENT_SAMPLE";
      if (chart.id === "rq1" && (singleArm || rq1Restricted) || chart.id === "agreement" && val(filters,"chapter")) state = "NOT_APPLICABLE";
      if (area.id.startsWith("T") && ready.length && !active.length) state = "NOT_APPLICABLE";
      if (chart.id === "teamCoder" && dataset.coder?.error) state = "VALIDATION_FAILED";
      if (["teamAiShare","teamCoauthor","teamReasons"].includes(chart.id) && !rows.length &&
        active.length && !active.some(expectsTeamReasonItems)) state = "NOT_APPLICABLE";
      if (!rows.length && ["teamGuide","teamSentences","teamOverlap"].includes(chart.id) && active.some(s=>s.copyrightError)) state = "VALIDATION_FAILED";
      if (!chart.gap && !rows.length && ready.length &&
        ((area.id === "R04" || area.id === "R07") && !ready.some(s => s.protocol.startsWith("keyword-chapter-")) ||
          area.id === "R07" && cohort.every(s=>s.disclosure==="not_applicable") ||
          area.id === "R06" && assigned.length === 0)) state = "NOT_APPLICABLE";
      if (!rows.length && (area.id === "R07" && judgeInvalid > 0 || area.id === "R06" && error)) state = "VALIDATION_FAILED";
      const denominator = chart.id === "teamVersions" ? `검증 실패 제외 ${cohort.filter(s=>isCopyrightVariant(s.variant) && s.integrity!=="VALIDATION_FAILED").length}세션`
        : chart.id === "teamCoder" ? `실제 입력 ${active.flatMap(s=>s.coder).length}문장 / 공식 분석 ${active.reduce((count,s)=>count+(s.copyright?.analysis.total ?? 0),0)}문장${dataset.coder && !dataset.coder.error ? ` · 누락 ${coderMissing}행 · 미입력 ${coderBlank}행` : ""}`
        : area.id.startsWith("T") ? `검증된 완료 세션 ${active.length}건`
        : area.id === "R06" ? `최초 배정 ${assigned.length}명`
        : chart.unit === "글뭉치" ? `평가 글뭉치 ${active.flatMap(s=>s.chapters).filter(ch=>ch.answer).length}개`
        : `검증된 완료 세션 ${active.length}건`;
      return {...chart, rows, state, denominator,
        missingReason: chart.id === "rq1" && singleArm ? "기계평가 공개에 동의한 B 단일군에는 비교 집단이 없습니다." :
        chart.id === "rq1" && state === "INSUFFICIENT_SAMPLE" ? "공개 범위별로 양 군의 유효한 PRE/POST 완료쌍이 필요합니다." : chart.id === "teamCoder" ? dataset.coder?.error ||
          (dataset.coder ? "선택 코호트의 코더 입력 셀 부재" : "공식 시트의 코더 입력 코드 부재") : "",
        version:area.id.startsWith("T") ? distinct(active.map(s=>s.copyright?.analysis.schema ?? s.analysisVersion)).join(", ")
          : area.id==="R06" || area.id==="R07" ? "chapter-judge-disclosure-analysis-v1" : REGISTRY_VERSION};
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
    if (area.id === "R07" && judgeInvalid > 0 && data !== "VALIDATION_FAILED") statuses.push("VALIDATION_FAILED");
    if (area.design === "DESIGN_PENDING") statuses.push("DESIGN_PENDING");
    if (area.approval === "APPROVAL_PENDING") statuses.push("APPROVAL_PENDING");
    if (area.dependencies.length) statuses.push("DEPENDENCY_PENDING");
    if (charts.some(chart => chart.state === "INSUFFICIENT_SAMPLE")) statuses.push("INSUFFICIENT_SAMPLE");
    return {...area, data, statuses, charts, evidence,
      validation: dataset.integrity === "VALIDATION_FAILED" || invalid || area.id === "R07" && judgeInvalid > 0 ||
        area.id === "R06" && assigned.some(s=>s.judgeEnrollmentError || s.judgeReceiptError)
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
    schema: REGISTRY_VERSION, source: {integrity:dataset.integrity,anchor:dataset.anchor,message:dataset.message,synthetic:dataset.synthetic,coder:dataset.coder},
    strata, chosen, options, areas, teamAreas, rq1: rq1Restricted ? {} : Object.fromEntries(Object.entries(rq1).filter(([scope]) => !mixedModes.has(scope))), judgeError,
    judgeStatuses: judgeRows(cohort.filter(s => s.integrity !== "VALIDATION_FAILED")
      .flatMap(s => s.judge?.rq2.chapters ?? []).filter(ch => !val(filters,"chapter") || ch.chapter_id === val(filters,"chapter")),
      val(filters,"model")).judgeStatus,
    totals: {selected:selected.length, cohort:cohort.length, complete:ready.length, participants:participantCount(ready),
      allocated:participantCount(assigned),
      judgeRepeatSessions:cohort.filter(s=>s.arm && s.scope && allAssignments.get(JSON.stringify([judgeMeasurementScope(s.scope, s.ui),s.member])) !== s).length,
      excluded:selected.filter(s => s.integrity === "VALIDATION_FAILED").length,
      judgeInvalid,
      judgeReceiptInvalid:cohort.filter(s=>s.judgeReceiptError).length,
      judgeEnrollmentInvalid:cohort.filter(s=>s.judgeEnrollmentError).length, repeated:ready.length - participantCount(ready),
      duplicates:selected.filter(s => /중복/.test(s.reason)).length,
      test:selected.filter(s => s.isTest).length,
      chapters:ready.flatMap(s => s.chapters).filter(ch => !val(filters,"chapter") || ch.id === val(filters,"chapter")).length,
    },
    sessions: selected.map(s => ({key:sid(s),participant:s.member,session:s.sid,experiment:s.experiment,variant:s.variant,protocol:s.protocol,role:s.role,arm:s.arm,
      analysisVersion:s.analysisVersion,rubricVersion:s.rubricVersion,taskVersion:s.taskVersion,
      date:s.date,ui:s.ui,channel:s.channel,currentAnalysis:s.copyright?.analysis.schema??null,mode:s.mode,progress:s.progress,disclosure:s.disclosure,publication:s.publication,integrity:s.integrity,reason:s.reason,ready:s.ready,test:s.isTest,judgeError:s.judgeError, judgeReceiptError:s.judgeReceiptError, judgeEnrollmentError:s.judgeEnrollmentError, audit:s.audit})),
  };
}
