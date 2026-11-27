import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditSession, PROTOCOL_AUDITS, type ProtocolAudit } from "../src/audit";
import { auditChapterExport, auditChapterSessions } from "./chapter-export-audit";
import { writeExport, type FixtureSession } from "./chapter-export-fixture";
import { OLD_MANIFEST_WARNING, exportProblems, sessionReader } from "../../../scripts/export-dir.mts";

const root = (sessions: FixtureSession[]) => writeExport(mkdtempSync(join(tmpdir(), "chapter-audit-")), sessions);
const audits = (sessions: FixtureSession[]) =>
  Object.fromEntries(auditChapterSessions(root(sessions)).map((r) => [r.sid, r.audit]));

describe("auditChapterExport wrapper (old output shape for chapter-pilot.spec.ts)", () => {
  it("verifies good v1 (with and without stored schema), v2 and historical v1 ratings", () => {
    expect(auditChapterExport(root([
      { sid: "v1", schema: "chapter-evidence-v1" },
      { sid: "v1-old", schema: "chapter-evidence-v1", omitSchemaField: true },
      { sid: "v1-hist", schema: "chapter-evidence-v1", ratings: "historical" },
      { sid: "v2", schema: "chapter-evidence-v2" },
      { sid: "plain", protocol: null },
      { sid: "adoption", protocol: "keyword-adoption-v2" },
    ]))).toEqual({ verified: 4, skipped: 0, status: "PASS" });
  });
  it("skips an unfrozen pre_done session", () => {
    expect(auditChapterExport(root([{ sid: "a" }, { sid: "b", schema: null, status: "pre_done" }])))
      .toEqual({ verified: 1, skipped: 1, status: "PASS" });
  });
  it.each<[string, Partial<FixtureSession>, RegExp]>([
    ["tampered evidence_sha256", { tamperEvidenceSha: true }, /bad: evidence_sha256 mismatch/],
    ["duplicate ratings", { ratings: "duplicate" }, /bad: duplicate ratings/],
    ["invalid rating identity", { ratings: "bad-identity" }, /bad: invalid rating identity/],
    ["incomplete ratings when revealed", { ratings: "first", status: "revealed" }, /bad: incomplete ratings/],
    ["unfrozen revealed", { schema: null, status: "revealed" }, /bad: missing frozen Chapter manifest/],
    ["historical format on v2", { ratings: "historical" }, /bad: Chapter response metadata missing/],
  ])("throws on %s", (_name, bad, message) => {
    expect(() => auditChapterExport(root([{ sid: "bad", ...bad }]))).toThrow(message);
  });
  it("allows incomplete ratings before reveal", () => {
    expect(auditChapterExport(root([{ sid: "a", ratings: "first", status: "pre_done" }])).verified).toBe(1);
  });
  it("throws when no Chapter session was audited", () => {
    expect(() => auditChapterExport(root([{ sid: "plain", protocol: null }]))).toThrow(/No frozen Chapter session/);
  });
  it("lists every failed session instead of stopping at the first", () => {
    expect(() => auditChapterExport(root([
      { sid: "a", ratings: "duplicate" }, { sid: "b" }, { sid: "c", tamperEvidenceSha: true },
    ]))).toThrow("a: duplicate ratings; c: evidence_sha256 mismatch");
  });
});

describe("protocol audit registry (per session)", () => {
  const ok = (schema: string, protocol = "keyword-chapter-v1"): ProtocolAudit => ({
    protocol, status: "verified", reason: null, evidence_schema: schema,
    checks: { manifest: true, evidence_sha256: true, coverage: true, ratings: true, blob: null },
  });

  it("registers both Chapter protocols", () => {
    expect(Object.keys(PROTOCOL_AUDITS)).toEqual(["keyword-chapter-v1", "keyword-chapter-v2"]);
  });
  it("verifies a good v1 and a good v2 session", () => {
    expect(audits([{ sid: "v1", schema: "chapter-evidence-v1" }, { sid: "v2", protocol: "keyword-chapter-v2" }]))
      .toEqual({ v1: ok("chapter-evidence-v1"), v2: ok("chapter-evidence-v2", "keyword-chapter-v2") });
  });
  it("fails an inconsistent Chapter v2 POST claim", () => {
    expect(audits([{ sid: "x", protocol: "keyword-chapter-v2", inconsistentClaim: true }]).x)
      .toMatchObject({ status: "failed", reason: "inconsistent v2 POST claim" });
  });
  it("fails only the tampered middle session, with no early abort", () => {
    const out = audits([{ sid: "a" }, { sid: "b", tamperEvidenceSha: true }, { sid: "c" }]);
    expect(out.a.status).toBe("verified");
    expect(out.c.status).toBe("verified");
    expect(out.b).toMatchObject({ status: "failed", reason: "evidence_sha256 mismatch",
      checks: { manifest: true, evidence_sha256: false, coverage: true, ratings: true } });
  });
  it.each<[Partial<FixtureSession>, string]>([
    [{ ratings: "duplicate" }, "duplicate ratings"],
    [{ ratings: "bad-identity" }, "invalid rating identity"],
    [{ ratings: "first", status: "revealed" }, "incomplete ratings"],
  ])("fails %o with a specific reason", (bad, reason) => {
    expect(audits([{ sid: "x", ...bad }]).x).toMatchObject({
      status: "failed", reason, checks: { manifest: true, evidence_sha256: true, coverage: true, ratings: false },
    });
  });
  it("skips an unfrozen pre_done session and fails an unfrozen revealed one", () => {
    const out = audits([{ sid: "pre", schema: null, status: "pre_done" }, { sid: "rev", schema: null, status: "revealed" }]);
    expect(out.pre).toMatchObject({ status: "skipped", reason: null, evidence_schema: null });
    expect(out.rev).toMatchObject({ status: "failed", reason: "missing frozen Chapter manifest" });
  });
  it("gives null for sessions whose protocol has no audit", () => {
    const dir = root([{ sid: "plain", protocol: null }, { sid: "ad", protocol: "keyword-adoption-v1" }]);
    for (const sid of ["plain", "ad"]) {
      const read = sessionReader(join(dir, "member1", sid));
      expect(auditSession(read, JSON.parse(read("meta.json")!))).toBeNull();
    }
  });
});

describe("verify-sessions with protocol audits", () => {
  const editor = join(__dirname, "..", "..", "..");
  function run(sessions: FixtureSession[]) {
    const input = root(sessions);
    const output = mkdtempSync(join(tmpdir(), "verify-results-"));
    let code = 0;
    let stdout = "";
    try {
      stdout = execFileSync(join(editor, "node_modules", ".bin", "tsx"),
        ["scripts/verify-sessions.mts", "--input", input, "--output", output], { cwd: editor, encoding: "utf8" });
    } catch (e) {
      const err = e as { status: number; stdout: string };
      code = err.status;
      stdout = err.stdout;
    }
    const results = Object.fromEntries(readdirSync(output).map((f) =>
      [f.slice(0, -5), JSON.parse(readFileSync(join(output, f), "utf8"))]));
    return { code, stdout, results, input };
  }

  it("writes protocol_audit per session on a mixed export and keeps the replay fields", () => {
    const { code, stdout, results } = run([
      { sid: "plain", protocol: null }, { sid: "adoption", protocol: "keyword-adoption-v2" },
      { sid: "ch1", schema: "chapter-evidence-v1" }, { sid: "ch2", protocol: "keyword-chapter-v2" },
      { sid: "pre", schema: null, status: "pre_done" },
    ]);
    expect(code).toBe(0);
    expect(Object.keys(results).sort()).toEqual(["adoption", "ch1", "ch2", "plain", "pre"]);
    for (const r of Object.values(results)) {
      expect(Object.keys(r)).toEqual(["session_id", "member_id", "status", "first_mismatch_seq", "checked_snapshots", "reason", "protocol_audit", "ai_audit", "input_audit", "provenance"]);
      expect(r.status).toBe("verified");
      // Typing marks (check S11): no env in the fixture manifest, no META is_test. The fixture inserts
      // each 135-syllable sentence in one event with nothing deleted: IME-free Hangul (v2), so marked.
      expect(r.input_audit).toMatchObject({ version: 2, is_test: false, test_reasons: [], fast_bursts: 0, ime_free_hangul_events: 3, automatic_suspect: true });
      expect(r.ai_audit).toMatchObject({ version: 1, status: "verified", counts: { requests: 1, responses: 1, accepts: 0 } });
    }
    expect(results.plain.protocol_audit).toBeNull();
    expect(results.adoption.protocol_audit).toBeNull();
    expect(results.ch1.protocol_audit.status).toBe("verified");
    expect(results.ch2.protocol_audit).toMatchObject({ protocol: "keyword-chapter-v2", status: "verified" });
    expect(results.pre.protocol_audit.status).toBe("skipped");
    expect(stdout).toContain("verified 5, failed 0; protocol audit verified 2, failed 0, skipped 1; AI audit verified 5, failed 0, skipped 0; marked fast input 5, test session 0");
  });
  it("carries provenance: the manifest anchor, the exported session state and the verifier", () => {
    const { results, input, stdout } = run([{ sid: "good" }, { sid: "broken", breakReplay: true }, { sid: "pre", schema: null, status: "pre_done" }]);
    const anchor = createHash("sha256").update(readFileSync(join(input, "manifest.json"))).digest("hex");
    expect(stdout).toContain(`export manifest sha256 ${anchor}`);
    for (const sid of ["good", "broken", "pre"]) {
      const meta = JSON.parse(readFileSync(join(input, "member1", sid, "meta.json"), "utf8"));
      expect(results[sid].provenance).toMatchObject({
        export_manifest_sha256: anchor,
        session: { status: meta.status, final_seq: meta.final_seq, last_seq: meta.final_seq, final_doc_sha256: meta.final_doc_sha256 },
        verifier: { tool: "verify-sessions", version: 2 },
      });
      expect(results[sid].provenance.verifier.git_sha).toMatch(/^[0-9a-f]{40}$/);
      expect(typeof results[sid].provenance.verifier.git_dirty).toBe("boolean");
    }
    expect(results.pre.provenance.session.status).toBe("pre_done");
  });
  it("does not throw and gives null everywhere with no Chapter session", () => {
    const { code, results } = run([{ sid: "plain", protocol: null }]);
    expect(code).toBe(0);
    expect(results.plain.protocol_audit).toBeNull();
  });
  it("reports replay_failed without recomputing, and an audit failure exits 1", () => {
    const { code, stdout, results } = run([
      { sid: "broken", breakReplay: true }, { sid: "dup", ratings: "duplicate" }, { sid: "good" },
    ]);
    expect(code).toBe(1);
    expect(results.broken).toMatchObject({ status: "failed", reason: "final document hash differs",
      protocol_audit: { status: "failed", reason: "replay_failed", evidence_schema: null },
      ai_audit: { status: "skipped", reason: "replay_failed" } });
    expect(results.dup).toMatchObject({ status: "verified", protocol_audit: { status: "failed", reason: "duplicate ratings" } });
    expect(results.good.protocol_audit.status).toBe("verified");
    expect(stdout).toContain("verified 2, failed 1; protocol audit verified 1, failed 2, skipped 0; AI audit verified 2, failed 0, skipped 1");
  });
  it("a manifest mismatch or a crash exits 3 (not 1) and writes no result", () => {
    const tampered = root([{ sid: "good" }]);
    const metaPath = join(tampered, "member1", "good", "meta.json");
    writeFileSync(metaPath, readFileSync(metaPath, "utf8").replace("}", ', "x": 1}'));
    const crashed = root([{ sid: "good" }]);
    writeFileSync(join(crashed, "member1", "good", "events.jsonl"), "not json\n");
    const manifest = JSON.parse(readFileSync(join(crashed, "manifest.json"), "utf8"));
    manifest.files["member1/good/events.jsonl"] = createHash("sha256").update("not json\n").digest("hex");
    writeFileSync(join(crashed, "manifest.json"), JSON.stringify(manifest));
    for (const input of [tampered, crashed]) {
      const output = mkdtempSync(join(tmpdir(), "verify-results-"));
      let code = 0;
      try {
        execFileSync(join(editor, "node_modules", ".bin", "tsx"),
          ["scripts/verify-sessions.mts", "--input", input, "--output", output], { cwd: editor, stdio: "ignore" });
      } catch (e) {
        code = (e as { status: number }).status;
      }
      expect(code).toBe(3);
      expect(readdirSync(output)).toEqual([]);
    }
  });
  it("an AI audit failure alone exits 1 and keeps the replay verified (check S9)", () => {
    const { code, stdout, results } = run([{ sid: "nores", protocol: null, dropAiResponse: true }, { sid: "plain", protocol: null }]);
    expect(code).toBe(1);
    expect(results.nores).toMatchObject({ status: "verified", ai_audit: { status: "failed", checks: { pairing: false } } });
    expect(results.nores.ai_audit.reason).toContain("no RES#1");
    expect(results.plain.ai_audit.status).toBe("verified");
    expect(stdout).toContain("AI audit verified 1, failed 1, skipped 0");
    expect(stdout).toContain("exit 1: an AI audit failed");
  });
  it("an audit failure alone also exits 1", () => {
    const { code, results } = run([{ sid: "dup", ratings: "duplicate" }]);
    expect(code).toBe(1);
    expect(results.dup.status).toBe("verified");
  });
  // One export, one manifest (check S8): nothing outside the manifest, per-session event counts.
  function exitOf(input: string, output: string): { code: number; stderr: string } {
    try {
      execFileSync(join(editor, "node_modules", ".bin", "tsx"),
        ["scripts/verify-sessions.mts", "--input", input, "--output", output], { cwd: editor, stdio: "pipe" });
      return { code: 0, stderr: "" };
    } catch (e) {
      const err = e as { status: number; stderr: Buffer };
      return { code: err.status, stderr: err.stderr.toString() };
    }
  }
  const editManifest = (input: string, edit: (m: Record<string, any>) => void) => {
    const manifest = JSON.parse(readFileSync(join(input, "manifest.json"), "utf8"));
    edit(manifest);
    writeFileSync(join(input, "manifest.json"), JSON.stringify(manifest));
  };
  it("refuses folders and files the manifest does not list, and wrong event counts (exit 3)", () => {
    const other = root([{ sid: "stray" }]);
    const copied = root([{ sid: "good" }]);
    cpSync(join(other, "member1", "stray"), join(copied, "member1", "stray"), { recursive: true });
    const added = root([{ sid: "good" }]);
    writeFileSync(join(added, "member1", "good", "notes.txt"), "x");
    writeFileSync(join(added, ".DS_Store"), ""); // ignored
    const emptyDir = root([{ sid: "good" }]);
    mkdirSync(join(emptyDir, "member9"));
    const counted = root([{ sid: "good" }]);
    editManifest(counted, (m) => { m.sessions["member1/good"].event_count += 1; });
    const unlisted = root([{ sid: "good" }, { sid: "two" }]);
    editManifest(unlisted, (m) => { delete m.sessions["member1/two"]; });
    const cases: [string, RegExp][] = [
      [copied, /member1\/stray\/: not in the manifest/],
      [added, /member1\/good\/notes\.txt: not in the manifest/],
      [emptyDir, /member9\/: not in the manifest/],
      [counted, /member1\/good\/events\.jsonl: \d+ line\(s\), manifest event_count \d+/],
      [unlisted, /member1\/two: no event count in the manifest/],
    ];
    for (const [input, message] of cases) {
      const output = mkdtempSync(join(tmpdir(), "verify-results-"));
      const { code, stderr } = exitOf(input, output);
      expect(code).toBe(3);
      expect(stderr).toMatch(message);
      expect(readdirSync(output)).toEqual([]);
    }
    expect(exportProblems(added)).toEqual(["member1/good/notes.txt: not in the manifest"]);
    expect(exportProblems(root([{ sid: "good" }]))).toEqual([]);
  });
  it("an export from before the per-session counts is still verified, with a warning", () => {
    const old = root([{ sid: "good" }]);
    editManifest(old, (m) => { delete m.sessions; });
    const warnings: string[] = [];
    expect(exportProblems(old, (w) => warnings.push(w))).toEqual([]);
    expect(warnings).toEqual([OLD_MANIFEST_WARNING]);
    const output = mkdtempSync(join(tmpdir(), "verify-results-"));
    const ran = spawnSync(join(editor, "node_modules", ".bin", "tsx"),
      ["scripts/verify-sessions.mts", "--input", old, "--output", output], { cwd: editor, encoding: "utf8" });
    expect(ran.status).toBe(0);
    expect(ran.stderr).toContain(`warning: ${OLD_MANIFEST_WARNING}`);
    expect(readdirSync(output)).toEqual(["good.json"]);
    // The other checks still apply: a session folder copied in is refused.
    const copied = root([{ sid: "good" }]);
    editManifest(copied, (m) => { delete m.sessions; });
    cpSync(join(old, "member1", "good"), join(copied, "member1", "stray"), { recursive: true });
    expect(exportProblems(copied)).toEqual(["member1/stray/: not in the manifest"]);
  });
  it("refuses a non-empty --output or one inside the export (exit 2)", () => {
    const input = root([{ sid: "good" }]);
    const used = mkdtempSync(join(tmpdir(), "verify-results-"));
    writeFileSync(join(used, "old.json"), "{}");
    expect(exitOf(input, used)).toMatchObject({ code: 2, stderr: expect.stringMatching(/new or empty/) });
    expect(readdirSync(used)).toEqual(["old.json"]);
    expect(exitOf(input, join(input, "results")).code).toBe(2);
    // An existing file is a usage error too (2), not a stop (3).
    const file = join(mkdtempSync(join(tmpdir(), "verify-results-")), "results.json");
    writeFileSync(file, "{}");
    expect(exitOf(input, file)).toMatchObject({ code: 2, stderr: expect.stringMatching(/new or empty/) });
    expect(exitOf(input, input).code).toBe(2);
    expect(exportProblems(input)).toEqual([]); // nothing was created inside the export
  });
});
