/** Live E2E fixture. Verifies real local export bytes, then scripts complete or partial Judge output. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIMENSIONS, type Judgment } from "../src/offline/judge-contract";
import { MockJudgeProvider, MOCK_USAGE } from "../src/offline/judge-providers";
import { runJudges } from "../src/offline/judge-runner";
import { verifiedJudgeExport } from "../tools/chapter-judge-runner";
import { judgePublication } from "../tools/judge-publication";

const [input, anchor, selection, destination, scenario] = process.argv.slice(2);
const verified = verifiedJudgeExport(input, anchor, JSON.parse(readFileSync(selection, "utf8")));
const packet = verified.units[0].packet;
const evidence = packet.evidence.find(entry => entry.level === "direct" && entry.text.trim());
if (!evidence) throw Error("fixture has no direct evidence");
const prompt = readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
let calls = 0;
const provider = new MockJudgeProvider(async (request, signal) => {
  calls += 1;
  if (scenario === "partial" && calls === 2) return {
    text: null, raw_response: { fixture: "scripted local failure" }, usage: MOCK_USAGE, metadata: {},
    error: { type: "fixture_failure", message: "scripted local failure", retryable: false },
  };
  if (scenario === "partial" && calls === 3) return new MockJudgeProvider().invoke(request, signal);
  if (scenario === "partial" && calls === 4) return {
    text: "invalid json", raw_response: {}, usage: MOCK_USAGE, metadata: {},
  };
  const answer: Judgment = {
    ratings: Object.fromEntries(DIMENSIONS.map(dimension => [dimension, "3"])) as Judgment["ratings"],
    rationale: Object.fromEntries(DIMENSIONS.map(dimension => [dimension, {
      evidence_id: evidence.id, quote: evidence.text, explanation: "Nova 2 Lite / DeepSeek V3.2 / Bedrock · 합성 근거 확인",
    }])) as Judgment["rationale"],
  };
  const text = JSON.stringify(answer);
  return { text, raw_response: { text }, usage: MOCK_USAGE, metadata: {} };
});
const result = await runJudges(verified.units, { run_id: "local-partial-fixture", prompt_source: prompt, provider });
mkdirSync(join(destination, "judge"), { recursive: true, mode: 0o700 });
writeFileSync(join(destination, "judge", "participant-import.json"),
  JSON.stringify(judgePublication(result, verified.units, verified.scope, "mock")), { mode: 0o600 });
