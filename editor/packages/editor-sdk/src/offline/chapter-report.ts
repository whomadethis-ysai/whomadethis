import {DIMENSIONS, type Dimension, type Rating} from "./judge-contract";

export type Ratings = Record<Dimension, Rating>;
export const numeric = (v: unknown): v is "1" | "2" | "3" | "4" | "5" =>
  typeof v === "string" && /^[1-5]$/.test(v);
export const sumRatings = (ratings: Ratings | null): number | null =>
  ratings && DIMENSIONS.every(d => numeric(ratings[d])) ? DIMENSIONS.reduce((sum, d) => sum + Number(ratings[d]), 0) : null;

export interface ComparisonInput {
  document_id: string;
  session_id: string;
  chapter_id: string;
  chapter_order: number;
  manifest_sha256: string;
  packet_sha256: string;
  execution_mode: string;
  results_ui_version?: string;
  human: {ratings: Ratings; ownership: number; ownership_raw?: number; rubric_version?: string; reason: string; response_sha256: string} | null;
  judges: {ratings: Ratings | null; ref: string | null; status: string}[];
  exclusion_reasons: string[];
}

export function comparisonRow(input: ComparisonInput) {
  const {human, judges} = input;
  const [n1, n2, d1, d2] = judges.map(j => sumRatings(j.ratings));
  const human_sum = sumRatings(human?.ratings ?? null);
  return {...input, human_content: human?.ratings.content ?? null, human_structure: human?.ratings.structure ?? null,
    human_expression: human?.ratings.expression ?? null, human_word: human?.ratings.word ?? null,
    human_sum, human_ownership: human?.ownership ?? null, human_ownership_raw: human?.ownership_raw ?? null, rubric_version: human?.rubric_version ?? null, nova_r1_sum: n1, nova_r2_sum: n2,
    deepseek_r1_sum: d1, deepseek_r2_sum: d2,
    nova_mean_sum: n1 !== null && n2 !== null ? (n1 + n2) / 2 : null,
    deepseek_mean_sum: d1 !== null && d2 !== null ? (d1 + d2) / 2 : null,
    include_in_primary_chart: !input.exclusion_reasons.length && [human_sum, n1, n2, d1, d2].every(n => n !== null),
    validation_status: input.exclusion_reasons.length ? "excluded" : "verified",
    human_cumulative_sum: null as number | null, nova_cumulative_sum: null as number | null,
    deepseek_cumulative_sum: null as number | null};
}
export type ChapterComparisonRow = ReturnType<typeof comparisonRow>;

export function cumulative(rows: ChapterComparisonRow[]) {
  const totals = new Map<string, number[]>();
  for (const row of rows) {
    if (!row.include_in_primary_chart) continue;
    const total = totals.get(row.document_id) ?? [0, 0, 0];
    const values = [row.human_sum!, row.nova_mean_sum!, row.deepseek_mean_sum!];
    const next = total.map((n, i) => n + values[i]);
    totals.set(row.document_id, next);
    [row.human_cumulative_sum, row.nova_cumulative_sum, row.deepseek_cumulative_sum] = next;
  }
}

const sources = ["Human", "Nova R1", "Nova R2", "DeepSeek R1", "DeepSeek R2"];
const pairs = [[1,2], [3,4], [1,3], [1,4], [2,3], [2,4], [0,1], [0,2], [0,3], [0,4]];
const NE = "NOT_ESTIMABLE" as const;
export function agreement(rows: ChapterComparisonRow[]) {
  const values = rows.map(row => [row.human?.ratings, ...row.judges.map(j => j.ratings)]);
  const missingness = DIMENSIONS.flatMap(dimension => sources.map((source, i) => {
    const ratings = values.map(v => v[i]?.[dimension]);
    return {dimension, source, total: ratings.length, numeric: ratings.filter(numeric).length,
      uncertain: ratings.filter(v => v === "uncertain").length,
      not_applicable: ratings.filter(v => v === "not_applicable").length, missing: ratings.filter(v => v == null).length};
  }));
  const statistics = DIMENSIONS.flatMap(dimension => pairs.map(([a, b]) => {
    const paired = values.flatMap(v => {
      const x = v[a]?.[dimension], y = v[b]?.[dimension];
      return numeric(x) && numeric(y) ? [[Number(x), Number(y)]] : [];
    });
    const n = paired.length;
    const exact = paired.filter(([x, y]) => x === y).length;
    const within = paired.filter(([x, y]) => Math.abs(x - y) <= 1).length;
    const observed = paired.reduce((sum, [x, y]) => sum + (x - y) ** 2, 0);
    const left = [0, 0, 0, 0, 0], right = [0, 0, 0, 0, 0];
    for (const [x, y] of paired) {left[x - 1]++; right[y - 1]++;}
    const expected = left.reduce((sum, count, i) =>
      sum + right.reduce((part, other, j) => part + count * other * (i - j) ** 2, 0), 0);
    return {dimension, left: sources[a], right: sources[b], denominator: n, excluded: rows.length - n,
      exact_count: exact, within_1_count: within, exact: n ? exact / n : NE,
      within_1: n ? within / n : NE, quadratic_weighted_kappa: n > 1 && expected ? 1 - n * observed / expected : NE};
  }));
  return {statistics, missingness};
}

export interface ChartSeriesPoint {label: string; values: (number | null)[]; excluded: boolean}
const colors = ["#172554", "#067467", "#a33d15", "#6c3aa3", "#8b2252"];
const dashes = ["", "10 5", "3 5", "12 3 3 3", "2 3"];
export const xml = (s: string) => s.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
  .replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&apos;"}[c]!));

export function scoreSvg(title: string, unit: string, description: string, names: string[], points: ChartSeriesPoint[],
  options: {id?: string; y?: number; ticks?: number[]; xLabel?: string; missing?: boolean} = {}) {
  const w = 820, h = 425, left = 82, right = 772, top = 92, bottom = 342;
  const data = points.flatMap(p => p.values.filter((v): v is number => v !== null));
  const low = Math.min(0, ...data);
  const span = Math.max(4, Math.max(0, ...data) - low);
  const tick = Math.max(1, Math.ceil(span / 5));
  const ticks = options.ticks ?? Array.from({length: 6}, (_, i) => low + i * tick);
  const min = ticks[0], max = ticks[ticks.length - 1];
  const x = (i: number) => left + (right - left) * (i + 0.5) / Math.max(1, points.length);
  const y = (v: number) => bottom - (v - min) / (max - min) * (bottom - top);
  const text = (x: number, y: number, s: string, attrs = "") => `<text x="${x}" y="${y}" ${attrs}>${xml(s)}</text>`;
  const excluded = points.filter(p => p.excluded).length;
  const marker = (i: number, cx: number, cy: number, label: string) => {
    const shape = i % 3 === 0 ? `<circle cx="${cx}" cy="${cy}" r="4.5"/>`
      : i % 3 === 1 ? `<rect x="${cx - 4}" y="${cy - 4}" width="8" height="8"/>`
        : `<path d="M${cx},${cy - 6} l5,6 l-5,6 l-5,-6 Z"/>`;
    return `<g fill="${colors[i]}" stroke="white" stroke-width="1"><title>${xml(label)}</title>${shape}</g>`;
  };
  const series = names.map((name, s) => {
    const lines: string[] = [], markers: string[] = [];
    let previous: number | null = null;
    points.forEach((p, i) => {
      const v = p.values[s];
      if (v == null) {previous = null; return;}
      if (previous !== null) lines.push(`M${x(i - 1)},${y(previous)} L${x(i)},${y(v)}`);
      markers.push(marker(s, x(i), y(v), `${p.label} · ${name} · ${v}`));
      previous = v;
    });
    return `<path d="${lines.join(" ")}" fill="none" stroke="${colors[s]}" stroke-width="2.5" stroke-dasharray="${dashes[s]}"/>${markers.join("")}`;
  });
  const summary = options.missing ? `관측 ${points.length - excluded} · 결측 ${excluded}`
    : `핵심 비교 포함 ${points.length - excluded} · 제외 ${excluded}`;
  const prefix = options.id ? options.id + "-" : "";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${prefix}title ${prefix}desc"${options.y === undefined ? "" : ` y="${options.y}"`}>`,
    `<title id="${prefix}title">${xml(title)}</title><desc id="${prefix}desc">${xml(description + " " + summary)}</desc>`,
    '<rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" font-size="12" fill="#172033">',
    text(26, 33, title, 'font-size="21" font-weight="bold"'), text(26, 59, summary + " · " + description),
    ...points.map((p, i) => p.excluded ? `<rect x="${x(i) - 10}" y="${top}" width="20" height="${bottom - top}" fill="#e6eaf0"/>` : ""),
    ...ticks.map(value => {
      return `<path d="M${left},${y(value)} H${right}" stroke="#d7dfe8"/>` + text(left - 8, y(value) + 4, String(value), 'text-anchor="end"');
    }),
    `<path d="M${left},${top} V${bottom} H${right}" fill="none" stroke="#526174"/>`,
    ...series,
    ...points.map((p, i) => text(x(i), bottom + 20, p.label + (p.excluded ? options.missing ? " (결측)" : " ×" : ""), 'text-anchor="middle"')),
    text(25, 219, unit, 'transform="rotate(-90 25 219)" text-anchor="middle"'),
    text(772, 385, options.xLabel ?? "문서 내 챕터 순서", 'text-anchor="end"'),
    ...names.map((n, i) => {
      const cx = 36 + i * (660 / names.length);
      return `<path d="M${cx},401 h20" stroke="${colors[i]}" stroke-width="2.5" stroke-dasharray="${dashes[i]}"/>` +
        marker(i, cx + 10, 401, n) + text(cx + 25, 405, n);
    }),
    data.length ? "" : text(w / 2, 210, "표시할 유효한 값 없음", 'text-anchor="middle"'),
    "</g></svg>\n",
  ].join("\n");
}
