/**
 * The research report on a B6 (judge-b6-pnoexample-2x2) Judge run: wires rebuilt and every reply
 * re-validated through the vendored Python adapter, so this runs in the judge-b6 vitest project.
 */
import {afterAll, beforeAll, expect, it} from "vitest";
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sha256Json} from "../src/hash";
import {JUDGE_METHODS} from "../src/offline/judge-contract";
import {B6_VALIDATOR_VERSION} from "../src/offline/judge-b6";
import {buildResearchReport} from "../tools/chapter-research-report";
import {writeB6ReportFixture} from "./chapter-report-b6-fixture";

const root = mkdtempSync(join(tmpdir(), "chapter-report-b6-"));
const path = (name: string) => join(root, name);
let fixture: ReturnType<typeof writeB6ReportFixture>;
// unit 0: nova r1 raw JSON, deepseek r2 a forged quote; everything else a single ```json fence.
beforeAll(() => {
  fixture = writeB6ReportFixture(path("fixture"), c => c.unit_index === 0 && c.model_key === "nova" && c.repeat_index === 1 ? "raw"
    : c.unit_index === 0 && c.model_key === "deepseek" && c.repeat_index === 2 ? "forged" : "fenced");
  buildResearchReport({...fixture, output: path("report")});
}, 180_000);
afterAll(() => rmSync(root, {recursive: true, force: true}));
const report = (dir = "report") => JSON.parse(readFileSync(path(`${dir}/report.json`), "utf8"));

it("counts a single-fenced B6 reply as succeeded and names the method, wire format and validator", {timeout: 180_000}, () => {
  const {metadata, chapters, validation} = report();
  expect(metadata).toMatchObject({judge_method: JUDGE_METHODS.B6, packet_format: "B6", validator_version: B6_VALIDATOR_VERSION,
    prompt_version: "chapter-judge-prompt-p-noexample-v1",
    prompt_sha256: "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7"});
  expect(chapters).toHaveLength(fixture.units);
  const statuses = chapters.map((c: {judges: {status: string}[]}) => c.judges.map(j => j.status));
  expect(statuses[0]).toEqual(["succeeded", "succeeded", "succeeded", "invalid_response"]);
  for (const row of statuses.slice(1)) expect(row).toEqual(["succeeded", "succeeded", "succeeded", "succeeded"]);
  expect(chapters[1].judges[0].ratings).toEqual({content: "3", structure: "3", expression: "3", word: "3"});
  expect(validation.failures).toHaveLength(1);
  const md = readFileSync(path("report/report.md"), "utf8");
  expect(md).toContain(JUDGE_METHODS.B6);
  expect(md).toContain(B6_VALIDATOR_VERSION);
  const provenance = JSON.parse(readFileSync(path("report/appendix/judge-provenance.json"), "utf8"));
  // Sealed on the V1 packet: only EV: ids reach the report.
  for (const p of Object.values(provenance.calls) as {status: string; rationale: Record<string, {evidence_id: string}> | null}[]) {
    if (p.status === "succeeded") expect(Object.values(p.rationale!).every(r => r.evidence_id.startsWith("EV:"))).toBe(true);
  }
});

function mutate(name: string, edit: (records: Record<string, any>[]) => void) {
  const judgeRun = path("run-" + name);
  cpSync(fixture.judgeRun, judgeRun, {recursive: true});
  const file = join(judgeRun, "judge/attempts.jsonl");
  const records = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
  edit(records);
  writeFileSync(file, records.map(r => JSON.stringify(r) + "\n").join(""));
  return () => buildResearchReport({...fixture, judgeRun, output: path("bad-" + name)});
}
const finished = (records: Record<string, any>[]) => records.filter(r => r.event === "attempt_finished");

it("fails closed on an unknown or missing record version, a drifted wire or a mixed method", {timeout: 180_000}, () => {
  expect(mutate("v9", r => {finished(r)[0].record_version = "judge-call-record-v9";})).toThrow(/unknown Judge record version/);
  expect(mutate("v1", r => {delete finished(r)[0].record_version;})).toThrow(/unknown Judge record version/);
  expect(mutate("wire", r => {finished(r)[0].wire_sha256 = "0".repeat(64);})).toThrow(/B6 wire drift/);
  expect(mutate("method", r => {finished(r)[0].method = JUDGE_METHODS.V1;})).toThrow(/method or validator/);
});

it("does not count a recorded success whose stored reply dual() no longer accepts", {timeout: 180_000}, () => {
  let attempt = "";
  const load = mutate("reply", r => {
    const record = finished(r).find(x => x.status === "succeeded")!;
    attempt = record.attempt_id;
    record.raw_response = {...record.raw_response, text: record.raw_response.text + "\n```"};
    record.raw_response_sha256 = sha256Json(record.raw_response);
  });
  load();
  const provenance = JSON.parse(readFileSync(path("bad-reply/appendix/judge-provenance.json"), "utf8"));
  const call = (Object.values(provenance.calls) as {attempt_id: string; status: string; ratings: unknown}[])
    .find(c => c.attempt_id === attempt)!;
  expect(call).toMatchObject({status: "judge_invalid", ratings: null});
});
