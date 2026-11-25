"use client";

/**
 * Shared UI that must look and behave the same in every variant (UX-PROPOSAL 5장):
 * save status, origin display on the results screen, verification badge, and the
 * self-rating input. Variants place these; they do not restyle their meaning.
 * Drawn with Astryx (root AGENTS.md 7.6), so the app must be wrapped in <CowriteProviders>.
 * Only what Astryx has no part for keeps SDK CSS: origin underlines, inline diff, the rating track.
 * Styles: import "@whomade/editor-sdk/ui.css".
 */
import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Field } from "@astryxdesign/core/Field";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon, type IconName } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Selector, SelectorOption } from "@astryxdesign/core/Selector";
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import { VStack } from "@astryxdesign/core/VStack";
import { useId, useState } from "react";
import { roundedSurveyPercent } from "../unified-survey";
import type { CowriteEditor } from "../editor";
import { regionLabel } from "../models";
import type { QueueStatus } from "../queue";
import type { Metrics, Stage, SyncState, WordOrigin } from "../types";

const SYNC_LABEL: Record<SyncState, string> = {
  synced: "저장됨",
  pending: "저장하는 중",
  offline: "연결 끊김, 다시 보내는 중",
  readonly: "다른 탭에서 쓰는 중",
  conflict: "기록 문제로 멈춤",
};

const SYNC_DOT: Record<SyncState, StatusDotVariant> = {
  synced: "success",
  pending: "neutral",
  offline: "error",
  readonly: "accent",
  conflict: "error",
};

/** One place, one wording for the save state (UX 1-A). */
export function SyncStatus({ sync, localSeq }: { sync: QueueStatus; localSeq: number }) {
  // BaseProps leaves out `title`, but Stack passes every prop to its element; the counts stay on hover.
  const hover = { title: `서버가 확인한 기록 ${sync.ackedSeq}개 / 만든 기록 ${localSeq}개` };
  return (
    <HStack as="span" gap={2} align="center" className="cw-sync" data-state={sync.state} role="status" {...hover}>
      {/* The words carry the state; the dot is decoration, so its label must not join the status text. */}
      <StatusDot variant={SYNC_DOT[sync.state]} label={SYNC_LABEL[sync.state]} aria-hidden="true" />
      <Text type="supporting" color="inherit">
        {SYNC_LABEL[sync.state]}
      </Text>
    </HStack>
  );
}

const ORIGIN_LABEL: Record<WordOrigin, string> = {
  human: "사람",
  ai: "AI",
  ai_edited: "AI 글을 사람이 고침",
};

const ORIGIN_PATTERN: Record<WordOrigin, string> = {
  human: "실선 밑줄",
  ai: "물결 밑줄",
  ai_edited: "점선 밑줄",
};

const STAGE_LABEL: Record<Stage, string> = {
  idea: "아이디어",
  structure: "구조",
  sentence: "문장",
  revision: "다듬기",
};

/** Legend: same colour + underline style as the words themselves. */
export function ProvenanceLegend() {
  return (
    <HStack as="ul" gap={6} align="center" wrap="wrap" className="cw-legend" aria-label="범례">
      {(Object.keys(ORIGIN_LABEL) as WordOrigin[]).map((o) => (
        <HStack as="li" key={o} gap={2} align="center">
          {/* The sample uses the very class of the words below (Astryx has no origin mark). */}
          <span className={`cw-word cw-word-${o}`}>{ORIGIN_LABEL[o]}</span>
          <Text type="supporting" color="secondary">
            {ORIGIN_PATTERN[o]}
          </Text>
        </HStack>
      ))}
    </HStack>
  );
}

/** Final text with each word marked by origin (colour AND underline style, never colour alone). */
export function ProvenanceText({ words }: { words: Metrics["text_source"]["words"] }) {
  const counts = words.reduce<Record<WordOrigin, number>>(
    (acc, w) => ({ ...acc, [w.origin]: acc[w.origin] + 1 }),
    { human: 0, ai: 0, ai_edited: 0 },
  );
  return (
    <div className="cw-prov">
      <VisuallyHidden as="p">
        사람 {counts.human}어절, AI {counts.ai}어절, AI 글을 사람이 고친 어절 {counts.ai_edited}개.
      </VisuallyHidden>
      <Text as="p" type="large" weight="normal" className="cw-prov-text" aria-hidden="true">
        {words.map((w, i) => (
          <span
            key={i}
            className={`cw-word cw-word-${w.origin}`}
            title={w.stage ? `${ORIGIN_LABEL[w.origin]} (${STAGE_LABEL[w.stage]})` : ORIGIN_LABEL[w.origin]}
          >
            {w.text}
          </span>
        ))}
      </Text>
    </div>
  );
}

const VERIFY_LABEL = {
  unverified: "검증 전 잠정 값",
  verified: "기록 재현 검증 완료",
  failed: "기록 재현 검증 실패",
} as const;

const VERIFY_LOOK = {
  unverified: { variant: "neutral", icon: "clock" },
  verified: { variant: "success", icon: "check" },
  failed: { variant: "error", icon: "warning" },
} as const satisfies Record<Metrics["verification"], { variant: BadgeVariant; icon: IconName }>;

export function VerificationBadge({ state }: { state: Metrics["verification"] }) {
  const look = VERIFY_LOOK[state];
  return (
    <Badge
      className="cw-badge"
      data-state={state}
      variant={look.variant}
      icon={<Icon icon={look.icon} />}
      label={VERIFY_LABEL[state]}
    />
  );
}

/**
 * 0–100 self-rating that starts with NO value (no anchoring, SPEC 6). The slider shows
 * no handle until a value is chosen by clicking the track or typing a number. Arrow keys
 * use the existing hint by default. The explicit 5-point mode starts keyboard selection at zero.
 * Label, number box and wording are Astryx (Field, TextInput, Text). The range body stays a
 * native input drawn with Astryx tokens: Astryx Slider cannot start empty (root AGENTS.md 7.5, D4).
 */
export function PercentField({
  label,
  value,
  onChange,
  describedBy,
  step = 1,
  firstKey = "hint",
  roundOnCommit = false,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  describedBy?: string;
  step?: 1 | 5;
  firstKey?: "hint" | "min";
  /** With step=5, emit valid whole-number drafts while typing. Normalize again on form submit. */
  roundOnCommit?: boolean;
}) {
  const id = useId();
  const [hint, setHint] = useState(false);
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const rounding = step === 5 && roundOnCommit;
  const [draft, setDraft] = useState<{ text: string; track: number | null }>();
  const track = rounding ? (draft ? (value === null ? null : draft.track) : roundedSurveyPercent(value)) : value;
  const unset = track === null;
  // Keep incomplete number input visible while leaving the survey answer unset.
  const [numericDraft, setNumericDraft] = useState("");
  const [numericBlurred, setNumericBlurred] = useState(false);
  const invalidNumber = step === 5 && numericBlurred && value === null && (rounding ? Boolean(draft?.text) : numericDraft !== "");
  function commitDraft() {
    if (!rounding) return;
    const normalized = roundedSurveyPercent(value);
    if (!draft && normalized === value) return;
    setDraft(normalized === null && draft?.text ? {text: draft.text, track: null} : undefined);
    onChange(normalized);
  }
  function choose(v: number) {
    setDraft(undefined);
    setHint(false);
    setNumericDraft("");
    onChange(clamp(v));
  }

  return (
    <Field label={label} inputID={`${id}-range`} className="cw-pct" data-unset={unset || undefined}>
      <HStack gap={5} align="start" className="cw-pct-row">
        <div className="cw-pct-track">
          <input
            id={`${id}-range`}
            type="range"
            min={0}
            max={100}
            step={step}
            value={track ?? 50}
            style={{ ["--cw-pct" as string]: unset ? "0%" : `${track}%` }}
            aria-valuetext={unset ? "선택 안 함" : `${track}%`}
            aria-describedby={[`${id}-status`, describedBy].filter(Boolean).join(" ")}
            // Keyboard handling for the first explicit choice is below.
            onChange={(e) => {
              choose(Number(e.target.value));
            }}
            // A click exactly on the hidden middle position fires no change event.
            onPointerUp={(e) => {
              if (unset) choose(Number(e.currentTarget.value));
            }}
            onKeyDown={(e) => {
              if (unset && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
                e.preventDefault();
                if (firstKey === "hint") setHint(true);
                else choose(e.key === "End" ? 100 : 0);
              } else if (step === 5 && (e.key === "PageUp" || e.key === "PageDown") && value !== null) {
                e.preventDefault();
                choose(value + (e.key === "PageUp" ? 5 : -5));
              }
            }}
          />
          <HStack justify="between" className="cw-pct-scale" aria-hidden="true">
            <Text type="supporting" size="sm">0</Text>
            <Text type="supporting" size="sm">50</Text>
            <Text type="supporting" size="sm">100</Text>
          </HStack>
        </div>
        <HStack gap={1} align="center" className="cw-pct-number">
          {/* Text box, not NumberInput: NumberInput commits only on blur/Enter and its arrow
              keys step an empty box to 0, which would pick a first value by keyboard.
              It keeps the spinbutton role the old native number box had (e2e and screen
              readers rely on it); arrow keys step only once a value exists. */}
          <TextInput
            id={`${id}-number`}
            label={`${label} 숫자 입력`}
            isLabelHidden
            inputMode="numeric"
            autoComplete="off"
            width="5.5em"
            role="spinbutton"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={value ?? undefined}
            aria-valuetext={unset ? "선택 안 함" : `${value}%`}
            status={invalidNumber ? {type: "error"} : undefined}
            aria-describedby={step === 5 ? `${id}-status` : undefined}
            value={rounding && draft ? draft.text : value === null ? step === 5 ? numericDraft : "" : String(value)}
            onBlur={() => {setNumericBlurred(true); commitDraft();}}
            onChange={(text) => {
              setNumericBlurred(false);
              // Whole numbers only: a keystroke that would add "." or "-" is ignored,
              // so "12.5" or "-3" never turns silently into 125 or 3.
              if (!/^\d*$/.test(text)) return;
              setHint(false);
              if (rounding) {
                setDraft({text, track: draft ? draft.track : track});
                const number = Number(text);
                onChange(text !== "" && roundedSurveyPercent(number) !== null ? number : null);
              } else if (step === 1) {
                onChange(text === "" ? null : clamp(Number(text)));
              } else {
                const number = Number(text);
                const valid = text !== "" && number <= 100 && number % 5 === 0;
                setNumericDraft(valid ? "" : text);
                onChange(valid ? number : null);
              }
            }}
            onKeyDown={(e) => {
              if (rounding && e.key === "Enter") {
                e.preventDefault();
                setNumericBlurred(true);
                commitDraft();
                return;
              }
              // Keep native caret navigation in the default numeric text field.
              if (firstKey === "min" && (e.key === "Home" || e.key === "End")) {
                e.preventDefault();
                choose(e.key === "Home" ? 0 : 100);
                return;
              }
              const offset = { ArrowUp: step, ArrowDown: -step, PageUp: step === 5 ? 5 : 10, PageDown: step === 5 ? -5 : -10 }[e.key];
              if (offset === undefined) return;
              e.preventDefault();
              if (unset) {
                if (firstKey === "hint") setHint(true);
                else choose(e.key === "End" ? 100 : 0);
              } else if (value !== null) choose((rounding ? roundedSurveyPercent(value) ?? value : value) + offset);
            }}
          />
          <Text color="secondary" aria-hidden="true">
            %
          </Text>
        </HStack>
      </HStack>
      <Text as="p" type="supporting" id={`${id}-status`} className="cw-pct-status" aria-live="polite">
        {invalidNumber ? (rounding ? "0–100 사이의 숫자를 입력해 주세요." : "0–100 사이의 5% 단위로 입력해 주세요.") : rounding ? "5% 단위로 지정해 주세요." : unset
          ? hint
            ? "처음 값은 막대를 누르거나 숫자로 입력해 고르세요."
            : "아직 고르지 않았어요."
          : `${value}%를 골랐어요.`}
      </Text>
    </Field>
  );
}

/**
 * Pilot-only AI model picker. Renders nothing unless the server offers models (GET /models),
 * so variants can always place it next to their AI buttons. Locked while an AI request is open.
 * Options are grouped by provider; each row shows "provider · region" and an "비쌈" badge.
 */
export function ModelPicker({ cw, className }: { cw: CowriteEditor; className?: string }) {
  // Announced only after "다음 모델": focus stays on the button, so the new choice is read out.
  const [cycled, setCycled] = useState(false);
  if (!cw.models.length) return null;
  const byId = new Map(cw.models.map((m) => [m.id, m]));
  const current = cw.model ? byId.get(cw.model) : undefined;
  const busy = cw.ai.status !== "idle";
  const sections = [...new Set(cw.models.map((m) => m.provider))].map((provider) => ({
    type: "section" as const,
    title: provider,
    options: cw.models.filter((m) => m.provider === provider).map((m) => ({ value: m.id, label: m.label })),
  }));
  const row = (id: string, label?: string) => {
    const m = byId.get(id);
    return (
      <SelectorOption
        label={label ?? id}
        description={m ? `${m.provider} · ${regionLabel(m.region)}` : undefined}
        endContent={m?.expensive ? <Badge variant="warning" label="비쌈" /> : null}
      />
    );
  };
  return (
    <VStack gap={2} className={className ? `cw-model-picker ${className}` : "cw-model-picker"}>
      {/* The visible title is the Selector's own label (one name for the eye, the click and e2e). */}
      <HStack gap={2} align="end">
        <div className="cw-model-picker-select">
          <Selector
            label="AI 모델"
            options={sections}
            value={cw.model ?? undefined}
            onChange={(v) => {
              setCycled(false); // the Selector reads its own new value; don't announce twice
              cw.setModel(v);
            }}
            isDisabled={busy}
            disabledMessage="AI 답을 처리하는 동안에는 바꿀 수 없어요"
            renderOption={(o) => row(o.value, o.label)}
            renderValue={(o) => row(o.value, o.label)}
          />
        </div>
        <IconButton
          className="cw-model-picker-next"
          label="다음 모델 고르기"
          tooltip="다음 모델"
          variant="secondary"
          icon={<Icon icon="chevronRight" />}
          isDisabled={busy || cw.models.length < 2}
          onClick={() => {
            cw.nextModel();
            setCycled(true);
          }}
        />
      </HStack>
      <VisuallyHidden role="status" aria-live="polite">
        {cycled && current
          ? `${current.label} · ${regionLabel(current.region)}${current.expensive ? " · 비쌈" : ""} 선택됨`
          : ""}
      </VisuallyHidden>
    </VStack>
  );
}
