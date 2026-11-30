"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { visibleAreas } from "../lib/exports";
import { MAPPING_LABELS, formatCohort, progressLabel, scores } from "../lib/labels";
import { areaRoute, refRoute } from "../lib/route";
import type { Area } from "../lib/types";
import { Chart } from "./Chart";
import {
  AreaId,
  BADGE,
  Badges,
  Bullets,
  DataTable,
  Facts,
  InlineLink,
  Note,
  Notice,
  Panel,
  Para,
  SourceLink,
  Stats,
  StatusBadge,
  useDash,
  WIDE,
} from "./ui";

/*
 * The views of the vanilla page, one function each: coverage(), team(), researchArea(),
 * overview(), explorer(), audit(), localOnly(). Same content and wording.
 */

/** Research area card on the coverage and team pages. */
function AreaCard({ area, kind }: { area: Area; kind: "research" | "team" }) {
  const { report } = useDash();
  const facts: [string, string][] =
    kind === "research"
      ? [
          ["확보된 증거", area.evidence.join(" · ") || "이 범위에서 확인된 관측 없음"],
          ["구현 확인", area.instrumented],
          ["없는 데이터", area.missing],
          ["이유", area.why],
          ["필요 설계", area.designRequirements[0]],
          ["다음 작업", area.next],
        ]
      : [
          ["구현", area.instrumented],
          ["확보된 증거", area.evidence.join(" · ") || "선택 코호트에 확인된 관측 없음"],
          ["남은 검증", area.missing],
          ["이유", area.why],
          ["다음 단계", area.next],
        ];
  return (
    <Card padding={4} data-area={area.id}>
      <VStack gap={3} as="article">
        <Heading level={3}>
          <HStack gap={2} align="center" as="span">
            <AreaId id={area.id} />
            <span>{area.name}</span>
          </HStack>
        </Heading>
        <Para weight="semibold">{area.question}</Para>
        <Badges>
          {area.statuses.map((status) => (
            <StatusBadge key={status} status={status} />
          ))}
          {kind === "research" ? (
            <StatusBadge status={area.validation} text={"검증 · " + report.labels[area.validation]} />
          ) : null}
        </Badges>
        <Facts entries={facts} />
        <Divider />
        <HStack gap={3} justify="between" align="center" wrap="wrap">
          <Button size="sm" label={kind === "research" ? "연구 상세" : "상세"} href={areaRoute(area.id)} />
          <SourceLink href={area.source}>{kind === "research" ? "관련 근거" : "근거"}</SourceLink>
        </HStack>
      </VStack>
    </Card>
  );
}

const CARD_COLUMNS = { minWidth: 300, max: 2, repeat: "fit" } as const;

export function Coverage({ query }: { query: URLSearchParams }) {
  const { report } = useDash();
  const areas = visibleAreas(report, query);
  const by = (state: string) => areas.filter((area) => area.statuses.includes(state as Area["data"])).length;
  return (
    <>
      <Stats
        entries={[
          ["정의된 연구 영역", areas.length],
          ["분석 가능", by("AVAILABLE")],
          ["일부 분석 가능", by("PARTIAL")],
          ["미수집", by("NOT_COLLECTED")],
          ["설계 대기", by("DESIGN_PENDING")],
          ["승인 대기", by("APPROVAL_PENDING")],
        ]}
      />
      <Note>데이터, 설계, 승인 상태는 각각 집계합니다. 한 영역이 여러 항목에 포함될 수 있습니다.</Note>
      <HStack gap={3} justify="between" align="end" wrap="wrap">
        <Heading level={2}>연구 영역</Heading>
        <Note>{report.schema}</Note>
      </HStack>
      <Grid columns={CARD_COLUMNS} gap={3}>
        {areas.map((area) => (
          <AreaCard key={area.id} area={area} kind="research" />
        ))}
      </Grid>
    </>
  );
}

export function Team() {
  const { report } = useDash();
  return (
    <>
      <Panel title="팀 공동 개발 · 저작권 변형">
        <Text as="p" color="secondary">
          승우님의 K1–K7 아이디어를 팀장이 PR #64에서 구현했습니다. R01–R12의 Chapter/Judge 실험과 다른 연구 조건입니다.
        </Text>
        <Note>
          rubric-copyright와 미리보기 범위의 seungwoo-rubric-copyright를 각각 선택할 수 있습니다. AI 기여율·공동저자·이유 선택은
          미리보기와 rubric-copyright 결과 v9부터만 있습니다. 공식 SDK의 잠정 범위와 초안
          비교를 표시하며, K1–K7에는 연결된 코더 시트의 입력만 표시합니다.
        </Note>
        <div>
          <SourceLink href="https://github.com/whomadethis-ysai/whomadethis/pull/64">개발 근거 PR #64</SourceLink>
        </div>
      </Panel>
      <Grid columns={CARD_COLUMNS} gap={3}>
        {(report.teamAreas ?? []).map((area) => (
          <AreaCard key={area.id} area={area} kind="team" />
        ))}
      </Grid>
    </>
  );
}

/** One research area with its charts (area pages and the grouped pages). */
export function ResearchArea({ area, isDetail }: { area: Area; isDetail: boolean }) {
  const { report } = useDash();
  return (
    <Card padding={5} data-area={area.id}>
      <VStack gap={4} as="article" aria-label={isDetail ? area.id + " " + area.name : undefined}>
        {isDetail ? (
          <Badges>
            {area.statuses.map((status) => (
              <StatusBadge key={status} status={status} />
            ))}
          </Badges>
        ) : (
          <VStack gap={2}>
            <Heading level={2}>
              <HStack gap={2} align="center" as="span">
                <AreaId id={area.id} />
                <span>{area.name}</span>
              </HStack>
            </Heading>
            <Para weight="semibold">{area.question}</Para>
            <Badges>
              {area.statuses.map((status) => (
                <StatusBadge key={status} status={status} />
              ))}
            </Badges>
          </VStack>
        )}
        <VStack gap={1} as="section">
          <Heading level={3}>현재 증거</Heading>
          <Para>{area.instrumented}</Para>
          <Note>
            {area.evidence.length ? "확인된 관측 · " + area.evidence.join(" · ") : "선택한 범위에서 확인된 관측이 없습니다."}
          </Note>
        </VStack>
        <VStack gap={2} as="section">
          <Heading level={3}>분석 및 시각화</Heading>
          <Grid columns={{ minWidth: 300, max: 2, repeat: "fit" }} gap={3}>
            {area.charts.map((chart) => (
              <Chart key={chart.id} chart={chart} area={area} isCompact={isDetail} />
            ))}
          </Grid>
        </VStack>
        <Grid columns={{ minWidth: 260, max: 2, repeat: "fit" }} gap={3}>
          <Card padding={3} variant="muted">
            <VStack gap={1} as="section">
              <Heading level={3}>해석</Heading>
              <Para>{area.interpretation}</Para>
            </VStack>
          </Card>
          <Card padding={3} variant="muted">
            <VStack gap={1} as="section">
              <Heading level={3}>누락 데이터와 이유</Heading>
              <Para>{area.missing}</Para>
              <Note>{area.why}</Note>
            </VStack>
          </Card>
          <Card padding={3} variant="muted">
            <VStack gap={1} as="section">
              <Heading level={3}>설계 요구사항</Heading>
              <Bullets items={area.designRequirements} />
              <Note>{`설계 ${area.design} · 승인 ${area.approval}`}</Note>
              {area.dependencies.length ? <Note>{area.dependencies.join(" / ")}</Note> : null}
            </VStack>
          </Card>
          <Card padding={3} variant="muted">
            <VStack gap={1} as="section">
              <Heading level={3}>다음 작업</Heading>
              <Para>{area.next}</Para>
            </VStack>
          </Card>
        </Grid>
        <VStack gap={2} as="section">
          <Heading level={3}>출처와 버전</Heading>
          <Note>{report.schema + " · " + area.unit}</Note>
          <div>
            <SourceLink href={area.source}>관련 연구 근거</SourceLink>
          </div>
          <DataTable
            label={area.id + " 필요 변수와 상태"}
            headers={["필요 변수", "Export 위치 · 추가 자료", "상태"]}
            cols={{ 1: WIDE }}
            rows={area.mappingStatus.map((item) => [item.variable, item.source, MAPPING_LABELS[item.state]])}
          />
        </VStack>
      </VStack>
    </Card>
  );
}

function Totals() {
  const { report } = useDash();
  const t = report.totals;
  return (
    <Stats
      entries={[
        ["완결 세션", t.complete],
        ["완결 참가자", t.participants],
        ["글뭉치", t.chapters],
        ["반복 완료 세션", t.repeated],
        ["선택 범위 전체 세션", t.selected],
        ["검증 실패 세션", t.excluded],
      ]}
    />
  );
}

export function Overview({ query }: { query: URLSearchParams }) {
  const { report } = useDash();
  return (
    <>
      <Totals />
      <Panel title="실험 및 프로토콜">
        <Text as="p" color="secondary">
          실험 ID, 변형, 프로토콜, 화면·공개 범위, 분석·루브릭·과제 버전과 Judge 방법을 구분합니다. B6 같은 V1 밖 Judge 방법은 따로 된 코호트입니다.
        </Text>
        <DataTable
          label="비교 코호트"
          headers={["분석 단위", "실험 · 변형 · 프로토콜 · 화면 · 공개 범위 · 연구 버전 · Judge 방법(V1 외)"]}
          cols={{ 1: WIDE }}
          rows={report.strata.map((value, i) => [`코호트 ${i + 1}`, formatCohort(value)])}
        />
      </Panel>
      <Panel title="연구 영역별 측정 범위">
        <DataTable
          label="연구 영역별 측정 범위"
          headers={["영역", "현재 분석 상태", "확인된 관측", "미해결 항목"]}
          cols={{ 0: 160, 1: BADGE, 2: WIDE, 3: WIDE }}
          rows={visibleAreas(report, query).map((area) => [
            <InlineLink key="a" href={areaRoute(area.id)}>
              {area.id + " " + area.name}
            </InlineLink>,
            <StatusBadge key="b" status={area.data} />,
            area.evidence.join(" · ") || "없음",
            area.missing,
          ])}
        />
      </Panel>
    </>
  );
}

export function LocalOnly() {
  return (
    <Panel title="로컬 대시보드 전용" data-local-only="">
      <Para>
        참가자·세션 화면은 공유 스냅샷에 포함하지 않습니다. 가명, 글과 이유가 담긴 원본은 팀장 PC의 로컬 대시보드에서만 볼 수
        있습니다.
      </Para>
    </Panel>
  );
}

export function Explorer() {
  const { report, mode } = useDash();
  if (mode === "hosted")
    return (
      <>
        <Totals />
        <LocalOnly />
      </>
    );
  const rows = (report.sessions ?? []).filter((row) => row.integrity === "AVAILABLE");
  return (
    <>
      <Totals />
      <Panel title="검증된 세션">
        {rows.length ? (
          <DataTable
            label="검증된 세션"
            headers={["참가자", "세션", "변형", "역할", "집단", "프로토콜", "POST"]}
            cols={{ 1: 110, 2: 160, 6: 160 }}
            rows={rows.map((s) => [
              s.participant,
              <InlineLink key="s" href={refRoute(s.key)}>
                {s.session}
              </InlineLink>,
              s.variant,
              s.role,
              s.arm || "—",
              s.protocol,
              s.ready ? "완료" : s.reason,
            ])}
          />
        ) : (
          <Para>현재 필터에 맞는 검증된 세션이 없습니다.</Para>
        )}
      </Panel>
    </>
  );
}

export function Audit() {
  const { report, mode } = useDash();
  const t = report.totals;
  const coder = report.source.coder;
  return (
    <>
      <Totals />
      <Panel title="Export 검증">
        <Para>{report.source.message}</Para>
        <Note>{report.source.anchor ? "Manifest SHA-256 " + report.source.anchor : "신뢰된 Manifest 앵커 없음"}</Note>
        <Facts
          entries={[
            ["중복 검증으로 제외", String(t.duplicates)],
            ["선택 코호트 최초 배정자", String(t.allocated)],
            ["Judge 재참여 세션", String(t.judgeRepeatSessions)],
            ["Judge 독립 검증 실패", String(t.judgeInvalid)],
            ["Judge 최초 영수증 검증 실패", String(t.judgeReceiptInvalid)],
            ["Judge 배정 검증 실패", String(t.judgeEnrollmentInvalid)],
            ["완료 기준", "POST 및 PRE/POST 쌍 · 최종 문서와 Replay · 적용되는 글뭉치 감사와 평가"],
            ["제외", "검증 실패·미완료를 별도로 표시합니다. 부분 Judge는 RQ2 상태로 유지합니다."],
          ]}
        />
      </Panel>
      {mode === "hosted" ? (
        <Panel title="세션별 검증과 제외 사유" data-local-only="">
          <Note>세션별 표는 공유 스냅샷에 포함하지 않습니다. 위 건수와 각 연구 영역의 검증 상태로 확인하세요.</Note>
        </Panel>
      ) : (
        <Panel title="세션별 검증과 제외 사유">
          <DataTable
            label="세션별 검증과 제외 사유"
            headers={["세션", "실험 · 화면", "집단", "최초 공개", "검증", "글뭉치 감사", "완료 분류"]}
            cols={{ 0: 100, 1: 440, 3: 100, 4: BADGE, 6: 150 }}
            rows={(report.sessions ?? []).map((s) => [
              s.integrity === "AVAILABLE" ? (
                <InlineLink key="s" href={refRoute(s.key)}>
                  {s.session}
                </InlineLink>
              ) : (
                s.session
              ),
              s.experiment + " · " + s.ui,
              s.arm || "—",
              s.disclosure,
              <StatusBadge key="v" status={s.integrity} />,
              s.audit ? s.audit.status : "—",
              [
                progressLabel(s.progress),
                s.reason ||
                  (s.judgeError
                    ? "RQ2 결과 검증 실패"
                    : s.judgeReceiptError
                      ? "RQ1 영수증 검증 실패"
                      : s.judgeEnrollmentError
                        ? "RQ1 배정 검증 실패"
                        : ""),
              ]
                .filter(Boolean)
                .join(" · "),
            ])}
          />
        </Panel>
      )}
      {coder ? (
        <Panel title="코더 시트 감사">
          {coder.error ? (
            <Notice kind="bad" title={coder.error} />
          ) : mode === "hosted" ? (
            <Para>{`대시보드 검증으로 제외된 코더 행 ${coder.excludedRows ?? 0}건 · 세션 ${coder.excludedSessions ?? 0}건`}</Para>
          ) : coder.excluded?.length ? (
            <DataTable
              label="제외된 코더 행"
              headers={["제외 세션", "행 수", "사유"]}
              cols={{ 2: WIDE }}
              rows={coder.excluded.map((entry) => [entry.session, String(entry.rows), entry.reason])}
            />
          ) : (
            <Para>대시보드 검증으로 제외된 코더 행 0건</Para>
          )}
        </Panel>
      ) : null}
      <Panel title="Judge 호출 감사">
        {report.judgeStatuses.length ? (
          <DataTable
            label="Judge 호출 감사"
            headers={["모드 · 모델 · 반복 · 상태", "호출"]}
            cols={{ 0: 400 }}
            rows={report.judgeStatuses.map((row) => [scores(row.label), String(row.value)])}
          />
        ) : (
          <Note>현재 필터에서 확인한 호출 기록이 없습니다.</Note>
        )}
      </Panel>
      <Panel title="계산 근거">
        <Bullets
          items={[
            "PRE–POST는 같은 세션의 공통 문항만 연결합니다.",
            "RQ1은 공개 범위별 첫 배정을 유지하고 완결 쌍과 분모를 구분합니다.",
            "RQ2는 숫자 쌍만 일치도를 계산하고 불확실·해당 없음·실패를 분리합니다.",
            "같은 참가자의 재참여는 고유 참가자 수를 늘리지 않습니다.",
          ]}
        />
      </Panel>
    </>
  );
}
