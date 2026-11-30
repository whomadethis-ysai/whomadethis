/** Private import artifacts are written by the verified runner, never by a participant client. */
import { sha256Json } from "../src/hash";
import { JUDGE_METHODS } from "../src/offline/judge-contract";
import type { JudgeUnit, RunPlan, AttemptRecord } from "../src/offline/judge-runner";

export function judgePublication(
  result: {
    plan: RunPlan;
    records: readonly (Pick<AttemptRecord, "event" | "attempt_id" | "status" | "execution_mode" | "judgment" |
      "independent_call_id" | "packet_sha256" | "region" | "model_id"> | {event: "attempt_started"})[];
    final: readonly Pick<AttemptRecord, "unit_id" | "model_key" | "repeat_index" | "attempt_id" | "status">[];
  }, units: readonly JudgeUnit[],
  scope: readonly { unit_id: string; member: string; session: string }[], mode: "mock" | "bedrock",
) {
  const records = new Map(result.records.flatMap(record => record.event === "attempt_finished"
    ? [[record.attempt_id, record] as const] : []));
  return Object.entries(result.plan.documents).map(([document, selection]) => {
    const first = units.find(unit => unit.packet.unit_id.startsWith(document + ":"))!;
    const target = scope.find(entry => entry.unit_id === first.packet.unit_id)!;
    const chapters = selection.chapter_ids.map(chapter_id => ({
      chapter_id,
      calls: (["nova", "deepseek"] as const).flatMap(model_key => ([1, 2] as const).map(repeat_index => {
        const slot = result.final.find(call => call.unit_id === `${document}:${chapter_id}`
          && call.model_key === model_key && call.repeat_index === repeat_index);
        if (!slot) return { model_key, repeat_index, status: "missing", judgment: null };
        const record = records.get(slot.attempt_id);
        if (!record || record.status !== slot.status || record.execution_mode !== mode) throw Error("missing terminal attempt");
        return { model_key, repeat_index, status: record.status, judgment: record.judgment,
          attempt_id: record.attempt_id, independent_call_id: record.independent_call_id,
          packet_sha256: record.packet_sha256, region: record.region, model_id: record.model_id };
      })),
    }));
    const projection = {
      schema: "chapter-judge-projection-v1", mode, run_id: result.plan.run_id,
      manifest_sha256: first.source.frozen.manifest_sha256,
      evidence_sha256: first.source.frozen.evidence_sha256,
      final_doc_sha256: first.source.manifest.final_doc_sha256,
      prompt_sha256: result.plan.prompt_sha256, rubric_sha256: result.plan.rubric_sha256,
      // V1 projections keep their exact bytes; any other method is named in the projection.
      ...(result.plan.method && result.plan.method !== JUDGE_METHODS.V1 ? { method: result.plan.method } : {}),
      chapters,
    };
    return {member: target.member, session: target.session, projection, projection_sha256: sha256Json(projection)};
  });
}
