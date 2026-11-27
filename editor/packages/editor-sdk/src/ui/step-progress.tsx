"use client";

import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";

/**
 * Where the participant is in the flow: "N/total · <단계>" and an Astryx ProgressBar, at the top of each
 * step screen (topic and writing are both step 1). "done" shows "완료" without a number. The visible
 * line is hidden from screen readers; the bar says the same ("진행 2/4 단계", value "자기평가").
 */
export function StepProgress({ step, steps, className }: {
  step: number | "done";
  steps: readonly [string, ...string[]];
  className?: string;
}) {
  const done = step === "done";
  const n = done ? steps.length : step;
  const name = done ? "완료" : steps[n - 1];
  return (
    <VStack gap={1.5} width="100%" className={className}>
      <Text type="supporting" weight="semibold" color="secondary" aria-hidden="true" hasTabularNumbers>
        {done ? "완료" : `${n}/${steps.length} · ${name}`}
      </Text>
      <ProgressBar
        label={done ? "진행 완료" : `진행 ${n}/${steps.length} 단계`}
        isLabelHidden
        value={n}
        max={steps.length}
        variant={done ? "success" : "accent"}
        formatValueLabel={() => (done ? "모든 단계를 마쳤어요" : name)}
      />
    </VStack>
  );
}
