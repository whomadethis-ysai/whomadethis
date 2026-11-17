"use client";

/**
 * Shared UI that must look and behave the same in every variant (UX-PROPOSAL 5장):
 * save status, origin display on the results screen, verification badge, and the
 * self-rating input. Variants place these; they do not restyle their meaning.
 * Styles: import "@whomade/editor-sdk/ui.css".
 */
import { useId, useState } from "react";
import type { CowriteEditor } from "../editor";
import { regionLabel } from "../models";
import type { QueueStatus } from "../queue";
import type { Metrics, ModelOption, Stage, SyncState, WordOrigin } from "../types";

const SYNC_LABEL: Record<SyncState, string> = {
  synced: "저장됨",
  pending: "저장하는 중",
  offline: "연결 끊김, 다시 보내는 중",
  readonly: "다른 탭에서 쓰는 중",
  conflict: "기록 문제로 멈춤",
};

/** One place, one wording for the save state (UX 1-A). */
export function SyncStatus({ sync, localSeq }: { sync: QueueStatus; localSeq: number }) {
  return (
    <span
      className="cw-sync"
      data-state={sync.state}
      role="status"
      title={`서버가 확인한 기록 ${sync.ackedSeq}개 / 만든 기록 ${localSeq}개`}
    >
      <span className="cw-sync-dot" aria-hidden="true" />
      {SYNC_LABEL[sync.state]}
    </span>
  );
}

const ORIGIN_LABEL: Record<WordOrigin, string> = {
  human: "사람",
  ai: "AI",
  ai_edited: "AI 글을 사람이 고침",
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
    <ul className="cw-legend" aria-label="범례">
      {(Object.keys(ORIGIN_LABEL) as WordOrigin[]).map((o) => (
        <li key={o}>
          <span className={`cw-word cw-word-${o}`}>{ORIGIN_LABEL[o]}</span>
          <span className="cw-legend-pattern">
            {o === "human" ? "실선 밑줄" : o === "ai" ? "물결 밑줄" : "점선 밑줄"}
          </span>
        </li>
      ))}
    </ul>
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
      <p className="cw-sr-only">
        사람 {counts.human}어절, AI {counts.ai}어절, AI 글을 사람이 고친 어절 {counts.ai_edited}개.
      </p>
      <p className="cw-prov-text" aria-hidden="true">
        {words.map((w, i) => (
          <span
            key={i}
            className={`cw-word cw-word-${w.origin}`}
            title={w.stage ? `${ORIGIN_LABEL[w.origin]} (${STAGE_LABEL[w.stage]})` : ORIGIN_LABEL[w.origin]}
          >
            {w.text}
          </span>
        ))}
      </p>
    </div>
  );
}

const VERIFY_LABEL = {
  unverified: "검증 전 잠정 값",
  verified: "기록 재현 검증 완료",
  failed: "기록 재현 검증 실패",
} as const;

export function VerificationBadge({ state }: { state: Metrics["verification"] }) {
  return (
    <span className="cw-badge" data-state={state}>
      <span className="cw-badge-mark" aria-hidden="true">
        {state === "verified" ? "✓" : state === "failed" ? "!" : "…"}
      </span>
      {VERIFY_LABEL[state]}
    </span>
  );
}

/**
 * 0–100 self-rating that starts with NO value (no anchoring, SPEC 6). The slider shows
 * no handle until a value is chosen by clicking the track or typing a number. Arrow keys
 * do not pick a first value; they explain how to choose (UX decision 5).
 */
export function PercentField({
  label,
  value,
  onChange,
  describedBy,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  describedBy?: string;
}) {
  const id = useId();
  const [hint, setHint] = useState(false);
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const unset = value === null;

  return (
    <div className="cw-pct" data-unset={unset || undefined}>
      <label className="cw-label" htmlFor={`${id}-range`}>
        {label}
      </label>
      <div className="cw-pct-row">
        <div className="cw-pct-track">
          <input
            id={`${id}-range`}
            type="range"
            min={0}
            max={100}
            step={1}
            value={value ?? 50}
            style={{ ["--cw-pct" as string]: unset ? "0%" : `${value}%` }}
            aria-valuetext={unset ? "선택 안 함" : `${value}%`}
            aria-describedby={[`${id}-status`, describedBy].filter(Boolean).join(" ")}
            // While unset, keyboard changes are blocked below, so a change here comes from the pointer.
            onChange={(e) => {
              setHint(false);
              onChange(clamp(Number(e.target.value)));
            }}
            // A click exactly on the hidden middle position fires no change event.
            onPointerUp={(e) => {
              if (unset) onChange(clamp(Number((e.target as HTMLInputElement).value)));
            }}
            onKeyDown={(e) => {
              if (unset && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
                e.preventDefault();
                setHint(true);
              }
            }}
          />
          <div className="cw-pct-scale" aria-hidden="true">
            <span>0</span>
            <span>50</span>
            <span>100</span>
          </div>
        </div>
        <div className="cw-pct-number">
          <input
            id={`${id}-number`}
            className="cw-input"
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            value={value ?? ""}
            aria-label={`${label} 숫자 입력`}
            onChange={(e) => {
              setHint(false);
              onChange(e.target.value === "" ? null : clamp(Number(e.target.value)));
            }}
          />
          <span aria-hidden="true">%</span>
        </div>
      </div>
      <p id={`${id}-status`} className="cw-pct-status" aria-live="polite">
        {unset
          ? hint
            ? "처음 값은 막대를 누르거나 숫자로 입력해 고르세요."
            : "아직 고르지 않았어요."
          : `${value}%를 골랐어요.`}
      </p>
    </div>
  );
}

/**
 * Pilot-only AI model picker. Renders nothing unless the server offers models (GET /models),
 * so variants can always place it next to their AI buttons. Locked while an AI request is open.
 */
export function ModelPicker({ cw, className }: { cw: CowriteEditor; className?: string }) {
  const id = useId();
  // Announced only after "다음 모델": focus stays on the button, so the new choice is read out.
  const [cycled, setCycled] = useState(false);
  if (!cw.models.length) return null;
  const current = cw.models.find((m) => m.id === cw.model);
  const busy = cw.ai.status !== "idle";
  const groups = new Map<string, ModelOption[]>();
  for (const m of cw.models) groups.set(m.provider, [...(groups.get(m.provider) ?? []), m]);
  return (
    <div className={className ? `cw-model-picker ${className}` : "cw-model-picker"}>
      <label className="cw-model-picker-label" htmlFor={id}>
        AI 모델
      </label>
      <select
        id={id}
        className="cw-model-picker-select"
        value={cw.model ?? ""}
        disabled={busy}
        onChange={(e) => cw.setModel(e.target.value)}
      >
        {[...groups].map(([provider, list]) => (
          <optgroup key={provider} label={provider}>
            {list.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} · {regionLabel(m.region)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button
        type="button"
        className="cw-model-picker-next"
        aria-label="다음 모델 고르기"
        disabled={busy || cw.models.length < 2}
        onClick={() => {
          cw.nextModel();
          setCycled(true);
        }}
      >
        다음 모델
      </button>
      <span className="cw-sr-only" role="status" aria-live="polite">
        {cycled && current ? `${current.label} · ${regionLabel(current.region)} 선택됨` : ""}
      </span>
    </div>
  );
}
