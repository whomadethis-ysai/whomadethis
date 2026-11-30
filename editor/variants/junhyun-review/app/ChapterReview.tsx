"use client";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Button } from "@astryxdesign/core/Button";
import { Badge } from "@astryxdesign/core/Badge";
import { Heading } from "@astryxdesign/core/Heading";
import { Slider } from "@astryxdesign/core/Slider";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Selector } from "@astryxdesign/core/Selector";
import { TextArea } from "@astryxdesign/core/TextArea";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { hasJudgeRatingGuide } from "./judge-ui-version";
import { PILOT_REPLAY_AVAILABLE, RESULTS_UI_VERSION } from "./results-ui-version";
import { FieldState } from "./FieldState";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api, errorMessage as sdkErrorMessage, chapterEvidence, requestEvidence, replay, editorSchema, sha256Json, buildChapterReplay, verifiedReplayCandidates,
  CHAPTER_RUBRIC, CHAPTER_OPTIONS, chapterRubricVersion, storedChapterRubric, usesPilotChapterUI, usesIndependentSurveys, INVERSE_OWNERSHIP_RUBRIC,
  type ChapterState, type ChapterResponse, type ChapterDimension, type ChapterRatingValue,
  type ChapterEvidence, type AiRecord,
} from "@whomade/editor-sdk";

/** SDK sentences; this screen keeps its own two fallbacks (unknown API code / no response). */
const UNREACHABLE="서버에 연결하거나 기록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
const errorMessage=(error:unknown)=>sdkErrorMessage(error,{
  fallback:"요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.",network:UNREACHABLE,unexpected:UNREACHABLE,
});
/**
 * The two ends of a 1–5 scale, lined up with options 1 and 5 of the radio list inside (rehearsal
 * 2026-11-30: a fixed-width row did not match the options on a wide screen, and "AI" sat at the far
 * right). Measures the option items after layout and on resize; without a measurement (first paint)
 * the ends stay side by side.
 */
function ScaleEnds({start, end, below = false, className = "", children}: {start: string; end: string; below?: boolean; className?: string; children: React.ReactNode}) {
  const box = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<{left: number; width: number} | null>(null);
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const measure = () => {
      const item = (value: string) => {
        const input = root.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
        const list = root.querySelector('[role="radiogroup"]') ?? input?.parentElement?.parentElement;
        return input && list ? [...list.children].find(child => child.contains(input)) ?? input : null;
      };
      const first = item("1"), last = item("5");
      if (!first || !last) return;
      const base = root.getBoundingClientRect(), a = first.getBoundingClientRect(), b = last.getBoundingClientRect();
      const next = {left: Math.round(a.left - base.left), width: Math.round(b.right - a.left)};
      setSpan(previous => previous && previous.left === next.left && previous.width === next.width ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const ends = <p className={`jr-rating-scale ${className}`} aria-hidden="true"
    style={span ? {marginInlineStart: span.left, inlineSize: span.width, maxInlineSize: "none"} : undefined}>
    <span>{start}</span><span>{end}</span>
  </p>;
  return <div ref={box} className="jr-scale-ends">{!below && ends}{children}{below && ends}</div>;
}

const ratingLabel=(value:ChapterRatingValue)=>CHAPTER_OPTIONS.find(option=>option.value===value)?.label??"판단을 확인할 수 없어요";
const requestStatusLabel=(status:string)=>({processing:"응답 처리 중",pending:"제안 대기",accepted:"수락",rejected:"거절",dismissed:"닫음",abandoned:"종료",failed:"실패",empty:"후보 없음",stale:"만료",panel:"답변"}[status]??"기록된 상태");
function ownershipLabel(value: number, inverse = false) {
  if (value === 1) return inverse ? "1 · 완전히 내 글 같다" : "1 · 전혀 내 글 같지 않다";
  if (value === 5) return inverse ? "5 · 전혀 내 글 같지 않다" : "5 · 완전히 내 글 같다";
  return String(value);
}

type Draft = {
  ratings: Partial<Record<ChapterDimension, ChapterRatingValue>>;
  ownership: string;
  reason: string;
};
const emptyDraft: Draft = {ratings:{}, ownership:"", reason:""};
const chapterOptions = CHAPTER_OPTIONS.map(({value,label})=>({value,label}));
const ratingAnchors: Record<ChapterRatingValue, string> = {
  "1": "기록을 보면 최종 글뭉치의 이 차원에 AI가 영향을 준 흔적이 없습니다.",
  "2": "제한된 한 요소에서 AI의 작은 영향을 확인할 수 있습니다.",
  "3": "AI가 일부 요소에 분명히 영향을 주었고, 사람도 중요한 선택을 했습니다.",
  "4": "여러 중요한 요소에 AI가 큰 영향을 주었습니다.",
  "5": "최종 글뭉치의 이 차원을 결정하는 데 AI가 결정적인 영향을 주었습니다.",
  uncertain: "제공된 기록과 기억만으로는 영향을 신뢰할 만큼 판단하기 어렵습니다.",
  not_applicable: "이 글뭉치의 평가 범위에서 이 차원에 해당하는 제안 요소가 없습니다.",
};
const ownershipOptions = [1,2,3,4,5].map(n=>({value:String(n),label:ownershipLabel(n)}));

/** PRE must be committed before this component is mounted. Only replay-verified evidence is shown. */
export default function ChapterReview({sessionId,onReveal}:{sessionId:string;onReveal?:()=>Promise<boolean>}) {
  const [state,setState]=useState<ChapterState|null>(null);
  const [report,setReport]=useState<ChapterEvidence|null>(null);
  const [requests,setRequests]=useState<AiRecord[]>([]);
  const [selectedCandidates,setSelectedCandidates]=useState<Map<string,number>>(new Map());
  const [showReplay,setShowReplay]=useState(false);
  const [rubricVersion,setRubricVersion]=useState(chapterRubricVersion(undefined));
  const updatedUI = rubricVersion === INVERSE_OWNERSHIP_RUBRIC;
  const [showOwnershipEndpoints, setShowOwnershipEndpoints] = useState(false);
  const [showRatingAnchors,setShowRatingAnchors]=useState(false);
  const [timelines,setTimelines]=useState<ReturnType<typeof buildChapterReplay>|null>(null);
  const [replayStep,setReplayStep]=useState(0);
  const [replayPlaying,setReplayPlaying]=useState(false);
  const [index,setIndex]=useState(0);
  const [drafts,setDrafts]=useState<Record<string,Draft>>({});
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  const chapterText=useRef<HTMLDivElement>(null);
  const focusChapter=useRef(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [loadAttempt,setLoadAttempt]=useState(0);
  const advanceOnRetry = useRef(false);
  const [retryAction,setRetryAction]=useState<"load"|"save"|"reveal">("load");

  useEffect(()=>{
    let live=true;
    setLoading(true);setError(null);setState(null);setReport(null);setTimelines(null);setShowReplay(false);setShowRatingAnchors(false);
    setIndex(0);setReplayStep(0);setReplayPlaying(false);
    async function load(){
      // Full trace and all AI request records, including rejected/failed suggestions.
      const [session,raw,ai,serverState]=await Promise.all([
        api.getSession(sessionId,{includeResultsUiVersion:true}),api.getDoc(sessionId,true),api.listAI(sessionId),api.getChapters(sessionId),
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
      // Display-only projection: keep verified evidence and rating available if
      // a historical Chapter boundary cannot be mapped without guessing.
      let timelines:ReturnType<typeof buildChapterReplay>|null=null;
      const modern = usesPilotChapterUI(session.results_ui_version);
      const enabled = modern || (PILOT_REPLAY_AVAILABLE && (
        hasJudgeRatingGuide(session.results_ui_version) || session.results_ui_version === RESULTS_UI_VERSION
      ));
      try{if(enabled)timelines=buildChapterReplay(raw.events,raw.doc,ai,result.manifest);}
      catch{/* full immutable evidence remains accessible below */}
      const activeRubric = storedChapterRubric(session.results_ui_version, frozen.rubric_version);
      if (!activeRubric || frozen.responses.some(answer => answer.rubric_version !== activeRubric))
        throw Error("글뭉치 평가 기준이 저장된 세션 기록과 일치하지 않아요.");
      if(live){
        setSelectedCandidates(timelines ? verifiedReplayCandidates(raw.events, ai) : new Map());
        setRubricVersion(activeRubric);
        setShowOwnershipEndpoints(activeRubric === INVERSE_OWNERSHIP_RUBRIC && usesIndependentSurveys(session.results_ui_version));
        setShowRatingAnchors(modern || (enabled && hasJudgeRatingGuide(session.results_ui_version)));
        setState(frozen);setReport(result);setRequests(ai);setShowReplay(enabled);setTimelines(timelines);setLoading(false);
      }
    }
    void load().catch(e=>{if(live){setError(errorMessage(e));setRetryAction("load");setLoading(false);}});
    return ()=>{live=false;};
  },[sessionId,loadAttempt]);

  useEffect(()=>{
    if(focusChapter.current){
      // The next chapter is a new page for the participant: start it at the top (rehearsal 2026-11-30).
      window.scrollTo(0,0);
      chapterText.current?.focus({preventScroll:true});
      focusChapter.current=false;
    }
  },[index]);
  const activeChapterId=state?.manifest?.chapters[index]?.chapter_id??"";
  const timeline=timelines?.[activeChapterId];
  const activeTurns=timeline?.turns??[];
  useEffect(()=>{
    if(!replayPlaying)return;
    if(replayStep>=activeTurns.length-1){setReplayPlaying(false);return;}
    const id=window.setTimeout(()=>setReplayStep(n=>Math.min(n+1,activeTurns.length-1)),1250);
    return ()=>window.clearTimeout(id);
  },[activeChapterId,replayPlaying,replayStep,activeTurns.length]);
  function seekReplay(step: number) {
    setReplayPlaying(false);
    setReplayStep(Math.max(0, Math.min(step, activeTurns.length - 1)));
  }
  const chapter=state?.manifest?.chapters[index];
  const replayFrame=activeTurns[Math.min(replayStep,Math.max(0,activeTurns.length-1))];
  const draftKey=chapter && state?.manifest_sha256
    ? `${sessionId}/${state.manifest_sha256}/${chapter.chapter_id}` : "";
  const {ratings,ownership,reason}=drafts[draftKey]??emptyDraft;
  function updateDraft(update: (draft: Draft)=>Draft){
    if(!draftKey || pending.current)return;
    setDrafts(previous=>({...previous,[draftKey]:update(previous[draftKey]??emptyDraft)}));
  }
  const saved=state?.responses.find(x=>x.chapter_id===chapter?.chapter_id);
  const related=useMemo(()=>report?.ledger.filter(x=>x.chapter_ids.includes(chapter?.chapter_id??""))??[],[report,chapter?.chapter_id]);
  const unlinkedEntries=report?.ledger.filter(x=>x.chapter_ids.length===0)??[];
  const unlinked=unlinkedEntries.length;
  const unlinkedRequestIds=new Set(unlinkedEntries.filter(entry=>entry.kind==="ai_request").map(entry=>entry.suggestion_id));
  const unlinkedRequests=requests.filter(request=>unlinkedRequestIds.has(request.suggestion_id));
  const declinedRequests=requests.filter(request=>request.status!=="accepted");
  const ambiguousEntry=report?.ledger.find(entry=>entry.kind==="event" && entry.seq===timeline?.ambiguousSeq);
  const levelLabel={direct:"직접 연결",candidate:"연관 후보",global:"전역 문맥",unattributed:"미귀속",operational:"운영 사건"};
  // Internal event codes stay in the export; the screen shows what happened in plain words.
  const eventLabel=(type:string)=>({human_input:"직접 입력",ai_accept:"AI 제안 수락",ai_reject:"AI 제안 거절",ai_stale:"AI 제안 만료",
    ai_reopen:"AI 제안 다시 열기",ai_error:"AI 오류",outline_copy:"AI 답 넣기",label_mark:"AI 영향 표시",paste_internal:"붙여넣기·옮기기",
    paste_blocked:"붙여넣기 차단",drop_blocked:"끌어다 놓기 차단",client_recovery:"기록 복구",ai_request:"AI 요청"} as Record<string,string>)[type.split(":")[0]]??"기타 기록";
  function evidenceText(x: ChapterEvidence["ledger"][number]) {
    const shown=requestEvidence(x,requests);
    const selected=shown.request?selectedCandidates.get(shown.request.suggestion_id):undefined;
    return <><p>기록 {x.seq} · {eventLabel(x.event_type)} · {levelLabel[x.level]}
      {showReplay && shown.request && ` · ${requestStatusLabel(shown.request.status)}`}</p>
      {x.text_before!==undefined&&<Collapsible trigger="수정 전후 글 보기" defaultIsOpen={false}>
        <p>수정 전</p><pre style={{whiteSpace:"pre-wrap"}}>{x.text_before||"(빈 글)"}</pre>
        <p>수정 후</p><pre style={{whiteSpace:"pre-wrap"}}>{x.text_after||"(빈 글)"}</pre></Collapsible>}
      {x.kind==="ai_request"&&(showReplay && shown.candidates
        ? <ol>{shown.candidates.map((candidate,i)=><li key={i}>
            {selected===i?"선택한 후보":selected!==undefined?"선택되지 않은 후보":`후보 ${i+1}`}
            <pre>{candidate}</pre>
          </li>)}</ol>
        : <pre style={{whiteSpace:"pre-wrap"}}>{shown.candidates?.join("\n---\n")??shown.proposed??"제안 본문 없음"}</pre>)}
    </>;
  }
  const missing=[
    ...CHAPTER_RUBRIC.filter(({id})=>ratings[id]===undefined).map(({label})=>label),
    ...(!ownership?["내 글이라는 느낌"]:[]),
    ...(!reason.trim()?["판단한 이유"]:[]),
  ];
  const ready=missing.length===0;
  const remaining=state?.manifest?.chapters.filter(ch=>!state.responses.some(r=>r.chapter_id===ch.chapter_id))??[];
  const next=remaining.find(ch=>ch.chapter_id!==chapter?.chapter_id);

  function openChapter(i:number){
    setReplayPlaying(false);setReplayStep(0);
    setIndex(i);
    setError(null);
  }

  function moveChapter(i: number) {
    focusChapter.current = true;
    openChapter(i);
  }

  async function save(advance = false){
    if(!chapter||!state?.manifest_sha256||!ready||pending.current||saved||state.revealed)return;
    pending.current=true;setBusy(true);setError(null);setNotice("");
    advanceOnRetry.current=advance;
    const response:ChapterResponse={chapter_id:chapter.chapter_id,manifest_sha256:state.manifest_sha256,
      rubric_version:rubricVersion,ratings:ratings as ChapterResponse["ratings"],ownership:Number(ownership),reason:reason.trim()};
    function confirm(updated: ChapterState){
      setState(updated);
      setDrafts(previous=>{
        const copy={...previous};
        delete copy[draftKey];
        return copy;
      });
      setNotice(`글뭉치 ${index+1} 평가를 저장했어요.`);
      if (advance && index + 1 < (updated.manifest?.chapters.length ?? 0)) moveChapter(index + 1);
    }
    try{
      const receipt=await api.saveChapterReview(sessionId,response);
      if(!receipt.ok||sha256Json(receipt.response)!==sha256Json(response))throw Error("서버 저장 확인이 응답과 달라요.");
      const responses=[...state.responses,receipt.response];
      confirm({...state,responses,complete:state.manifest?.chapters.every(ch=>responses.some(r=>r.chapter_id===ch.chapter_id))??false});
    }catch(e){
      // A lost response may follow a successful write. Only confirmed server data can lock the form.
      const actual=await api.getChapters(sessionId).catch(()=>null);
      if(actual?.manifest_sha256===state.manifest_sha256 && actual.responses.some(r=>r.chapter_id===chapter.chapter_id)){
        confirm(actual);
      }else{
        setError(errorMessage(e));setRetryAction("save");
      }
    }finally{pending.current=false;setBusy(false);}
  }
  async function reveal(){
    if(!state?.complete||pending.current)return;
    pending.current=true;setBusy(true);setError(null);
    try{if(onReveal&&!(await onReveal())){setError("아직 저장하지 않은 글뭉치 평가가 있어요.");setRetryAction("reveal");}}
    catch(e){setError(errorMessage(e));setRetryAction("reveal");}
    finally{pending.current=false;setBusy(false);}
  }
  function retry(){
    if(retryAction==="save")void save(advanceOnRetry.current);
    else if(retryAction==="reveal")void reveal();
    else setLoadAttempt(value=>value+1);
  }
  const errorView=error?<div className="jr-recovery"><p role="alert">{error}</p>
    <Button label="다시 시도" onClick={retry} isLoading={busy}/></div>:null;
  if(loading)return <p role="status">전체 기록을 검증하고 글뭉치를 준비하고 있어요.</p>;
  if(error&&!state)return errorView;
  if(!state?.manifest||!report)return <p role="alert">글뭉치 분석 결과를 찾지 못했어요.</p>;
  const total=state.manifest.chapters.length;
  const direct=related.filter(x=>x.level==="direct").length;
  const possible=related.filter(x=>x.level==="candidate").length;
  return <section className="jr-review jr-chapter-review" aria-label="글뭉치별 기여 평가">
    <Heading level={2}>글뭉치별 기여 평가</Heading>
    {showReplay ? <>
    <p>선택한 글뭉치가 완성되는 과정을 재생해 평가해 주세요. 파란색은 수정 없이 남은 AI 제안 단어이며, 창작 기여도 판단은 아닙니다.</p>
    {!updatedUI && <p>현재 글뭉치의 누적 작성 과정을 먼저 보여드립니다. 전체 사건과 연결 불확실성은 접힌 상세 로그에 보존합니다.</p>}
    </> : <>
    <p>전체 작성 기록과 완성된 글을 보고 평가해 주세요. 글자의 출처가 곧 창작 기여도라는 뜻은 아니에요.</p>
    <p>모든 기록: {report.coverage.events_accounted}개 편집·동작 사건, {report.coverage.ai_requests_accounted}개 AI 요청.
      그중 최종 글뭉치에 직접 연결되지 않은 기록 {unlinked}건도 분석에 그대로 남겨 두었어요.</p>
    </>}
    <div className="jr-chapter-progress">
      <p role="status">현재 글뭉치 {index+1} / {total} · {state.responses.length}개 저장 · {remaining.length}개 남음</p>
      {!state.revealed && <>
        <ProgressBar label="글뭉치 평가 저장 진행률" value={state.responses.length} max={total}
          isLabelHidden formatValueLabel={(value,max)=>`${value} / ${max}개 저장`}/>
        <p className="mt-hint">모든 글뭉치의 평가를 저장하면 결과를 볼 수 있어요.</p>
      </>}
      <nav aria-label="평가할 글뭉치 선택" className="jr-timeline">
        {state.manifest.chapters.map((c,i)=>{
          const complete=state.responses.some(response=>response.chapter_id===c.chapter_id);
          return <Button key={c.chapter_id} label={`글뭉치 ${i+1} · ${complete?"저장됨":"미완료"}`}
            type="button" isDisabled={busy} aria-current={index===i?"step":undefined}
            className={updatedUI ? "jr-chapter-tab" : undefined} data-complete={updatedUI && complete ? "true" : undefined}
            variant={updatedUI ? "secondary" : index===i?"primary":"secondary"} size="sm" onClick={()=>openChapter(i)}/>;
        })}
      </nav>
    </div>
    {chapter&&<>
      <div className="jr-chapter-text" ref={chapterText} tabIndex={-1} aria-label={`글뭉치 ${index+1} 본문`}>
        <Heading level={3}>글뭉치 {index+1} / {total}</Heading>
        {!state.revealed && <p className="mt-hint">완성한 글을 몇 부분으로 나누어 하나씩 살펴봐요.</p>}
        <blockquote><p>{chapter.text}</p></blockquote>
      </div>
      {showReplay ? <>
      <section className="jr-replay-card" aria-label="글뭉치 작성 과정 재생">
        <Heading level={3}>글뭉치 작성 과정 Replay</Heading>
        {replayFrame ? <>
          <p role="status">턴 {Math.min(replayStep+1,activeTurns.length)} / {activeTurns.length} · {replayFrame.kind==="initial"?"시작 상태":replayFrame.kind==="ai"?"AI 제안 선택":"사람 연속 작성"}
            {replayFrame.kind!=="initial" && ` · 기록 ${replayFrame.start_seq}–${replayFrame.end_seq}`}</p>
          <p className="jr-replay-text" aria-label="이 턴까지 작성된 글뭉치">
            {replayFrame.parts.map((part,i)=><span key={i} className={part.ai?"jr-replay-ai":undefined} title={part.ai?"출처가 확인된 AI 단어":undefined}>{part.text}</span>)}
          </p>
          <p className="mt-hint">파란 밑줄: 수락 이후 그대로 남은 것으로 확인한 AI 단어 · 일반 글자색: 그 밖의 단어</p>
          {updatedUI ? <div className="jr-replay-timeline">
            <div className="jr-replay-seek">
              <Button label="←" aria-label="이전 턴" size="sm"
                variant="secondary" isDisabled={replayStep===0} onClick={()=>seekReplay(replayStep-1)} />
              <Slider label="작성 과정 재생 위치" isLabelHidden min={0} max={Math.max(1, activeTurns.length-1)}
                step={1} value={replayStep} onChange={seekReplay} isDisabled={activeTurns.length<=1}
                marks={activeTurns.map((_,i)=>({value:i}))} valueDisplay="none"
                formatValue={i=>`턴 ${i+1} / ${activeTurns.length}`} />
              <Button label="→" aria-label="다음 턴" size="sm"
                variant="secondary" isDisabled={replayStep>=activeTurns.length-1} onClick={()=>seekReplay(replayStep+1)} />
            </div>
            <Button label={replayPlaying?"일시정지":"전체 재생"} size="sm" variant="secondary"
              isDisabled={activeTurns.length<=1} onClick={()=>{
                if (replayPlaying) setReplayPlaying(false);
                else { setReplayStep(0);setReplayPlaying(true); }
              }} />
          </div> : <div className="jr-replay-controls">
            <Button label="처음" size="sm" variant="secondary" isDisabled={replayStep===0}
              onClick={()=>{setReplayPlaying(false);setReplayStep(0);}} />
            <Button label="이전 턴" size="sm" variant="secondary" isDisabled={replayStep===0}
              onClick={()=>{setReplayPlaying(false);setReplayStep(x=>Math.max(0,x-1));}} />
            <Button label={replayPlaying?"일시정지":"자동 재생"} size="sm" variant="secondary" isDisabled={activeTurns.length<=1}
              onClick={()=>{if(!replayPlaying&&replayStep>=activeTurns.length-1)setReplayStep(0);setReplayPlaying(v=>!v);}} />
            <Button label="다음 턴" size="sm" variant="secondary" isDisabled={replayStep>=activeTurns.length-1}
              onClick={()=>{setReplayPlaying(false);setReplayStep(x=>Math.min(activeTurns.length-1,x+1));}} />
          </div>}
        </> : <p role="status">{timeline?.failure === "final_text_mismatch"
          ? `최종 글뭉치의 텍스트를 검증하지 못했어요. 마지막 기록 ${timeline.ambiguousSeq ?? 0}과 상세 로그에서 근거를 확인할 수 있어요.`
          : timeline?.ambiguousSeq
          ? `기록 ${timeline.ambiguousSeq}에서 이 글뭉치의 이전 경계를 확인할 수 없어요. 상세 로그에서 근거를 볼 수 있어요.`
          : "재생을 검증할 수 없어요. 상세 로그에서 근거를 볼 수 있어요."}</p>}
      </section>
      <section className="jr-evidence" aria-label="작성 기록">
        <Collapsible key={activeChapterId} className="jr-review-details" defaultIsOpen={false}
          trigger={updatedUI ? "작성 근거 상세 보기" : `상세 로그 보기 · 현재 글뭉치 ${related.length}건`}>
          {ambiguousEntry && <Collapsible trigger={`재생 경계를 확인할 수 없는 기록 ${ambiguousEntry.seq}`} defaultIsOpen={false}>
            {evidenceText(ambiguousEntry)}
          </Collapsible>}
          <Collapsible trigger={`직접 연결된 기록 (${direct}건)`} defaultIsOpen={false}>
            <ol>{related.filter(x=>x.level==="direct").map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
          </Collapsible>
          <Collapsible trigger={`연결 후보 (${possible}건)`} defaultIsOpen={false}>
            <p>연결 후보는 이 글뭉치와 관련이 있을 수 있어요.</p>
            <ol>{related.filter(x=>x.level==="candidate").map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
          </Collapsible>
          <Collapsible trigger={`전역·미귀속·운영 기록 (${unlinked}건)`} defaultIsOpen={false}>
            <p>이 글뭉치에 대한 직접 연결이 확인되지 않은 전체 세션 기록입니다.</p>
            <ol>{unlinkedEntries.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
          </Collapsible>
          <Collapsible trigger={`선택되지 않은 AI 요청과 거절 기록 (${declinedRequests.length}건)`} defaultIsOpen={false}>
            <p>전체 세션의 미선택 요청입니다. 수락된 요청의 나머지 후보는 해당 AI 요청 기록에서 볼 수 있어요.</p>
            <ol>{declinedRequests.map(r=><li key={r.suggestion_id}>{requestStatusLabel(r.status)} · {r.suggestion_id}
              <pre>{r.suggestion?.candidates?.map(c=>c.text).join("\n---\n")??r.suggestion?.proposed??"제안 본문 없음"}</pre>
            </li>)}</ol>
          </Collapsible>
          {!replayFrame && <Collapsible trigger="세션 전체 기록" defaultIsOpen={false}>
            <p>글뭉치 귀속과 관계없이 원래 기록을 순서대로 보여 줍니다.</p>
            <ol>{report.ledger.map(entry=><li key={entry.evidence_id}>{evidenceText(entry)}</li>)}</ol>
          </Collapsible>}
          <p>전체 검증 기록: 편집·동작 {report.coverage.events_accounted}건, AI 요청 {report.coverage.ai_requests_accounted}건.</p>
        </Collapsible>
      </section>
      </> : (
      <section className="jr-evidence" aria-label="작성 기록">
      <p>이 부분과 관련된 추적 기록: 직접 {direct}건, 연결 후보 {possible}건.
        연결을 확인할 수 없는 기록은 임의로 연결하지 않았어요.</p>
      <p className="mt-hint">연결 후보는 이 글뭉치와 관련 있어 보이지만 연결이 확인되지 않은 기록이에요.</p>
      <details><summary>작성 과정의 근거 보기 ({related.length}건)</summary>
        <ol>{related.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
      </details>
      <details><summary aria-describedby="chapter-unlinked-help">전역·미귀속·운영 기록 전체 보기 ({unlinked}건)</summary>
        <p>전역은 요청의 문맥 범위이며, 모든 글뭉치에 영향을 주었다는 뜻은 아니에요. 연관 후보도 의미적 영향을 증명하지 않아요.</p>
        <ol>{unlinkedEntries.map(x=><li key={x.evidence_id}>{evidenceText(x)}</li>)}</ol>
      </details>
      <p id="chapter-unlinked-help" className="mt-hint">글 전체를 참고한 요청, 어느 부분에 속하는지 확인하기 어려운 기록, 편집창에 들어오거나 나가는 등의 기록을 볼 수 있어요.</p>
      <details><summary>연결이 확정되지 않은 AI 요청·거절 후보 보기 ({unlinkedRequests.length}건)</summary>
        <ol>{unlinkedRequests.map(r=><li key={r.suggestion_id}>{requestStatusLabel(r.status)} · {r.suggestion_id}
          <pre style={{whiteSpace:"pre-wrap"}}>{r.suggestion?.candidates?.map(c=>c.text).join("\n---\n")??r.suggestion?.proposed??"제안 본문 없음"}</pre>
        </li>)}</ol>
      </details>
      </section>
      )}
      {saved?<FieldState label="저장된 평가" ready saved><div className="jr-saved"><h4>저장된 평가</h4>
        <dl className="jr-saved-answers">
          {CHAPTER_RUBRIC.map(x=><div key={x.id}><dt>{x.label}</dt><dd>{ratingLabel(saved.ratings[x.id])}</dd></div>)}
          <div><dt>내 글이라는 느낌</dt><dd>{ownershipLabel(saved.ownership, saved.rubric_version === INVERSE_OWNERSHIP_RUBRIC)} / 5</dd></div>
          <div><dt>판단한 이유</dt><dd>{saved.reason}</dd></div>
        </dl>
        {!state.revealed && <p className="mt-hint">서버에서 저장을 확인했어요. 저장한 응답은 수정할 수 없어요.</p>}
      </div></FieldState>:<form onSubmit={e=>{e.preventDefault();void save(updatedUI);}}>
        <fieldset disabled={busy||state.revealed} className="jr-chapter-questions">
          <legend>이 글뭉치에 대한 AI의 기여·영향 인식</legend>
          <div>
            <p className="mt-hint">필수 응답 {6-missing.length} / 6 {missing.length === 0 && <Badge variant="success" label="완료" />}</p>
            <p className="mt-hint">근거가 부족하면 ‘판단 불가’, 평가할 요소가 없으면 ‘해당 없음’을 골라 주세요.</p>
          </div>
          {showRatingAnchors && <Collapsible trigger="점수별 판단 기준 보기" defaultIsOpen={false}>
            <p>각 차원에 같은 기준을 적용해 주세요. 1–5점은 영향의 정도를 나타내며, 3점은 사람과 AI가 절반씩 기여했다는 뜻이 아닙니다.</p>
            <dl className="jr-rating-anchors">{CHAPTER_OPTIONS.map(({value,label}) =>
              <div key={value}><dt>{label}</dt><dd>{ratingAnchors[value]}</dd></div>)}</dl>
          </Collapsible>}
          {updatedUI ? <>
            {CHAPTER_RUBRIC.map(x=><div key={x.id} className="jr-ordinal-field">
              <p>{x.hint}</p>
              {/* Rehearsal 2026-11-30 (teammate): the line above the scores names its two ends; the
                  dimension name stays the group's accessible name. */}
              <ScaleEnds start="영향 적음 ←" end="→ 영향 큼">
              <RadioList label={x.label} isLabelHidden orientation="horizontal" value={ratings[x.id]??""}
                onChange={value=>updateDraft(previous=>({...previous,ratings:{...previous.ratings,[x.id]:value as ChapterRatingValue}}))}>
                {CHAPTER_OPTIONS.map(({value,label})=><RadioListItem key={value} value={value} label={label.split(" · ")[0]}
                  aria-label={label} />)}
              </RadioList>
              </ScaleEnds>
            </div>)}
            <div className="jr-ordinal-field">
              <p>1 완전히 내 글 같다 · 5 전혀 내 글 같지 않다</p>
              {(() => {
                const list = <RadioList label="내 글이라는 느낌" orientation="horizontal" value={ownership}
                  onChange={value=>updateDraft(previous=>({...previous,ownership:value}))}>
                  {[1,2,3,4,5].map(value=><RadioListItem key={value} value={String(value)} label={String(value)}
                    aria-label={ownershipLabel(value,true)} />)}
                </RadioList>;
                return showOwnershipEndpoints ? <ScaleEnds start="나" end="AI" below className="jr-ownership-endpoints">{list}</ScaleEnds> : list;
              })()}
            </div>
          </> : <>
          {CHAPTER_RUBRIC.map(x=><FieldState key={x.id} label={x.label} ready={ratings[x.id]!==undefined}>
            <Selector label={x.label} description={x.hint} placeholder="선택해 주세요" presentation="bottom-sheet" options={chapterOptions}
              value={ratings[x.id]} isDisabled={busy||state.revealed}
              onChange={value=>updateDraft(previous=>({...previous,ratings:{...previous.ratings,[x.id]:value as ChapterRatingValue}}))}/>
          </FieldState>)}
          <FieldState label="내 글이라는 느낌" ready={!!ownership}>
            <Selector label="이 부분이 얼마나 내 글이라고 느껴지나요?" options={ownershipOptions}
              placeholder="선택해 주세요" presentation="bottom-sheet" value={ownership||undefined} isDisabled={busy||state.revealed}
              onChange={value=>updateDraft(previous=>({...previous,ownership:value}))}/>
          </FieldState>
          </>}
          <FieldState label="그렇게 판단한 이유" help="선택한 응답의 이유를 적어 주세요." ready={!!reason.trim()} error={reason.length > 0 && !reason.trim() ? "공백 이외의 이유를 입력해 주세요." : undefined}>
            <TextArea label="그렇게 판단한 이유" rows={4} value={reason} isRequired isDisabled={busy||state.revealed}
              ref={input=>{if(input)input.maxLength=2000;}}
              onChange={value=>updateDraft(previous=>({...previous,reason:value}))}/>
          </FieldState>
        </fieldset>
        <div className="jr-review-actions">
          {updatedUI && <Button type="button" label="이전 글뭉치" variant="secondary" isDisabled={busy||index===0}
            onClick={()=>moveChapter(index-1)} />}
          <Button type="submit" label={updatedUI ? index===total-1 ? "마지막 평가 저장" : "다음 글뭉치 평가" : "평가 저장"} variant="primary" isDisabled={!ready||busy||state.revealed}
            isLoading={busy} aria-describedby={missing.length?"chapter-missing":undefined}/>
          {missing.length>0&&<p id="chapter-missing" className="mt-hint">남은 응답: {missing.join(", ")}</p>}
        </div>
      </form>}
      {updatedUI && saved && !state.revealed && <div className="jr-review-actions">
        <Button label="이전 글뭉치" variant="secondary" isDisabled={index===0||busy} onClick={()=>moveChapter(index-1)} />
        {index+1<total ? <Button label="다음 글뭉치 평가" variant="primary" onClick={()=>moveChapter(index+1)} />
          : !state.complete && <p className="mt-hint">위에서 미완료 글뭉치를 골라 평가하면 결과를 볼 수 있어요.</p>}
      </div>}
      {!updatedUI&&saved&&next&&!state.revealed&&<Button label="다음 미완료 글뭉치" variant="primary" onClick={()=>{
        const nextIndex=state.manifest?.chapters.indexOf(next);
        if(nextIndex!==undefined){
          focusChapter.current=true;
          openChapter(nextIndex);
        }
      }}/>}
    </>}
    {notice&&<p role="status" className="jr-save-confirmation">{notice}</p>}
    {errorView}
    {!state.revealed&&<div className="jr-review-actions">
      <Button label={updatedUI && state.complete ? "평가 완료 · 결과 보기" : "모든 글뭉치 평가를 마치고 결과 보기"} variant={state.complete?"primary":"secondary"}
        isDisabled={!state.complete||busy} aria-describedby={!state.complete?"chapter-reveal-hint":undefined} onClick={()=>void reveal()}/>
      {!state.complete&&<p id="chapter-reveal-hint" className="mt-hint">글뭉치 {remaining.length}개의 평가를 더 저장하면 결과를 볼 수 있어요.</p>}
    </div>}
    {state.revealed&&<p>완료된 평가예요. 자동 분석은 출처를 추적하지만 인간의 창의적 기여를 판정하지 않아요.</p>}
  </section>;
}
