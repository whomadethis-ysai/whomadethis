/*
 * Downloads: the export menu files, the chart PNG and the copyright coder sheets. Same file
 * names and contents as research-dashboard/public/app.mjs.
 */
import { rounded, scores } from "./labels";
import type { Mode } from "./data";
import { currentSnapshot } from "./data";
import { currentLocation } from "./route";
import type { Area, AreaChart, Report } from "./types";

export type ExportKind = "csv" | "summary" | "coverage" | "gaps" | "quality" | "print";

export function download(name: string, mime: string, content: string | Blob) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Areas a filter selects: team areas (T*) when the area filter names one, R01–R12 otherwise. */
export function visibleAreas(report: Report, query: URLSearchParams, ids?: string[]): Area[] {
  const wanted = query.get("area");
  const collection = wanted?.startsWith("T") ? (report.teamAreas ?? []) : report.areas;
  return collection.filter((area) => (!ids || ids.includes(area.id)) && (!wanted || wanted === area.id));
}

export function saveGraph(chart: AreaChart, synthetic: boolean) {
  const rows = chart.rows.filter((row): row is typeof row & { value: number } => row.value !== null);
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 115 + rows.length * 34;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#f7f9fa";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#16353a";
  ctx.font = "bold 25px sans-serif";
  ctx.fillText(chart.title, 25, 41, 1140);
  ctx.font = "15px sans-serif";
  ctx.fillText(
    [chart.variables, chart.unit, chart.denominator, chart.version].filter(Boolean).join(" · ") + (synthetic ? " · 합성 검증 자료" : ""),
    25,
    70,
    1140,
  );
  const max = Math.max(1, ...rows.map((row) => Math.abs(row.value)));
  rows.forEach((row, i) => {
    const y = 99 + i * 34;
    ctx.fillStyle = "#264751";
    ctx.fillText(scores(row.label), 25, y, 530);
    ctx.fillText(rounded(row.value), 1125, y, 60);
    ctx.fillStyle = row.value < 0 ? "#995018" : "#318076";
    ctx.fillRect(565, y - 11, (Math.abs(row.value) / max) * 520, 11);
  });
  canvas.toBlob((blob) => {
    if (blob) download(chart.id + ".png", "image/png", blob);
  }, "image/png");
}

export function exportReport(kind: ExportKind, report: Report, mode: Mode) {
  if (kind === "print") return window.print();
  const { source, totals, schema, chosen } = report;
  const snapshot = currentSnapshot();
  const base = {
    schema,
    source,
    totals,
    cohort: chosen ? JSON.parse(chosen) : null,
    ...(mode === "hosted" && snapshot
      ? {
          shared: {
            schema: snapshot.schema,
            tier: snapshot.tier,
            built_at: snapshot.built_at,
            git_sha: snapshot.git_sha,
            export_anchor: snapshot.export_anchor,
          },
        }
      : {}),
  };
  const json = (name: string, data: unknown) =>
    download(name + ".json", "application/json", JSON.stringify(data, null, 2) + "\n");
  const { target, query } = currentLocation();
  const filtered = target === "team" ? (report.teamAreas ?? []) : visibleAreas(report, query);
  const aggregates = filtered.flatMap((area) =>
    area.charts.flatMap((chart) =>
      chart.rows
        .filter((row) => row.value !== null && !row.reference)
        .map((row) => ({
          area: area.id,
          chart: chart.title,
          label: row.label,
          value: row.value,
          unit: chart.unit,
          denominator: chart.denominator,
          version: chart.version,
        })),
    ),
  );
  if (kind === "csv") {
    // Cells that a spreadsheet would read as a formula are prefixed with a quote.
    const escape = (value: unknown) => {
      const raw = String(value);
      const safe = typeof value === "string" && /^[=+@\-\t\r\n]/.test(raw) ? "'" + raw : raw;
      return '"' + safe.replaceAll('"', '""') + '"';
    };
    const lines = [
      ["area", "chart", "label", "value", "unit", "denominator", "version", "synthetic"],
      ...aggregates.map((row) => [...Object.values(row), source.synthetic]),
    ];
    return download("research-analysis.csv", "text/csv;charset=utf-8", "﻿" + lines.map((row) => row.map(escape).join(",")).join("\r\n") + "\r\n");
  }
  if (kind === "coverage")
    return json("research-coverage", {
      ...base,
      teamAreas: report.teamAreas,
      areas: report.areas.map((area) => ({
        id: area.id,
        question: area.question,
        evidence: area.evidence,
        data: area.data,
        design: area.design,
        approval: area.approval,
        validation: area.validation,
        unresolved: area.missing,
        source: area.source,
      })),
    });
  if (kind === "gaps")
    return json("research-design-gaps", {
      ...base,
      teamAreas: report.teamAreas,
      areas: report.areas.map((area) => ({
        id: area.id,
        question: area.question,
        missing: area.missing,
        why: area.why,
        requirements: area.designRequirements,
        design: area.design,
        approval: area.approval,
        dependencies: area.dependencies,
        next: area.next,
        source: area.source,
        mappings: area.mappingStatus,
      })),
    });
  // Per-session quality data exists only on the lead's PC.
  if (kind === "quality" && mode === "hosted") return;
  if (kind === "quality")
    return json("research-data-quality", { ...base, sessions: report.sessions, judgeStates: report.judgeStatuses, judgeError: report.judgeError });
  return json("research-summary", { ...base, aggregates, rq1: report.rq1 });
}
