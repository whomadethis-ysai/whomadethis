"use client";

import { useEffect, useMemo, useState } from "react";
import { api, editorSchema, revisionHistory, textDiff, REVIEW_DIMENSIONS, type ReviewState, type ReviewResponse } from "@whomade/editor-sdk";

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
  useEffect(() => { setDirection(""); setAlignment(""); setImportance(""); setReason(""); }, [index, comparison]);

  if (error || history.error) return <section className="jr-review"><h2>수정 이력 리뷰</h2><p role="alert">{error ?? history.error}</p><button onClick={() => window.location.reload()}>다시 불러오기</button></section>;
  if (!state || !events) return <p role="status">수정 이력을 불러오는 중이에요.</p>;
  if (!state.baseline) return <p role="alert">확정된 인간 초안이 없어 리뷰할 수 없어요.</p>;
  const baselineDoc = editorSchema().nodeFromJSON(state.baseline.doc);
  const baselineText = baselineDoc.textBetween(0, baselineDoc.content.size, "\n", "\n");
  const before = comparison === "baseline" ? baselineText : selected?.before ?? "";
  const diff = textDiff(before, selected?.after ?? "");

  async function save() {
    if (!selected || !direction || !alignment || importance === "" || !reason.trim() || saving) return;
    setSaving(true); setSaveError(null);
    try {
      const response: ReviewResponse = {seq: selected.seq, event_id: selected.eventId, comparison,
        intent_alignment: alignment, authorship: direction, importance: Number(importance), reason: reason.trim()};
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
    <p className="jr-analysis">LLM 정성 평가는 아직 연결되지 않았어요. {REVIEW_DIMENSIONS.join(" · ")}의 자동 점수나 저자성 %는 표시하지 않아요.</p>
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
      {saved ? <div role="status" className="jr-saved"><h3>이 사건의 평가를 저장했어요</h3><p>{saved.reason}</p><p>같은 사건·비교 기준의 응답은 덮어쓰지 않아요. 다른 버전을 선택해 리뷰할 수 있어요.</p></div> :
        <form onSubmit={(e) => {e.preventDefault(); void save();}}>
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
          {saveError && <p role="alert">{saveError}</p>}
          <button className="jr-button" type="submit" disabled={saving || !direction || !alignment || importance === "" || !reason.trim()}>{saving ? "저장 중" : "사건 평가 저장"}</button>
        </form>}
    </>}
  </section>;
}
