"use client";

import { Icon } from "@astryxdesign/core/Icon";
import { useId, type ReactNode } from "react";

/** Presentation only: callers retain their existing validation and submit gates. */
export function FieldState({ label, ready, error, saved = false, inlineIndicator = false, help, children }: {
  label: string; ready: boolean; error?: string; saved?: boolean; inlineIndicator?: boolean; help?: string; children: ReactNode;
}) {
  const id = useId();
  const state = saved ? "saved" : error ? "error" : ready ? "ready" : "empty";
  return <div className="jr-field" data-field-state={state} role="group"
    data-field-label={label} aria-describedby={help ? `${id}-help ${id}` : id} aria-invalid={state === "error" || undefined}>
    {children}
    {help && <p id={`${id}-help`} className="mt-hint jr-field-help">{help}</p>}
    <p id={id} className="jr-field-status" role={error ? "alert" : "status"} aria-live="polite">
      {!inlineIndicator && (ready || saved) && <span aria-hidden="true"><Icon icon="check" /></span>}
      {saved ? "저장됨" : error ? `입력 오류: ${error}` : ready ? "준비됨 · 아직 저장 전" : "미입력 · 입력해 주세요"}
    </p>
  </div>;
}
