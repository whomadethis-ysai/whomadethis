"use client";

import { Button } from "@astryxdesign/core/Button";
import { Text } from "@astryxdesign/core/Text";
import type { AiRecord, Button as AIButton } from "@whomade/editor-sdk";
import { CATEGORY_LABEL, categoryOf, pct, timeOf, type Run, type TimelineItem } from "./provenance";

/**
 * HaLLMark views (Hoque et al., CHI 2024, Figure 4): summary statistics (share of text by
 * source, number of prompts by category), the timeline, and prompt cards (Figure 3).
 * Colours: AI-written = orange, AI-influenced = green (as in the paper); generate = blue,
 * edit = magenta. Every colour also has a text label (never colour alone).
 */

export function SourceSummary({ counts }: { counts: { human: number; ai: number; influenced: number; total: number } }) {
  const parts = [
    { key: "human", label: "내가 쓴 글", n: counts.human },
    { key: "ai", label: "AI가 쓴 글", n: counts.ai },
    { key: "influenced", label: "AI 영향", n: counts.influenced },
  ] as const;
  const summary = parts.map((p) => `${p.label} ${pct(p.n, counts.total)}%`).join(", ");
  return (
    <figure className="hm-figure" aria-label="글의 구성">
      <figcaption className="hm-figure-title">
        <Text type="label">글의 구성</Text>
        <Text type="supporting" color="secondary">
          공백 빼고 {counts.total}자
        </Text>
      </figcaption>
      <div className="hm-stack" role="img" aria-label={counts.total ? summary : "아직 글이 없어요"}>
        {counts.total === 0 ? (
          <span className="hm-stack-empty" />
        ) : (
          parts
            .filter((p) => p.n > 0)
            .map((p) => (
              <span
                key={p.key}
                className="hm-seg"
                data-source={p.key}
                style={{ flexGrow: p.n }}
                title={`${p.label} ${p.n}자 (${pct(p.n, counts.total)}%)`}
              />
            ))
        )}
      </div>
      <ul className="hm-legend" aria-hidden="true">
        {parts.map((p) => (
          <li key={p.key}>
            <span className="hm-swatch" data-source={p.key} />
            {p.label}
            <b>{pct(p.n, counts.total)}%</b>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function PromptCounts({ records }: { records: AiRecord[] }) {
  const n = { generate: 0, edit: 0 };
  for (const r of records) n[categoryOf(r.button_id)] += 1;
  const max = Math.max(1, n.generate, n.edit);
  return (
    <figure className="hm-figure" aria-label="프롬프트 수">
      <figcaption className="hm-figure-title">
        <Text type="label">프롬프트 수</Text>
        <Text type="supporting" color="secondary">
          모두 {records.length}개
        </Text>
      </figcaption>
      <dl className="hm-bars">
        {(["generate", "edit"] as const).map((c) => (
          <div key={c} className="hm-bar-row">
            <dt>{CATEGORY_LABEL[c]}</dt>
            <dd>
              <span className="hm-bar" data-category={c} style={{ width: `${(n[c] / max) * 100}%` }} />
              <b>{n[c]}</b>
            </dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

export function Timeline({
  items,
  labels,
  active,
  pinned,
  onHover,
  onPin,
}: {
  items: TimelineItem[];
  labels: Record<string, string>;
  active: string | null;
  pinned: string | null;
  onHover: (id: string | null) => void;
  onPin: (id: string | null) => void;
}) {
  const record = items.find((i) => i.kind === "prompt" && i.record.suggestion_id === active);
  return (
    <figure className="hm-figure" aria-label="타임라인">
      <figcaption className="hm-figure-title">
        <Text type="label">타임라인</Text>
        <Text type="supporting" color="secondary">
          회색은 내가 쓴 문장, 색 칸은 프롬프트예요. 칸을 누르면 연결된 글이 표시돼요.
        </Text>
      </figcaption>
      <div className="hm-timeline" onMouseLeave={() => onHover(null)}>
        {items.length === 0 && <span className="hm-hint">아직 기록이 없어요.</span>}
        {items.map((it) =>
          it.kind === "write" ? (
            <span key={it.key} className="hm-tile" data-kind="write" title={`문장 (${timeOf(it.ts)})`} />
          ) : (
            <button
              key={it.key}
              type="button"
              className="hm-tile"
              data-kind="prompt"
              data-category={categoryOf(it.record.button_id)}
              aria-pressed={pinned === it.record.suggestion_id}
              aria-label={`${it.number}번 프롬프트: ${labels[it.record.button_id] ?? it.record.button_id} (${
                CATEGORY_LABEL[categoryOf(it.record.button_id)]
              })`}
              onMouseEnter={() => onHover(it.record.suggestion_id)}
              onFocus={() => onHover(it.record.suggestion_id)}
              onBlur={() => onHover(null)}
              onClick={() => onPin(pinned === it.record.suggestion_id ? null : it.record.suggestion_id)}
            />
          ),
        )}
      </div>
      {record?.kind === "prompt" && (
        <div className="hm-inspect" role="status">
          <b>
            {record.number}. {labels[record.record.button_id] ?? record.record.button_id}
          </b>{" "}
          <span className="hm-cat" data-category={categoryOf(record.record.button_id)}>
            {CATEGORY_LABEL[categoryOf(record.record.button_id)]}
          </span>{" "}
          <span className="hm-hint">{timeOf(record.record.started_at)}</span>
          {record.record.suggestion?.proposed && <p>{record.record.suggestion.proposed}</p>}
        </div>
      )}
    </figure>
  );
}

export function PromptCard({
  record,
  number,
  label,
  inserted,
  active,
  canInsert,
  insertLabel,
  redo,
  onInsert,
  onRedo,
}: {
  record: AiRecord;
  number: number;
  label: string;
  inserted: boolean;
  active: boolean;
  canInsert: boolean;
  /** "커서 위치에 넣기", or "선택한 글과 바꾸기" while text is selected (it replaces the selection). */
  insertLabel: string;
  /** Why "다시 받기" is off, or null. */
  redo: string | null;
  onInsert: () => void;
  onRedo: () => void;
}) {
  const category = categoryOf(record.button_id);
  const titleId = `hm-card-${record.suggestion_id}`;
  return (
    <article
      className="hm-card"
      id={`card-${record.suggestion_id}`}
      data-category={category}
      data-active={active || undefined}
      aria-labelledby={titleId}
    >
      <header className="hm-card-head">
        <span className="hm-cat" data-category={category}>
          {CATEGORY_LABEL[category]}
        </span>
        <h3 id={titleId}>
          {number}. {label}
        </h3>
        <span className="hm-hint">{timeOf(record.started_at)}</span>
      </header>
      {record.context && (
        <details className="hm-context">
          <summary>맥락 보기</summary>
          <p>{record.context}</p>
        </details>
      )}
      <p className="hm-card-text">{record.suggestion?.proposed}</p>
      <footer className="hm-card-foot">
        <Button label={insertLabel} size="sm" onClick={onInsert} isDisabled={!canInsert} />
        <Button label="다시 받기" size="sm" variant="ghost" onClick={onRedo} isDisabled={!!redo} />
        {inserted && <span className="hm-tag">본문에 넣음</span>}
      </footer>
      {redo && <p className="hm-hint">{redo}</p>}
    </article>
  );
}

/** The final document with its highlights (results screen). */
export function HighlightedDoc({ paragraphs }: { paragraphs: Run[][] }) {
  return (
    <div className="hm-doc">
      {paragraphs.map((runs, i) => (
        <p key={i}>
          {runs.map((r, j) =>
            r.source === "human" ? (
              <span key={j}>{r.text}</span>
            ) : (
              <mark
                key={j}
                className="hm-mark"
                data-source={r.source}
                data-link={r.link ?? undefined}
                title={r.source === "ai" ? "AI가 쓴 글" : "AI 영향"}
              >
                {r.text}
              </mark>
            ),
          )}
        </p>
      ))}
    </div>
  );
}

export function buttonLabels(buttons: AIButton[]): Record<string, string> {
  return Object.fromEntries(buttons.map((b) => [b.id, b.label]));
}
