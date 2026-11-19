/** Scripted numeric inputs for the local report. Never invokes a remote provider. */
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {Slice} from "@tiptap/pm/model";
import {ReplaceStep} from "@tiptap/pm/transform";
import {chapterEvidence} from "../src/chapter-analysis";
import {eventContentHash, sha256Json, sha256Text} from "../src/hash";
import {editorSchema, INITIAL_DOC} from "../src/schema";
import {DIMENSIONS, approvedInstructions, type Judgment, type Rating} from "../src/offline/judge-contract";
import {MOCK_USAGE, MockJudgeProvider} from "../src/offline/judge-providers";
import {PROVISIONAL_PRICES, UNKNOWN_USAGE} from "../src/offline/judge-cost";
import {runJudges, type ProviderReply} from "../src/offline/judge-runner";
import {verifiedJudgeExport} from "../tools/chapter-judge-runner";

export async function writeReportFixture(root: string) {
  mkdirSync(root, {mode: 0o700});
  const exportDir = join(root, "export"), judgeRun = join(root, "judge-run");
  const save = (name: string, text: string) => {
    mkdirSync(dirname(name), {recursive: true, mode: 0o700});
    writeFileSync(name, text, {flag: "wx", mode: 0o600});
  };
  const json = (v: unknown) => JSON.stringify(v) + "\n";
  const files: Record<string, string> = {};
  const ids: string[] = [];
  for (const [index, session] of ["synthetic-complete", "synthetic-gapped", "synthetic-empty"].entries()) {
    const dir = `member1/${session}`;
    const write = (name: string, text: string) => {
      const path = `${dir}/${name}`;
      save(join(exportDir, path), text);
      files[path] = sha256Text(text);
    };
    const schema = editorSchema();
    const doc = schema.nodeFromJSON({type: "doc", content: Array.from({length: 5}, (_, i) => ({
      type: "paragraph", content: [...(index === 0 && i === 0 ? [{
        type: "text", text: "AI ", marks: [{type: "prov", attrs: {origin: "ai", suggestion_id: "synthetic-mark"}}],
      }] : []), {type: "text", text: `${session} ${i + 1}: ` + "합성 연구 데이터의 문단입니다. ".repeat(9)}],
    }))});
    const step = new ReplaceStep(0, schema.nodeFromJSON(INITIAL_DOC).content.size, new Slice(doc.content, 0, 0));
    const event = {event_id: `${session}-E1`, session_id: session, seq: 1, ts: "2026-11-18T00:00:00Z",
      type: "human_input" as const, payload: {steps: [step.toJSON()]}};
    const events = [{...event, content_sha256: eventContentHash(event)}];
    const e = chapterEvidence(events, [], doc.toJSON(), 1, "chapter-evidence-v2");
    if (e.manifest.chapters.length !== 5) throw Error("fixture must have five Chapters per document");
    const PK = "M#member1";
    write("meta.json", json({PK, SK: `S#${session}#META`, member_id: "member1", session_id: session, final_seq: 1,
      final_doc_sha256: e.manifest.final_doc_sha256, keyword_seed: JSON.stringify({protocol: "keyword-chapter-v2",
        study_role: ["free", "ai_ideas_human_writes", "human_ideas_ai_writes"][index]})}));
    write("events.jsonl", events.map(json).join(""));
    write("ai.jsonl", "");
    write("snapshots/1.json", json(doc.toJSON()));
    write("surveys.json", json({pre: {self_pct: 88, author_claim: "yes"}, ...(index === 2 ? {} : {post: {new_pct: 63, author_claim: "unsure"}})}));
    write("metrics.json", json({human_pct: 97}));
    write("chapter_manifest.json", json({manifest: e.manifest, manifest_sha256: e.manifest_sha256,
      evidence_schema: e.schema, evidence_sha256: sha256Json(e)}));
    write("chapter_reviews.json", json(e.manifest.chapters.flatMap((ch, i) => {
      if (index === 2 && i === 4) return [];
      const values: Rating[] = index === 2 ? ["uncertain", "not_applicable", "1", "2"] :
        index === 1 && i === 1 ? ["uncertain", "not_applicable", "2", "3"] : i === 2 ? ["1", "1", "5", "5"] : ["1", "2", "3", "4"];
      const response = {chapter_id: ch.chapter_id, manifest_sha256: e.manifest_sha256, rubric_version: "chapter-contribution-v1",
        ratings: Object.fromEntries(DIMENSIONS.map((d, j) => [d, values[j]])), ownership: 5,
        reason: "합성 판단 이유 <script> & | 테스트"};
      return {PK, SK: `S#${session}#CHAPTERREVIEW#${ch.chapter_id}`, response: JSON.stringify(response), response_sha256: sha256Json(response)};
    })));
    ids.push(...e.manifest.chapters.map(ch => `U:${sha256Text(session)}:${ch.chapter_id}`));
  }
  const manifestText = json({files});
  save(join(exportDir, "manifest.json"), manifestText);
  const exportHash = sha256Text(manifestText);
  const loaded = verifiedJudgeExport(exportDir, exportHash, ids);
  const prompt = readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
  let deliverLate: (() => void) | undefined;
  const provider = new MockJudgeProvider(async r => {
    const p = loaded.units.find(unit => unit.packet.unit_id === JSON.parse(r.packet_json).unit_id)!.packet;
    const call = callsByUnit.get(p.unit_id + "/" + r.model.key) ?? [];
    if (!call.includes(r.independent_call_id)) call.push(r.independent_call_id);
    callsByUnit.set(p.unit_id + "/" + r.model.key, call);
    const repeat = call.indexOf(r.independent_call_id) + 1;
    const [document, chapter] = p.unit_id.split(":").slice(1);
    const firstAttempt = r.attempt_id.endsWith(":1");
    const empty = document === sha256Text("synthetic-empty");
    const gapped = document === sha256Text("synthetic-gapped");
    const evidence = p.evidence.find(e => e.id === "EV:document")!;
    const values: Rating[] = empty && chapter === "C02" ? ["uncertain", "not_applicable", "2", "3"]
      : chapter === "C03" && r.model.key === "nova" ? ["5", "5", "1", "1"]
      : Array(4).fill(r.model.key === "nova" ? (repeat === 1 ? "2" : "3") : (repeat === 1 ? "4" : "5"));
    if (r.model.key === "nova" && repeat === 2 && chapter !== "C03" && values[3] === "3") values[3] = "2";
    const value: Judgment = {ratings: Object.fromEntries(DIMENSIONS.map((d, i) => [d, values[i]])) as Judgment["ratings"],
      rationale: Object.fromEntries(DIMENSIONS.map((d, i) => [d, {
        evidence_id: values[i].length === 1 ? evidence.id : null,
        quote: values[i].length === 1 ? (empty && chapter === "C01" ? "invented text" : evidence.text.slice(0, 18)) : null,
        explanation: "합성 인용 <test> & 설명",
      }])) as Judgment["rationale"]};
    const text = JSON.stringify(value);
    const success: ProviderReply = {text, raw_response: {text, scripted_mock_not_llm: true}, usage: MOCK_USAGE, metadata: {}};
    if (gapped && chapter === "C02" && r.model.key === "nova" && repeat === 1 && firstAttempt) {
      await new Promise<void>(done => {deliverLate = done;});
    }
    if (empty && chapter === "C03" && r.model.key === "deepseek" && repeat === 2) return {
      text: null, raw_response: {synthetic: "failure"}, usage: UNKNOWN_USAGE, metadata: {},
      error: {type: "synthetic_provider_error", message: "fixture", retryable: false},
    };
    return success;
  });
  const callsByUnit = new Map<string, string[]>();
  const result = await runJudges(loaded.units, {run_id: "synthetic-report-v1", prompt_source: prompt, provider,
    settings: {temperature: 0, max_tokens: 2048, timeout_ms: 30}, max_retries: 1, now: () => "2026-11-18T00:00:00Z"});
  deliverLate?.();
  await new Promise<void>(done => setImmediate(done));
  for (const u of loaded.units) save(join(judgeRun, "packets", u.packet.unit_id.replaceAll(":", "-") + ".json"), json(u.packet));
  loaded.source_audits.forEach((a, i) => save(join(judgeRun, "private-source-audit", i + ".json"), json(a)));
  const final = result.final.filter(f => !(f.unit_id.endsWith(":C05") && f.unit_id.includes(sha256Text("synthetic-empty"))
    && f.model_key === "nova" && f.repeat_index === 2));
  for (const [name, value] of Object.entries({plan: result.plan, final, costs: result.costs,
    instructions: approvedInstructions(prompt), prices: PROVISIONAL_PRICES})) {
    save(join(judgeRun, "judge", name + ".json"), json(value));
  }
  save(join(judgeRun, "judge", "attempts.jsonl"), result.records.map(json).join(""));
  return {exportDir, exportHash, judgeRun};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw Error("supply a new fixture directory");
  console.log(JSON.stringify(await writeReportFixture(process.argv[2])));
}
