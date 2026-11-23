"use client";

import { AppShell } from "@astryxdesign/core/AppShell";
import { Code } from "@astryxdesign/core/Code";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { Spinner } from "@astryxdesign/core/Spinner";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { TopNav } from "@astryxdesign/core/TopNav";
import { VStack } from "@astryxdesign/core/VStack";
import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { GateError, currentSnapshot, load, readBuild, readMode, type GateState, type Mode } from "../lib/data";
import { exportReport, visibleAreas, type ExportKind } from "../lib/exports";
import { GROUPS, NAV, PAGES, formatCohort, type Target } from "../lib/labels";
import { navRoute, parseHash } from "../lib/route";
import type { Report, SessionDetail } from "../lib/types";
import { Detail } from "./Detail";
import { Filters } from "./Filters";
import { Gate } from "./Gate";
import { DashContext, Note, Notice, useDash } from "./ui";
import { Audit, Coverage, Explorer, LocalOnly, Overview, ResearchArea, Team } from "./views";

/*
 * Page shell and view switch (the vanilla index.html + render()). The sidebar, toolbar and
 * export menu stay; the main column shows the view for the URL hash once its data is loaded.
 */

type View =
  | { kind: "loading" }
  | { kind: "ready"; hash: string; report: Report; session: SessionDetail | null }
  | { kind: "gate"; state: GateState }
  | { kind: "error" };

/**
 * Keeps the shell usable when a view throws while rendering (vanilla render() catches the same
 * case): the main column shows `fallback`, the sidebar and toolbar stay, and the next hash
 * change mounts a fresh boundary.
 */
class ViewBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function BrandGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <rect width="24" height="24" rx="6" style={{ fill: "var(--color-accent)" }} />
      <text
        x="12"
        y="16.5"
        textAnchor="middle"
        fontSize="13"
        fontWeight="800"
        style={{ fill: "var(--color-on-accent)", fontFamily: "var(--font-family-body)" }}
      >
        W
      </text>
    </svg>
  );
}

function ShareBanner() {
  const snapshot = currentSnapshot();
  if (!snapshot) return null;
  const built = new Date(snapshot.built_at);
  const when = Number.isNaN(built.getTime())
    ? snapshot.built_at
    : new Intl.DateTimeFormat("ko", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" }).format(built) + " (한국 시간)";
  return (
    <div data-share={snapshot.tier}>
      <Notice
        kind="share"
        title="공유용 집계 스냅샷"
        description={
          <>
            생성 <time dateTime={snapshot.built_at}>{when}</time> · Export 앵커{" "}
            <Code aria-label={"Export 앵커 " + snapshot.export_anchor}>{String(snapshot.export_anchor).slice(0, 12)}</Code>
            <br />
            참가자·세션별 자료는 들어 있지 않습니다. 원본과 세션 상세는 팀장 PC의 로컬 대시보드에만 있습니다.
          </>
        }
      />
    </div>
  );
}

function PageHeading({ report, target, query }: { report: Report; target: Target; query: URLSearchParams }) {
  const research =
    target === "area" ? [...report.areas, ...(report.teamAreas ?? [])].find((area) => area.id === query.get("area")) : null;
  const [title, description] = research
    ? [research.name, research.question]
    : target === "area" || target === "detail"
      ? ["세션 상세", "선택한 세션의 원본 근거입니다."]
      : PAGES[target];
  const t = report.totals;
  return (
    <VStack gap={2} as="header">
      {research ? (
        <Text type="label" color="accent" weight="bold">
          {research.id}
        </Text>
      ) : null}
      <Heading level={1}>{title}</Heading>
      <Text as="p" color="secondary">
        {description}
      </Text>
      <HStack gap={3} wrap="wrap" align="start">
        <Text type="supporting" color="secondary">
          {report.chosen ? "비교 코호트 · " + formatCohort(report.chosen) : "비교 코호트 없음"}
        </Text>
        <Text type="supporting" weight="bold">
          {`완료 ${t.complete}세션 · 참가자 ${t.participants}명 · 글뭉치 ${t.chapters}개`}
        </Text>
      </HStack>
    </VStack>
  );
}

function DataNotice({ report }: { report: Report }) {
  const { source } = report;
  if (source.integrity === "VALIDATION_FAILED")
    return <Notice kind="bad" isAlert title="Export 분석 차단" description={source.message} />;
  if (source.synthetic)
    return (
      <Notice
        kind="demo"
        title="합성 검증 자료"
        description={report.totals.complete ? "화면과 계산 테스트용 Mock 관측입니다." : "완결 세션 0건인 검증 시나리오입니다."}
      />
    );
  if (!report.totals.complete)
    return (
      <Notice
        kind="info"
        title={
          source.integrity === "AVAILABLE"
            ? "검증된 완료 세션이 없습니다. 연구 질문, 설계와 필요한 수집 항목을 확인할 수 있습니다."
            : source.message
        }
      />
    );
  return null;
}

function Content({ report, session, target, query }: { report: Report; session: SessionDetail | null; target: Target; query: URLSearchParams }) {
  const { mode } = useDash();
  if (target === "coverage") return <Coverage query={query} />;
  if (target === "overview") return <Overview query={query} />;
  if (target === "team") return <Team />;
  if (target === "audit") return <Audit />;
  if (target === "explorer") return <Explorer />;
  if (target === "detail") return mode === "hosted" || !session ? <LocalOnly /> : <Detail s={session} />;
  return (
    <>
      {visibleAreas(report, query, GROUPS[target]).map((area) => (
        <ResearchArea key={area.id} area={area} isDetail={target === "area"} />
      ))}
    </>
  );
}

const EXPORTS: [ExportKind, string][] = [
  ["csv", "검증된 분석 CSV"],
  ["summary", "통계 요약 JSON"],
  ["coverage", "Research Coverage Report"],
  ["gaps", "Design Gap Report"],
  ["quality", "데이터 품질 JSON"],
  ["print", "인쇄 / PDF 저장"],
];

function ExportMenu({ report, mode }: { report: Report | null; mode: Mode }) {
  return (
    <DropdownMenu
      button={{ label: "내보내기", size: "sm" }}
      alignment="end"
      items={EXPORTS.filter(([kind]) => mode === "local" || kind !== "quality").map(([kind, label]) => ({
        label,
        isDisabled: !report,
        onClick: () => {
          if (report) exportReport(kind, report, mode);
        },
      }))}
      footer={
        mode === "hosted" ? (
          <VStack paddingInline={3} paddingBlock={1.5} maxWidth={260}>
            <Note>세션별 데이터 품질 JSON은 팀장 PC의 로컬 대시보드에서만 받을 수 있습니다.</Note>
          </VStack>
        ) : undefined
      }
    />
  );
}

export default function Dashboard() {
  const mode = useMemo(readMode, []);
  const [hash, setHash] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [lastReport, setLastReport] = useState<Report | null>(null);
  const [build, setBuild] = useState("");

  useEffect(() => {
    setBuild(readBuild());
    const update = () => setHash(window.location.hash);
    const onHash = () => {
      window.scrollTo(0, 0);
      update();
    };
    update();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (hash === null) return;
    // Only the newest request may draw (the vanilla loadId check).
    let live = true;
    const { target, query } = parseHash(hash);
    load(mode, target, query).then(
      ([report, session]) => {
        if (!live) return;
        setLastReport(report);
        setView({ kind: "ready", hash, report, session });
      },
      (error: unknown) => {
        if (!live) return;
        setView(error instanceof GateError ? { kind: "gate", state: error.state } : { kind: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, [hash, attempt, mode]);

  const here = parseHash(hash ?? "");
  const navQuery = here.query;
  const isCurrent = (key: string) =>
    hash !== null &&
    (key === here.target || (key === "explorer" && here.target === "detail") || (key === "coverage" && here.target === "area"));
  const modeLabel = mode === "hosted" ? "파일럿 공유 · 집계 스냅샷" : "로컬에서 실행";

  const sideNav = (
    <SideNav
      aria-label="연구 화면"
      header={
        <SideNavHeading
          heading="WhoMadeThis"
          subheading="Research Dashboard"
          headingHref="#coverage"
          icon={<Icon icon={BrandGlyph} size="lg" />}
        />
      }
      footer={
        <VStack gap={1} paddingInline={2} paddingBlock={2}>
          <HStack gap={2} align="center">
            <span aria-hidden="true">
              <StatusDot variant={mode === "hosted" ? "accent" : "success"} label={modeLabel} />
            </span>
            <Text type="supporting" color="secondary">
              {modeLabel}
            </Text>
          </HStack>
          {mode === "hosted" ? (
            <Text type="supporting" color="secondary">
              {"화면 버전 " + (build || "미기록")}
            </Text>
          ) : null}
        </VStack>
      }
    >
      {NAV.map((group) => (
        <SideNavSection key={group.section} title={group.section}>
          {group.items.map(([key, label]) => (
            <SideNavItem key={key} label={label} href={navRoute(key, navQuery)} isSelected={isCurrent(key)} />
          ))}
        </SideNavSection>
      ))}
    </SideNav>
  );

  const topNav = (
    <TopNav
      label="작업 도구"
      heading={
        <Text type="label" color="secondary" weight="bold">
          RESEARCH WORKSPACE
        </Text>
      }
      endContent={
        <HStack gap={3} align="center">
          {lastReport ? (
            <Text type="supporting" color="secondary" data-source-label="">
              {/* Optional chaining: a malformed report must not take the toolbar down (the view boundary shows the error). */}
              {lastReport.source?.synthetic
                ? "합성 Fixture"
                : (lastReport.labels?.[lastReport.source?.integrity] ?? lastReport.source?.integrity)}
            </Text>
          ) : null}
          <ExportMenu report={lastReport} mode={mode} />
        </HStack>
      }
    />
  );

  const failure = (
    <Notice
      kind="bad"
      isAlert
      title={
        mode === "hosted"
          ? "화면을 표시하지 못했습니다. 페이지를 새로 고쳐 주세요."
          : "로컬 자료를 불러오지 못했습니다. 메뉴에서 다른 화면을 선택하거나 서버 연결을 확인하세요."
      }
    />
  );
  let main: ReactNode;
  if (view.kind === "loading")
    main = (
      <div role="status">
        <HStack gap={2} align="center">
          <Spinner size="sm" />
          <Text>{mode === "hosted" ? "공유 스냅샷을 불러오는 중입니다." : "로컬 Export를 확인하는 중입니다."}</Text>
        </HStack>
      </div>
    );
  else if (view.kind === "gate") main = <Gate key={view.state + attempt} state={view.state} onRetry={() => setAttempt((n) => n + 1)} />;
  else if (view.kind === "error") main = failure;
  else {
    const { target, query } = parseHash(view.hash);
    const judgeNotice =
      (target === "disclosure" || target === "compare") && view.report.judgeError ? (
        <Notice kind="bad" title={view.report.judgeError} />
      ) : null;
    main = (
      <ViewBoundary key={view.hash + ":" + attempt} fallback={failure}>
        <DashContext.Provider value={{ report: view.report, mode }}>
          <VStack gap={4}>
            {mode === "hosted" ? <ShareBanner /> : null}
            <PageHeading report={view.report} target={target} query={query} />
            <Filters key={view.hash} target={target} query={query} />
            <DataNotice report={view.report} />
            {judgeNotice}
            <Content report={view.report} session={view.session} target={target} query={query} />
          </VStack>
        </DashContext.Provider>
      </ViewBoundary>
    );
  }

  return (
    <AppShell height="auto" variant="section" contentPadding={0} sideNav={sideNav} topNav={topNav}>
      <div className="dash-main" data-mode={mode}>
        {main}
      </div>
    </AppShell>
  );
}
