import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadDataset,sessionDetail,validSurveyReason } from "../dataset.mts";
import { makeReport } from "../report.mts";
import { TEAM_SCOPE } from "../team-scope.mts";
import { fixture,anchorFor,copyrightFixture } from "./fixtures.mts";
import { eventContentHash, sha256Json } from "../../editor/packages/editor-sdk/src/hash.ts";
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
  const snapshots=new Map([[meta.final_seq,JSON.parse(files.get(folder+`snapshots/${meta.final_seq}.json`)!)]]);
  assert.equal(verifyExportSession(meta,events,snapshots,member,sid)?.status,"verified");
  assert.match(verifyExportSession(meta,events.slice(1),snapshots,member,sid)!.reason!,/missing seq/);
  assert.match(verifyExportSession(meta,[{...events[0],content_sha256:"0".repeat(64)},...events.slice(1)],snapshots,member,sid)!.reason!,/content_sha256/);
  assert.match(verifyExportSession(meta,events,new Map([[meta.final_seq,{}]]),member,sid)!.reason!,/snapshot/);
  const accept={...events.at(-1),type:"ai_accept",payload:{applied_sha256:"a",candidate_sha256:"b"}};
  accept.content_sha256=eventContentHash(accept);
  assert.match(verifyExportSession(meta,[...events.slice(0,-1),accept],snapshots,member,sid)!.reason!,/applied_sha256/);
});
