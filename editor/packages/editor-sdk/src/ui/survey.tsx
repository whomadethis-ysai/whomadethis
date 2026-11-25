"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxList, CheckboxListItem } from "@astryxdesign/core/CheckboxList";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { useId } from "react";
import { REASON_OTHER_MAX_CHARS, trimReasonOther } from "../types";
import { UNIFIED_REASONS, validUnifiedReason, type UnifiedReasonTag } from "../unified-survey";
import { PercentField } from "./components";

/** The four steps a participant goes through (preview v5): writing, PRE, results, POST. */
const STEPS = ["글쓰기", "자기평가", "결과 보기", "후속 평가"] as const;

/**
 * Where the participant is in the flow: "N/4 · <단계>" and an Astryx ProgressBar, at the top of each
 * step screen (topic and writing are both step 1). "done" shows "완료" without a number. The visible
 * line is hidden from screen readers; the bar says the same ("진행 2/4 단계", value "자기평가").
 */
export function StepProgress({ step }: { step: 1 | 2 | 3 | 4 | "done" }) {
  const done = step === "done";
  const n = done ? STEPS.length : step;
  const name = done ? "완료" : STEPS[n - 1];
  return (
    <VStack gap={1.5} width="100%" className="mt-steps">
      <Text type="supporting" weight="semibold" color="secondary" aria-hidden="true" hasTabularNumbers>
        {done ? "완료" : `${n}/${STEPS.length} · ${name}`}
      </Text>
      <ProgressBar
        label={done ? "진행 완료" : `진행 ${n}/${STEPS.length} 단계`}
        isLabelHidden
        value={n}
        max={STEPS.length}
        variant={done ? "success" : "accent"}
        formatValueLabel={() => (done ? "모든 단계를 마쳤어요" : name)}
      />
    </VStack>
  );
}

export type UnifiedReasonDraft = { tags: UnifiedReasonTag[]; other: string; note: string };

export function Answered({ ready }: { ready: boolean }) {
  return ready ? <span className="cw-survey-answered" role="img" aria-label="응답 입력 완료"><Icon icon="check" size="sm" /></span> : null;
}

export function SurveyQuestion({ready, children}: {ready: boolean; children: React.ReactNode}) {
  return <div className="cw-survey-question"><Answered ready={ready} />{children}</div>;
}

export function UnifiedPercentField(props: {label: string; value: number | null; onChange: (v: number | null) => void}) {
  return <SurveyQuestion ready={props.value !== null}>
    <PercentField {...props} step={5} firstKey="min" roundOnCommit />
  </SurveyQuestion>;
}

export function UnifiedReasonFields({value, onChange}: {value: UnifiedReasonDraft; onChange: (v: UnifiedReasonDraft) => void}) {
  const other = trimReasonOther(value.other);
  return <VStack gap={4}>
    <SurveyQuestion ready={validUnifiedReason(value.tags, value.other)}>
      <CheckboxList label="왜 그렇게 생각했나요?" description="해당하는 이유를 모두 선택해 주세요." isRequired
        value={value.tags} onChange={(tags) => onChange({...value, tags: UNIFIED_REASONS.map(([tag]) => tag).filter(tag => tags.includes(tag))})}
        containerClassName="cw-survey-reasons">
        {UNIFIED_REASONS.map(([tag, label]) => <CheckboxListItem key={tag} value={tag} align="first-line" label={<Text>{label}</Text>} />)}
      </CheckboxList>
    </SurveyQuestion>
    {value.tags.includes("other") && <TextInput label="기타 이유" isRequired value={value.other}
      onChange={other => onChange({...value, other})}
      status={Array.from(other).length > REASON_OTHER_MAX_CHARS
        ? {type:"error", message:`${REASON_OTHER_MAX_CHARS}자까지 쓸 수 있어요.`} : undefined}/>}
    <TextArea label="추가로 설명하고 싶은 내용 (선택)" rows={3} maxLength={1000}
      value={value.note} onChange={note => onChange({...value, note})}/>
  </VStack>;
}

export function UnifiedAgreement({label = "이 글은 내 글이다", value, onChange}: {label?: string; value: number | null; onChange: (v: number) => void}) {
  return <SurveyQuestion ready={value !== null}>
    <RadioList label={label} description="1 전혀 아니다 – 5 매우 그렇다" isRequired
      value={value === null ? "" : String(value)} onChange={v => onChange(Number(v))} orientation="horizontal">
      {[1,2,3,4,5].map(n => <RadioListItem key={n} value={String(n)} label={String(n)} />)}
    </RadioList>
  </SurveyQuestion>;
}

export function SurveySubmit({busy, missing, error, label}: {busy: boolean; missing: string[]; error: string | null; label: string}) {
  const id = useId();
  return <VStack gap={3} align="start">
    {missing.length > 0 && <HStack gap={2} align="start">
      <Text id={id} as="p">남은 항목: {missing.join(", ")}</Text>
    </HStack>}
    {error && <Banner role="alert" status="error" title={error}/>}
    <Button label={label} type="submit" size="lg" variant="primary" isLoading={busy} isDisabled={busy || missing.length > 0}
      aria-describedby={missing.length ? id : undefined}/>
  </VStack>;
}
