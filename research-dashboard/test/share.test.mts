import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { loadDataset, sessionDetail, type Dataset } from "../dataset.mts";
import { makeReport } from "../report.mts";
import { STATUS_LABELS } from "../registry.mts";
import { buildSharedSnapshot, identifierLeaks, redactReport, serializeSnapshot, SHARE_MAX_BYTES, SHARE_SCHEMA } from "../share.mts";
import { publishSnapshot } from "../publish-snapshot.mts";
import { buildHostedShell, SHELL_FILES } from "../build-hosted.mts";
import { copyrightFixture, fixture } from "./fixtures.mts";

const stamp = {builtAt:"2026-11-23T03:00:00.000Z", gitSha:"0123abc"};
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const aggregateRows = (report: {areas:any[]; teamAreas:any[]}) => plain([...report.areas,...report.teamAreas].flatMap(area =>
  area.charts.map(chart => [area.id, chart.id, chart.rows.filter(row => row.value !== null && !row.reference)
    .map(row => ({label:row.label, value:row.value, ...(row.detail ? {detail:row.detail} : {})}))])));

// Everything a participant wrote or that names one: pseudonyms, session ids, survey and
// chapter reasons, the final text and its replay frames, AI instructions, sentence sheets.
function privateStrings(dataset: Dataset) {
  const ids = new Set<string>(), texts = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    for (const line of value.split(/\r?\n/)) if (line.trim().length >= 4) texts.add(line.trim());
  };
  for (const session of dataset.sessions) {
    ids.add(session.member); ids.add(session.sid);
    const detail = sessionDetail(session);
    add(detail.final);
    for (const frame of detail.replay) add(frame.text);
    for (const stage of ["pre","post"]) { add(detail.surveys?.[stage]?.reason); add(detail.surveys?.[stage]?.reason_other); }
    for (const chapter of detail.chapters) { add(chapter.text); add(chapter.answer?.reason); }
    for (const request of detail.requests) { add(request.instruction); add(JSON.parse(request.response ?? "{}").proposed); }
    for (const sentence of detail.copyright?.analysis.sentences ?? []) add(sentence.text);
    add(detail.copyright?.analysis.solo?.text);
    for (const chapter of detail.judge) for (const call of chapter.calls)
      for (const reason of Object.values<{explanation?:string; quote?:string|null}>(call.judgment?.rationale ?? {})) { add(reason.explanation); add(reason.quote); }
  }
  return {ids:[...ids], texts:[...texts]};
}

function assertNothingPrivate(dataset: Dataset, json: string, minTexts = 3) {
  const {ids, texts} = privateStrings(dataset);
  assert.ok(ids.length >= 2 && texts.length >= minTexts);
  // "missing" is both a copyright-fixture session id and a schema field name; drop the keys.
  const values = json.replace(/"(missing|missingReason)":/g, "");
  for (const id of ids) assert.equal(values.includes(id), false, `식별자 ${id}`);
  for (const text of texts) assert.equal(json.includes(text), false, `참가자 문구 ${text}`);
}

test("shared snapshot of the rich fixture is aggregate-only and equals the local aggregates", t => {
  const f = fixture(); t.after(f.dispose);
  const dataset = loadDataset(f.root, f.anchor, true);
  const local = makeReport(dataset);
  const snapshot = buildSharedSnapshot(dataset, stamp);
  assert.deepEqual([snapshot.schema, snapshot.tier, snapshot.built_at, snapshot.git_sha, snapshot.export_anchor, snapshot.synthetic],
    [SHARE_SCHEMA, "aggregate", stamp.builtAt, stamp.gitSha, f.anchor, true]);
  assert.equal(snapshot.default_stratum, local.chosen);
  assert.deepEqual(snapshot.strata.map(row => row.id), local.strata);
  assert.equal(snapshot.strata[0].label, JSON.parse(local.chosen).filter(Boolean).join(" · "));
  assert.deepEqual(Object.keys(snapshot.reports), local.strata);
  assert.deepEqual(snapshot.labels, STATUS_LABELS);
  const shared = snapshot.reports[local.chosen];
  assert.deepEqual(aggregateRows(shared), aggregateRows(local));
  assert.deepEqual(shared.totals, local.totals);
  assert.equal(shared.totals.complete, 7);
  assert.deepEqual(shared.judgeStatuses, plain(local.judgeStatuses));
  assert.equal(shared.judgeError, local.judgeError);
  for (const [i, area] of [...local.areas,...local.teamAreas].entries()) {
    const redacted = [...shared.areas,...shared.teamAreas][i];
    // A field added to the report must be reviewed in share.mts before it is shared.
    assert.deepEqual(Object.keys(redacted).sort(), Object.keys(area).sort());
    assert.deepEqual([redacted.data, redacted.statuses, redacted.validation, redacted.evidence, redacted.mappingStatus],
      plain([area.data, area.statuses, area.validation, area.evidence, area.mappingStatus]));
    for (const [j, chart] of area.charts.entries()) {
      const {withheld, ...rest} = redacted.charts[j];
      assert.deepEqual(Object.keys(rest).sort(), Object.keys(plain(chart)).sort());
      assert.deepEqual([rest.state, rest.denominator, rest.missingReason, rest.version], [chart.state, chart.denominator, chart.missingReason, chart.version]);
      assert.equal(withheld, chart.rows.length - rest.rows.length);
      assert.ok(rest.rows.every(row => row.value !== null && !("reference" in row)));
    }
  }
  assert.deepEqual(Object.keys(shared).sort(), Object.keys(local).filter(key => key !== "sessions").sort());
  // Per-session charts exist locally and are counted, not copied.
  const chart = (report, id) => report.areas.flatMap(area => area.charts).find(c => c.id === id);
  assert.ok(chart(local, "reasons").rows.length > 0 && chart(local, "rq1People").rows.length > 0);
  assert.deepEqual([chart(shared, "reasons").rows.length, chart(shared, "reasons").withheld], [0, chart(local, "reasons").rows.length]);
  assert.equal(chart(shared, "rq1People").rows.length, 0);
  assert.equal(chart(shared, "reasons").state, "AVAILABLE");
  assert.deepEqual(shared.options, {area:local.options.area});
  // RQ1 keeps estimates and counts; the per-participant transition list is dropped.
  const scope = Object.keys(local.rq1)[0];
  assert.ok(Array.isArray(local.rq1[scope].A["author_claim_transitions"]));
  assert.equal("author_claim_transitions" in (shared.rq1[scope] as any).A, false);
  assert.equal((shared.rq1[scope] as any).A.paired, local.rq1[scope].A.paired);
  assert.deepEqual((shared.rq1[scope] as any).approximate_95_interval, local.rq1[scope].approximate_95_interval);
  const bytes = serializeSnapshot(snapshot);
  assertNothingPrivate(dataset, bytes.toString("utf8"));
  assert.deepEqual(identifierLeaks(snapshot, dataset), []);
  assert.ok(bytes.length < SHARE_MAX_BYTES / 20, `rich fixture snapshot ${bytes.length} bytes`);
  // Same input and stamp, same bytes: the build has no clock or randomness of its own.
  assert.equal(serializeSnapshot(buildSharedSnapshot(dataset, stamp)).equals(bytes), true);
});

test("shared snapshot of the copyright fixture has one redacted report per cohort", t => {
  const f = copyrightFixture(); t.after(f.dispose);
  const dataset = loadDataset(f.root, f.anchor, true);
  const base = makeReport(dataset);
  const snapshot = buildSharedSnapshot(dataset, stamp);
  assert.ok(base.strata.length >= 2);
  assert.deepEqual(Object.keys(snapshot.reports).sort(), [...base.strata].sort());
  assert.ok(Object.hasOwn(snapshot.reports, snapshot.default_stratum));
  for (const id of base.strata) {
    const local = makeReport(dataset, new URLSearchParams({stratum:id}));
    assert.equal(snapshot.reports[id].chosen, id);
    assert.deepEqual(aggregateRows(snapshot.reports[id]), aggregateRows(local));
    assert.deepEqual(snapshot.reports[id].totals, local.totals);
    assert.equal("sessions" in snapshot.reports[id], false);
  }
  const preview = snapshot.reports[base.strata.find(id => id.includes("seungwoo-rubric-copyright"))!];
  const guide = preview.teamAreas.flatMap(area => area.charts).find(chart => chart.id === "teamGuide")!;
  assert.deepEqual(guide.rows.map(row => row.label), ["잠정 최소 평균","잠정 최대 평균"]);
  assert.equal(guide.withheld, 2);
  assert.ok(preview.totals.excluded > 0, "validation counts stay");
  assertNothingPrivate(dataset, serializeSnapshot(snapshot).toString("utf8"));
});

test("the leak guard stops a snapshot that still names a participant or quotes one", t => {
  const f = fixture(); t.after(f.dispose);
  const dataset = loadDataset(f.root, f.anchor, true);
  const snapshot = buildSharedSnapshot(dataset, stamp);
  const report = snapshot.reports[snapshot.default_stratum];
  const chart = report.areas[0].charts[0];
  const withRow = (label: string, detail?: string) => plain({...snapshot, reports:{[snapshot.default_stratum]:
    {...report, areas:[{...report.areas[0], charts:[{...chart, rows:[{label, value:1, detail}]}]}, ...report.areas.slice(1)]}}});
  assert.match(identifierLeaks(withRow("B · u02"), dataset)[0], /^식별자 · \$\.reports\..*rows\[0\]\.label$/);
  assert.equal(identifierLeaks(withRow("synthetic-03 · 최소"), dataset).length, 1);
  assert.match(identifierLeaks(withRow("PRE", dataset.sessions[0].surveys.pre.reason), dataset)[0], /^참가자 작성 문구/);
  // An id inside a longer run of letters and digits (a hash) is not that id.
  assert.deepEqual(identifierLeaks(withRow("xu02y · synthetic-031 · 0u02"), dataset), []);
  // A pseudonym joined into a slug still names the participant: client-chosen version and
  // variant names are hyphenated slugs, and they are copied into cohort ids and labels.
  for (const label of ["u02-private-ui", "own_u02", "preview:u02/v1", "v1-u02-ui"])
    assert.match(identifierLeaks(withRow(label), dataset)[0] ?? "", /^식별자 · /, label);
  // A session id is a server-generated token; a longer hyphenated word is not that id.
  assert.deepEqual(identifierLeaks(withRow("synthetic-03-layout"), dataset), []);
  const withStratum = (make: (member: string) => string[]) => ({...dataset, sessions:dataset.sessions.map(s =>
    s.sid === "synthetic-01" ? {...s, stratum:JSON.stringify(make(s.member))} : s)});
  for (const make of [(member: string) => ["exp", member], (member: string) => ["exp", "variant", `${member}-private-ui`],
    (member: string) => ["exp", `${member}_own-v1`]])
    assert.throws(() => buildSharedSnapshot(withStratum(make), stamp), /참가자 식별 정보가 남아 공유를 중단/);
});

test("a results UI version that embeds a pseudonym stops the snapshot", t => {
  const f = fixture(); t.after(f.dispose);
  const dataset = loadDataset(f.root, f.anchor, true);
  const target = dataset.sessions.find(s => s.member === "u03")!;
  const parts = JSON.parse(target.stratum) as string[];
  const index = parts.indexOf(target.ui);
  assert.ok(target.ui && index >= 0, "the cohort id carries the results UI version");
  const rename = (ui: string) => ({...dataset, sessions:dataset.sessions.map(s => s !== target ? s
    : {...s, ui, stratum:JSON.stringify(parts.map((part, i) => i === index ? ui : part))})});
  const renamed = rename("u03-private-ui");
  assert.throws(() => buildSharedSnapshot(renamed, stamp), /참가자 식별 정보가 남아 공유를 중단.*식별자 · \$\.strata/);
  // The same slug without a pseudonym is an ordinary cohort.
  assert.ok(buildSharedSnapshot(rename("team-private-ui"), stamp).strata.some(row => row.id.includes("team-private-ui")));
});

test("a failed, unanchored or unconnected export is never turned into a snapshot", t => {
  const f = fixture("failed"); t.after(f.dispose);
  for (const dataset of [loadDataset(f.root, "0".repeat(64)), loadDataset(), loadDataset(f.root, undefined)]) {
    assert.notEqual(dataset.integrity, "AVAILABLE");
    assert.throws(() => buildSharedSnapshot(dataset, stamp), /검증된 Export만 공유/);
    // redactReport on its own never copies a failure message (it can name an export path).
    const redacted = redactReport(makeReport(dataset));
    assert.equal(redacted.source.anchor, null);
    assert.notEqual(redacted.source.message, dataset.message);
  }
  const trusted = loadDataset(f.root, f.anchor);
  assert.throws(() => buildSharedSnapshot({...trusted, coder:{anchor:"", error:"코더 시트 SHA-256 불일치"}}, stamp), /코더 시트 검증 실패/);
  assert.throws(() => buildSharedSnapshot(trusted, {...stamp, builtAt:"어제"}), /ISO 8601/);
  // One session that fails replay inside a trusted export is shared as a count and a state.
  const snapshot = buildSharedSnapshot(trusted, stamp);
  assert.equal(snapshot.reports[snapshot.default_stratum].totals.excluded, 1);
  assertNothingPrivate(trusted, serializeSnapshot(snapshot).toString("utf8"), 0);
  const empty = fixture("empty"); t.after(empty.dispose);
  const none = buildSharedSnapshot(loadDataset(empty.root, empty.anchor), stamp);
  assert.deepEqual([none.strata, none.default_stratum, Object.keys(none.reports)], [[], "", [""]]);
  assert.equal(none.reports[""].areas.length, 12);
});

test("snapshot bytes are capped at 8 MiB", t => {
  const f = fixture("empty"); t.after(f.dispose);
  const snapshot = buildSharedSnapshot(loadDataset(f.root, f.anchor), stamp);
  assert.equal(SHARE_MAX_BYTES, 8 * 1024 * 1024);
  const bytes = serializeSnapshot(snapshot);
  assert.equal(bytes.at(-1), 10);
  assert.deepEqual(JSON.parse(bytes.toString("utf8")), plain(snapshot));
  assert.throws(() => serializeSnapshot(snapshot, bytes.length - 1), /한도 \d+바이트를 넘습니다/);
  assert.equal(serializeSnapshot(snapshot, bytes.length).length, bytes.length);
  const padded = {...snapshot, labels:{...snapshot.labels, AVAILABLE:"가".repeat(SHARE_MAX_BYTES / 3)}};
  assert.throws(() => serializeSnapshot(padded as typeof snapshot), /한도 8388608바이트/);
});

test("publish-snapshot writes outside Git only, reports size and hash, and refuses bad input", t => {
  const f = fixture(); t.after(f.dispose);
  const outside = mkdtempSync(join(tmpdir(), "dashboard-share-")); t.after(() => rmSync(outside, {recursive:true, force:true}));
  const out = join(outside, "snapshot.json");
  const result = publishSnapshot({root:f.root, anchor:f.anchor, out, ...stamp});
  const bytes = readFileSync(out);
  assert.deepEqual([result.bytes, result.sha256], [bytes.length, createHash("sha256").update(bytes).digest("hex")]);
  assert.deepEqual([result.sessions, result.failed], [8, 0]);
  assert.equal(JSON.parse(bytes.toString("utf8")).schema, SHARE_SCHEMA);
  // Inside this repository: refused before anything is read or written.
  const inside = fileURLToPath(new URL("./snapshot-should-not-exist.json", import.meta.url));
  assert.throws(() => publishSnapshot({root:f.root, anchor:f.anchor, out:inside, ...stamp}), /Git 작업 트리 밖/);
  assert.equal(existsSync(inside), false);
  assert.throws(() => publishSnapshot({root:f.root, anchor:f.anchor, out:join(outside, "none", "snapshot.json"), ...stamp}), /폴더가 없습니다/);
  for (const [name, options, reason] of [
    ["untrusted.json", {anchor:"0".repeat(64)}, /검증된 Export만 공유/],
    ["large.json", {maxBytes:1000}, /한도 1000바이트/],
  ] as const) {
    assert.throws(() => publishSnapshot({root:f.root, anchor:f.anchor, out:join(outside, name), ...stamp, ...options}), reason);
    assert.equal(existsSync(join(outside, name)), false);
  }
});

test("the hosted shell is the same page with relative assets and no research data", t => {
  const out = mkdtempSync(join(tmpdir(), "dashboard-shell-")); t.after(() => rmSync(out, {recursive:true, force:true}));
  const {info} = buildHostedShell(out, {gitSha:"0123abc", builtAt:stamp.builtAt});
  assert.deepEqual(Object.keys(info.files), ["index.html","app.js","styles.css","pretendard.woff2"]);
  const html = readFileSync(join(out, "index.html"), "utf8");
  assert.match(html, /<meta name="dashboard-mode" content="hosted">/);
  // ?v is the content hash, so a rebuilt file gets a new URL even when --git-sha is left out.
  const hash = (name: string) => createHash("sha256").update(readFileSync(join(out, name))).digest("hex");
  assert.ok(html.includes(`href="styles.css?v=${hash("styles.css").slice(0, 12)}"`));
  assert.ok(html.includes(`src="app.js?v=${hash("app.js").slice(0, 12)}"`));
  assert.match(html, /<meta name="dashboard-build" content="0123abc">/);
  // Nothing may point at the site root: the shell lives under /dash/.
  assert.doesNotMatch(html, /(?:href|src)="\//);
  assert.doesNotMatch(readFileSync(join(out, "styles.css"), "utf8"), /url\(\s*["']?\//);
  assert.equal(readFileSync(join(out, "app.js"), "utf8"), readFileSync(new URL("../public/app.mjs", import.meta.url), "utf8"));
  const built = JSON.parse(readFileSync(join(out, "build-info.json"), "utf8"));
  assert.deepEqual([built.schema, built.git_sha, built.built_at], ["research-dashboard-shell-v1", "0123abc", stamp.builtAt]);
  assert.equal(built.files["app.js"].sha256, createHash("sha256").update(readFileSync(join(out, "app.js"))).digest("hex"));
  assert.throws(() => buildHostedShell(out, {gitSha:'"><script>', builtAt:stamp.builtAt}), /git sha 형식/);
  // The folder is synced to the public site bucket: it holds the five shell files only.
  assert.deepEqual(readdirSync(out).sort(), [...SHELL_FILES].sort());
  // Rebuilding into its own output is allowed; the revision changes only the build marker.
  const again = buildHostedShell(out, {gitSha:"unknown", builtAt:stamp.builtAt}).info.files;
  assert.deepEqual([again["app.js"], again["styles.css"]], [info.files["app.js"], info.files["styles.css"]]);
  assert.equal(readFileSync(join(out, "index.html"), "utf8"), html.replace('content="0123abc"', 'content="unknown"'));
  writeFileSync(join(out, "snapshot.json"), "{}\n");
  const before = readFileSync(join(out, "build-info.json"), "utf8");
  assert.throws(() => buildHostedShell(out, {gitSha:"0123abc", builtAt:stamp.builtAt}), /다른 파일이 있어 중단했습니다.*snapshot\.json/);
  assert.equal(readFileSync(join(out, "build-info.json"), "utf8"), before);
});

test("a snapshot is never written into the page shell folder", t => {
  const f = fixture(); t.after(f.dispose);
  const shell = mkdtempSync(join(tmpdir(), "dashboard-shell-")); t.after(() => rmSync(shell, {recursive:true, force:true}));
  buildHostedShell(shell, {gitSha:"0123abc", builtAt:stamp.builtAt});
  const out = join(shell, "snapshot.json");
  assert.throws(() => publishSnapshot({root:f.root, anchor:f.anchor, out, ...stamp}), /화면 파일 폴더.*쓸 수 없습니다/);
  assert.equal(existsSync(out), false);
  // Either marker alone is enough: a half-uploaded or hand-copied shell is still a shell.
  for (const marker of ["index.html", "build-info.json"]) {
    const folder = mkdtempSync(join(tmpdir(), "dashboard-shell-")); t.after(() => rmSync(folder, {recursive:true, force:true}));
    writeFileSync(join(folder, marker), "");
    assert.throws(() => publishSnapshot({root:f.root, anchor:f.anchor, out:join(folder, "snapshot.json"), ...stamp}), /화면 파일 폴더/);
    assert.deepEqual(readdirSync(folder), [marker]);
  }
});
