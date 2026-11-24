/** Research-only analysis of a previously verified export. Output contains participant reasons. */
import { realpathSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DIMENSIONS } from "../src/offline/judge-contract";
import { AB_DISCLOSURE_VERSION, JUDGE_RESULTS_UI_VERSION, SINGLE_ARM_DISCLOSURE_VERSION, judgeMeasurementScope, judgeScoreDifference, type JudgeCallView } from "../src/judge-results";
import { MAIN_JUDGE_UI_VERSION, LEGACY_CHAPTER_RUBRIC, storedChapterRubric, usesBarDotsJudge, type ChapterResponse } from "../src/chapter-review";
import { sha256Json } from "../src/hash";
import { readVerifiedExport } from "./chapter-packet-export";
import { privateOutputPath } from "./private-output";

type PublishedJudgeCall = JudgeCallView & { judgment: (NonNullable<JudgeCallView["judgment"]> & {rubric_version?: string}) | null };

type Score = ChapterResponse["ratings"][keyof ChapterResponse["ratings"]];
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
function group(deltas: number[], total: number, exposed: number) {
  const average = mean(deltas);
  const variance = deltas.length > 1
    ? deltas.reduce((sum, value) => sum + (value - average!) ** 2, 0) / (deltas.length - 1) : null;
  return { total, paired: deltas.length, missing: total - deltas.length, exposed, mean_delta: average, variance };
}

const slotOrder = (call: JudgeCallView) => (call.model_key === "nova" ? 0 : 2) + call.repeat_index;

function anonymousOrder({status, judgment}: JudgeCallView) {
  return [status, ...DIMENSIONS.map(axis => judgment?.ratings[axis] ?? "")].join("\0");
}

export function analyzeJudgeStudy(files: ReadonlyMap<string, string>) {
  const read = (folder: string, name: string) => JSON.parse(files.get(folder + name) ?? "null");
  const participants = [];
  const chapters = [];
  const rubricExclusions: {participant_id: string; session_id: string; chapter_id: string; reason: string}[] = [];
  const comparisons = new Map<string, {differences: number[]; total: number}>();
  const statuses = new Map<string, number>();
  function count(key: string) { statuses.set(key, (statuses.get(key) ?? 0) + 1); }
  function compare(key: string, a: Score | undefined, b: Score | undefined) {
    const row = comparisons.get(key) ?? {differences: [], total: 0};
    row.total++;
    const delta = judgeScoreDifference(a, b);
    if (delta !== null) row.differences.push(delta);
    comparisons.set(key, row);
  }
  const assignedArms = new Map<string, "A" | "B">();
  for (const [path, text] of files) {
    if (!path.endsWith("/meta.json")) continue;
    const meta = JSON.parse(text);
    if (!meta.judge_disclosure_version) continue;
    if (meta.judge_arm !== "A" && meta.judge_arm !== "B") throw Error("invalid disclosure assignment");
    const singleArm = meta.judge_disclosure_version === SINGLE_ARM_DISCLOSURE_VERSION;
    if (singleArm !== (meta.results_ui_version === MAIN_JUDGE_UI_VERSION)
      || (singleArm && (meta.judge_arm !== "B" || !meta.judge_disclosure_scope?.startsWith(SINGLE_ARM_DISCLOSURE_VERSION + "#")))) {
      throw Error("inconsistent single-arm disclosure scope");
    }
    const restoredAB = meta.judge_disclosure_version === AB_DISCLOSURE_VERSION;
    if (restoredAB !== usesBarDotsJudge(meta.results_ui_version)
      || (restoredAB && !meta.judge_disclosure_scope?.startsWith(AB_DISCLOSURE_VERSION + "#"))) {
      throw Error("inconsistent versioned A/B disclosure scope");
    }
    const folder = path.slice(0, -"meta.json".length);
    const surveys = read(folder, "surveys.json") ?? {};
    const disclosure = read(folder, "judge_disclosure.json");
    if (!disclosure) throw Error("opted-in session missing disclosure export");
    const assignment = JSON.stringify([meta.judge_disclosure_scope, meta.member_id]);
    const arm = assignedArms.get(assignment);
    if (arm && arm !== meta.judge_arm) throw Error("participant assignment changed");
    assignedArms.set(assignment, meta.judge_arm);
    const identity = { participant_id: meta.member_id, session_id: meta.session_id, arm: meta.judge_arm,
      scope: judgeMeasurementScope(meta.judge_disclosure_scope, meta.results_ui_version), study_role: meta.keyword_seed ? JSON.parse(meta.keyword_seed).study_role : null,
      started_at: meta.created_at };
    const core = (value: Record<string, unknown> | undefined, key: string) => {
      const contribution = value?.[key];
      return typeof contribution === "number" && Number.isInteger(contribution) && contribution >= 0 && contribution <= 100
        ? { contribution, author_claim: value?.author_claim, reason: value?.reason } : null;
    };
    const pre = core(surveys.pre, "self_pct"), post = core(surveys.post, "new_pct");
    const projection = disclosure.RESULT ? JSON.parse(disclosure.RESULT.projection) : null;
    const receipt = disclosure.EXPOSURE ?? null;
    const publication = projection ? {
      mode: projection.mode,
      run_id: disclosure.RESULT.run_id ?? null,
      published_at: disclosure.RESULT.published_at ?? null,
      source_sha256: disclosure.RESULT.source_sha256 ?? null,
      observed_attempted_slots: projection.chapters.reduce((total: number, chapter: {calls: JudgeCallView[]}) =>
        total + chapter.calls.filter(call => call.status !== "missing").length, 0),
    } : null;
    const offeredCalls: JudgeCallView[] = receipt?.arm === "B" && receipt.status === "available"
      ? projection?.chapters.flatMap((chapter: { calls: JudgeCallView[] }) => chapter.calls) ?? [] : [];
    const judgedCalls = offeredCalls.filter(call => call.status === "succeeded" && call.judgment);
    const numericSlots = judgedCalls.filter(call => DIMENSIONS.some(axis => {
      const value = call.judgment?.ratings[axis];
      return judgeScoreDifference(value, value) === 0;
    })).length;
    const exposure = receipt ? { ...receipt, mode: receipt.status === "unavailable" ? "unavailable" : receipt.arm === "B" ? projection?.mode : "facts_only",
      judged_slots: judgedCalls.length,
      numeric_slots: numericSlots,
      planned_slots: offeredCalls.length,
    } : null;
    if (receipt && (receipt.arm !== identity.arm || (receipt.arm === "B" && receipt.status !== "unavailable" && !projection))) {
      throw Error("inconsistent exposure receipt");
    }
    const claimYesDelta = pre?.author_claim != null && post?.author_claim != null
      ? Number(post.author_claim === "yes") - Number(pre.author_claim === "yes") : null;
    participants.push({...identity, pre, post, delta: pre && post ? post.contribution - pre.contribution : null,
      author_claim_yes_delta: claimYesDelta, publication, exposure});
    if (projection && sha256Json(projection) !== disclosure.RESULT.projection_sha256) throw Error("Judge projection hash mismatch");
    const chapterManifest = read(folder, "chapter_manifest.json");
    if (projection && (projection.manifest_sha256 !== chapterManifest?.manifest_sha256
      || projection.evidence_sha256 !== chapterManifest?.evidence_sha256
      || projection.final_doc_sha256 !== meta.final_doc_sha256)) throw Error("Judge projection does not match export");
    const answers = (read(folder, "chapter_reviews.json") ?? []).map((row: { response: string; response_sha256: string }) => {
      const response: ChapterResponse = JSON.parse(row.response);
      if (sha256Json(response) !== row.response_sha256) throw Error("Chapter answer hash mismatch");
      return response;
    }) as ChapterResponse[];
    const presentation = usesBarDotsJudge(meta.results_ui_version) ? "bar-dots-v1"
      : (meta.results_ui_version === JUDGE_RESULTS_UI_VERSION || singleArm) ? "ordinal-v2"
      : meta.results_ui_version === "junhyun-review-replay-judge-ordinal-v1" ? "ordinal-v1" : null;
    if (receipt) {
      const shown = receipt.arm === "A" ? {arm: "A", status: "facts_only"}
        : receipt.status === "unavailable" ? {arm: "B", status: "unavailable"}
        : presentation ? {
          arm: "B", status: "available", presentation, is_demo: projection.mode === "mock",
          chapters: projection.chapters.map((ch: { chapter_id: string; calls: JudgeCallView[] }) => ({
            chapter_id: ch.chapter_id, calls: [...ch.calls].sort((a,b) => {
              if (presentation !== "ordinal-v1") return slotOrder(a) - slotOrder(b);
              const left = anonymousOrder(a), right = anonymousOrder(b);
              return left < right ? -1 : left > right ? 1 : 0;
            }).map(({status, judgment}) => ({
              status, ratings: judgment?.ratings ?? null,
            })),
          })),
        } : {
        arm: "B", status: "available", mode: projection.mode,
        chapters: projection.chapters.map((ch: { chapter_id: string; calls: JudgeCallView[] }) => ({
          chapter_id: ch.chapter_id, calls: ch.calls.map(({model_key, repeat_index, status, judgment}) => ({
            model_key, repeat_index, status,
            judgment: judgment ? {ratings: judgment.ratings, rationale: judgment.rationale} : null,
          })),
        })),
      };
      const facts_sha256 = sha256Json({
        metrics: read(folder, "metrics.json"),
        manifest_sha256: chapterManifest.manifest_sha256,
        evidence_sha256: chapterManifest.evidence_sha256,
        results_ui_version: meta.results_ui_version,
        ...(presentation ? { chapter_responses: [...answers].sort((a,b) =>
          a.chapter_id < b.chapter_id ? -1 : a.chapter_id > b.chapter_id ? 1 : 0) } : {}),
      });
      if (receipt.display_sha256 !== sha256Json({...shown, facts_sha256}) || receipt.status !== shown.status) {
        throw Error("exposure display hash mismatch");
      }
    }
    const effectiveRubric = storedChapterRubric(meta.results_ui_version, meta.rubric_version);
    for (const { chapter_id } of chapterManifest?.manifest.chapters ?? []) {
      const answer = answers.find(row => row.chapter_id === chapter_id);
      const human = answer?.ratings ?? null;
      const calls: PublishedJudgeCall[] = projection?.chapters.find((ch: { chapter_id: string }) => ch.chapter_id === chapter_id)?.calls
        ?? (["nova", "deepseek"] as const).flatMap(model_key => ([1, 2] as const).map(repeat_index =>
          ({model_key, repeat_index, status: "missing", judgment: null})));
      // Ownership polarity is human-only. All supported human rubrics share v1 Judge anchors.
      const rubricError = !effectiveRubric || (answer && answer.rubric_version !== effectiveRubric)
        ? "human_rubric_mismatch"
        : calls.some(call => call.judgment && call.judgment.rubric_version !== LEGACY_CHAPTER_RUBRIC)
          ? "judge_rubric_mismatch" : null;
      if (rubricError) {
        rubricExclusions.push({participant_id:identity.participant_id, session_id:identity.session_id, chapter_id, reason:rubricError});
        continue;
      }
      const score = (key: JudgeCallView["model_key"], repeat: 1 | 2, axis: keyof NonNullable<typeof human>) =>
        calls.find(call => call.model_key === key && call.repeat_index === repeat)?.judgment?.ratings[axis];
      const differences = Object.fromEntries(DIMENSIONS.map(axis => {
        const stratum = `${identity.scope}/${projection?.mode ?? "unpublished"}/${axis}`;
        const first = score("nova", 1, axis), second = score("nova", 2, axis);
        const third = score("deepseek", 1, axis), fourth = score("deepseek", 2, axis);
        compare(stratum + "/nova_repeat", first, second);
        compare(stratum + "/deepseek_repeat", third, fourth);
        if (human) count(`${stratum}/human/${human[axis]}`);
        for (const a of [first, second]) for (const b of [third, fourth]) compare(stratum + "/between_models", a, b);
        for (const call of calls) {
          const value = call.judgment?.ratings[axis];
          count(`${stratum}/${call.model_key}/${value ?? (projection ? call.status : "unpublished")}`);
          compare(`${stratum}/human_${call.model_key}`, human?.[axis], value);
        }
        return [axis, calls.map(call => ({
          model: call.model_key, repeat: call.repeat_index,
          human_minus_model: judgeScoreDifference(human?.[axis], call.judgment?.ratings[axis]),
        }))];
      }));
      chapters.push({...identity, chapter_id, human, calls, differences, execution_mode: projection?.mode ?? null});
    }
  }
  // First enrolled session per participant and scope, regardless of response completeness.
  participants.sort((a, b) => a.started_at.localeCompare(b.started_at) || a.session_id.localeCompare(b.session_id));
  const first = new Map<string, typeof participants[number]>();
  for (const row of participants) {
    const key = JSON.stringify([row.scope, row.participant_id]);
    if (!first.has(key)) first.set(key, row);

  }
  const rq1 = Object.fromEntries([...new Set(participants.map(row => row.scope))].map(scope => {
    const arm = (label: string) => {
      const rows = [...first.values()].filter(row => row.scope === scope && row.arm === label);
      const realPanels = rows.filter(row => row.exposure?.mode === "bedrock");
      const exposed = realPanels.filter(row => row.exposure.numeric_slots > 0).length;
      return {...group(rows.flatMap(row => row.delta === null ? [] : [row.delta]), rows.length, exposed),
        claim_yes: group(rows.flatMap(row => row.author_claim_yes_delta === null ? [] : [row.author_claim_yes_delta]),
          rows.length, exposed),
        pre_completed: rows.filter(row => row.pre !== null).length,
        post_completed: rows.filter(row => row.post !== null).length,
        mock_scores_exposed: rows.filter(row => row.exposure?.mode === "mock" && row.exposure.numeric_slots > 0).length,
        real_panels_confirmed: realPanels.length,
        real_complete_panels: realPanels.filter(row => row.exposure.planned_slots > 0
          && row.exposure.judged_slots === row.exposure.planned_slots).length,
        mock_exposed: rows.filter(row => row.exposure?.mode === "mock").length,
        unavailable_exposed: rows.filter(row => row.exposure?.mode === "unavailable").length,
        author_claim_pairs: rows.filter(row => row.pre?.author_claim != null && row.post?.author_claim != null).length,
        author_claim_transitions: rows.flatMap(row => row.pre?.author_claim != null && row.post?.author_claim != null
          ? [{ from: row.pre.author_claim, to: row.post.author_claim }] : []),
      };
    };
    const A = arm("A"), B = arm("B");
    const compareArms = (left: ReturnType<typeof group>, right: ReturnType<typeof group>) => {
      const estimate = left.mean_delta === null || right.mean_delta === null ? null : right.mean_delta - left.mean_delta;
      const margin = left.variance === null || right.variance === null ? null
        : 1.96 * Math.sqrt(left.variance / left.paired + right.variance / right.paired);
      return { difference_of_mean_deltas: estimate,
        approximate_95_interval: estimate === null || margin === null ? null : [estimate - margin, estimate + margin] };
    };
    const singleArm = scope.startsWith(SINGLE_ARM_DISCLOSURE_VERSION + "#");
    const effect = { difference_of_mean_deltas: null, approximate_95_interval: null };
    return [scope, { A, B, ...(singleArm ? effect : compareArms(A, B)),
      claim_yes: singleArm ? effect : compareArms(A.claim_yes, B.claim_yes) }];
  }));
  const sessionCounts = Object.fromEntries([...new Set(participants.map(row => row.scope))].map(scope => {
    const countSessions = (arm: "A" | "B") => {
      const rows = participants.filter(row => row.scope === scope && row.arm === arm);
      return {
        assigned: rows.length,
        published: rows.filter(row => row.publication !== null).length,
        execution_observed_in_export: rows.filter(row => row.publication && row.publication.observed_attempted_slots > 0).length,
        execution_unknown_in_export: rows.filter(row => row.publication === null).length,
        real_scores_exposed: rows.filter(row => row.exposure?.mode === "bedrock" && row.exposure.numeric_slots > 0).length,
        mock_scores_exposed: rows.filter(row => row.exposure?.mode === "mock" && row.exposure.numeric_slots > 0).length,
        unavailable_exposed: rows.filter(row => row.exposure?.mode === "unavailable").length,
        post_completed: rows.filter(row => row.post !== null).length,
      };
    };
    return [scope, { A: countSessions("A"), B: countSessions("B") }];
  }));
  return {
    schema: "chapter-judge-disclosure-analysis-v1",
    sessions_by_scope: sessionCounts,
    interpretation: "Assigned-arm complete pairs use the first enrolled session per participant and scope. The interval is approximate. Single-arm B scopes provide descriptive pairs only and no A/B effect. Session counts include repeats. Unpublished execution cannot be inferred from the export; consult the separate run audit.",
    participant_sessions: participants, rq1, rq2: { chapters, rubric_exclusions: rubricExclusions, score_status_counts: Object.fromEntries(statuses),
      agreement: Object.fromEntries([...comparisons].map(([key, value]) => [key, {
        total_pairs: value.total, numeric_pairs: value.differences.length,
        exact_matches: value.differences.filter(n => n === 0).length,
        mean_absolute_difference: mean(value.differences.map(Math.abs)),
      }])),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, anchor, destination] = process.argv.slice(2);
  if (!root || !anchor || !destination) throw Error("usage: judge-study-analysis EXPORT MANIFEST_SHA NEW_OUTPUT");
  const output = privateOutputPath(destination), input = realpathSync(root);
  if (output === input || output.startsWith(input + sep)) throw Error("output must be outside the source export");
  writeFileSync(output, JSON.stringify(analyzeJudgeStudy(readVerifiedExport(root, anchor)), null, 2),
    { flag: "wx", mode: 0o600 });
}
