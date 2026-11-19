"use client";
import { useEffect, useMemo, useState } from "react";
import {
  api, ApiError, chapterEvidence, replay, editorSchema, sha256Json,
  CHAPTER_RUBRIC, CHAPTER_OPTIONS,
  type ChapterState, type ChapterResponse, type ChapterDimension, type ChapterRatingValue,
  type ChapterEvidence, type AiRecord,
} from "@whomade/editor-sdk";

function errorMessage(error:unknown):string {
  if(error instanceof ApiError){
    const messages:Record<string,string>={
      ai_in_progress:"AI 응답을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
      retry_later:"서버가 기록을 정리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
      review_conflict:"이미 저장한 평가와 달라서 바꿀 수 없어요. 저장 상태를 다시 확인해 주세요.",
      manifest_conflict:"확정한 글뭉치 분석과 달라요. 기존 기록은 바꾸지 않고 평가를 멈췄어요.",
      manifest_missing:"확정한 글뭉치 분석을 찾지 못했어요. 다시 시도해 주세요.",
      unauthorized:"로그인 정보를 확인해 주세요.",
      forbidden:"이 기록을 열 권한이 없어요. 로그인 정보를 확인해 주세요.",
      review_required:"모든 글뭉치의 평가를 먼저 저장해 주세요.",
    };
    return messages[error.code]??"요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
  }
  if(error instanceof Error && /[가-힣]/.test(error.message))return error.message;
  return "서버에 연결하거나 기록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
}
const ratingLabel=(value:ChapterRatingValue)=>CHAPTER_OPTIONS.find(option=>option.value===value)?.label??"판단을 확인할 수 없어요";
const requestStatusLabel=(status:string)=>({processing:"응답 처리 중",pending:"제안 대기",accepted:"수락",rejected:"거절",dismissed:"닫음",abandoned:"종료",failed:"실패",empty:"후보 없음",stale:"만료",panel:"답변"}[status]??"기록된 상태");
const ownershipLabel=(value:number)=>value===1?"1 · 전혀 내 글 같지 않다":value===5?"5 · 완전히 내 글 같다":String(value);

/** PRE must be committed before this component is mounted. Only replay-verified evidence is shown. */
export default function ChapterReview({sessionId,onReveal}:{sessionId:string;onReveal?:()=>Promise<boolean>}) {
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
  const [loadAttempt,setLoadAttempt]=useState(0);
  const [retryAction,setRetryAction]=useState<"load"|"save"|"reveal">("load");

  useEffect(()=>{
    let live=true;
    setLoading(true);setError(null);setState(null);setReport(null);
    async function load(){
      // Full trace and all AI request records, including rejected/failed suggestions.
      const [session,raw,ai,serverState]=await Promise.all([
        api.getSession(sessionId),api.getDoc(sessionId,true),api.listAI(sessionId),api.getChapters(sessionId),
      ]);
      if(raw.snapshot_seq!==0)throw Error("전체 기록을 시작점부터 복원하지 못했어요.");
      const restored=replay(raw.events,editorSchema(),raw.doc,raw.snapshot_seq);
      if(restored.error || sha256Json(restored.doc.toJSON())!==session.final_doc_sha256)
        throw Error("최종 문서의 재생이나 지문 검증에 실패해 평가를 멈췄어요.");
      const result=chapterEvidence(raw.events,ai,restored.doc.toJSON(),session.final_seq!,
        serverState.manifest?(serverState.evidence_schema??"chapter-evidence-v1"):"chapter-evidence-v2");
      if(result.coverage.missing_ids.length)throw Error("전체 기록의 대사가 일치하지 않아 평가를 멈췄어요.");
      const digest=sha256Json(result);
      let frozen=serverState;
      if(!frozen.manifest){
        frozen=await api.freezeChapters(sessionId,{
          manifest:result.manifest,evidence_sha256:digest,evidence_schema:result.schema,coverage:result.coverage,
        });
      }
      if(frozen.manifest_sha256!==result.manifest_sha256 || frozen.evidence_sha256!==digest)
        throw Error("확정한 글뭉치 분석과 재현 결과가 달라요. 기존 기록을 바꾸지 않고 평가를 멈췄어요.");
      if(live){setState(frozen);setReport(result);setRequests(ai);setLoading(false);}
    }
    void load().catch(e=>{if(live){setError(errorMessage(e));setRetryAction("load");setLoading(false);}});
    return ()=>{live=false;};
  },[sessionId,loadAttempt]);

  useEffect(()=>{setRatings({});setOwnership("");setReason("");},[index]);
  const chapter=state?.manifest?.chapters[index];
  const saved=state?.responses.find(x=>x.chapter_id===chapter?.chapter_id);
  const related=useMemo(()=>report?.ledger.filter(x=>x.chapter_ids.includes(chapter?.chapter_id??""))??[],[report,chapter?.chapter_id]);
  const unlinkedEntries=report?.ledger.filter(x=>x.chapter_ids.length===0)??[];
  const unlinked=unlinkedEntries.length;
  const unlinkedRequestIds=new Set(unlinkedEntries.filter(entry=>entry.kind==="ai_request").map(entry=>entry.suggestion_id));
  const unlinkedRequests=requests.filter(request=>unlinkedRequestIds.has(request.suggestion_id));
  const levelLabel={direct:"직접 연결",candidate:"연관 후보",global:"전역 문맥",unattributed:"미귀속",operational:"운영 사건"};
  // Internal event codes stay in the export; the screen shows what happened in plain words.
  const eventLabel=(type:string)=>({human_input:"직접 입력",ai_accept:"AI 제안 수락",ai_reject:"AI 제안 거절",ai_stale:"AI 제안 만료",
    ai_reopen:"AI 제안 다시 열기",ai_error:"AI 오류",outline_copy:"AI 답 넣기",label_mark:"AI 영향 표시",paste_internal:"붙여넣기·옮기기",
    paste_blocked:"붙여넣기 차단",drop_blocked:"끌어다 놓기 차단",client_recovery:"기록 복구",ai_request:"AI 요청"} as Record<string,string>)[type.split(":")[0]]??"기타 기록";
  function evidenceText(x: ChapterEvidence["ledger"][number]) {
    const request=requests.find(r=>r.suggestion_id===x.suggestion_id);
    return <><p>기록 {x.seq} · {eventLabel(x.event_type)} · {levelLabel[x.level]}</p>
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
    }catch(e){setError(errorMessage(e));setRetryAction("save");}finally{setBusy(false);}
  }
  async function reveal(){
    if(!state?.complete||busy)return;
    setBusy(true);setError(null);
    try{if(onReveal&&!(await onReveal())){setError("아직 저장하지 않은 글뭉치 평가가 있어요.");setRetryAction("reveal");}}
    catch(e){setError(errorMessage(e));setRetryAction("reveal");}
    finally{setBusy(false);}
  }
  function retry(){
    if(retryAction==="save")void save();
    else if(retryAction==="reveal")void reveal();
    else setLoadAttempt(value=>value+1);
  }
  const errorView=error?<div><p role="alert">{error}</p><button type="button" onClick={retry} disabled={busy}>다시 시도</button></div>:null;
  if(loading)return <p role="status">전체 기록을 검증하고 글뭉치를 준비하고 있어요.</p>;
  if(error&&!state)return errorView;
  if(!state?.manifest||!report)return <p role="alert">글뭉치 분석 결과를 찾지 못했어요.</p>;
  const total=state.manifest.chapters.length;
  const direct=related.filter(x=>x.level==="direct").length;
  const possible=related.filter(x=>x.level==="candidate").length;
  return <section className="jr-review" aria-label="글뭉치별 기여 평가">
    <h2>글뭉치별 기여 평가</h2>
    <p>전체 작성 기록과 완성된 글을 보고 평가해 주세요. 글자의 출처가 곧 창작 기여도라는 뜻은 아니에요.</p>
    <p>모든 기록: {report.coverage.events_accounted}개 편집·동작 사건, {report.coverage.ai_requests_accounted}개 AI 요청.
      그중 최종 글뭉치에 직접 연결되지 않은 기록 {unlinked}건도 분석에 그대로 남겨 두었어요.</p>
    <p>평가 저장 {state.responses.length} / {total}. 모든 글뭉치의 평가를 저장하면 결과를 볼 수 있어요.</p>
    <nav aria-label="평가할 글뭉치 선택" className="jr-timeline">
      {state.manifest.chapters.map((c,i)=><button key={c.chapter_id} type="button" disabled={busy} aria-pressed={index===i}
        onClick={()=>setIndex(i)}>{c.chapter_id} {state.responses.some(r=>r.chapter_id===c.chapter_id)?"✓":""}</button>)}
    </nav>
    {chapter&&<>
      <h3>글뭉치 {index+1} / {total}</h3>
      <blockquote><p style={{whiteSpace:"pre-wrap"}}>{chapter.text}</p></blockquote>
      <p>이 부분과 관련된 추적 기록: 직접 {direct}건, 연결 후보 {possible}건.
        연결을 확인할 수 없는 기록은 임의로 연결하지 않았어요.</p>
      <details><summary>작성 과정의 근거 보기 ({related.length}건)</summary>
        <ol>{related.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
      </details>
      <details><summary>전역·미귀속·운영 기록 전체 보기 ({unlinked}건)</summary>
        <p>전역은 요청의 문맥 범위이며, 모든 글뭉치에 영향을 주었다는 뜻은 아니에요. 연관 후보도 의미적 영향을 증명하지 않아요.</p>
        <ol>{unlinkedEntries.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
      </details>
      <details><summary>연결이 확정되지 않은 AI 요청·거절 후보 보기 ({unlinkedRequests.length}건)</summary>
        <ol>{unlinkedRequests.map(r=><li key={r.suggestion_id}>{requestStatusLabel(r.status)} · {r.suggestion_id}
          <pre style={{whiteSpace:"pre-wrap"}}>{r.suggestion?.candidates?.map(c=>c.text).join("\n---\n")??r.suggestion?.proposed??"제안 본문 없음"}</pre>
        </li>)}</ol>
      </details>
      {saved?<div className="jr-saved"><h4>저장된 평가</h4>
        <p>{CHAPTER_RUBRIC.map(x=>`${x.label}: ${ratingLabel(saved.ratings[x.id])}`).join(" · ")}</p>
        <p>내 글이라는 느낌: {ownershipLabel(saved.ownership)} / 5</p><p>{saved.reason}</p>
      </div>:<form onSubmit={e=>{e.preventDefault();void save();}}>
        <fieldset disabled={busy||state.revealed}>
          <legend>이 글뭉치에 대한 AI의 기여·영향 인식</legend>
          {CHAPTER_RUBRIC.map(x=><label key={x.id}>{x.label} — {x.hint}
            <select required value={ratings[x.id]??""} onChange={e=>setRatings(p=>({...p,[x.id]:e.target.value as ChapterRatingValue}))}>
              <option value="">선택해 주세요</option>{CHAPTER_OPTIONS.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>)}
          <label>이 부분이 얼마나 내 글이라고 느껴지나요?<select required value={ownership} onChange={e=>setOwnership(e.target.value)}>
            <option value="">선택해 주세요</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{ownershipLabel(n)}</option>)}
          </select></label>
          <label>그렇게 판단한 이유<textarea required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        </fieldset><button type="submit" className="jr-button" disabled={!ready||busy||state.revealed}>평가 저장</button>
      </form>}
    </>}
    {errorView}
    {!state.revealed&&<button type="button" className="jr-button" disabled={!state.complete||busy} onClick={()=>void reveal()}>모든 글뭉치 평가를 마치고 결과 보기</button>}
    {state.revealed&&<p>완료된 평가예요. 자동 분석은 출처를 추적하지만 인간의 창의적 기여를 판정하지 않아요.</p>}
  </section>;
}
