import { chapterOwnershipStrength, storedChapterRubric } from "../src/chapter-review";
import {mkdirSync, realpathSync, writeFileSync} from "node:fs";
import {dirname, join, resolve, sep} from "node:path";
import {pathToFileURL} from "node:url";
import {privateOutputPath} from "./private-output";
import {parseArgs} from "node:util";
import {chapterEvidence} from "../src/chapter-analysis";
import {sha256Json, sha256Text} from "../src/hash";
import {agreement, comparisonRow, cumulative, numeric, scoreSvg, type Ratings} from "../src/offline/chapter-report";
import {DIMENSIONS, type Rating} from "../src/offline/judge-contract";
import {packetsFromVerifiedFiles, readVerifiedExport} from "./chapter-packet-export";
import {loadJudgeRun} from "./chapter-report-input";

const version = "chapter-research-report-v1";
const modelNames = ["Human", "Amazon Nova 2 Lite", "DeepSeek V3.2"];
const repeatNames = ["Human", "Nova R1", "Nova R2", "DeepSeek R1", "DeepSeek R2"];
const slots = [["nova", 1], ["nova", 2], ["deepseek", 1], ["deepseek", 2]] as const;
const rating = (v: unknown): v is Rating => numeric(v) || v === "uncertain" || v === "not_applicable";
const diff = (a: number | null, b: number | null) => a === null || b === null ? null : a - b;
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const read = (files: ReadonlyMap<string, string>, name: string) => {
  const text = files.get(name);
  if (text === undefined) throw Error("missing verified session file");
  return JSON.parse(text);
};
function csv(rows: object[], headers = Object.keys(rows[0] ?? {})) {
  const cell = (value: unknown) => {
    let text = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (typeof value === "string" && /^[\s]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return [headers, ...rows.map(row => headers.map(h => (row as Record<string, unknown>)[h]))]
    .map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
const md = (v: unknown) => String(v ?? "—").replace(/[&<>]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]!))
  .replace(/[\\|`!*_[\]()]/g, c => "\\" + c).replace(/[\r\n]+/g, " ");
const table = (headers: string[], rows: unknown[][]) => [headers, headers.map(() => "---"), ...rows]
  .map(row => "| " + row.map(md).join(" | ") + " |").join("\n");

export function buildResearchReport(config: {exportDir: string; exportHash: string; judgeRun: string; output: string; now?: () => string;
  python?: string}) {
  const out = privateOutputPath(config.output);
  if ([config.exportDir, config.judgeRun].map(p => realpathSync(p)).some(p => out === p || out.startsWith(p + sep))) {
    throw Error("output must be outside the source directories");
  }
  const files = readVerifiedExport(config.exportDir, config.exportHash);
  const batches = packetsFromVerifiedFiles(files, config.exportHash);
  const judge = loadJudgeRun(config.judgeRun, batches, {exportDir: config.exportDir, exportHash: config.exportHash, python: config.python});
  // One report is one Judge method. V1 and B6 results are never pooled.
  const methods = new Set([judge.method, ...judge.records.flatMap(r => r.event === "attempt_started" ? []
    : [(r as {method?: string}).method ?? judge.method])]);
  if (methods.size !== 1) throw Error("mixed Judge methods in one report");
  const outputs = new Map<string, string>();
  const save = (path: string, value: unknown) => outputs.set(path, json(value));
  const documents = [];
  const rows: ReturnType<typeof comparisonRow>[] = [];
  const sessionExclusions = [];
  const documentIds = new Map<string, string>();
  const chapterIds = new Map<string, string>();
  const recordedAiChars = new Map<string, number>();
  const knownRoles = ["free", "ai_ideas_human_writes", "human_ideas_ai_writes"];
  const roleCounts: Record<string, number> = {};
  const chapterFiles = [...files.keys()].filter(p => p.endsWith("/chapter_manifest.json")).sort();
  const batchByDir = new Map(batches.map(b => [b.audit.source_directory, b]));
  const callsBySlot = new Map(judge.plan.calls.map(c => [`${c.unit_id}/${c.model.key}/${c.repeat_index}`, c]));
  for (const [i, path] of chapterFiles.entries()) {
    const dir = path.slice(0, -"chapter_manifest.json".length);
    const document_id = `document-${String(i + 1).padStart(3, "0")}`;
    const meta = read(files, dir + "meta.json");
    const [, member, sid] = dir.match(/^([^/]+)\/([^/]+)\/$/) ?? [];
    if (!sid || meta.session_id !== sid || meta.member_id !== member || meta.PK !== `M#${member}` || meta.SK !== `S#${sid}#META`) {
      throw Error("export session identity mismatch");
    }
    const session_id = sha256Json(["chapter-report-session-v1", meta.session_id]);
    const seed = meta.keyword_seed ? JSON.parse(meta.keyword_seed) : {};
    const role = knownRoles.includes(seed.study_role) ? seed.study_role as string : "unknown_or_unassigned";
    roleCounts[role] = (roleCounts[role] ?? 0) + 1;
    const survey = read(files, dir + "surveys.json");
    const perception = (phase: "pre" | "post") => {
      const response = survey[phase];
      // The server stores POST under new_pct. Preserve support for existing normalized exports.
      const pct = phase === "post" ? response?.new_pct ?? response?.self_pct : response?.self_pct;
      return {
        self_pct: typeof pct === "number" && Number.isInteger(pct) && pct >= 0 && pct <= 100 ? pct : null,
        author_claim: ["yes", "no", "unsure"].includes(response?.author_claim) ? response.author_claim as string : null,
      };
    };
    const pre = perception("pre"), post = perception("post");
    const batch = batchByDir.get(dir);
    const selected = batch?.packets.some(p => callsBySlot.has(`${p.unit_id}/nova/1`)) ?? false;
    const evidence = batch ? {
      events: batch.source.events.length, requests: batch.source.requests.length,
      acceptances: batch.source.events.filter(e => e.type === "ai_accept" || e.type === "outline_copy").length,
      rejections: batch.source.events.filter(e => e.type === "ai_reject").length,
      evidence_schema: batch.source.frozen.evidence_schema ?? "chapter-evidence-v1",
      evidence_sha256: batch.source.frozen.evidence_sha256,
    } : null;
    documents.push({document_id, session_id, selected, role, pre, post, evidence,
      self_pct_change_pp: diff(post.self_pct, pre.self_pct),
      author_claim_changed: pre.author_claim !== null && post.author_claim !== null ? pre.author_claim !== post.author_claim : null});
    if (!batch) {sessionExclusions.push({document_id, reason: "chapter_manifest_unfrozen"}); continue;}
    if (!selected) sessionExclusions.push({document_id, reason: "session_not_selected_for_judge"});
    if (batch.source.events.some(e => e.session_id !== meta.session_id)) throw Error("source event/session mismatch");
    const {events, requests, final_document, manifest, frozen} = batch.source;
    const {final_ai_chars_by_chapter} = chapterEvidence(events, requests, final_document, manifest.final_seq, frozen.evidence_schema);
    const reviews: {SK: string; PK: string; response: string; response_sha256: string}[] = read(files, dir + "chapter_reviews.json");
    if (reviews.some(r => typeof r.SK !== "string" || !batch.source.manifest.chapters.some(ch => r.SK === `S#${meta.session_id}#CHAPTERREVIEW#${ch.chapter_id}`))) {
      throw Error("unexpected Chapter review identity");
    }
    for (const [index, chapter] of batch.source.manifest.chapters.entries()) {
      const chapter_id = chapter.chapter_id;
      const packet = batch.packets[index];
      if (packet.unit_id !== `U:${sha256Text(meta.session_id)}:${chapter_id}`) throw Error("packet chapter identity mismatch");
      documentIds.set(packet.unit_id.slice(0, packet.unit_id.lastIndexOf(":")), document_id);
      const chapterKey = `${document_id}/${chapter_id}`;
      chapterIds.set(packet.unit_id, chapterKey);
      recordedAiChars.set(chapterKey, Object.values(final_ai_chars_by_chapter[chapter_id]).reduce((sum, n) => sum + n, 0));
      const reasons: string[] = [];
      const records = reviews.filter(r => r.SK === `S#${meta.session_id}#CHAPTERREVIEW#${chapter_id}`);
      const manifest_sha256 = batch.audit.original_manifest_sha256;
      let human: Parameters<typeof comparisonRow>[0]["human"] = null;
      if (records.length !== 1) reasons.push(records.length ? "human_duplicate" : "human_missing");
      else {
        const record = records[0];
        try {
          const h = JSON.parse(record.response);
          if (record.response_sha256 !== sha256Json(h) || h.manifest_sha256 !== manifest_sha256) reasons.push("human_hash_mismatch");
          else if (h.rubric_version !== storedChapterRubric(meta.results_ui_version, meta.rubric_version)) reasons.push("human_rubric_mismatch");
          // loadJudgeRun already rejects any plan that differs from the approved anchors of its
          // method (V1 or B6). Inverse-v2 changes only the human ownership question.
          else if (h.chapter_id !== chapter_id || record.PK !== meta.PK || !h.ratings || Object.keys(h.ratings).length !== DIMENSIONS.length
            || !DIMENSIONS.every(d => rating(h.ratings[d])) || !Number.isInteger(h.ownership)
            || h.ownership < 1 || h.ownership > 5 || typeof h.reason !== "string") reasons.push("human_invalid");
          else {
            human = {ratings: h.ratings, ownership: chapterOwnershipStrength(h), ownership_raw: h.ownership, rubric_version: h.rubric_version, reason: h.reason, response_sha256: record.response_sha256};
            for (const d of DIMENSIONS) if (!numeric(human.ratings[d])) reasons.push(`human_${human.ratings[d]}:${d}`);
          }
        } catch {reasons.push("human_invalid");}
      }
      const judges = slots.map(([model, repeat]) => {
        const call = callsBySlot.get(`${packet.unit_id}/${model}/${repeat}`);
        const ref = call?.independent_call_id ?? null;
        const result = ref ? judge.provenance.get(ref) : undefined;
        const status = result?.status ?? (call ? "judge_missing" : "judge_not_selected");
        const label = `${model}_r${repeat}`;
        if (!result) reasons.push(`${status}:${label}`);
        else if (status !== "succeeded") reasons.push(`${result.validation.citations === "fail" ? "citation_failure" : status === "invalid_response" ? "judge_invalid" : status}:${label}`);
        else for (const d of DIMENSIONS) if (!numeric(result.ratings?.[d])) reasons.push(`judge_${result.ratings?.[d]}:${label}:${d}`);
        return {ratings: result?.ratings ?? null, ref, status};
      });
      if (judges.some(j => j.ref) && judges.some(j => j.status !== "succeeded")) reasons.push("incomplete_repeats");
      rows.push(comparisonRow({document_id, session_id, chapter_id, chapter_order: index + 1, manifest_sha256,
        results_ui_version: meta.results_ui_version, packet_sha256: packet.packet_sha256, execution_mode: judge.executionMode, human, judges, exclusion_reasons: reasons}));
    }
  }
  cumulative(rows);
  const stats = agreement(rows);
  const provenance = Object.fromEntries(judge.plan.calls.map(c => [c.independent_call_id, {
    ...c, document_id: documentIds.get(c.document_id), attempt_id: judge.final.get(c.independent_call_id)?.attempt_id ?? null,
    actual_model_id: null, actual_model_call: false, execution_mode: judge.executionMode,
    ...judge.provenance.get(c.independent_call_id),
  }]));
  const failures = judge.records.flatMap(r => {
    if (r.event === "attempt_started" || r.status === "succeeded") return [];
    return [{document_id: documentIds.get(r.document_id), chapter_id: r.chapter_id,
      model: r.model_key, repeat_index: r.repeat_index, retry_index: r.retry_index, status: r.status,
      error_type: r.error?.type ?? null, validation_errors: r.validation.errors, raw_response_sha256: r.raw_response_sha256}];
  });
  const exclusions = rows.filter(r => !r.include_in_primary_chart).map(r => ({
    document_id: r.document_id, chapter_id: r.chapter_id, chapter_order: r.chapter_order, reasons: r.exclusion_reasons,
  }));
  const validation = {status: exclusions.length || sessionExclusions.length || failures.length || !judge.costSnapshotMatches ? "PASS_WITH_FINDINGS" : "PASS",
    export_integrity: "verified_by_external_anchor", packet_and_private_audit: "verified_against_rebuilt_sources",
    judge_origin: "local_artifact_consistency_only", citation_semantics: "not_verified",
    cost_snapshot_matches_journal: judge.costSnapshotMatches, session_exclusions: sessionExclusions, exclusions, failures,
    missing_finals: judge.plan.calls.filter(c => !judge.final.has(c.independent_call_id)).map(c => c.independent_call_id)};
  const overview = {
    sessions: documents.length, selected_sessions: documents.filter(d => d.selected).length,
    chapters: rows.length, included: rows.length - exclusions.length, excluded: exclusions.length,
    successful_evaluations: Object.fromEntries(judge.models.map(m => [m.key, Object.values(provenance)
      .filter(p => p.model.key === m.key && p.status === "succeeded").length])),
    roles: roleCounts,
  };
  const metadata = {version, export_manifest_sha256: config.exportHash, packet_schema: "chapter-judge-packet-v1", prices: judge.priceProvenance,
    // The model saw packet_format (B6: the vendored adapter's wire); judgments stay sealed on the V1 packet.
    judge_method: judge.method, packet_format: judge.packetFormat, validator_version: judge.validatorVersion,
    judge_runner_version: "chapter-judge-runner-v1", judge_plan_schema: judge.plan.schema,
    run_id: judge.plan.run_id, execution_mode: judge.executionMode, actual_model_calls: 0, models: judge.models,
    prompt_version: judge.plan.prompt_version, prompt_sha256: judge.plan.prompt_sha256,
    prompt_source_sha256: judge.plan.prompt_source_sha256, rubric_version: judge.plan.rubric_version,
    rubric_sha256: judge.plan.rubric_sha256, judge_input_file_sha256: judge.fileHashes, validation_status: validation.status};
  const costRows = [
    {scope: "total", id: "all", ...judge.costs.total},
    ...Object.entries(judge.costs.by_model).map(([id, v]) => ({scope: "model", id, ...v})),
    ...Object.entries(judge.costs.by_document).map(([id, v]) => ({scope: "document", id: documentIds.get(id), ...v})),
    ...Object.entries(judge.costs.by_chapter).map(([id, v]) => ({scope: "chapter", id: chapterIds.get(id), ...v})),
  ];
  const usageSources = [...new Set(judge.records.flatMap(r => r.event === "attempt_started" ? [] : [r.usage.source]))].sort();
  const cost = {usage_sources: usageSources, interpretation: "mock_assumption = 가정 토큰. unknown = 계측 또는 요금 불명. USD는 추정치.",
    rows: costRows, document_scope: Object.entries(judge.costs.documents).map(([id, d]) => ({document_id: documentIds.get(id), ...d}))};
  const dimensions = rows.flatMap(r => DIMENSIONS.map(d => ({
    document_id: r.document_id, chapter_id: r.chapter_id, dimension: d, human: r.human?.ratings[d] ?? null,
    nova_r1: r.judges[0].ratings?.[d] ?? null, nova_r2: r.judges[1].ratings?.[d] ?? null,
    deepseek_r1: r.judges[2].ratings?.[d] ?? null, deepseek_r2: r.judges[3].ratings?.[d] ?? null,
  })));
  const aiChars = (r: Pick<typeof rows[number], "document_id" | "chapter_id">) => recordedAiChars.get(`${r.document_id}/${r.chapter_id}`) ?? null;
  const comparison = rows.map(({human, judges: _judges, ...r}) => ({
    ...r, final_ai_chars: aiChars(r), human_reason: human?.reason ?? null, human_minus_nova: diff(r.human_sum, r.nova_mean_sum),
    human_minus_deepseek: diff(r.human_sum, r.deepseek_mean_sum),
    nova_r1_minus_r2: diff(r.nova_r1_sum, r.nova_r2_sum), deepseek_r1_minus_r2: diff(r.deepseek_r1_sum, r.deepseek_r2_sum),
  }));
  save("report.json", {metadata, overview, documents, chapters: rows.map(r => ({...r, final_ai_chars: aiChars(r)})), agreement: stats, cost, validation});
  save("appendix/validation-summary.json", validation);
  save("appendix/judge-provenance.json", {calls: provenance, attempts: judge.records.map(r => {
    if (r.event === "attempt_started") return {event: r.event, attempt_id: r.attempt_id,
      independent_call_id: r.call.independent_call_id, request_sha256: r.request_sha256, requested_at: r.requested_at};
    return {event: r.event, attempt_id: r.attempt_id, independent_call_id: r.independent_call_id,
      request_sha256: r.request_sha256, requested_at: r.requested_at, responded_at: r.responded_at, status: r.status,
      raw_response_sha256: r.raw_response_sha256, usage_source: r.usage.source, cost: r.cost};
  })});
  const tables: Record<string, string> = {
    "chapter-comparison": csv(comparison), "dimension-comparison": csv(dimensions),
    "exclusions": csv(exclusions, ["document_id", "chapter_id", "chapter_order", "reasons"]),
    "repeat-agreement": csv(stats.statistics), "dimension-missingness": csv(stats.missingness),
    "cost-summary": csv(costRows),
  };
  for (const [name, content] of Object.entries(tables)) outputs.set(`tables/${name}.csv`, content);

  const figures: string[] = [];
  const perceptionFigures: string[] = [];
  for (const doc of documents) {
    const chapters = rows.filter(r => r.document_id === doc.document_id);
    const base = `charts/${doc.document_id}`;
    const prePost = [doc.pre, doc.post].map((phase, i) => ({
      label: i === 0 ? "PRE" : "POST", values: [phase.self_pct], excluded: phase.self_pct === null,
    }));
    const delta = doc.self_pct_change_pp;
    const change = delta === null ? "결측" : `${delta > 0 ? "+" : ""}${delta}%p`;
    const claim = `${doc.pre.author_claim ?? "결측"} → ${doc.post.author_claim ?? "결측"}`;
    const prePostSummary = prePost.map(p => `${p.label} ${p.values[0] === null ? "결측" : `${p.values[0]}%`}`).join(" · ");
    outputs.set(`${base}/pre-post-perception.svg`, scoreSvg("PRE·POST 저자성 인식", "자기평가 (%)",
      `${prePostSummary} · 변화 ${change} · 저자 주장 ${claim}`, ["자기평가"], prePost,
      {ticks: [0, 20, 40, 60, 80, 100], xLabel: "설문 시점", missing: true}));
    perceptionFigures.push(`### ${doc.document_id}\n\n![PRE·POST 저자성 인식](${base}/pre-post-perception.svg)`);
    if (!chapters.length) continue;
    const panel = (title: string, unit: string, description: string,
      project: (r: typeof chapters[number]) => number | null, id: string, y: number, ticks?: number[]) =>
      scoreSvg(title, unit, description, [title], chapters.map(r => {
        const value = project(r);
        return {label: r.chapter_id, values: [value], excluded: value === null};
      }), {id, y, ticks, missing: true});
    outputs.set(`${base}/record-and-ownership.svg`, [
      '<svg xmlns="http://www.w3.org/2000/svg" width="820" height="850" viewBox="0 0 820 850" role="img" aria-labelledby="panel-title">',
      '<title id="panel-title">챕터별 AI 출처 잔존 글자 수와 주관적 소유감</title>',
      panel("AI 출처 잔존 글자 수", "글자 수", "최종 문서에 남은 AI 출처 표시", aiChars, "record", 0),
      panel("주관적 소유감", "분석용 점수 (1–5점)", "높을수록 내 글 같음", r => r.human_ownership, "ownership", 425, [1, 2, 3, 4, 5]),
      "</svg>\n",
    ].join("\n"));
    perceptionFigures.push(`![챕터별 AI 출처 잔존 글자 수와 소유감](${base}/record-and-ownership.svg)`);
    const included = chapters.filter(r => r.include_in_primary_chart).length;
    const frame = judge.executionMode === "mock" ? "Mock 합성 평가 · " : "";
    const chart = (name: string, title: string, unit: string, notes: string, labels: string[],
      project: (r: typeof chapters[number]) => (number | null)[]) => {
      outputs.set(`${base}/${name}.svg`, scoreSvg(title, unit, frame + notes, labels, chapters.map(r => ({
        label: r.chapter_id, values: project(r), excluded: !r.include_in_primary_chart,
      }))));
    };
    chart("cumulative-score", "챕터별 AI 기여·영향 점수합계 누적 비교", "누적 점수 (점)",
      included === chapters.length ? "전체 문서 누적합" : "관측 챕터의 부분 누적합 · × 제외 위치", modelNames,
      r => [r.human_cumulative_sum, r.nova_cumulative_sum, r.deepseek_cumulative_sum]);
    chart("chapter-score", "챕터별 AI 영향 점수합계", "점수합계 (점)", "공통 비교 가능 챕터", modelNames,
      r => r.include_in_primary_chart ? [r.human_sum, r.nova_mean_sum, r.deepseek_mean_sum] : [null, null, null]);
    chart("score-gap", "Human과 모델의 점수합계 차이", "차이 (점)", "Human에서 모델 평균을 뺀 값",
      ["Human − Nova", "Human − DeepSeek"], r => [diff(r.human_sum, r.nova_mean_sum), diff(r.human_sum, r.deepseek_mean_sum)]);
    chart("repeat-stability", "모델 반복 간 점수합계 차이", "차이 (점)", "반복 1에서 반복 2를 뺀 값",
      ["Nova R1 − R2", "DeepSeek R1 − R2"], r => [diff(r.nova_r1_sum, r.nova_r2_sum), diff(r.deepseek_r1_sum, r.deepseek_r2_sum)]);
    for (const d of DIMENSIONS) chart(`dimension-${d}`, `차원별 AI 영향 평정 · ${d}`, "평정 (1–5점)", "검증된 숫자 원본 평정",
      repeatNames, r => [r.human?.ratings[d], ...r.judges.map(j => j.ratings?.[d])].map(v => numeric(v) ? Number(v) : null));
    chart("missingness", "핵심 비교 제외 및 결측", "비수치·미확인 차원 수", "평가자별 최대 4개 차원",
      repeatNames, r => [r.human?.ratings, ...r.judges.map(j => j.ratings)].map(ratings => DIMENSIONS.filter(d => !numeric(ratings?.[d])).length));
    figures.push(`### ${doc.document_id}\n\n![챕터별 AI 기여·영향 점수합계 누적 비교](${base}/cumulative-score.svg)\n\n` +
      ["chapter-score", "score-gap", "repeat-stability", ...DIMENSIONS.map(d => `dimension-${d}`), "missingness"]
        .map(name => `[${name}](${base}/${name}.svg)`).join(" · ") + "\n\n" +
      table(["챕터", "Human", "Nova 평균", "DeepSeek 평균", "Human 누적", "Nova 누적", "DeepSeek 누적", "비교 포함"],
        chapters.map(r => [r.chapter_id, r.human_sum, r.nova_mean_sum, r.deepseek_mean_sum,
          r.human_cumulative_sum, r.nova_cumulative_sum, r.deepseek_cumulative_sum, r.include_in_primary_chart ? "포함" : "제외"])));
  }

  const reportMd = [
    "# 챕터별 AI 영향 통합 분석 리포트",
    "## 0. 메타데이터",
    judge.executionMode === "mock" ? "**Mock / 합성 평가. 실제 모델 관측 0건.**" : "**실제 모델 관측 0건.**",
    table(["항목", "값"], [
      ["보고서 버전", version], ["생성 시각", "report-manifest.json의 generated_at"],
      ["Export Manifest SHA-256", config.exportHash], ["Run ID", judge.plan.run_id],
      ["버전", `${metadata.packet_schema}, ${metadata.judge_runner_version}, ${metadata.judge_plan_schema}`],
      ["Judge 방법", metadata.judge_method], ["모델 입력 형식", metadata.packet_format],
      ["응답 검증기", metadata.validator_version ?? "V1 validateJudgment"],
      ["Prompt", `${metadata.prompt_version} / ${metadata.prompt_sha256}`], ["Rubric", `${metadata.rubric_version} / ${metadata.rubric_sha256}`],
      ["모델 설정", judge.models.map(m => `${m.model_id} (${m.region})`).join(", ")],
      ["선택 문서", documents.filter(d => d.selected).map(d => d.document_id).join(", ")],
      ["실행 모드", judge.executionMode], ["검증", validation.status],
    ]),
    "## 1. 연구 개요",
    table(["세션", "Judge 선택 세션", "전체 챕터", "비교 가능", "제외", "Nova 검증 성공", "DeepSeek 검증 성공"],
      [[overview.sessions, overview.selected_sessions, overview.chapters, overview.included, overview.excluded,
        overview.successful_evaluations.nova, overview.successful_evaluations.deepseek]]),
    table(["작성 역할", "세션 수"], Object.entries(roleCounts)),
    table(["문서", "기록 이벤트", "AI 요청", "AI 수락·삽입", "AI 거절"], documents.map(d =>
      [d.document_id, d.evidence?.events, d.evidence?.requests, d.evidence?.acceptances, d.evidence?.rejections])),
    "## 2. 참가자 자기평가",
    "PRE·POST는 전체 문서의 자기평가 퍼센트다. 챕터 AI 영향 합계와 별도의 척도로 제시한다.",
    table(["문서", "PRE (%)", "POST (%)", "변화 (%p)", "PRE 저자 주장", "POST 저자 주장", "변경"],
      documents.map(d => [d.document_id, d.pre.self_pct, d.post.self_pct, d.self_pct_change_pp, d.pre.author_claim, d.post.author_claim, d.author_claim_changed])),
    table(["문서", "챕터", ...DIMENSIONS, "화면 버전", "루브릭", "소유감 원점수", "소유감 변환 (5=나)", "이유"], rows.map(r =>
      [r.document_id, r.chapter_id, ...DIMENSIONS.map(d => r.human?.ratings[d]), r.results_ui_version, r.rubric_version, r.human_ownership_raw, r.human_ownership, r.human?.reason])),
    "소유감 원점수 방향은 루브릭 버전에 따른다. 역방향 v2의 원점수는 1=나, 5=AI이며 분석에는 6−원점수를 쓴다. 분석용 점수는 높을수록 내 글 같음을 뜻한다.",
    "잔존 글자 수와 소유감은 행동 기록과 자기평가의 병렬 비교다. 두 패널로 실제 창작 기여율이나 의미적 영향을 추정할 수 없다.",
    ...perceptionFigures,
    "## 3. 독립 Judge 요약",
    "반복별 평정은 [차원별 비교 CSV](tables/dimension-comparison.csv), 인용·설명·기계적 검증 결과·원문 응답 해시는 [Judge 감사 기록](appendix/judge-provenance.json)에 있다.",
    table(["문서", "챕터", ...repeatNames.slice(1)], rows.map(r => [r.document_id, r.chapter_id, ...r.judges.map(j => j.status)])),
    "## 4. 핵심 비교",
    "세 시리즈에 같은 챕터를 사용한다. 제외 위치를 ×로 표시하며 선이 끊긴 뒤에는 앞서 관측한 값만 이어서 합산한다. 모델 평균은 독립 반복 두 번의 챕터 합계 평균이다.",
    ...figures,
    rows.some(r => r.include_in_primary_chart) ? "" : "공통으로 비교할 수 있는 숫자 챕터가 없다.",
    "[점수합계·반복 차이·Human과 모델 간 차이 CSV](tables/chapter-comparison.csv)",
    "## 5. 일치도",
    "차원별 수치 평정 쌍만 분모에 포함한다. 모델은 원본 반복을 짝지어 비교하며 평균을 서열 범주로 변환하지 않는다. 유효 쌍이 부족하거나 기대 불일치가 0이면 카파는 NOT_ESTIMABLE이다.",
    table(["차원", "평가 A", "평가 B", "분모", "제외", "정확 일치 수", "1점 이내 수", "가중 카파"],
      stats.statistics.map(s => [s.dimension, s.left, s.right, s.denominator, s.excluded, s.exact_count, s.within_1_count,
        typeof s.quadratic_weighted_kappa === "number" ? s.quadratic_weighted_kappa.toFixed(3) : s.quadratic_weighted_kappa])),
    "[비율 및 분모 CSV](tables/repeat-agreement.csv) · [판단 불가·해당 없음·미확인 빈도](tables/dimension-missingness.csv)",
    "## 6. 비용",
    "Mock 토큰은 가정값이다. 알려진 비용은 USD 추정 소계이며 미확인 비용은 unknown으로 표시한다. 늦은 영수증은 기존 시도의 사용량에 반영한다.",
    table(["범위", "ID", "독립 호출", "시도", "재시도", "입력 토큰", "출력 토큰", "알려진 USD 소계", "전체 USD", "미확인 시도"],
      costRows.filter(r => r.scope !== "chapter").map(r => [r.scope, r.id, r.independent_calls, r.attempts, r.retry_attempts,
        r.input_tokens ?? "unknown", r.output_tokens ?? "unknown", r.known_subtotal_usd, r.estimated_usd ?? "unknown", r.unknown_attempts])),
    "[챕터별 비용 및 전체 CSV](tables/cost-summary.csv)",
    "## 7. 제외·실패",
    table(["문서", "챕터", "사유"], [
      ...sessionExclusions.map(s => [s.document_id, null, s.reason]),
      ...exclusions.map(r => [r.document_id, r.chapter_id, r.reasons.join(", ")]),
    ]),
    table(["문서", "챕터", "모델", "반복", "재시도 인덱스", "상태", "오류"], failures.map(r =>
      [r.document_id, r.chapter_id, r.model, r.repeat_index, r.retry_index, r.status, r.error_type])),
    "[검증 요약](appendix/validation-summary.json) · [제외 CSV](tables/exclusions.csv)",
    "## 8. 연구 해석의 한계",
    "- 1–5 평정은 서열 척도다. 네 차원 합계는 기술 지표이며 객관적 창작 기여량이나 퍼센트로 해석할 수 없다.\n" +
      "- LLM은 정답 판정자가 아니다. 인용의 기계적 검증으로는 의미적 타당성을 입증할 수 없다.\n" +
      "- 사람의 소유감과 AI 영향 평정은 서로 다른 구성개념이다.\n" +
      "- 같은 문서의 챕터는 독립 표본이 아니다. 공통 완료 사례 분석에는 선택 편향 위험이 있다.\n" +
      "- 두 반복으로 높은 신뢰도를 입증할 수 없다. Mock 결과로 실제 모델 성능을 판단할 수 없다.\n" +
      "- 이 자료로 인과 효과나 법적 저자성을 단정할 수 없다.",
  ].filter(Boolean).join("\n\n") + "\n";
  outputs.set("report.md", reportMd);
  const hashes = Object.fromEntries([...outputs].map(([name, content]) => [name, sha256Text(content)]).sort(([a], [b]) => a.localeCompare(b)));
  save("report-manifest.json", {schema: "chapter-research-report-manifest-v1", generated_at: (config.now ?? (() => new Date().toISOString()))(),
    export_manifest_sha256: config.exportHash, files: hashes});
  mkdirSync(out, {mode: 0o700});
  for (const [name, contents] of outputs) {
    const path = join(out, name);
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    writeFileSync(path, contents, {mode: 0o600, flag: "wx"});
  }
  return {overview, status: validation.status};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({args: process.argv.slice(2), options: {
      export: {type: "string"}, "export-manifest-sha256": {type: "string"},
      "judge-run": {type: "string"}, output: {type: "string"}, python: {type: "string"},
    }});
    const {export: exportDir, "export-manifest-sha256": exportHash, "judge-run": judgeRun, output, python} = values;
    if (!exportDir || !exportHash || !/^[a-f0-9]{64}$/.test(exportHash) || !judgeRun || !output) {
      throw Error("required: --export DIR --export-manifest-sha256 SHA256 --judge-run DIR --output NEW_DIR [--python PATH]");
    }
    // --python (B6 runs only): interpreter for the vendored adapter; default JUDGE_B6_PYTHON, then server/backend/.venv.
    console.log(JSON.stringify(buildResearchReport({exportDir, exportHash, judgeRun, output, python})));
  } catch (e) {
    console.error(e instanceof SyntaxError ? "Invalid JSON input" : e instanceof Error ? e.message : "Report build failed");
    process.exitCode = 1;
  }
}
