/** Live E2E fixture. Validates exported packets before running scripted numeric and partial judgments. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIMENSIONS, type Judgment } from "../src/offline/judge-contract";
import { MockJudgeProvider, MOCK_USAGE } from "../src/offline/judge-providers";
import { planJudges, runJudges } from "../src/offline/judge-runner";
import { verifiedJudgeExport } from "../tools/chapter-judge-runner";
import { judgePublication } from "../tools/judge-publication";

const [input, anchor, selection, destination, patterns] = process.argv.slice(2);
const ids: string[] = JSON.parse(readFileSync(selection, "utf8"));
const scores: Judgment["ratings"][keyof Judgment["ratings"]][][][] = JSON.parse(patterns);
const verified = verifiedJudgeExport(input, anchor, ids);
const prompt = readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
const options = {run_id: "local-visual-fixture", prompt_source: prompt};
const plan = planJudges(verified.units, options);
const provider = new MockJudgeProvider(async request => {
  const call = plan.calls.find(row => row.independent_call_id === request.independent_call_id)!;
  const chapter = ids.indexOf(call.unit_id);
  const slot = (call.model.key === "nova" ? 0 : 2) + call.repeat_index - 1;
  if (chapter === 2 && slot === 1) return {
    text: null, raw_response: {fixture: "scripted local failure"}, usage: MOCK_USAGE, metadata: {},
    error: {type: "fixture_failure", message: "scripted local failure", retryable: false},
  };
  if (chapter === 2 && slot === 3) return {
    text: "invalid json", raw_response: {}, usage: MOCK_USAGE, metadata: {},
  };
  const packet = verified.units.find(unit => unit.packet.unit_id === call.unit_id)!.packet;
  const evidence = packet.evidence.find(entry => ["direct", "candidate", "global"].includes(entry.level) && entry.text.trim());
  if (!evidence) throw Error("fixture has no citable evidence");
  const ratings = Object.fromEntries(DIMENSIONS.map((axis,i) => [axis, scores[chapter]?.[i][slot] ?? "3"])) as Judgment["ratings"];
  const rationale = Object.fromEntries(DIMENSIONS.map(axis => {
    const numeric = /^[1-5]$/.test(ratings[axis]);
    return [axis, {evidence_id: numeric ? evidence.id : null, quote: numeric ? evidence.text : null,
      explanation: "Nova 2 Lite / DeepSeek V3.2 / Bedrock · 합성 근거 확인"}];
  })) as Judgment["rationale"];
  const text = JSON.stringify({ratings, rationale} satisfies Judgment);
  return {text, raw_response: {text}, usage: MOCK_USAGE, metadata: {}};
});
const result = await runJudges(verified.units, {...options, provider});
mkdirSync(join(destination, "judge"), {recursive: true, mode: 0o700});
writeFileSync(join(destination, "judge", "participant-import.json"),
  JSON.stringify(judgePublication(result, verified.units, verified.scope, "mock")), {mode: 0o600});
