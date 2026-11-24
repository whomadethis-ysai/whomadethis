"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Fragment } from "react";
import { rounded, scores } from "../lib/labels";
import { saveGraph } from "../lib/exports";
import { refRoute } from "../lib/route";
import type { Area, AreaChart } from "../lib/types";
import { InlineLink, Note, StatusBadge, useDash } from "./ui";

/*
 * One analysis chart: a horizontal bar per row, drawn with ProgressBar on the theme's colours
 * (accent for positive values, warning for negative ones, like the vanilla <meter> rows).
 * Each bar is named "<label> <value>", the same accessible name as the vanilla meter.
 */
export function Chart({ chart, area, isCompact }: { chart: AreaChart; area: Area; isCompact?: boolean }) {
  const { report, mode } = useDash();
  const values = chart.rows.flatMap((row) => (row.value === null ? [] : [Math.abs(row.value)]));
  const max = Math.max(1, ...values);
  // The shared snapshot leaves out per-session rows and rows without a value.
  const withheld =
    mode === "hosted" && chart.withheld ? (
      <Note>{`세션별 행과 값이 없는 행 ${chart.withheld}개는 공유용 집계 스냅샷에 포함하지 않습니다.`}</Note>
    ) : null;
  const meta = [chart.variables, "단위 " + chart.unit, chart.denominator, chart.version].filter(Boolean).join(" · ");
  return (
    <Card padding={4} variant="muted" data-chart={chart.id}>
      <VStack gap={2} as="article">
        <VStack gap={1}>
          <Heading level={4}>{chart.title}</Heading>
          <Note>{meta}</Note>
          <div>
            <StatusBadge status={chart.state} />
          </div>
        </VStack>
        {chart.rows.length ? (
          <>
            <div
              className="dash-rows"
              data-compact={isCompact ? "" : undefined}
              role="region"
              aria-label={chart.title}
              tabIndex={0}
            >
              {chart.rows.map((row, i) => {
                const label = scores(row.label);
                return (
                  <Fragment key={i}>
                    {i ? <Divider /> : null}
                    <div className="dash-row">
                      <HStack gap={2} justify="between" align="start">
                        {row.reference ? (
                          <InlineLink href={refRoute(row.reference)} type="supporting">
                            {label}
                          </InlineLink>
                        ) : (
                          <Text type="supporting">{label}</Text>
                        )}
                        {row.value === null ? null : (
                          <Text type="supporting" weight="bold" hasTabularNumbers>
                            {rounded(row.value)}
                          </Text>
                        )}
                      </HStack>
                      {row.value === null ? null : (
                        <ProgressBar
                          label={`${label} ${rounded(row.value)}`}
                          isLabelHidden
                          value={Math.abs(row.value)}
                          max={max}
                          variant={row.value < 0 ? "warning" : "accent"}
                          formatValueLabel={() => rounded(row.value)}
                        />
                      )}
                      {row.detail ? <Note>{row.detail}</Note> : null}
                    </div>
                  </Fragment>
                );
              })}
            </div>
            {withheld}
          </>
        ) : withheld ? (
          <Card padding={3} variant="transparent">
            <VStack gap={1}>
              <Text weight="semibold">집계 행이 없어 공유 스냅샷에 표시하지 않습니다.</Text>
              {withheld}
            </VStack>
          </Card>
        ) : (
          <EmptyState
            isCompact
            headingLevel={5}
            title="현재 이 연구 질문에 대한 분석 가능한 자료가 없습니다."
            description={chart.missingReason || area.why}
          />
        )}
        <Divider />
        <div className="dash-no-print">
          {chart.rows.some((row) => row.value !== null) ? (
            <Button label="그래프 PNG" size="sm" onClick={() => saveGraph(chart, report.source.synthetic)} />
          ) : (
            <Note>필요한 변수를 위에 표시했습니다.</Note>
          )}
        </div>
      </VStack>
    </Card>
  );
}
