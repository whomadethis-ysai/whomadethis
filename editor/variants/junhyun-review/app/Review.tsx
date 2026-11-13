"use client";

import { useEffect, useMemo, useState } from "react";
import { api, editorSchema, revisionHistory, textDiff, REVIEW_RUBRIC, REVIEW_RUBRIC_VERSION, CHANGE_OPTIONS, type ChangeRating, type ReviewDimension, type ChangeAssessment, type ReviewState, type ReviewResponse } from "@whomade/editor-sdk";

const EVENT_LABELS: Record<string, string> = {
  human_input: "직접 수정", ai_accept: "AI 제안 수락", outline_copy: "AI 카드 삽입",
  undo: "되돌리기", redo: "다시 하기", paste_internal: "내부 붙여넣기",
};

export default function Review({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<ReviewState | null>(null);
  const [events, setEvents] = useState<Awaited<ReturnType<typeof api.getDoc>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [comparison, setComparison] = useState<ReviewResponse["comparison"]>("previous");
  const [direction, setDirection] = useState<ReviewResponse["authorship"] | "">("");
  const [alignment, setAlignment] = useState<ReviewResponse["intent_alignment"] | "">("");
  const [importance, setImportance] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [ratings, setRatings] = useState<Partial<Record<ReviewDimension, ChangeRating>>>({});
  const complete = REVIEW_RUBRIC.every(({id}) => ratings[id] !== undefined);

  useEffect(() => {
    let live = true;
    Promise.all([api.getReview(sessionId), api.getDoc(sessionId, true)])
      .then(([s, e]) => { if (live) { setState(s); setEvents(e); } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "리뷰를 불러오지 못했어요."); });
    return () => { live = false; };
  }, [sessionId]);
  const history = useMemo(() => {
    if (!state?.baseline || !events) return { revisions: [], error: null };
    try { return { revisions: revisionHistory(state.baseline, events.events, {seq: state.final_seq, docSha256: state.final_doc_sha256}), error: null }; }
    catch (e) { return { revisions: [], error: e instanceof Error ? e.message : "기록 재현 실패" }; }
  }, [state, events]);
  const selected = history.revisions[index];
  const saved = state?.responses.find((r) => r.seq === selected?.seq && r.comparison === comparison);
  useEffect(() => { setDirection(""); setAlignment(""); setImportance(""); setReason(""); setRatings({}); setSaveError(null); }, [index, comparison]);

  if (error || history.error) return <section className="jr-review"><h2>수정 이력 리뷰</h2><p role="alert">{error ?? history.error}</p><button onClick={() => window.location.reload()}>다시 불러오기</button></section>;
  if (!state || !events) return <p role="status">수정 이력을 불러오는 중이에요.</p>;
  if (!state.baseline) return <p role="alert">확정된 인간 초안이 없어 리뷰할 수 없어요.</p>;
  const baselineDoc = editorSchema().nodeFromJSON(state.baseline.doc);
  const baselineText = baselineDoc.textBetween(0, baselineDoc.content.size, "\n", "\n");
  const before = comparison === "baseline" ? baselineText : selected?.before ?? "";
  const diff = textDiff(before, selected?.after ?? "");

  async function save() {
    if (!selected || !direction || !alignment || importance === "" || !reason.trim() || !complete || saving) return;
    setSaving(true); setSaveError(null);
    try {
      const response: ReviewResponse = {seq: selected.seq, event_id: selected.eventId, comparison,
        intent_alignment: alignment, authorship: direction, importance: Number(importance), reason: reason.trim(),
        change_assessment: {rubric_version: REVIEW_RUBRIC_VERSION, ratings: ratings as ChangeAssessment["ratings"]}};
      await api.saveReview(sessionId, response);
      // Re-read authoritative storage; losing a response can be retried with the same content.
      setState(await api.getReview(sessionId));
    } catch (e) { setSaveError(e instanceof Error ? e.message : "사건 평가를 저장하지 못했어요. 다시 시도해 주세요."); }
    finally { setSaving(false); }
  }

  return <section className="jr-review" aria-label="수정 이력 리뷰">
    <h2>수정 이력 리뷰</h2>
    <p>작성 후 기록을 보며 돌아보는 평가예요. 당시 감정을 실시간으로 측정한 값은 아니에요.</p>
    <p><strong>초안의 핵심 의도:</strong> {state.baseline.intent}</p>
    <details><summary>확정한 인간 초안 V0 보기</summary><pre>{baselineText}</pre></details>
    <p className="jr-analysis">먼저 같은 비교쌍의 변화 정도를 평가하고, 내 글이라는 느낌은 따로 답해 주세요. 모델 평가·설명은 자기 응답 저장 후에만 공개하는 설계예요. 현재 LLM 평가기는 미연결 상태예요.</p>
    <details><summary>공통 평가 기준 ({REVIEW_RUBRIC_VERSION})</summary>
      <p>선택한 비교 전·후 텍스트와 초안 의도를 기준으로 평가해요. 0~3은 변화의 순서 척도이며 저자성·품질·독창성 점수가 아니에요. 해당 없음과 변화 없음은 구별해 주세요.</p>
      <ul>{CHANGE_OPTIONS.map((o) => <li key={o.value}>{o.label}</li>)}</ul>
    </details>
    {!selected ? <p>초안 확정 후 본문이 바뀐 수정 기록이 없어요.</p> : <>
      <nav aria-label="수정 버전 선택" className="jr-timeline">{history.revisions.map((r, i) =>
        <button key={r.seq} type="button" aria-pressed={index === i} onClick={() => setIndex(i)}>
          {i + 1}. {EVENT_LABELS[r.type] ?? r.type} (기록 {r.seq})
        </button>)}</nav>
      <p>선택한 사건: {EVENT_LABELS[selected.type] ?? selected.type} · {selected.ts}</p>
      <label>비교 기준<select value={comparison} onChange={(e) => setComparison(e.target.value as ReviewResponse["comparison"])}>
        <option value="previous">직전본과 비교</option><option value="baseline">인간 초안 V0와 비교</option>
      </select></label>
      <div className="jr-diff">
        <section aria-label="수정 전"><h3>{comparison === "baseline" ? "인간 초안 V0" : "수정 직전본"}</h3><pre>{diff.prefix}<del>{diff.removed}</del>{diff.suffix}</pre></section>
        <section aria-label="수정 후"><h3>수정 적용본</h3><pre>{diff.prefix}<ins>{diff.inserted}</ins>{diff.suffix}</pre></section>
      </div>
      <p>강조는 공통 앞뒤 문자열을 제외한 변경 범위예요. 의미 변화나 창작적 중요도를 뜻하지 않아요.</p>
      {saved ? <div role="status" className="jr-saved"><h3>이 사건의 평가를 저장했어요</h3><p>{saved.reason}</p>
        {saved.change_assessment ? <>
          <h3>같은 항목으로 비교</h3>
          <p>LLM 평가기 미연결 — 모델 점수·설명과 차이는 계산하지 않았어요.</p>
          <table><caption>선택한 사건·비교 기준의 변화 평가 ({saved.change_assessment.rubric_version})</caption>
            <thead><tr><th scope="col">항목</th><th scope="col">작가의 변화 평가</th><th scope="col">LLM의 변화 평가</th></tr></thead>
            <tbody>{REVIEW_RUBRIC.map(({id,label}) => <tr key={id}><th scope="row">{label}</th><td>{CHANGE_OPTIONS.find((o) => o.value === saved.change_assessment?.ratings[id])?.label}</td><td>미연결</td></tr>)}</tbody>
          </table>
        </> : <p>이전 형식의 응답으로, 6개 항목의 변화 정도는 측정하지 않았어요.</p>}
        <p>내 글이라는 느낌: {({more:"더 내 글 같음",same:"변화 없음",less:"덜 내 글 같음",uncertain:"판단 불가"})[saved.authorship]} (변화 평가와 별도)</p><p>같은 사건·비교 기준의 응답은 덮어쓰지 않아요. 다른 버전을 선택해 리뷰할 수 있어요.</p></div> :
        <form onSubmit={(e) => {e.preventDefault(); void save();}}>
          <fieldset><legend>수정 변화 평가 — 작가·모델 공통 문항</legend>
            {REVIEW_RUBRIC.map(({id,label,question}) => <label key={id}>{label} — {question}
              <select required value={ratings[id] ?? ""} onChange={(e) => setRatings((r) => ({...r, [id]: e.target.value as ChangeRating}))}>
                <option value="">선택해 주세요</option>{CHANGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>)}
          </fieldset>
          <fieldset><legend>작가의 주관적 판단 — 모델과 동등한 저자성 점수로 비교하지 않음</legend>
          <label>원래 의도와의 관계<select required value={alignment} onChange={(e) => setAlignment(e.target.value as typeof alignment)}>
            <option value="">선택해 주세요</option><option value="closer">가까워졌어요</option><option value="same">유지됐어요</option><option value="further">멀어졌어요</option><option value="new_intent">새 의도를 받아들였어요</option><option value="uncertain">판단하기 어려워요</option>
          </select></label>
          <label>이 수정과 내 글이라는 느낌<select required value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}>
            <option value="">선택해 주세요</option><option value="more">더 내 글 같아요</option><option value="same">변화 없어요</option><option value="less">덜 내 글 같아요</option><option value="uncertain">판단하기 어려워요</option>
          </select></label>
          <label>전체 저자성 판단에서 이 사건의 중요도<select required value={importance} onChange={(e) => setImportance(e.target.value)}>
            <option value="">선택해 주세요</option><option value="0">0 — 중요하지 않음</option><option value="1">1 — 조금 중요</option><option value="2">2 — 상당히 중요</option><option value="3">3 — 매우 중요</option>
          </select></label>
          <label>이렇게 판단한 이유<textarea required maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          </fieldset>
          {saveError && <p role="alert">{saveError}</p>}
          <button className="jr-button" type="submit" disabled={saving || !complete || !direction || !alignment || importance === "" || !reason.trim()}>{saving ? "저장 중" : "사건 평가 저장"}</button>
        </form>}
    </>}
  </section>;
}
