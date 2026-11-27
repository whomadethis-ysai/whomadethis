// @vitest-environment jsdom
/**
 * AI record audit (check S9, src/audit/ai.ts) on sessions recorded by the real editor plugins
 * (prov plugin + recorder): the accept transactions are built the way editor.ts builds them.
 */
import { Editor } from "@tiptap/core";
import { Fragment, Slice, type Mark } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { aiMarkedSpan, auditAiRecords, skippedAiAudit } from "../src/audit";
import { commonEnds } from "../src/common-ends";
import { sha256Text } from "../src/hash";
import { COWRITE_META } from "../src/prov";
import { EventRecorder, recorderExtension } from "../src/recorder";
import { INITIAL_DOC, baseExtensions } from "../src/schema";
import type { CowriteEvent } from "../src/types";

const SID = "16fd2706-8baf-433b-82eb-8c7fada847da";
const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

type Row = Record<string, unknown>;

/** Same as editor.ts paragraphSlice (not exported). */
function paragraphSlice(editor: Editor, text: string, mark: Mark): Slice {
  const { schema } = editor;
  const paragraphs = text.split("\n").map((line) =>
    schema.nodes.paragraph.create(null, line ? [schema.text(line, [mark])] : null));
  return new Slice(Fragment.from(paragraphs), 1, 1);
}

function session() {
  const events: CowriteEvent[] = [];
  const rows: Row[] = [];
  const recorder = new EventRecorder(SID, (e) => events.push(e));
  recorder.setEnabled(true);
  const editor = new Editor({ element: document.createElement("div"), extensions: [...baseExtensions(), recorderExtension(recorder)], content: INITIAL_DOC });
  editors.push(editor);
  const end = () => editor.state.doc.content.size - 1;
  const at = (pos: number) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
  const mark = (id: string) => editor.schema.marks.prov.create({ origin: "ai", suggestion_id: id, stage: "revision", edited: false, after_ai: false });
  const req = (id: string, output: string, response: Row | null, extra: Row = {}) => {
    const row: Row = {
      SK: `S#${SID}#AI#${id}#REQ`, button_id: output === "continue" ? "continue" : "refine", stage: "revision", output,
      status: "pending", base_seq: recorder.localSeq, started_at: "2026-01-01T00:00:00Z", attempt: 1, model_id: "mock", ...extra,
    };
    if (response) {
      row.response = JSON.stringify(response);
      row.proposed_sha256 = response.proposed_sha256;
      rows.push({ SK: `S#${SID}#AI#${id}#RES#1`, raw: "x", model_id: "mock", latency_ms: 0, created_at: "2026-01-01T00:00:01Z" });
    }
    rows.push(row);
    return row;
  };
  const api = {
    events, rows, editor, recorder,
    type(text: string) {
      at(end());
      for (const ch of text) editor.view.dispatch(editor.state.tr.insertText(ch));
      recorder.close();
      return api;
    },
    /** A replace answer for `original`, accepted like acceptSuggestion (only the changed middle is AI text). */
    replace(id: string, original: string, proposed: string, opts: { processed?: string; markAll?: boolean; claim?: string } = {}) {
      const response = { suggestion_id: id, button_id: "refine", stage: "revision", output: "replace", original, proposed, proposed_sha256: sha256Text(proposed), base_seq: recorder.localSeq };
      const row = req(id, "replace", response, { selection: JSON.stringify({ text: original }) });
      const applied = opts.processed ?? proposed;
      if (opts.processed !== undefined) recorder.add("x_postprocess", { suggestion_id: id, proposed, processed: applied });
      const from = 1 + editor.state.doc.textContent.indexOf(original);
      const { pre, suf } = opts.markAll ? { pre: 0, suf: 0 } : commonEnds(original, applied);
      const middle = applied.slice(pre, applied.length - suf);
      const tr = editor.state.tr.replaceRange(from + pre, from + original.length - suf, paragraphSlice(editor, middle, mark(id)));
      tr.setMeta(COWRITE_META, { type: "ai_accept", payload: { suggestion_id: id, base_seq: response.base_seq, proposed_sha256: response.proposed_sha256, applied_sha256: opts.claim ?? sha256Text(applied) } });
      editor.view.dispatch(tr);
      recorder.close();
      row.status = "accepted";
      row.resolved_seq = recorder.localSeq;
      return api;
    },
    /** A continue set; `choose` puts that candidate in at the end like chooseCandidate. */
    cont(id: string, texts: string[], choose: number | null) {
      const candidates = texts.map((text) => ({ text, sha256: sha256Text(text) }));
      const response = { suggestion_id: id, button_id: "continue", stage: "revision", output: "continue", original: "", proposed: texts[0], candidates, proposed_sha256: sha256Text(texts.join("\n")), base_seq: recorder.localSeq };
      const row = req(id, "continue", response);
      const ids = { suggestion_id: id, base_seq: response.base_seq, proposed_sha256: response.proposed_sha256 };
      recorder.add("ai_reject", { ...ids, reason: "escape" });
      row.status = "dismissed";
      row.resolved_seq = recorder.localSeq;
      recorder.add("ai_reopen", ids);
      if (choose === null) return api;
      const pos = end();
      const tr = editor.state.tr.replaceRange(pos, pos, paragraphSlice(editor, texts[choose], mark(id)));
      tr.setMeta(COWRITE_META, { type: "ai_accept", payload: { ...ids, candidate_index: choose, candidate_sha256: candidates[choose].sha256, applied_sha256: sha256Text(texts[choose]) } });
      editor.view.dispatch(tr);
      recorder.close();
      row.status = "accepted";
      row.resolved_seq = recorder.localSeq;
      return api;
    },
    audit(meta: Row = {}) {
      recorder.close();
      const files: Record<string, string> = {
        "events.jsonl": events.map((e) => JSON.stringify(e) + "\n").join(""),
        "ai.jsonl": rows.map((r) => JSON.stringify(r) + "\n").join(""),
      };
      return auditAiRecords((rel) => files[rel] ?? null, { status: "post_done", ...meta });
    },
  };
  return api;
}

describe("AI audit (check S9)", () => {
  it("verifies a replace accept: real applied hash, AI-marked text = the changed middle", () => {
    const s = session().type("철수는 학교에 갔다. 비가 왔다.").replace("r1", "학교에 갔다.", "학교에 일찍 갔다.");
    const a = s.audit();
    expect(a).toMatchObject({ status: "verified", reason: null, problems: [], counts: { requests: 1, responses: 1, accepts: 1, flagged_conflicts: 0 } });
    expect(a.checks).toEqual({ pairing: true, response_hash: true, status: true, accept_text: true });
    const [acc] = a.accepts;
    expect(acc).toMatchObject({ suggestion_id: "r1", marked_before_sha256: null, applied_sha256: sha256Text("학교에 일찍 갔다."), ok: true });
    expect(acc.marked_after_sha256).toBe(sha256Text("일찍 "));
    expect(acc.expected_marked_sha256).toBe(acc.marked_after_sha256);
  });

  it("verifies a continue set dismissed, reopened and accepted, with a multi-paragraph candidate", () => {
    const s = session().type("첫 문장.").cont("c1", [" 둘째\n셋째 문단.", " 다른 후보."], 0).cont("c2", ["안 고름"], null);
    const a = s.audit();
    expect(a.status).toBe("verified");
    expect(a.accepts).toHaveLength(1);
    expect(a.accepts[0].marked_after_sha256).toBe(sha256Text(" 둘째\n셋째 문단."));
    expect(aiMarkedSpan(s.editor.state.doc, "c1")).toEqual({ text: " 둘째\n셋째 문단.", contiguous: true });
  });

  it("uses the x_postprocess text as what went in", () => {
    const s = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.", { processed: "사아자!" });
    const a = s.audit();
    expect(a.status).toBe("verified");
    expect(a.accepts[0].applied_sha256).toBe(sha256Text("사아자!"));
  });

  it("fails when applied_sha256 is not the hash of what went in", () => {
    const a = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.", { claim: sha256Text("다른 글") }).audit();
    expect(a.status).toBe("failed");
    expect(a.checks!.accept_text).toBe(false);
    expect(a.reason).toContain("applied_sha256 is not the hash");
  });

  it("fails when the AI mark covers more than the changed characters", () => {
    const a = session().type("철수는 학교에 갔다.").replace("r1", "학교에 갔다.", "학교에 일찍 갔다.", { markAll: true }).audit();
    expect(a.status).toBe("failed");
    expect(a.reason).toContain("AI-marked text differs");
  });

  it("fails when the stored answer was changed after the fact", () => {
    const s = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.");
    const row = s.rows.find((r) => String(r.SK).endsWith("#REQ"))!;
    row.response = String(row.response).replace("사아자.", "차카타.");
    const a = s.audit();
    expect(a.checks).toMatchObject({ response_hash: false, accept_text: false });
  });

  it("checks REQ/RES pairing", () => {
    const missing = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.");
    missing.rows.splice(missing.rows.findIndex((r) => String(r.SK).includes("#RES#")), 1);
    expect(missing.audit()).toMatchObject({ status: "failed", checks: { pairing: false } });

    const orphan = session().type("가.");
    orphan.rows.push({ SK: `S#${SID}#AI#nobody#RES#1`, raw: "x" });
    expect(orphan.audit().reason).toContain("has no REQ");

    const failed = session().type("가.");
    failed.rows.push({ SK: `S#${SID}#AI#f1#REQ`, output: "replace", status: "failed", error_code: "llm_timeout", attempt: 2, base_seq: 1 });
    expect(failed.audit().reason).toContain("failed (llm_timeout) without RES#2");
    failed.rows.push({ SK: `S#${SID}#AI#f1#RES#2`, error_code: "llm_timeout" });
    failed.rows.push({ SK: `S#${SID}#AI#f2#REQ`, output: "replace", status: "failed", error_code: "abandoned_processing", attempt: 1, base_seq: 1 });
    expect(failed.audit().status).toBe("verified");

    const errorButAnswered = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.");
    errorButAnswered.rows.find((r) => String(r.SK).includes("#RES#"))!.error_code = "llm_error";
    expect(errorButAnswered.audit().checks!.pairing).toBe(false);
  });

  it("checks each REQ's status against the event that resolved it", () => {
    const s = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.");
    const row = s.rows.find((r) => String(r.SK).endsWith("#REQ"))!;
    row.status = "rejected";
    expect(s.audit()).toMatchObject({ status: "failed", checks: { status: false } });
  });

  it("allows an unapplied resolution only with the server's ai_conflict flag", () => {
    const s = session().type("가나다 라마바.").replace("r1", "라마바.", "사아자.");
    s.recorder.add("ai_reject", { suggestion_id: "r1", base_seq: 1, proposed_sha256: sha256Text("사아자.") });
    expect(s.audit()).toMatchObject({ status: "failed", checks: { status: false } });
    expect(s.audit({ integrity_flags: ["ai_conflict"] })).toMatchObject({ status: "verified", counts: { flagged_conflicts: 1 } });
  });

  it("reports only hashes and ids, never the text", () => {
    const a = session().type("비밀 문장이다.").replace("r1", "문장이다.", "글이다.", { markAll: true }).audit();
    expect(JSON.stringify(a)).not.toMatch(/비밀|문장|글이다/);
  });

  it("is skipped after a failed replay", () => {
    expect(skippedAiAudit()).toMatchObject({ status: "skipped", reason: "replay_failed", checks: null });
  });
});
