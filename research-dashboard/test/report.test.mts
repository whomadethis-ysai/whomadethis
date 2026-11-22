import assert from "node:assert/strict";
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadDataset,sessionDetail } from "../dataset.mts";
import { makeReport } from "../report.mts";
import { TEAM_SCOPE } from "../team-scope.mts";
import { fixture,anchorFor } from "./fixtures.mts";
import { sha256Json } from "../../editor/packages/editor-sdk/src/hash.ts";
import { writeManifest } from "../../editor/packages/editor-sdk/test/chapter-export-fixture.ts";
import { analyzeJudgeStudy } from "../../editor/packages/editor-sdk/tools/judge-study-analysis.ts";
import { readVerifiedExport } from "../../editor/packages/editor-sdk/tools/chapter-packet-export.ts";

const area = (report,id) => report.areas.find(a=>a.id===id)!;
test("all twelve registry areas and their explanation survive an anchored empty export", t => {
  const f=fixture("empty"); t.after(f.dispose);
  const report=makeReport(loadDataset(f.root,f.anchor));
  assert.equal(report.source.integrity,"AVAILABLE");
  assert.equal(report.totals.complete,0);
  assert.deepEqual(report.areas.map(a=>a.id),Array.from({length:12},(_,i)=>"R"+String(i+1).padStart(2,"0")));
  for(const a of report.areas){
    assert.ok(a.question && a.why && a.missing && a.next && a.source && a.designRequirements.length && a.mappingStatus.length);
    assert.ok(a.charts.length);
  }
  assert.equal(area(report,"R09").data,"NOT_INSTRUMENTED");
  assert.deepEqual(report.teamAreas.map(a=>a.id),["T01","T02","T03","T04","T05"]);
  assert.ok(TEAM_SCOPE.every(a=>a.source.endsWith("/64") && a.missing && a.designRequirements.length));
  assert.equal(area(report,"R09").approval,"APPROVAL_PENDING");
  assert.equal(area(report,"R10").approval,"UNKNOWN");
  assert.equal(area(report,"R02").charts[0].rows.length,0);
});

test("Manifest anchor, file bytes, and session replay fail at separate boundaries", t => {
  const f=fixture("failed"); t.after(f.dispose);
  assert.equal(loadDataset(f.root,"0".repeat(64)).integrity,"VALIDATION_FAILED");
  const dataset=loadDataset(f.root,f.anchor);
  assert.equal(dataset.integrity,"AVAILABLE");
  assert.equal(dataset.sessions[0].integrity,"VALIDATION_FAILED");
  assert.match(dataset.sessions[0].reason,/Replay/);
  assert.equal(makeReport(dataset).totals.excluded,1);
  appendFileSync(join(f.root,"u00","bad-replay","meta.json")," ");
  const tampered=loadDataset(f.root,f.anchor);
  assert.equal(tampered.integrity,"VALIDATION_FAILED");
  assert.equal(tampered.sessions.length,0);
  assert.match(tampered.message,/checksum mismatch/);
});

test("completed, unique, first-enrolled and RQ1 complete pair denominators stay separate", t => {
  const f=fixture();t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor,true);
  const report=makeReport(dataset);
  assert.equal(report.source.synthetic,true);
  assert.equal(report.totals.complete,7);
  assert.equal(report.totals.participants,6);
  assert.equal(report.totals.repeated,1);
  assert.equal(report.totals.allocated,7);
  const analysis=analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  assert.deepEqual(report.rq1,analysis.rq1);
  assert.ok(report.strata.every(key=>JSON.parse(key).length===8));
  assert.equal(report.rq1["fixture-preview"].difference_of_mean_deltas,9);
  assert.equal(report.rq1["fixture-preview"].B.exposed,0);
  assert.equal(report.rq1["fixture-preview"].B.mock_exposed,3);
  const A=makeReport(dataset,new URLSearchParams({arm:"A"}));
  assert.equal(A.totals.complete,4);
  assert.deepEqual(A.rq1,{});
  assert.ok(A.areas.find(a=>a.id==="R07")!.charts.find(c=>c.id==="judgeStatus")!.rows.length);
  assert.ok(A.totals.allocated > A.totals.complete);
  const provenance = sessionDetail(dataset.sessions[0]);
  assert.equal(provenance.final,provenance.replay?.at(-1)?.text);
  assert.equal(provenance.chapters.length,3);
  for (const chapter of provenance.chapters) {
    assert.equal(provenance.chapterReplay?.[chapter.id].turns.at(-1)?.text,chapter.text);
  }
});

test("RQ2 counts numeric pairs and preserves invalid and missing calls", t=>{
  const f=fixture();t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor);
  const report=makeReport(dataset);
  const analysis=analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  const expected=analysis.rq2.agreement["fixture-preview/mock/content/nova_repeat"];
  assert.equal(area(report,"R07").data,"PARTIAL");
  const plots=area(report,"R07").charts;
  const compare=plots.find(chart=>chart.id==="agreement")!.rows.find(row=>row.label==="mock · 내용 · nova 반복")!;
  assert.equal(compare.value,100*expected.exact_matches/expected.numeric_pairs);
  assert.match(compare.detail!,new RegExp("숫자 "+expected.numeric_pairs+"쌍 / 전체 "+expected.total_pairs+"쌍"));
  const statuses=plots.find(chart=>chart.id==="judgeStatus")!.rows;
  assert.equal(statuses.find(row=>row.label.includes("invalid_response"))?.value,3);
  assert.equal(statuses.find(row=>row.label.includes("missing"))?.value,3);
  const nova=makeReport(dataset,new URLSearchParams({model:"nova",chapter:dataset.sessions[0].chapters[0].id}));
  assert.ok(area(nova,"R07").charts.flatMap(c=>c.rows).every(row=>!row.label.includes("deepseek")));
});

test("signed fabricated quote invalidates Judge independently of session completion", t=>{
  const f=fixture();t.after(f.dispose);
  const file=join(f.root,"u01","synthetic-01","judge_disclosure.json");
  const rows=JSON.parse(readFileSync(file,"utf8"));
  const p=JSON.parse(rows.RESULT.projection);
  p.chapters[0].calls[0].judgment.rationale.content.quote="actual evidence does not contain this fabricated quote";
  rows.RESULT.projection=JSON.stringify(p);
  rows.RESULT.projection_sha256=sha256Json(p);
  writeFileSync(file,JSON.stringify(rows));
  writeManifest(f.root);
  const dataset=loadDataset(f.root,anchorFor(f.root));
  assert.equal(dataset.sessions[0].judgeError,true);
  assert.equal(dataset.sessions[0].ready,true);
  assert.equal(makeReport(dataset).totals.judgeInvalid,1);
});

test("different design strata are never combined and missing exports stay unknown", t=>{
  const f=fixture();t.after(f.dispose);
  const ds=loadDataset(f.root,f.anchor);
  const moved=ds.sessions[0];
  moved.stratum=JSON.stringify(["other",moved.protocol,moved.ui,moved.scope]);
  const report=makeReport(ds);
  assert.equal(report.strata.length,2);
  assert.equal(report.totals.complete,1);
  const noData=makeReport(loadDataset());
  assert.equal(noData.source.integrity,"UNKNOWN");
  assert.equal(area(noData,"R01").data,"UNKNOWN");
});

test("copyright writing variant and task version have a separate cohort",t=>{
  const f=fixture();t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor);
  const base=dataset.sessions[0];
  const separate={...base,variant:"rubric-copyright",taskVersion:"creative-free-v1",
    stratum:JSON.stringify([base.experiment,"rubric-copyright",base.protocol,base.ui,base.scope,
      base.analysisVersion,base.rubricVersion,"creative-free-v1"])};
  const report=makeReport({...dataset,sessions:[...dataset.sessions,separate]});
  assert.equal(report.strata.length,2);
  assert.ok(report.options.variant.includes("rubric-copyright"));
  assert.equal(report.totals.complete,7);
  assert.equal(report.teamAreas.length,5);
});

test("team copyright answers remain separate and preserve unavailable K1-K7 coding",t=>{
  const f=fixture();t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor);
  const original=dataset.sessions[0];
  const creative={...original,variant:"rubric-copyright",protocol:"none",arm:"",scope:"",judge:null,
    taskVersion:"creative-free-v1",analysisVersion:"copyright-analysis-v2",
    rubricVersion:"kr-guide-2025-06-rubric-2026-11-14",
    surveys:{pre:{...original.surveys.pre,registration_guess:"full",ownership:4},
      post:{...original.surveys.post,registration_guess:"partial",ownership:3,solo_difference:5}},
    fields:[...original.fields,"registration","ownershipSurvey","soloDifference","studyVersions"],
    stratum:JSON.stringify([original.experiment,"rubric-copyright","none",original.ui,"",
      "copyright-analysis-v2","kr-guide-2025-06-rubric-2026-11-14","creative-free-v1"])};
  const report=makeReport({...dataset,sessions:[...dataset.sessions,creative]},new URLSearchParams({variant:"rubric-copyright"}));
  assert.equal(report.totals.complete,1);
  assert.equal(report.areas.length,12);
  assert.equal(report.teamAreas.find(a=>a.id==="T03")!.charts.find(c=>c.id==="teamRegistration")!.rows.length,2);
  assert.equal(report.teamAreas.find(a=>a.id==="T03")!.charts.find(c=>c.id==="teamOwnership")!.rows.length,2);
  assert.equal(report.teamAreas.find(a=>a.id==="T05")!.charts.find(c=>c.id==="teamSolo")!.rows[0].value,1);
  assert.equal(report.teamAreas.find(a=>a.id==="T04")!.charts.find(c=>c.id==="teamGuide")!.rows.length,0);
});

test("duplicate session IDs do not inflate participation or completion",t=>{
  const f=fixture();t.after(f.dispose);
  const target=join(f.root,"u09","synthetic-01");
  cpSync(join(f.root,"u01","synthetic-01"),target,{recursive:true});
  const meta=join(target,"meta.json");
  writeFileSync(meta,JSON.stringify({...JSON.parse(readFileSync(meta,"utf8")),member_id:"u09"}));
  writeManifest(f.root);
  const report=makeReport(loadDataset(f.root,anchorFor(f.root)));
  assert.equal(report.totals.duplicates,2);
  assert.equal(report.totals.complete,6);
});
