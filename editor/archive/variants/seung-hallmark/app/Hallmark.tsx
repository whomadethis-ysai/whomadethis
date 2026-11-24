"use client";

import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import type { AiRecord, Button as AIButton } from "@whomade/editor-sdk";
import { CATEGORY_LABEL, categoryOf, pct, timeOf, type Category, type Run, type TimelineItem } from "./provenance";

/**
 * HaLLMark views (Hoque et al., CHI 2024, Figure 4): summary statistics (share of text by
 * source, number of prompts by category), the timeline, and prompt cards (Figure 3).
 * Colours: AI-written = orange, AI-influenced = green (as in the paper); generate = blue,
 * edit = magenta. Every colour also has a text label (never colour alone).
 * The stacked ratio bar, the timeline tiles and the text highlights stay hand-made (no Astryx
 * chart parts in 0.7.10); legend dots and count bars take the --hm-* colours through theme
 * tokens set in globals.css (.hm-dots, .hm-count).
 */

type Source = "human" | "ai" | "influenced";

/** Legend dot per source. The dot's name is its colour; the text next to it says what it means. */
const DOT: Record<Source, { variant: StatusDotVariant; colour: string }> = {
  ai: { variant: "warning", colour: "주황" },
  influenced: { variant: "success", colour: "초록" },
  human: { variant: "neutral", colour: "회색" },
};

export function SourceDot({ source }: { source: Source }) {
  return <StatusDot variant={DOT[source].variant} label={DOT[source].colour} />;
}

/** Category badge: generate = blue, edit = pink (the timeline tiles use the same hues). */
const CATEGORY_BADGE: Record<Category, BadgeVariant> = { generate: "blue", edit: "pink" };

export function CategoryBadge({ category }: { category: Category }) {
  return <Badge variant={CATEGORY_BADGE[category]} label={CATEGORY_LABEL[category]} />;
}

function FigureTitle({ title, note }: { title: string; note: React.ReactNode }) {
  return (
    <HStack as="figcaption" gap={2} justify="between" align="center" wrap="wrap">
      <Text type="label">{title}</Text>
      <Text type="supporting" color="secondary">
        {note}
      </Text>
    </HStack>
  );
}

export function SourceSummary({ counts }: { counts: { human: number; ai: number; influenced: number; total: number } }) {
  const parts = [
    { key: "human", label: "내가 쓴 글", n: counts.human },
    { key: "ai", label: "AI가 쓴 글", n: counts.ai },
    { key: "influenced", label: "AI 영향", n: counts.influenced },
  ] as const;
  const summary = parts.map((p) => `${p.label} ${pct(p.n, counts.total)}%`).join(", ");
  return (
    <VStack as="figure" gap={2} aria-label="글의 구성">
      <FigureTitle title="글의 구성" note={`공백 빼고 ${counts.total}자`} />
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
      {/* The bar's name already reads the shares; the legend is for the eye only. */}
      <HStack className="hm-dots" gap={3} wrap="wrap" aria-hidden="true">
        {parts.map((p) => (
          <HStack key={p.key} gap={1.5} align="center">
            <SourceDot source={p.key} />
            <Text type="supporting">{p.label}</Text>
            <Text type="supporting" weight="semibold" hasTabularNumbers>
              {pct(p.n, counts.total)}%
            </Text>
          </HStack>
        ))}
      </HStack>
    </VStack>
  );
}

export function PromptCounts({ records }: { records: AiRecord[] }) {
  const n = { generate: 0, edit: 0 };
  for (const r of records) n[categoryOf(r.button_id)] += 1;
  const max = Math.max(1, n.generate, n.edit);
  return (
    <VStack as="figure" gap={2} aria-label="프롬프트 수">
      <FigureTitle title="프롬프트 수" note={`모두 ${records.length}개`} />
      {(["generate", "edit"] as const).map((c) => (
        <div key={c} className="hm-count" data-category={c}>
          <ProgressBar
            label={CATEGORY_LABEL[c]}
            value={n[c]}
            max={max}
            hasValueLabel
            formatValueLabel={() => `${n[c]}개`}
          />
        </div>
      ))}
    </VStack>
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
    <VStack as="figure" gap={2} aria-label="타임라인">
      <FigureTitle title="타임라인" note="회색은 내가 쓴 문장, 색 칸은 프롬프트예요. 칸을 누르면 연결된 글이 표시돼요." />
      {/* Timeline tiles: hand-made (HaLLMark figure 4; scripts/check-rules.mjs ASTRYX_RAW_ALLOWED). */}
      <div className="hm-timeline" onMouseLeave={() => onHover(null)}>
        {items.length === 0 && (
          <Text type="supporting" color="secondary">
            아직 기록이 없어요.
          </Text>
        )}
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
        <Card variant="muted" padding={3} role="status">
          <VStack gap={1}>
            <HStack gap={2} align="center" wrap="wrap">
              <Text weight="semibold">
                {record.number}. {labels[record.record.button_id] ?? record.record.button_id}
              </Text>
              <CategoryBadge category={categoryOf(record.record.button_id)} />
              <Text type="supporting" color="secondary">
                {timeOf(record.record.started_at)}
              </Text>
            </HStack>
            {record.record.suggestion?.proposed && (
              <Text as="p" type="supporting" className="hm-pre">
                {record.record.suggestion.proposed}
              </Text>
            )}
          </VStack>
        </Card>
      )}
    </VStack>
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
    // Astryx Card renders a div (no `as` in 0.7.10): the article role names the card by its prompt.
    <Card
      role="article"
      aria-labelledby={titleId}
      id={`card-${record.suggestion_id}`}
      className="hm-card"
      data-active={active ? "true" : undefined}
      variant="default"
      padding={4}
    >
      <VStack gap={3}>
        <HStack gap={2} align="center">
          <CategoryBadge category={category} />
          <Text id={titleId} as="h3" weight="semibold" className="hm-card-title">
            {number}. {label}
          </Text>
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {timeOf(record.started_at)}
          </Text>
        </HStack>
        {record.context && (
          <Collapsible trigger={<Text type="supporting">맥락 보기</Text>} defaultIsOpen={false}>
            <Text as="p" type="supporting" color="secondary">
              {record.context}
            </Text>
          </Collapsible>
        )}
        <Text as="p" className="hm-pre">
          {record.suggestion?.proposed}
        </Text>
        <HStack gap={2} align="center" wrap="wrap">
          <Button label={insertLabel} size="sm" onClick={onInsert} isDisabled={!canInsert} />
          <Button label="다시 받기" size="sm" variant="ghost" onClick={onRedo} isDisabled={!!redo} />
          {inserted && <Badge variant="orange" label="본문에 넣음" />}
        </HStack>
        {redo && (
          <Text type="supporting" color="secondary">
            {redo}
          </Text>
        )}
      </VStack>
    </Card>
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
