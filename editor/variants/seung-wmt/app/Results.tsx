"use client";

import {
  ProvenanceLegend,
  ProvenanceText,
  VerificationBadge,
  api,
  editorSchema,
  markOnce,
  replay,
  survey,
  type Metrics,
  type Stage,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";
import { variantHooks } from "./hooks";
import TopBar from "./TopBar";

const STAGE_LABEL: Record<Stage, string> = {
  idea: "아이디어",
  structure: "구조",
  sentence: "문장",
  revision: "다듬기",
};

export default function Results({ sessionId, onReassess }: { sessionId: string; onReassess: () => void }) {
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState(false);
  const [own, setOwn] = useState<Record<string, unknown> | null>(null);

  const load = useCallback(() => {
    setError(false);
    survey
      .getMetrics(sessionId)
      .then(setM)
      .catch(() => setError(true));
  }, [sessionId]);

  useEffect(load, [load]);

  // The variant's own metrics, from the final document and every recorded event.
  useEffect(() => {
    const compute = variantHooks.computeMetrics;
    if (!compute) return;
    api
      .getDoc(sessionId, true)
      .then((d) => setOwn(compute(replay(d.events, editorSchema(), d.doc, d.snapshot_seq).doc.toJSON(), d.events)))
      .catch(() => setOwn(null));
  }, [sessionId]);

  // First time the results are shown in this tab (SPEC 7.8 results_shown_at).
  useEffect(() => {
    if (m) markOnce(`cowrite:shown:${sessionId}`);
  }, [m, sessionId]);

  if (error) {
    return (
      <>
        <TopBar />
        <main className="results">
          <p className="error" role="alert">
            결과를 불러오지 못했어요.
          </p>
          <div className="actions">
            <button className="cw-btn" onClick={load}>
              다시 불러오기
            </button>
          </div>
        </main>
      </>
    );
  }
  if (!m) return <p className="loading">결과를 계산하는 중이에요.</p>;

  const s = m.ai_suggestions;
  const pct = m.text_source.human_pct;

  return (
    <>
      <TopBar />
      <main className="results">
        <header className="results-head">
          {/* Title and notice are fixed by SPEC 6 — do not change the wording. */}
          <div className="results-title">
            <h1>텍스트 출처 비율 (임시 지표)</h1>
            <VerificationBadge state={m.verification} />
          </div>
          <p className="lead">
            글자의 출처만 센 값입니다. 아이디어나 판단 같은 기여는 반영되지 않으며, 검증된 기여도 측정이 아닙니다.
          </p>
          {m.verification === "verified" && (
            <p className="hint">검증은 기록의 정확성을 확인한 것이며 기여도의 타당성을 뜻하지 않습니다.</p>
          )}
        </header>

        <section aria-label="어절별 출처" className="results-text">
          <ProvenanceLegend />
          <ProvenanceText words={m.text_source.words} />
        </section>

        <table className="metrics">
          <caption className="cw-sr-only">지표</caption>
          <tbody>
            <Row
              label="텍스트 출처 비율"
              value={pct === null ? "계산할 어절이 없어요" : `${pct}%`}
              note="사람 어절과, AI 글을 고친 어절의 절반을 센 비율"
            />
            <Row label="최종본에 남은 글자" value={`사람 ${m.residual.human_chars}, AI ${m.residual.ai_chars}`} note="공백 제외" />
            <Row
              label="AI 제안"
              value={`요청 ${s.requested}, 수락 ${s.accepted}, 거절 ${s.rejected}${
                s.accept_rate === null ? "" : `, 수락률 ${Math.round(s.accept_rate * 100)}%`
              }`}
            />
            <Row label="직접 입력한 글자" value={`${m.direct_edit.inserted_chars}`} note={`지운 글자 ${m.direct_edit.deleted_chars}`} />
            <Row label="되돌리기" value={`${m.history.undo_chars}글자`} note={`다시 하기 ${m.history.redo_chars}글자`} />
            <Row
              label="AI 글을 고친 글자"
              value={`${m.post_ai_edit.ai_chars_edited}`}
              note={`AI 글 옆에 직접 쓴 글자 ${m.post_ai_edit.human_chars_after_ai}`}
            />
            <Row
              label="단계별 AI 글자"
              value={(Object.keys(STAGE_LABEL) as Stage[])
                .map((k) => `${STAGE_LABEL[k]} ${m.by_stage.ai_chars[k] ?? 0}`)
                .join(", ")}
            />
            <Row label="개요" value={`받은 개요 ${m.by_stage.panel_responses}`} note={`본문에 넣은 횟수 ${m.by_stage.outline_copies}`} />
          </tbody>
        </table>

        {own && (
          <section aria-label="변형 자체 지표">
            <h2 className="tool-heading">변형 자체 지표</h2>
            <pre className="hint" style={{ whiteSpace: "pre-wrap" }}>
              {JSON.stringify(own, null, 2)}
            </pre>
          </section>
        )}

        <div className="actions">
          <button
            className="cw-btn cw-btn-primary"
            onClick={() => {
              markOnce(`cowrite:post_opened:${sessionId}`);
              onReassess();
            }}
          >
            재평가하기
          </button>
        </div>
      </main>
    </>
  );
}

function Row({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>
        {value}
        {note && <small>{note}</small>}
      </td>
    </tr>
  );
}
