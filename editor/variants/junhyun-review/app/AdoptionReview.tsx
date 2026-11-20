"use client";
import { Button } from "@astryxdesign/core/Button";
import { useEffect, useMemo, useState } from "react";
import { api, revisionHistory, textDiff, ADOPTION_RUBRIC, ADOPTION_OPTIONS,
  type AdoptionResponse, type AdoptionDimension, type AdoptionRating, type ReviewState } from "@whomade/editor-sdk";

/** onReveal re-reads the reveal gate (SDK useRevealGate) and resolves true once the results may open. */
export default function AdoptionReview({sessionId, onReveal}: {sessionId:string; onReveal?:()=>Promise<boolean>}) {
  const [state,setState] = useState<ReviewState | null>(null);
  const [doc,setDoc] = useState<Awaited<ReturnType<typeof api.getDoc>> | null>(null);
  const [ai,setAi] = useState<Awaited<ReturnType<typeof api.listAI>>>([]);
  const [index,setIndex] = useState(0);
  const [ratings,setRatings] = useState<Partial<Record<AdoptionDimension,AdoptionRating>>>({});
  const [ownership,setOwnership] = useState("");
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string | null>(null);
  const [loadError,setLoadError] = useState<string | null>(null);
  const [loadAttempt,setLoadAttempt]=useState(0);
  const adoption=state?.adoption;
  useEffect(() => {
    let live=true;
    setLoadError(null);
    Promise.all([api.getReview(sessionId),api.getDoc(sessionId,true),api.listAI(sessionId)])
      .then(([s,d,a]) => {if(live){setState(s);setDoc(d);setAi(a);}})
      .catch(() => {if(live)setLoadError("평가에 필요한 작성 기록을 불러오지 못했어요.");});
    return () => {live=false;};
  },[sessionId,loadAttempt]);
  useEffect(() => {setRatings({});setOwnership("");setReason("");setError(null);},[index]);
  const history = useMemo(() => {
    if(!state || !doc || !adoption) return {items:[],error:null};
    try {
      const revisions=revisionHistory({seq:doc.snapshot_seq,doc:doc.doc,doc_sha256:doc.doc_sha256,intent:adoption.seed.intent,created_at:""},doc.events,{seq:state.final_seq,docSha256:state.final_doc_sha256});
      const items=adoption.targets.map((target) => {
        const revision=revisions.find((r) => r.seq===target.seq && r.eventId===target.event_id);
        const record=ai.find((a) => a.suggestion_id===target.suggestion_id);
        if(!revision || !record?.suggestion) throw new Error("선정된 사건의 본문 또는 AI 제안이 빠졌어요.");
        const event=doc.events.find((e) => e.seq===target.seq)!;
        const candidateIndex=event.payload.candidate_index;
        const chosen=typeof candidateIndex==="number" ? record.suggestion.candidates?.[candidateIndex]?.text : record.suggestion.proposed;
        if(chosen===undefined) throw new Error("선택한 후보를 확인할 수 없어요.");
        const endSeq=target.end_seq ?? target.seq;
        if(endSeq < target.seq || endSeq > state.final_seq) throw new Error("평가 종료 기록이 올바르지 않아요.");
        const endpoint=revisions.filter(r => r.seq >= target.seq && r.seq <= endSeq).at(-1);
        if(!endpoint) throw new Error("평가 종료 본문이 빠졌어요.");
        return {target,revision:{...revision,after:endpoint.after},record,chosen};
      });
      return {items,error:null};
    } catch(e){return {items:[],error:e instanceof Error?e.message:"기록 재현 실패"};}
  },[state,doc,ai,adoption]);
  const item=history.items[index];
  const saved=adoption?.responses.find((r) => r.seq===item?.target.seq);
  const complete=ADOPTION_RUBRIC.every(({id})=>ratings[id]!==undefined) && !!ownership && !!reason.trim();
  async function save() {
    if(!item || !complete || busy)return;
    setBusy(true);setError(null);
    try {
      await api.saveAdoption(sessionId,{seq:item.target.seq,event_id:item.target.event_id,...(item.target.end_seq !== undefined ? {end_seq:item.target.end_seq} : {}),rubric_version:"adoption-v1",
        ratings:ratings as AdoptionResponse["ratings"],ownership:Number(ownership),reason:reason.trim()});
      setState(await api.getReview(sessionId));
    } catch(e){setError(e instanceof Error?e.message:"저장하지 못했어요.");} finally{setBusy(false);}
  }
  async function reveal() {
    if(!adoption?.complete || busy)return;
    setBusy(true);setError(null);
    try {if(onReveal && !(await onReveal()))setError("아직 저장하지 않은 평가가 있어요.");}
    catch(e){setError(e instanceof Error?e.message:"결과를 열지 못했어요.");} finally{setBusy(false);}
  }
  if(loadError || history.error)return <div className="jr-recovery">
    <p role="alert">{loadError ?? history.error}</p>
    <Button label="작성 기록 다시 불러오기" onClick={()=>setLoadAttempt(value=>value+1)}/>
  </div>;
  if(!adoption || !doc)return <p role="status">수정 이력을 불러오는 중이에요.</p>;
  const diff=textDiff(item?.revision.before??"",item?.revision.after??"");
  return <section className="jr-review" aria-label="채택도 사후 평가">
    <h2>채택도 사후 평가</h2>
    <p>작성은 끝났어요. 각 단계에서 선택한 AI 제안이 글에 얼마나 반영됐는지 돌아봐 주세요. 당시 감정의 실시간 측정은 아니에요.</p>
    <p><strong>처음의 키워드:</strong> {adoption.seed.keywords.join(" · ")}<br/><strong>처음의 의도:</strong> {adoption.seed.intent}</p>
    <p>AI 제안 수락 사건을 시간순으로 최대 5개 골랐어요. 모든 평가를 저장한 후 출처 결과를 열 수 있어요. 현재 LLM 평가기는 미연결이에요.</p>
    <p>{adoption.selection_policy === "accepted-episode-v2" ? "수락 후 직접 고치거나 지운 내용까지 포함해, 다음 AI 요청 직전의 글을 평가해 주세요. 마지막 단계는 제출본까지 봐요." : "이전 방식의 세션으로, 수락 직후의 글을 평가해요."}</p>
    <p>평가 저장: {adoption.responses.length} / {adoption.targets.length}</p>
    <nav className="jr-timeline" aria-label="평가 단계 선택">{history.items.map((entry,i)=><Button key={entry.target.seq} label={`단계 ${i+1} (기록 ${entry.target.seq})`}
      aria-pressed={index===i} variant={index===i?"primary":"secondary"} onClick={()=>setIndex(i)} isDisabled={busy}/>)}</nav>
    {!item ? <p>본문에 삽입된 AI 제안 수락 사건이 없어 단계별 평가를 생략해요.</p> : <>
      <h3>{item.revision.before.trim()?"수정 단계":"최초 생성 단계 — 직전 본문 없음"}</h3>
      <div className="jr-diff">
        <section aria-label="수정 전"><h3>직전본</h3><pre>{diff.prefix}<del>{diff.removed}</del>{diff.suffix}</pre></section>
        <section aria-label="수정 후"><h3>{item.target.end_seq === undefined ? "수락 직후" : "다음 AI 요청 전 또는 제출 시점"}</h3><pre>{diff.prefix}<ins>{diff.inserted}</ins>{diff.suffix}</pre></section>
      </div>
      <p><strong>선택한 AI 제안</strong></p><pre>{item.chosen}</pre>
      <details><summary>당시 후보 묶음 보기</summary><ol>{(item.record.suggestion?.candidates ?? [{text:item.chosen}]).map((c,i)=><li key={i}>{c.text}</li>)}</ol></details>
      <p>선택한 제안의 관련 특징이 반영됐는지 평가해 주세요. 처음 제공한 키워드를 AI가 반복한 것만으로 AI가 내용을 처음 제안했다고 판단하지 마세요. 관련 제안이 없으면 ‘해당 없음’, 근거가 부족하면 ‘판단 불가’를 선택하세요.</p>
      {saved ? <div className="jr-saved"><h3>이 단계의 평가를 저장했어요</h3>
        <table><caption>네 수준의 채택도</caption><thead><tr><th scope="col">항목</th><th scope="col">내 평가</th>{adoption.revealed && <th scope="col">AI 평가</th>}</tr></thead>
          <tbody>{ADOPTION_RUBRIC.map(({id,label})=><tr key={id}><th scope="row">{label}</th><td>{ADOPTION_OPTIONS.find((o)=>o.value===saved.ratings[id])?.label}</td>{adoption.revealed && <td>미연결</td>}</tr>)}</tbody>
        </table><p>내 글이라는 느낌: {saved.ownership} / 5</p><p>{saved.reason}</p>
      </div> : <form onSubmit={(e)=>{e.preventDefault();void save();}}>
        <fieldset disabled={busy}><legend>AI 제안 채택도</legend>
          {ADOPTION_RUBRIC.map(({id,label,hint})=><label key={id}>{label} — {hint}<select required value={ratings[id]??""} onChange={(e)=>setRatings({...ratings,[id]:e.target.value as AdoptionRating})}>
            <option value="">선택해 주세요</option>{ADOPTION_OPTIONS.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}
          </select></label>)}
          <label>이 단계의 글을 얼마나 내 글이라고 느끼나요?<select required value={ownership} onChange={(e)=>setOwnership(e.target.value)}>
            <option value="">선택해 주세요</option><option value="1">1 — 전혀 내 글 같지 않음</option><option value="2">2 — 별로 내 글 같지 않음</option><option value="3">3 — 중간</option><option value="4">4 — 대체로 내 글 같음</option><option value="5">5 — 매우 내 글 같음</option>
          </select></label>
          <label>이렇게 판단한 이유<textarea required maxLength={2000} value={reason} onChange={(e)=>setReason(e.target.value)}/></label>
        </fieldset><Button type="submit" label="단계 평가 저장" variant="primary" isDisabled={!complete || busy} isLoading={busy}/>
      </form>}
    </>}
    {error && <p role="alert">{error}</p>}
    {!adoption.revealed && <Button type="button" label="모든 평가를 마치고 결과 보기" variant="primary" isDisabled={!adoption.complete || busy} onClick={()=>void reveal()}/>}
    {adoption.revealed && <p>LLM 평가기 미연결 — 모델 점수와 근거 설명은 생성하지 않았어요. 네 점수를 합산한 저자성 %도 계산하지 않아요.</p>}
  </section>;
}
