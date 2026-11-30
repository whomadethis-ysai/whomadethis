import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { JUDGE_METHOD_COHORTS,TEST_COHORT,loadDataset,sessionDetail,validSurveyReason } from "../dataset.mts";
import { makeReport } from "../report.mts";
import { redactReport } from "../share.mts";
import { TEAM_SCOPE } from "../team-scope.mts";
import { fixture,anchorFor,copyrightFixture,changeRepeatAssignment,changeFixtureRubric,republishAsB6,V1_PROMPT_SHA256 } from "./fixtures.mts";
import { copyrightSheetRows } from "../../editor/packages/editor-sdk/src/copyright-analysis.ts";
import { eventContentHash, sha256Json } from "../../editor/packages/editor-sdk/src/hash.ts";
import { verifyCoderSheet } from "../coder-input.mts";
import { verifyExportSession } from "../../editor/scripts/verify-export-session.mts";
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
  assert.equal(report.rq1["fixture-preview"].B.mock_exposed,2);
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

test("changed assignment excludes both sessions visibly and preserves the remaining official analyses", t=>{
  const f=fixture();t.after(f.dispose);
  const agreement = (report:ReturnType<typeof makeReport>) => area(report,"R07").charts
    .find(chart=>chart.id==="agreement")!.rows.find(row=>row.label==="mock · 내용 · nova 반복")!;
  const baseline=makeReport(loadDataset(f.root,f.anchor));
  const official=analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  assert.equal(official.rq2.agreement["fixture-preview/mock/content/nova_repeat"].total_pairs,21);
  assert.match(agreement(baseline).detail!,/전체 21쌍/);
  assert.equal(baseline.totals.judgeInvalid,0);
  assert.deepEqual(baseline.rq1,official.rq1);

  changeRepeatAssignment(f.root);
  const anchor=anchorFor(f.root);
  const files=readVerifiedExport(f.root,anchor);
  // Official analysis rejects inconsistent assignment. Compare after the existing participant exclusion.
  assert.throws(()=>analyzeJudgeStudy(files),/assignment changed|inconsistent exposure receipt/);
  const eligible=analyzeJudgeStudy(new Map([...files].filter(([name])=>!name.startsWith("u01/"))));
  const data=loadDataset(f.root,anchor);
  const report=makeReport(data);
  assert.equal(eligible.rq2.agreement["fixture-preview/mock/content/nova_repeat"].total_pairs,15);
  assert.match(agreement(report).detail!,/전체 15쌍/);
  assert.equal(report.totals.judgeInvalid,2);
  assert.equal(area(report,"R07").validation,"VALIDATION_FAILED");
  assert.ok(area(report,"R07").statuses.includes("VALIDATION_FAILED"));
  assert.deepEqual(report.rq1,eligible.rq1);
  assert.deepEqual([report.rq1["fixture-preview"].A.total,report.rq1["fixture-preview"].A.paired],[3,2]);

  for(const sid of ["synthetic-01","synthetic-08"]){
    const session=data.sessions.find(s=>s.sid===sid)!;
    assert.match(session.judgeError,/배정 불일치.*RQ2.*제외/);
    const detail=sessionDetail(session);
    assert.equal(detail.judgeError,session.judgeError);
    assert.deepEqual(detail.judge,[]);
  }
  const normal=data.sessions.filter(s=>s.member!=="u01").flatMap(s=>sessionDetail(s).judge);
  assert.deepEqual(normal,eligible.rq2.chapters);
});

function editDisclosure(root:string, member:string, sid:string, edit:(rows:any)=>void) {
  const file=join(root,member,sid,"judge_disclosure.json");
  const rows=JSON.parse(readFileSync(file,"utf8"));
  edit(rows);
  writeFileSync(file,JSON.stringify(rows));
  writeManifest(root);
}

function damageCitation(rows:any) {
  const result=JSON.parse(rows.RESULT.projection);
  result.chapters[0].calls[0].judgment.rationale.expression.quote="source never contained this fabricated quote";
  rows.RESULT.projection=JSON.stringify(result);
  rows.RESULT.projection_sha256=sha256Json(result);
}

test("A facts-only and B unavailable preserve RQ1 when later RQ2 citations are invalid", t=>{
  const f=fixture();t.after(f.dispose);
  const baseline=analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  editDisclosure(f.root,"u01","synthetic-01",damageCitation);
  editDisclosure(f.root,"u06","synthetic-06",damageCitation);
  const anchor=anchorFor(f.root);
  const dataset=loadDataset(f.root,anchor);
  const report=makeReport(dataset);
  assert.equal(report.totals.judgeInvalid,2);
  assert.equal(report.totals.judgeReceiptInvalid,0);
  assert.deepEqual(report.rq1,baseline.rq1);
  assert.deepEqual(report.rq1,analyzeJudgeStudy(readVerifiedExport(f.root,anchor)).rq1);
  const rq1=report.rq1["fixture-preview"];
  assert.equal(rq1.A.total,4);
  assert.equal(rq1.A.paired,3);
  assert.equal(rq1.B.unavailable_exposed,1);
  assert.equal(rq1.B.mock_scores_exposed,2);
  for (const [sid,status] of [["synthetic-01","facts_only"],["synthetic-06","unavailable"]]) {
    const session=dataset.sessions.find(row=>row.sid===sid)!;
    const detail=sessionDetail(session);
    assert.equal(session.ready,true);
    assert.match(session.judgeError,/근거/);
    assert.equal(detail.exposure.status,status);
    assert.equal(detail.exposure.numeric_slots,0);
    assert.equal(detail.judge.length,0);
  }
  assert.equal(area(report,"R07").validation,"VALIDATION_FAILED");
  assert.equal(area(report,"R06").validation,"AVAILABLE");
});

test("execution filters separate validated mode, missing and unverifiable publication", t=>{
  for (const mode of ["bedrock","mock"] as const) {
    const f=fixture("rich",mode);t.after(f.dispose);
    const baseline=loadDataset(f.root,f.anchor);
    assert.equal(baseline.sessions.find(s=>s.sid==="synthetic-01")!.mode,mode);
    assert.equal(baseline.sessions.find(s=>s.sid==="synthetic-07")!.mode,"no_run");
    editDisclosure(f.root,"u01","synthetic-01",damageCitation);
    const dataset=loadDataset(f.root,anchorFor(f.root));
    const damaged=dataset.sessions.find(s=>s.sid==="synthetic-01")!;
    assert.equal(damaged.mode,"unverified");
    assert.equal(damaged.publication,"validation_failed");
    assert.equal(damaged.disclosure,"facts_only");
    assert.equal(sessionDetail(damaged).publicationEvidence,null);
    const filtered=makeReport(dataset,new URLSearchParams({mode:"unverified"}));
    assert.deepEqual(filtered.sessions.map(row=>row.session),["synthetic-01"]);
    assert.equal(area(filtered,"R07").validation,"VALIDATION_FAILED");
    assert.deepEqual(makeReport(dataset).rq1,makeReport(baseline).rq1);
  }
});

test("B available requires both verified result and receipt and preserves verified assignment", t=>{
  const f=fixture();t.after(f.dispose);
  editDisclosure(f.root,"u02","synthetic-02",damageCitation);
  editDisclosure(f.root,"u04","synthetic-04",rows=>{rows.EXPOSURE.display_sha256="0".repeat(64);});
  const dataset=loadDataset(f.root,anchorFor(f.root));
  const report=makeReport(dataset);
  const b=report.rq1["fixture-preview"].B;
  assert.equal(b.total,3);
  assert.equal(b.paired,3);
  assert.equal(b.mock_scores_exposed,0);
  assert.equal(report.totals.judgeReceiptInvalid,2);
  assert.equal(report.totals.judgeInvalid,1);
  for (const sid of ["synthetic-02","synthetic-04"]) {
    const session=dataset.sessions.find(s=>s.sid===sid)!;
    assert.equal(session.disclosure,"validation_failed");
    assert.ok(session.judgeReceiptError);
    assert.equal(sessionDetail(session).exposure,null);
  }
  const damagedReceipt=dataset.sessions.find(s=>s.sid==="synthetic-04")!;
  assert.equal(sessionDetail(damagedReceipt).judge.length,3);
});


test("a synthetic Bedrock projection preserves model/repeat validation and exposure accounting",t=>{
  const f=fixture("rich","bedrock");t.after(f.dispose);
  const data=loadDataset(f.root,f.anchor);
  const report=makeReport(data);
  const official=analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  assert.deepEqual(report.rq1,official.rq1);
  assert.equal(report.rq1["fixture-preview"].B.exposed,2);
  assert.equal(report.rq1["fixture-preview"].B.mock_scores_exposed,0);
  assert.ok(data.sessions.some(s=>s.mode==="bedrock"));
  assert.ok(data.sessions.filter(s=>s.judge).every(s=>!s.judgeError));
  const session=data.sessions.find(s=>s.sid==="synthetic-02")!;
  assert.deepEqual(sessionDetail(session).judge.map(ch=>
    ch.calls.map(call=>[call.model_key,call.repeat_index])),
    Array.from({length:3},()=>[["nova",1],["nova",2],["deepseek",1],["deepseek",2]]));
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

test("study test account sessions (META is_test) get their own cohort and are never the default",t=>{
  const f=copyrightFixture(true); t.after(f.dispose);
  const plain=makeReport(loadDataset(f.root,f.anchor,true));
  const metaPath=join(f.root,"synthetic-author","new-v5","meta.json");
  writeFileSync(metaPath,JSON.stringify({...JSON.parse(readFileSync(metaPath,"utf8")),is_test:true})+"\n");
  writeManifest(f.root);
  const dataset=loadDataset(f.root,anchorFor(f.root),true);
  const tested=dataset.sessions.find(s=>s.sid==="new-v5")!;
  assert.equal(tested.isTest,true);
  assert.equal(JSON.parse(tested.stratum).at(-1),TEST_COHORT);
  assert.ok(dataset.sessions.filter(s=>s.sid!=="new-v5").every(s=>!s.isTest && JSON.parse(s.stratum).at(-1)!==TEST_COHORT));
  const report=makeReport(dataset);
  assert.ok(!plain.strata.includes(tested.stratum) && report.strata.includes(tested.stratum));
  assert.notEqual(report.chosen,tested.stratum);
  assert.equal(report.totals.test,1);
  assert.equal(plain.totals.test,0);
  assert.equal(report.sessions.find(row=>row.session==="new-v5")!.test,true);
  // Picked on purpose, the test cohort holds only test sessions.
  const only=makeReport(dataset,new URLSearchParams({stratum:tested.stratum}));
  assert.equal(only.chosen,tested.stratum);
  assert.equal(only.totals.cohort,1);
});

test("copyright variants and saved v4/v5 remain distinct while official v5 analyzes replay",t=>{
  const f=copyrightFixture(); t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor,true);
  const old=dataset.sessions.find(s=>s.sid==="old-v4")!;
  const current=dataset.sessions.find(s=>s.sid==="new-v5")!;
  const preview=dataset.sessions.find(s=>s.sid==="new-preview")!;
  assert.equal(preview.ready,true,preview.reason);
  assert.equal(old.analysisVersion,"copyright-analysis-v4");
  assert.equal(old.copyright!.analysis.schema,"copyright-analysis-v5");
  assert.equal(old.copyright!.comparison.uniqueWordsMethod,"unique-words-suffix-v2");
  assert.notEqual(old.stratum,current.stratum);
  assert.notEqual(current.stratum,preview.stratum);
  assert.equal(preview.copyright!.cells.pct_sum_pre,115);
  assert.equal(preview.copyright!.cells.pct_sum_post,80);
  assert.equal(preview.copyright!.sheet.soloInstructions.solo.filter,"quote-strip-v1");
  assert.ok(preview.copyright!.analysis.sentences.some(row=>row.new_in_polish));
  assert.ok(preview.copyright!.analysis.sentences.some(row=>row.edits.includes("deleted")));
  assert.deepEqual(dataset.sessions.filter(s=>!s.ready).map(s=>s.progress).sort(),
    ["ANALYSIS_UNAVAILABLE","INCOMPLETE","MISSING","VALIDATION_FAILED"]);
  const report=makeReport(dataset,new URLSearchParams({variant:preview.variant,stratum:preview.stratum}));
  const charts=report.teamAreas.flatMap(a=>a.charts);
  assert.equal(report.totals.complete,1);
  assert.equal(charts.find(c=>c.id==="teamOverlap")!.rows.length,6);
  assert.equal(charts.find(c=>c.id==="teamGuide")!.rows.length,4);
  assert.equal(charts.find(c=>c.id==="teamCoder")!.rows.length,0);
  const detail=sessionDetail(preview);
  assert.match(detail.copyright!.coderSheets.sentences,/ai_new_in_polish/);
  assert.match(detail.copyright!.coderSheets.sessions,/pct_sum_pre/);
});

test("team AI share items are expected by results version: rubric-copyright v9 counts them missing, v1–v8 is not applicable",t=>{
  const f=copyrightFixture(true); t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor,true);
  const old=dataset.sessions.find(s=>s.sid==="new-v5")!;
  assert.equal(old.variant,"rubric-copyright");
  assert.equal(old.surveys.pre.ai_pct,undefined);
  const charts=(sessions:typeof dataset.sessions,stratum:string)=>{
    const report=makeReport({...dataset,sessions},new URLSearchParams({variant:"rubric-copyright",stratum}));
    return report.teamAreas.flatMap(a=>a.charts);
  };
  // Results v1–v8 never asked the items: not applicable, no missing-pair rows.
  const before=charts(dataset.sessions,old.stratum);
  assert.equal(before.find(c=>c.id==="teamAiShare")!.state,"NOT_APPLICABLE");
  assert.ok(!before.find(c=>c.id==="teamSurveyCoverage")!.rows.some(r=>r.label==="AI 기여율 쌍 결측"));
  // The same session stored as results v9 should have them: counted as missing, not hidden.
  const v9={...old,ui:"rubric-copyright-results-v9"};
  const after=charts(dataset.sessions.map(s=>s===old ? v9 : s),old.stratum);
  assert.notEqual(after.find(c=>c.id==="teamAiShare")!.state,"NOT_APPLICABLE");
  assert.equal(after.find(c=>c.id==="teamSurveyCoverage")!.rows.find(r=>r.label==="AI 기여율 쌍 결측")?.value,1);
  assert.equal(after.find(c=>c.id==="teamSurveyCoverage")!.rows.find(r=>r.label==="공동저자 쌍 결측")?.value,1);
});

test("reason fields use shared Backend/Mock tag codes and rules including empty PRE",()=>{
  for (const [body,pre,expected] of [
    [{reason:"",reason_tags:["edited_ai"]},true,true],
    [{reason:"",reason_tags:["other"],reason_other:"  확인  "},true,true],
    [{reason:"",reason_tags:["other"]},true,false],
    [{reason:"",reason_tags:["wrote_most","wrote_most"]},true,false],
    [{reason:"",reason_tags:["unexpected"]},true,false],
    [{reason:""},true,false],
    [{reason:""},false,true],
    [{reason:"기록 있음"},true,true],
  ] as const) assert.equal(validSurveyReason(body,pre),expected,JSON.stringify(body));
});

test("unavailable immutable receipt keeps later Judge calls out of score exposure",t=>{
  const f=fixture();t.after(f.dispose);
  const dataset=loadDataset(f.root,f.anchor,true);
  const s=dataset.sessions.find(row=>row.sid==="synthetic-06")!;
  assert.equal(s.disclosure,"unavailable");
  assert.equal(s.publication,"mock");
  const detail=sessionDetail(s);
  assert.equal(detail.exposure.status,"unavailable");
  assert.equal(detail.exposure.numeric_slots,0);
  assert.ok(detail.judge.some(ch=>ch.calls.some(call=>call.status==="succeeded")));
  const report=makeReport(dataset);
  assert.equal(report.rq1["fixture-preview"].B.unavailable_exposed,1);
  assert.equal(report.rq1["fixture-preview"].B.mock_scores_exposed,2);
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

test("rejects duplicate AI request rows without excluding unrelated sessions", t => {
  const f = fixture(); t.after(f.dispose);
  const path = join(f.root,"u01","synthetic-01","ai.jsonl");
  appendFileSync(path,readFileSync(path,"utf8"));
  writeManifest(f.root);
  const dataset = loadDataset(f.root,anchorFor(f.root));
  assert.equal(dataset.integrity,"AVAILABLE");
  assert.match(dataset.sessions.find(s=>s.sid==="synthetic-01")!.reason,/AI 요청 ID 중복/);
  assert.equal(dataset.sessions.find(s=>s.sid==="synthetic-02")!.ready,true);
});

test("another writing task version cannot replace a participant’s first assignment", t => {
  const f = fixture(); t.after(f.dispose);
  const dataset = loadDataset(f.root,f.anchor);
  const first = dataset.sessions.find(s=>s.sid==="synthetic-01")!;
  const retry = dataset.sessions.find(s=>s.sid==="synthetic-08")!;
  assert.equal(first.member,retry.member);
  const stratum = JSON.stringify([...JSON.parse(retry.stratum).slice(0,7),"changed-task-v2"]);
  const report = makeReport({...dataset,sessions:dataset.sessions.map(s=>s===retry ? {...s,stratum} : s)},
    new URLSearchParams({stratum}));
  assert.equal(report.totals.complete,1);
  assert.equal(report.totals.allocated,0);
  assert.deepEqual(report.rq1,{});
});

test("only supplied, hash-anchored human coder cells appear",t=>{
  const source=copyrightFixture();t.after(source.dispose);
  const dataset=loadDataset(source.root,source.anchor);
  const preview=dataset.sessions.find(row=>row.sid==="new-preview")!;
  const detail=sessionDetail(preview);
  const blank=detail.copyright!.coderSheets.sentences;
  const filled=blank.replace(/,([^,\r\n]*),,,([^,\r\n]*)\r\n/,",$1,K1,K3,$2\r\n");
  assert.notEqual(filled,blank);
  const path=join(source.root,"signed-coder-sheet.csv");
  writeFileSync(path,filled);
  const anchor=createHash("sha256").update(filled).digest("hex");
  const loaded=loadDataset(source.root,source.anchor,true,{path,anchor});
  const item=loaded.sessions.find(row=>row.sid===preview.sid)!;
  assert.deepEqual(item.coder,[{sentence:0,coder1:"K1",coder2:"K3"}]);
  assert.equal(loaded.sessions.find(row=>row.sid==="old-v4")!.coder.length,0);
  const denied=loadDataset(source.root,source.anchor,true,{path,anchor:"0".repeat(64)});
  assert.match(denied.coder!.error,/SHA-256/);
  assert.ok(denied.sessions.every(row=>!row.coder.length));
  const tampered=filled.replace("비가 왔다.","다른 증거.");
  writeFileSync(path,tampered);
  const tamperedAnchor=createHash("sha256").update(tampered).digest("hex");
  assert.match(loadDataset(source.root,source.anchor,true,{path,anchor:tamperedAnchor}).coder!.error,/근거 불일치/);
});

test("independent Export Replay rejects event, sequence, snapshot, and acceptance mismatches",t=>{
  const f=fixture(); t.after(f.dispose);
  const session=loadDataset(f.root,f.anchor).sessions.find(s=>s.sid==="synthetic-01")!;
  const {sid,member,events,folder,files}=session;
  const meta=JSON.parse(files.get(folder+"meta.json")!);
  const snapshots=new Map<number,unknown>([[meta.final_seq,JSON.parse(files.get(folder+`snapshots/${meta.final_seq}.json`)!)]]);
  assert.equal(verifyExportSession(meta,events,snapshots,member,sid)?.status,"verified");
  assert.match(verifyExportSession(meta,events.slice(1),snapshots,member,sid)!.reason!,/missing seq/);
  assert.match(verifyExportSession(meta,[{...events[0],content_sha256:"0".repeat(64)},...events.slice(1)],snapshots,member,sid)!.reason!,/content_sha256/);
  assert.match(verifyExportSession(meta,events,new Map([[meta.final_seq,{}]]),member,sid)!.reason!,/snapshot/);
  const accept={...events.at(-1),type:"ai_accept",payload:{applied_sha256:"a",candidate_sha256:"b"}};
  accept.content_sha256=eventContentHash(accept);
  assert.match(verifyExportSession(meta,[...events.slice(0,-1),accept],snapshots,member,sid)!.reason!,/applied_sha256/);
});

test("official coder sheet isolates a known dashboard-failed session and rejects global duplicate rows",t=>{
  const f=copyrightFixture(true);t.after(f.dispose);
  const original=loadDataset(f.root,f.anchor);
  const ok=original.sessions.find(row=>row.sid==="new-preview")!;
  const failed=original.sessions.find(row=>row.sid==="new-v5")!;
  const rows=copyrightSheetRows([ok.copyright!.sheet,failed.copyright!.sheet]);
  const path=join(f.root,"mixed-coder-sheet.csv");
  const ai=join(f.root,failed.member,failed.sid,"ai.jsonl");
  appendFileSync(ai,readFileSync(ai,"utf8").split("\n")[0]+"\n");
  writeManifest(f.root);
  rows[2]=rows[2].replace(/,,,([^,]*)$/,",K1,K2,$1");
  const load = (csv:string[]) => {
    const text="\ufeff"+csv.join("\r\n")+"\r\n";
    writeFileSync(path,text);
    return loadDataset(f.root,anchorFor(f.root),true,{path,anchor:createHash("sha256").update(text).digest("hex")});
  };
  const data=load(rows);
  assert.equal(data.coder!.error,"");
  assert.deepEqual(data.coder!.excluded,[{member:failed.member,session:failed.sid,reason:"AI 요청 ID 중복",rows:4}]);
  assert.deepEqual(data.sessions.find(row=>row.sid===ok.sid)!.coder,[{sentence:0,coder1:"K1",coder2:"K2"}]);
  assert.deepEqual(data.sessions.find(row=>row.sid===ok.sid)!.coderCoverage,{expected:4,supplied:4,unfilled:3,sentenceIndices:[0,1,2,3]});
  assert.equal(data.sessions.find(row=>row.sid===failed.sid)!.coder.length,0);
  const report=makeReport(data,new URLSearchParams({variant:ok.variant}));
  const chart=report.teamAreas.find(a=>a.id==="T04")!.charts.find(ch=>ch.id==="teamCoder")!;
  assert.equal(chart.rows.length,2);
  assert.match(chart.denominator,/미입력 3행/);
  const duplicate=load([...rows,rows.at(-1)!]);
  assert.match(duplicate.coder!.error,/행 중복/);
  assert.ok(duplicate.sessions.every(row=>!row.coder.length));
  const missing=load(rows.filter((_,i)=>i!==3));
  assert.equal(missing.sessions.find(row=>row.sid===ok.sid)!.coderCoverage!.supplied,3);
  const unknown=load([...rows,rows[2].replace(ok.member,"unknown-member")]);
  assert.match(unknown.coder!.error,/근거 불일치/);
});

test("coder audit prioritizes an analysis error over unfinished survey progress",t=>{
  const f=copyrightFixture(true);t.after(f.dispose);
  const {sessions}=loadDataset(f.root,f.anchor);
  const ended=sessions.find(s=>s.sid==="new-preview")!;
  const unfinished=sessions.find(s=>s.sid==="new-v5")!;
  const rows=copyrightSheetRows([ended.copyright!.sheet,unfinished.copyright!.sheet]);
  rows[2]=rows[2].replace(/,,,([^,]*)$/,",K1,K2,$1");
  const result=verifyCoderSheet(rows.join("\r\n"),[
    ended,{...unfinished,status:"pre_done",reason:"POST 미완료",copyright:null,copyrightError:"공식 저작권 분석 Replay 실패"},
  ]);
  assert.deepEqual(result.excluded,[{member:unfinished.member,session:unfinished.sid,reason:"공식 저작권 분석 Replay 실패",rows:4}]);
  assert.deepEqual(result.matches.get(JSON.stringify([ended.member,ended.sid])),[{sentence:0,coder1:"K1",coder2:"K2"}]);
});

test("the standard-pilot Judge B-only cohort keeps paired PRE/POST without an A/B effect", t => {
  const f = fixture("rich"); t.after(f.dispose);
  const scope = "chapter-judge-disclosure-b-only-v1#pilot#main";
  const ui = "junhyun-review-pilot-chapter-judge-b-v4";
  const folder = join(f.root, "u02", "synthetic-02");
  const metaPath = join(folder, "meta.json");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  writeFileSync(metaPath, JSON.stringify({
    ...meta, judge_arm: "B", results_ui_version: ui,
    judge_disclosure_version: "chapter-judge-disclosure-b-only-v1",
    judge_disclosure_scope: scope,
  }));
  editDisclosure(f.root, "u02", "synthetic-02", rows => { delete rows.EXPOSURE; });
  const anchor = anchorFor(f.root);
  const official = analyzeJudgeStudy(readVerifiedExport(f.root, anchor));
  const data = loadDataset(f.root, anchor);
  const single = data.sessions.find(s => s.sid === "synthetic-02")!;
  assert.equal(official.rq1[scope].B.paired, 1);
  assert.equal(official.rq1[scope].difference_of_mean_deltas, null);
  const report = makeReport(data, new URLSearchParams({ stratum: single.stratum }));
  const chart = area(report, "R06").charts.find(c => c.id === "rq1")!;
  assert.equal(chart.state, "NOT_APPLICABLE");
  assert.equal(chart.rows.length, 0);
  assert.deepEqual(report.rq1[scope], official.rq1[scope]);
  assert.ok(sessionDetail(single).judge.length > 0);
});

test("restored randomized pilot compares A/B in its own version and verifies new chart receipts", t => {
  const f = fixture("rich", "bedrock", true); t.after(f.dispose);
  const scope = "chapter-judge-disclosure-ab-v4#pilot#main";
  const official = analyzeJudgeStudy(readVerifiedExport(f.root, f.anchor));
  assert.equal(official.rq1[scope].A.paired, 2);
  assert.equal(official.rq1[scope].B.paired, 2);
  assert.ok(official.rq1[scope].difference_of_mean_deltas !== null);
  const data = loadDataset(f.root, f.anchor);
  const fresh = data.sessions.find(s => s.scope === scope)!;
  const report = makeReport(data, new URLSearchParams({ stratum: fresh.stratum }));
  assert.equal(report.areas.find(a => a.id === "R06")?.charts.find(c => c.id === "rq1")?.state, "AVAILABLE");
  assert.deepEqual(report.rq1, { [scope]: official.rq1[scope] });
  assert.ok(data.sessions.filter(s => s.scope === scope).every(s => !s.judgeReceiptError && !s.judgeEnrollmentError));
  assert.ok(report.strata.length > 1);
});

test("v6 keeps participant assignment across versions while analyzing independent responses separately", t => {
  const f = fixture("rich", "bedrock", "v6"); t.after(f.dispose);
  const scope = "chapter-judge-disclosure-ab-v4#pilot#main";
  const independent = scope + "#independent-post-v6";
  const official = analyzeJudgeStudy(readVerifiedExport(f.root, f.anchor));
  assert.equal(official.rq1[scope].A.total, 1);
  assert.equal(official.rq1[independent].A.total, 3);
  assert.equal(official.rq1[independent].B.total, 2);
  const data = loadDataset(f.root, f.anchor);
  const [earlier, later] = ["synthetic-01","synthetic-08"].map(sid => data.sessions.find(row => row.sid === sid)!);
  assert.equal(earlier.scope, later.scope);
  assert.equal(earlier.arm, later.arm);
  assert.notEqual(earlier.stratum, later.stratum);
  const report = makeReport(data, new URLSearchParams({stratum: later.stratum}));
  assert.deepEqual(report.rq1, { [independent]: official.rq1[independent] });
  assert.ok(data.sessions.every(s => !s.judgeReceiptError && !s.judgeEnrollmentError));
});

test("a B-only design does not hide a valid randomized comparison in the same dashboard selection", t => {
  const f = fixture("rich", "bedrock", "v6"); t.after(f.dispose);
  const ab = "chapter-judge-disclosure-ab-v4#pilot#main#independent-post-v6";
  const single = "chapter-judge-disclosure-b-only-v1#pilot#main";
  const metaPath = join(f.root, "u01", "synthetic-01", "meta.json");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  writeFileSync(metaPath, JSON.stringify({...meta, judge_arm:"B", judge_disclosure_scope:single,
    judge_disclosure_version:"chapter-judge-disclosure-b-only-v1",
    results_ui_version:"junhyun-review-pilot-chapter-judge-b-v4"}));
  editDisclosure(f.root, "u01", "synthetic-01", rows => { delete rows.EXPOSURE; });
  const anchor = anchorFor(f.root);
  const dataset = loadDataset(f.root, anchor);
  const official = analyzeJudgeStudy(readVerifiedExport(f.root, anchor));
  // Deliberately co-select independently validated historical design / UI strata.
  for (const session of dataset.sessions) session.stratum = "mixed";
  const report = makeReport(dataset, new URLSearchParams({ stratum:"mixed" }));
  const comparison = area(report,"R06").charts.find(c => c.id === "rq1")!;
  assert.equal(comparison.state,"AVAILABLE");
  assert.ok(comparison.rows.some(row => row.label.includes("B − A") && row.value === official.rq1[ab].difference_of_mean_deltas && row.value !== null));
  assert.deepEqual(report.rq1[ab],official.rq1[ab]);
  assert.deepEqual(report.rq1[single],official.rq1[single]);
  const shared = redactReport(report);
  assert.equal(shared.areas.find(a => a.id === "R06")?.charts.find(c => c.id === "rq1")?.state, "AVAILABLE");
  assert.equal((shared.rq1[ab] as { difference_of_mean_deltas: number }).difference_of_mean_deltas, official.rq1[ab].difference_of_mean_deltas);
  assert.equal((shared.rq1[single] as { difference_of_mean_deltas: null }).difference_of_mean_deltas, null);
  // Keep only actual B observations in the randomized v6 scope: never relabel the study as B-only.
  const randomizedB = dataset.sessions.filter(s => s.ui.endsWith("ab-v6") && s.arm === "B");
  const onlyObservedB = makeReport({...dataset,sessions:randomizedB}, new URLSearchParams({stratum:"mixed"}));
  const census = area(onlyObservedB,"R06").charts.find(c => c.id === "rq1")!;
  assert.equal(census.state,"INSUFFICIENT_SAMPLE");
  assert.equal(onlyObservedB.rq1[ab].difference_of_mean_deltas,null);
  assert.equal(onlyObservedB.rq1[ab].B.unavailable_exposed,1);
});

test("rubric disagreement excludes the Chapter from RQ2 while preserving the A/B denominator and original receipt", t => {
  const f = fixture("rich", "bedrock", "v6"); t.after(f.dispose);
  const before = analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  changeFixtureRubric(f.root);
  const anchor = anchorFor(f.root);
  const after = analyzeJudgeStudy(readVerifiedExport(f.root,anchor));
  assert.deepEqual(after.rq1,before.rq1);
  assert.ok(after.rq2.rubric_exclusions.some(row => row.session_id === "synthetic-04" && row.reason === "human_rubric_mismatch"));
  assert.ok(!after.rq2.chapters.some(row => row.session_id === "synthetic-04"));
  const dataset = loadDataset(f.root,anchor);
  const session = dataset.sessions.find(s => s.sid === "synthetic-04")!;
  assert.equal(session.disclosure,"available");
  assert.match(session.judgeError,/human_rubric_mismatch/);
  assert.equal(session.mode,"bedrock");
  const filtered = makeReport(dataset, new URLSearchParams({mode:"bedrock", stratum:session.stratum}));
  assert.ok(filtered.sessions.some(row=>row.session === session.sid));
  assert.equal(area(filtered,"R07").validation,"VALIDATION_FAILED");
  assert.equal(sessionDetail(session).publicationEvidence?.mode,"bedrock");
  assert.deepEqual(sessionDetail(session).judge,[]);

  const cohortReport = makeReport(dataset,new URLSearchParams({stratum:session.stratum}));
  const shared = redactReport(cohortReport);
  assert.equal(shared.areas.find(row=>row.id === "R07")?.validation,"VALIDATION_FAILED");
  assert.equal(cohortReport.rq1[session.judge!.participant_sessions[0].scope].B.paired,1);
  assert.equal(cohortReport.rq1[session.judge!.participant_sessions[0].scope].B.real_panels_confirmed,1);
});

test("partial rubric disagreement keeps both verified execution and eligible Chapter pairs", t=>{
  const f=fixture("rich","bedrock","v6"); t.after(f.dispose);
  const before=analyzeJudgeStudy(readVerifiedExport(f.root,f.anchor));
  changeFixtureRubric(f.root,true);
  const anchor=anchorFor(f.root);
  const official=analyzeJudgeStudy(readVerifiedExport(f.root,anchor));
  const session=loadDataset(f.root,anchor).sessions.find(row=>row.sid==="synthetic-01")!;
  assert.equal(session.mode,"bedrock");
  assert.equal(session.disclosure,"facts_only");
  assert.deepEqual(official.rq1,before.rq1);
  assert.match(session.judgeError,/human_rubric_mismatch/);
  assert.equal(sessionDetail(session).judge.length,before.rq2.chapters.filter(ch=>ch.session_id===session.sid).length-1);
  assert.deepEqual(sessionDetail(session).judge,official.rq2.chapters.filter(ch=>ch.session_id===session.sid));
});

// Shared-snapshot and Astryx-serving tests run with this file, so the CI command (which names only this file) covers them.
import "./share.test.mts";
import "./astryx.test.mts";

test("B6 Judge sessions form their own cohort and are never pooled with V1", t=>{
  const f=fixture();t.after(f.dispose);
  const plain=loadDataset(f.root,f.anchor);
  const b6=["u02/synthetic-02","u04/synthetic-04"];
  const anchor=republishAsB6(f.root,b6);
  const dataset=loadDataset(f.root,anchor);
  const marker=JUDGE_METHOD_COHORTS["judge-b6-pnoexample-2x2"];
  for (const session of dataset.sessions) {
    const isB6=b6.includes(`${session.member}/${session.sid}`);
    const before=plain.sessions.find(s=>s.sid===session.sid)!;
    assert.equal(session.stratum,isB6 ? JSON.stringify([...JSON.parse(before.stratum),marker]) : before.stratum);
    if (isB6) {
      assert.equal(session.judgeError,"");
      assert.ok(session.judge);
      assert.ok(sessionDetail(session).judge.some(ch=>ch.calls.some(call=>call.status==="succeeded")));
    }
  }
  const report=makeReport(dataset);
  assert.equal(report.strata.length,2);
  assert.ok(!JSON.parse(report.chosen).includes(marker));
  assert.equal(report.totals.cohort,plain.sessions.length-2);
  const only=makeReport(dataset,new URLSearchParams({stratum:dataset.sessions.find(s=>s.sid==="synthetic-02")!.stratum}));
  assert.equal(only.totals.cohort,2);
  assert.equal(only.totals.judgeInvalid,0);
});

test("a projection is accepted only with the exact prompt/rubric pair of its own method", t=>{
  const f=fixture();t.after(f.dispose);
  republishAsB6(f.root,["u02/synthetic-02"],{prompt:V1_PROMPT_SHA256});
  republishAsB6(f.root,["u04/synthetic-04"],{method:null});
  const anchor=republishAsB6(f.root,["u06/synthetic-06"],{method:"judge-v9-2x2"});
  const dataset=loadDataset(f.root,anchor);
  for (const sid of ["synthetic-02","synthetic-04","synthetic-06"]) {
    const session=dataset.sessions.find(s=>s.sid===sid)!;
    assert.match(session.judgeError,/승인된 프롬프트·루브릭 불일치/);
    assert.equal(session.judge,null);
    assert.equal(session.publication,"validation_failed");
    assert.deepEqual(sessionDetail(session).judge,[]);
  }
  // The unknown method is a cohort of its own, never the V1 one.
  assert.equal(JSON.parse(dataset.sessions.find(s=>s.sid==="synthetic-06")!.stratum).at(-1),"Judge judge-v9-2x2");
  assert.ok(dataset.sessions.filter(s=>!["synthetic-02","synthetic-04","synthetic-06"].includes(s.sid)).every(s=>!s.judgeError));
});
