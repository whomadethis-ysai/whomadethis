import {beforeAll, afterAll, expect, it} from "vitest";
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, relative} from "node:path";
import {fileURLToPath} from "node:url";
import {sha256Text} from "../src/hash";
import {agreement as calculateAgreement, scoreSvg, sumRatings} from "../src/offline/chapter-report";
import {writeReportFixture} from "./chapter-report-fixture";
import {buildResearchReport} from "../tools/chapter-research-report";

const root = mkdtempSync(join(tmpdir(), "chapter-report-test-"));
let fixture: Awaited<ReturnType<typeof writeReportFixture>>;
const path = (name: string) => join(root, name);
const read = (name: string) => readFileSync(path(name), "utf8");
const json = (name: string) => JSON.parse(read(name));
beforeAll(async () => {
  fixture = await writeReportFixture(path("fixture"));
  buildResearchReport({...fixture, output: path("report")});
});
afterAll(() => rmSync(root, {recursive: true, force: true}));

it("calculates four-dimension sums and two-repeat means, preserving originals and keeping percentages separate", () => {
  const {documents, chapters} = json("report/report.json");
  expect(documents[0]).toMatchObject({pre: {self_pct: 88}, post: {self_pct: 63}, author_claim_changed: true});
  expect(chapters[0]).toMatchObject({human_sum: 10, human_ownership: 5, nova_r1_sum: 8, nova_r2_sum: 11,
    nova_mean_sum: 9.5, deepseek_r1_sum: 16, deepseek_r2_sum: 20, deepseek_mean_sum: 18});
  expect(sumRatings({content: "uncertain", structure: "3", expression: "3", word: "3"})).toBeNull();
  expect(sumRatings({content: "not_applicable", structure: "3", expression: "3", word: "3"})).toBeNull();
  expect(chapters[2]).toMatchObject({human_sum: 12, nova_mean_sum: 12,
    human: {ratings: {content: "1"}}, judges: [{ratings: {content: "5"}}, {ratings: {content: "5"}}, {}, {}]});
});

it("keeps original positions, breaks the line at exclusions, resumes the partial sum and resets per document", () => {
  const {chapters, overview, documents} = json("report/report.json");
  const [full, empty, gapped] = documents.map((d: {document_id: string}) =>
    chapters.filter((r: {document_id: string}) => r.document_id === d.document_id));
  expect(overview).toMatchObject({chapters: 15, included: 9, excluded: 6});
  expect(full.map((r: {chapter_id: string}) => r.chapter_id)).toEqual(["C01","C02","C03","C04","C05"]);
  expect(full.map((r: {human_cumulative_sum: number}) => r.human_cumulative_sum)).toEqual([10, 20, 32, 42, 52]);
  expect(full[4]).toMatchObject({nova_cumulative_sum: 50, deepseek_cumulative_sum: 90});
  expect(gapped.map((r: {human_cumulative_sum: number | null}) => r.human_cumulative_sum)).toEqual([10, null, 22, 32, 42]);
  expect(gapped[1].exclusion_reasons).toEqual(["human_uncertain:content", "human_not_applicable:structure"]);
  expect(empty.every((r: {include_in_primary_chart: boolean}) => !r.include_in_primary_chart)).toBe(true);
  const fullSvg = read("report/charts/document-001/cumulative-score.svg");
  expect(fullSvg).toContain("C05 · Human · 52");
  expect(fullSvg).toContain("C05 · Amazon Nova 2 Lite · 50");
  expect(fullSvg).toContain("C05 · DeepSeek V3.2 · 90");
  const svg = read("report/charts/document-003/cumulative-score.svg");
  expect(svg).toContain("C02 ×");
  expect(svg).toContain("부분 누적합");
  expect(svg).not.toContain("C02 · Human ·");
  expect(svg).toContain("C03 · Human · 22");
  const line = svg.match(/<path d="([^"]+)" fill="none" stroke="#172554"/)?.[1];
  expect(line?.match(/L/g)).toHaveLength(2); // C03→C04 and C04→C05 only.
  expect(read("report/charts/document-002/cumulative-score.svg")).toContain("표시할 유효한 값 없음");
});

it("records citation errors, abstentions, missing repeats, timeout, retry and late receipts separately", () => {
  const {chapters, validation, cost, agreement, metadata} = json("report/report.json");
  expect(chapters[5].exclusion_reasons).toContain("citation_failure:nova_r1");
  expect(chapters[6].exclusion_reasons).toContain("judge_uncertain:nova_r1:content");
  expect(chapters[6].exclusion_reasons).toContain("judge_not_applicable:nova_r1:structure");
  expect(chapters[7].exclusion_reasons).toContain("failed:deepseek_r2");
  expect(chapters[9].exclusion_reasons).toContain("judge_missing:nova_r2");
  expect(chapters[9].exclusion_reasons).toContain("incomplete_repeats");
  expect(validation.failures.map((r: {status: string}) => r.status)).toEqual(expect.arrayContaining(["timeout", "late_not_accepted", "failed"]));
  expect(cost.rows[0]).toMatchObject({independent_calls: 60, attempts: 61, retry_attempts: 1, unknown_attempts: 1, estimated_usd: null});
  expect(validation.cost_snapshot_matches_journal).toBe(true);
  expect(metadata).toMatchObject({execution_mode: "mock", actual_model_calls: 0});
  expect(read("report/report.md")).toContain("Mock / 합성 평가");
  expect(calculateAgreement([]).statistics[0]).toMatchObject({denominator: 0, exact: "NOT_ESTIMABLE",
    within_1: "NOT_ESTIMABLE", quadratic_weighted_kappa: "NOT_ESTIMABLE"});
  const statistic = agreement.statistics.find((r: {dimension: string; left: string; right: string}) =>
    r.dimension === "content" && r.left === "Nova R1" && r.right === "Nova R2");
  expect(statistic).toMatchObject({denominator: 12, excluded: 3, exact_count: 3, within_1_count: 12, quadratic_weighted_kappa: 0.75});
});

it("escapes SVG labels and researcher Markdown without active markup", () => {
  const injection = '"><script>&\u0000';
  const svg = scoreSvg(injection, injection, injection, [injection], [{label: injection, values: [10], excluded: false}]);
  expect(svg).not.toContain("<script>");
  expect(svg).not.toContain("\u0000");
  expect(svg).toContain("&lt;script&gt;&amp;");
  expect(read("report/report.md")).toContain("&lt;script&gt; &amp;");
});

it("aligns surviving AI-marked characters and ownership in separate panels, including zero and missing", () => {
  const {chapters} = json("report/report.json");
  expect(chapters.slice(0, 5).map((r: {final_ai_chars: number}) => r.final_ai_chars)).toEqual([3, 0, 0, 0, 0]);
  const svg = read("report/charts/document-001/record-and-ownership.svg");
  expect(svg).toContain('y="425"');
  expect(svg.match(/C0[1-5] · AI 출처 잔존 글자 수 · \d+/g)).toEqual([
    "C01 · AI 출처 잔존 글자 수 · 3", ...["C02", "C03", "C04", "C05"].map(ch => ch + " · AI 출처 잔존 글자 수 · 0"),
  ]);
  expect(svg).toContain("C01 · 주관적 소유감 · 5");
  const missing = read("report/charts/document-002/record-and-ownership.svg");
  expect(missing).toContain("C05 (결측)");
  expect(missing).not.toContain("C05 · 주관적 소유감 ·");
});

it("shows the PRE to POST change and claim transition, without joining a missing response", () => {
  const {documents} = json("report/report.json");
  expect(documents[0]).toMatchObject({self_pct_change_pp: -25, author_claim_changed: true});
  expect(documents[1]).toMatchObject({self_pct_change_pp: null, author_claim_changed: null});
  const svg = read("report/charts/document-001/pre-post-perception.svg");
  expect(svg).toContain("PRE 88% · POST 63% · 변화 -25%p · 저자 주장 yes → unsure");
  expect(svg).toMatch(/<path d="M[^"]+ L[^"]+" fill="none" stroke="#172554"/);
  const missing = read("report/charts/document-002/pre-post-perception.svg");
  expect(missing).toContain("POST (결측)");
  expect(missing).toContain("변화 결측 · 저자 주장 yes → 결측");
  expect(missing).not.toMatch(/<path d="M[^"]+ L[^"]+" fill="none" stroke="#172554"/);
});

it("produces identical content hashes across different generation times and refuses overwrite", () => {
  buildResearchReport({...fixture, output: path("report-b"), now: () => "2099-01-01T00:00:00Z"});
  const first = json("report/report-manifest.json"), second = json("report-b/report-manifest.json");
  expect(first.generated_at).not.toBe(second.generated_at);
  expect(first.files).toEqual(second.files);
  for (const [name, hash] of Object.entries(first.files)) expect(sha256Text(read("report/" + name))).toBe(hash);
  expect(() => buildResearchReport({...fixture, output: path("report")})).toThrow(/EEXIST/);
  expect(() => buildResearchReport({...fixture, output: join(fixture.exportDir, "forbidden")})).toThrow(/outside/);
});

it("rejects export anchor and byte mismatches before writing", () => {
  expect(() => buildResearchReport({...fixture, exportHash: "0".repeat(64), output: path("bad-anchor")})).toThrow(/anchor/);
  const exportDir = path("bad-export");
  cpSync(fixture.exportDir, exportDir, {recursive: true});
  writeFileSync(join(exportDir, "member1/synthetic-complete/surveys.json"), "{}");
  expect(() => buildResearchReport({...fixture, exportDir, output: path("bad-bytes")})).toThrow(/checksum/);
});

it.each(["prompt", "rubric", "plan-rubric", "model", "packet", "audit", "cross-session", "late"] as const)(
  "fails closed on %s identity tampering", kind => {
    const judgeRun = path("mutated-" + kind);
    cpSync(fixture.judgeRun, judgeRun, {recursive: true});
    const file = (name: string) => join(judgeRun, name);
    const edit = (name: string, modify: (v: any) => void) => {
      const value = JSON.parse(readFileSync(file(name), "utf8"));
      modify(value);
      writeFileSync(file(name), JSON.stringify(value));
    };
    const plan = JSON.parse(readFileSync(file("judge/plan.json"), "utf8"));
    if (kind === "prompt") edit("judge/plan.json", v => {v.prompt_sha256 = "0".repeat(64);});
    if (kind === "plan-rubric") edit("judge/plan.json", v => {v.rubric_version = "forged";});
    if (kind === "rubric") edit("judge/instructions.json", v => {v.rubric_version = "forged";});
    if (kind === "model") edit("judge/plan.json", v => {for (const c of v.calls) if (c.model.key === "nova") c.model.model_id = "unapproved";});
    if (kind === "packet") edit("packets/" + plan.calls[0].unit_id.replaceAll(":", "-") + ".json", v => {v.chapter_text = "forged";});
    if (kind === "audit") edit("private-source-audit/0.json", v => {v.export_manifest_sha256 = "forged";});
    if (kind === "cross-session") edit("judge/final.json", v => {v[0].unit_id = plan.calls[20].unit_id;});
    if (kind === "late") edit("judge/final.json", v => {
      const late = readFileSync(file("judge/attempts.jsonl"), "utf8").trim().split("\n").map(s => JSON.parse(s))
        .find(r => r.event === "late_response");
      v.find((f: {independent_call_id: string}) => f.independent_call_id === late.independent_call_id).attempt_id = late.attempt_id;
    });
    const load = () => buildResearchReport({...fixture, judgeRun, output: path("bad-" + kind)});
    if (kind === "plan-rubric") expect(load).toThrow(/Judge plan identity.*Rubric mismatch/);
    else expect(load).toThrow();
  },
);


it("rejects direct and symlinked output into the checkout", () => {
  const editor = fileURLToPath(new URL("../../../", import.meta.url));
  const alias = path("checkout-link");
  symlinkSync(editor, alias);
  const linkedCheckout = path("other-worktree");
  mkdirSync(linkedCheckout);
  writeFileSync(join(linkedCheckout, ".git"), "gitdir: /unused/test-marker\n");
  for (const output of [join(editor, "research-output"), relative(process.cwd(), join(editor, "research-output")),
    join(alias, "research-output"), join(linkedCheckout, "research-output")]) {
    expect(() => buildResearchReport({...fixture, output}))
      .toThrow(/outside the Git checkout/);
  }
});

it("names the V1 method and packet format and fails closed on an unknown method or record version", () => {
  const {metadata} = json("report/report.json");
  expect(metadata).toMatchObject({judge_method: "judge-v1-2x2", packet_format: "V1", validator_version: null,
    prompt_version: "chapter-judge-prompt-v1"});
  const variant = (name: string, file: string, modify: (text: string) => string) => {
    const judgeRun = path("method-" + name);
    cpSync(fixture.judgeRun, judgeRun, {recursive: true});
    writeFileSync(join(judgeRun, file), modify(readFileSync(join(judgeRun, file), "utf8")));
    return () => buildResearchReport({...fixture, judgeRun, output: path("bad-method-" + name)});
  };
  const firstFinished = (text: string, add: Record<string, unknown>) => {
    const lines = text.trim().split("\n");
    const i = lines.findIndex(line => JSON.parse(line).event === "attempt_finished");
    lines[i] = JSON.stringify({...JSON.parse(lines[i]), ...add});
    return lines.join("\n") + "\n";
  };
  expect(variant("plan", "judge/plan.json", t => JSON.stringify({...JSON.parse(t), method: "judge-v9"})))
    .toThrow(/unknown Judge method/);
  expect(variant("record", "judge/attempts.jsonl", t => firstFinished(t, {record_version: "judge-call-record-v9"})))
    .toThrow(/unknown Judge record version/);
  expect(variant("v2", "judge/attempts.jsonl", t => firstFinished(t, {record_version: "judge-call-record-v2", method: "judge-b6-pnoexample-2x2"})))
    .toThrow(/unknown Judge record version/);
});
