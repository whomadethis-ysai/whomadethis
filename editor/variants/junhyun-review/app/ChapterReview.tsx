"use client";
import { useEffect, useMemo, useState } from "react";
import {
  api, chapterEvidence, replay, editorSchema, sha256Json,
  CHAPTER_RUBRIC, CHAPTER_OPTIONS,
  type ChapterState, type ChapterResponse, type ChapterDimension, type ChapterRatingValue,
  type ChapterEvidence, type AiRecord,
} from "@whomade/editor-sdk";

/** PRE must be committed before this component is mounted. Only replay-verified evidence is shown. */
export default function ChapterReview({sessionId,onReveal}:{sessionId:string;onReveal?:()=>void}) {
  const [state,setState]=useState<ChapterState|null>(null);
  const [report,setReport]=useState<ChapterEvidence|null>(null);
  const [requests,setRequests]=useState<AiRecord[]>([]);
  const [index,setIndex]=useState(0);
  const [ratings,setRatings]=useState<Partial<Record<ChapterDimension,ChapterRatingValue>>>({});
  const [ownership,setOwnership]=useState("");
  const [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);

  useEffect(()=>{
    let live=true;
    setLoading(true);setError(null);
    async function load(){
      // Full trace and all AI request records, including rejected/failed suggestions.
      const [session,raw,ai,serverState]=await Promise.all([
        api.getSession(sessionId),api.getDoc(sessionId,true),api.listAI(sessionId),api.getChapters(sessionId),
      ]);
      if(raw.snapshot_seq!==0)throw Error("전체 사건을 시작점부터 복원할 수 없습니다.");
      const restored=replay(raw.events,editorSchema(),raw.doc,raw.snapshot_seq);
      if(restored.error || sha256Json(restored.doc.toJSON())!==session.final_doc_sha256)
        throw Error("최종 문서 재생 또는 해시 검증 실패: 평가를 중단합니다.");
      const result=chapterEvidence(raw.events,ai,restored.doc.toJSON(),session.final_seq!);
      if(result.coverage.missing_ids.length)throw Error("전체 사건 대사가 일치하지 않습니다.");
      const digest=sha256Json(result);
      let frozen=serverState;
      if(!frozen.manifest){
        frozen=await api.freezeChapters(sessionId,{
          manifest:result.manifest,evidence_sha256:digest,coverage:result.coverage,
        });
      }
      if(frozen.manifest_sha256!==result.manifest_sha256 || frozen.evidence_sha256!==digest)
        throw Error("기존에 확정된 Chapter 분석과 현재 재현 결과가 다릅니다. 평가를 중단합니다.");
      if(live){setState(frozen);setReport(result);setRequests(ai);setLoading(false);}
    }
    void load().catch(e=>{if(live){setError(e instanceof Error?e.message:"Chapter 분석 실패");setLoading(false);}});
    return ()=>{live=false;};
  },[sessionId]);

  useEffect(()=>{setRatings({});setOwnership("");setReason("");},[index]);
  const chapter=state?.manifest?.chapters[index];
  const saved=state?.responses.find(x=>x.chapter_id===chapter?.chapter_id);
  const related=useMemo(()=>report?.ledger.filter(x=>x.chapter_ids.includes(chapter?.chapter_id??""))??[],[report,chapter?.chapter_id]);
  const unlinkedEntries=report?.ledger.filter(x=>x.chapter_ids.length===0)??[];
  const unlinked=unlinkedEntries.length;
  const levelLabel={direct:"직접 연결",candidate:"연관 후보",global:"전역 문맥",unattributed:"미귀속",operational:"운영 사건"};
  function evidenceText(x: ChapterEvidence["ledger"][number]) {
    const request=requests.find(r=>r.suggestion_id===x.suggestion_id);
    return <><p>기록 {x.seq} · {x.event_type} · {levelLabel[x.level]}</p>
      {x.kind==="ai_request"&&<p>요청에 기록된 모델: {x.model_id??"기록 없음"} (후보별 모델은 별도 기록되지 않음)</p>}
      {x.text_before!==undefined&&<details><summary>수정 전후 글 보기</summary>
        <p>수정 전</p><pre style={{whiteSpace:"pre-wrap"}}>{x.text_before||"(빈 글)"}</pre>
        <p>수정 후</p><pre style={{whiteSpace:"pre-wrap"}}>{x.text_after||"(빈 글)"}</pre></details>}
      {x.kind==="ai_request"&&<pre style={{whiteSpace:"pre-wrap"}}>{request?.suggestion?.candidates?.map(c=>c.text).join("\n---\n")??request?.suggestion?.proposed??"제안 본문 없음"}</pre>}
    </>;
  }
  const ready=CHAPTER_RUBRIC.every(({id})=>ratings[id]!==undefined) && !!ownership && !!reason.trim();

  async function save(){
    if(!chapter||!state?.manifest_sha256||!ready||busy)return;
    setBusy(true);setError(null);
    try{
      const response:ChapterResponse={chapter_id:chapter.chapter_id,manifest_sha256:state.manifest_sha256,
        rubric_version:"chapter-contribution-v1",ratings:ratings as ChapterResponse["ratings"],ownership:Number(ownership),reason:reason.trim()};
      await api.saveChapterReview(sessionId,response);
      setState(await api.getChapters(sessionId));
    }catch(e){setError(e instanceof Error?e.message:"평가 저장 실패");}finally{setBusy(false);}
  }
  async function reveal(){
    if(!state?.complete||busy)return;
    setBusy(true);setError(null);
    try{await api.metrics(sessionId);onReveal?.();}
    catch(e){setError(e instanceof Error?e.message:"결과 공개 실패");}
    finally{setBusy(false);}
  }
  if(loading)return <p role="status">전체 기록을 검증하고 Chapter를 준비하고 있습니다.</p>;
  if(error&&!state)return <p role="alert">{error}</p>;
  if(!state?.manifest||!report)return <p role="alert">Chapter 분석 결과가 없습니다.</p>;
  const total=state.manifest.chapters.length;
  const direct=related.filter(x=>x.level==="direct").length;
  const possible=related.filter(x=>x.level==="candidate").length;
  return <section className="jr-review" aria-label="Chapter 기반 기여 평가">
    <h2>글뭉치별 기여 평가</h2>
    <p>아래 평가는 전체 작성 로그와 완성된 글을 바탕으로 합니다. 글자의 출처가 곧 창작 기여도라는 뜻은 아닙니다.</p>
    <p>모든 기록: {report.coverage.events_accounted}개 편집·동작 사건, {report.coverage.ai_requests_accounted}개 AI 요청.
      그중 최종 글뭉치에 직접 연결되지 않은 기록 {unlinked}건도 분석에서 보존했습니다.</p>
    <p>평가 저장 {state.responses.length} / {total}. 결과는 모든 글뭉치의 평가를 완료한 후 공개됩니다.</p>
    <nav aria-label="평가할 글뭉치 선택" className="jr-timeline">
      {state.manifest.chapters.map((c,i)=><button key={c.chapter_id} type="button" disabled={busy} aria-pressed={index===i}
        onClick={()=>setIndex(i)}>{c.chapter_id} {state.responses.some(r=>r.chapter_id===c.chapter_id)?"✓":""}</button>)}
    </nav>
    {chapter&&<>
      <h3>글뭉치 {index+1} / {total}</h3>
      <blockquote><p style={{whiteSpace:"pre-wrap"}}>{chapter.text}</p></blockquote>
      <p>이 부분과 관련된 추적 기록: 직접 {direct}건, 연결 후보 {possible}건.
        연결 여부가 확인되지 않는 기록은 추정하지 않았습니다.</p>
      <details><summary>작성 과정의 근거 보기 ({related.length}건)</summary>
        <ol>{related.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
      </details>
      <details><summary>전역·미귀속·운영 기록 전체 보기 ({unlinked}건)</summary>
        <p>전역은 요청의 문맥 범위이며, 모든 글뭉치에 영향을 주었다는 뜻은 아닙니다. 연관 후보도 의미적 영향을 증명하지 않습니다.</p>
        <ol>{unlinkedEntries.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
      </details>
      <details><summary>연결이 확정되지 않은 AI 요청·거절 후보 보기 ({requests.filter(r=>!related.some(x=>x.kind==="ai_request"&&x.suggestion_id===r.suggestion_id)).length}건)</summary>
        <ol>{requests.filter(r=>!related.some(x=>x.kind==="ai_request"&&x.suggestion_id===r.suggestion_id)).map(r=><li key={r.suggestion_id}>{r.status} · {r.suggestion_id}
          <pre style={{whiteSpace:"pre-wrap"}}>{r.suggestion?.candidates?.map(c=>c.text).join("\n---\n")??r.suggestion?.proposed??"제안 본문 없음"}</pre>
        </li>)}</ol>
      </details>
      {saved?<div className="jr-saved"><h4>저장된 평가</h4>
        <p>{CHAPTER_RUBRIC.map(x=>`${x.label}: ${saved.ratings[x.id]}`).join(" · ")}</p>
        <p>내 글이라는 느낌: {saved.ownership}/5</p><p>{saved.reason}</p>
      </div>:<form onSubmit={e=>{e.preventDefault();void save();}}>
        <fieldset disabled={busy||state.revealed}>
          <legend>이 글뭉치에 대한 AI의 기여·영향 인식</legend>
          {CHAPTER_RUBRIC.map(x=><label key={x.id}>{x.label} — {x.hint}
            <select required value={ratings[x.id]??""} onChange={e=>setRatings(p=>({...p,[x.id]:e.target.value as ChapterRatingValue}))}>
              <option value="">선택해 주세요</option>{CHAPTER_OPTIONS.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>)}
          <label>이 부분이 얼마나 내 글이라고 느껴지나요?<select required value={ownership} onChange={e=>setOwnership(e.target.value)}>
            <option value="">선택해 주세요</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n}</option>)}
          </select></label>
          <label>그렇게 판단한 이유<textarea required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        </fieldset><button type="submit" className="jr-button" disabled={!ready||busy||state.revealed}>평가 저장</button>
      </form>}
    </>}
    {error&&<p role="alert">{error}</p>}
    {!state.revealed&&<button type="button" className="jr-button" disabled={!state.complete||busy} onClick={()=>void reveal()}>모든 Chapter 평가를 마치고 결과 보기</button>}
    {state.revealed&&<p>완료된 평가입니다. 자동 분석은 출처를 추적하지만 인간의 창의적 기여를 판정하지 않습니다.</p>}
  </section>;
}
