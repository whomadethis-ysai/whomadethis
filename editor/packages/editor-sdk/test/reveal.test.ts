/**
 * The results reveal gate in the mock, against server/backend/tests/test_reveal.py.
 * The first block was captured from the mock before resultsLockedBy existed.
 */
import { describe, expect, it } from "vitest";
import { chapterManifest } from "../src/chapter-analysis";
import { mockRequest } from "../src/mock";
import { chapterComplete } from "../src/chapter-review";

const JR = "junhyun-review";
const seed = (protocol: string) => ({ protocol, question: "경험?", keywords: ["변화"], intent: "작은 변화" });
const text = (n: number) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "가".repeat(n) }] }] });
type Target = { seq: number; event_id: string; end_seq?: number };

async function start(protocol?: string) {
  const r = (await mockRequest("POST", "/sessions", {
    variant: JR, topic: "주제",
    ...(protocol ? { review_enabled: true, keyword_seed: seed(protocol) } : {}),
    ...(protocol === "keyword-chapter-v1" ? { submit_min_chars: 400, submit_max_chars: 700 } : {}),
  })) as { session_id: string };
  return `/sessions/${r.session_id}`;
}

let n = 0;
async function accept(url: string) {
  const state = (await mockRequest("GET", url, {})) as { last_seq: number };
  const id = `req-${++n}`;
  await mockRequest("POST", `${url}/ai`, { request_id: id, button_id: "outline", base_seq: state.last_seq });
  const ev = { event_id: `ev-${n}`, session_id: "", seq: state.last_seq + 1, ts: "", type: "ai_accept", content_sha256: "",
    payload: { suggestion_id: id, steps: [{ stepType: "replace" }], chars: { inserted: 1, deleted: 0 } } };
  await mockRequest("POST", `${url}/events`, { base_seq: state.last_seq, events: [ev] });
}

async function toPreDone(url: string, chars = 150) {
  const state = (await mockRequest("GET", url, {})) as { last_seq: number };
  await mockRequest("POST", `${url}/submit`, { doc: text(chars), final_seq: state.last_seq });
  await mockRequest("POST", `${url}/survey/pre`, { self_pct: 50, reason: "판단" });
}

async function rateAll(url: string) {
  const { adoption } = (await mockRequest("GET", `${url}/review`, {})) as { adoption: { targets: Target[] } };
  for (const t of adoption.targets) {
    await mockRequest("POST", `${url}/adoption-review`, {
      seq: t.seq, event_id: t.event_id, ...(t.end_seq !== undefined ? { end_seq: t.end_seq } : {}),
      rubric_version: "adoption-v1", ratings: { content: "3", structure: "3", expression: "3", word: "3" }, ownership: 3, reason: "평가",
    });
  }
}

async function chapterFrozen() {
  const url = await start("keyword-chapter-v1");
  await toPreDone(url, 400);
  const manifest = chapterManifest(text(400), 0);
  const frozen = (await mockRequest("POST", `${url}/chapters`, {
    manifest, evidence_schema: "chapter-evidence-v2", evidence_sha256: "a".repeat(64),
    coverage: { events_expected: 0, events_accounted: 0, ai_requests_expected: 0, ai_requests_accounted: 0, missing_ids: [] },
  })) as { manifest_sha256: string };
  const rate = (chapter_id: string) => mockRequest("POST", `${url}/chapter-reviews`, {
    chapter_id, manifest_sha256: frozen.manifest_sha256, rubric_version: "chapter-contribution-v1",
    ratings: { content: "3", structure: "3", expression: "3", word: "3" }, ownership: 3, reason: "이유",
  });
  return { url, manifest, rate };
}

describe("mock reveal gate (pinned)", () => {
  it.each(["keyword-adoption-v1", "keyword-adoption-v2"])("%s: 409 review_required until every target is rated", async (p) => {
    const url = await start(p);
    await accept(url);
    await toPreDone(url);
    await expect(mockRequest("GET", `${url}/metrics`, {})).rejects.toMatchObject({ status: 409, code: "review_required" });
    await rateAll(url);
    await expect(mockRequest("GET", `${url}/metrics`, {})).resolves.toBeTruthy();
    await expect(mockRequest("GET", url, {})).resolves.toMatchObject({ status: "revealed" });
  });

  it("chapter: locked until every chapter is rated", async () => {
    const { url, manifest, rate } = await chapterFrozen();
    for (const ch of manifest.chapters) {
      await expect(mockRequest("GET", `${url}/metrics`, {})).rejects.toMatchObject({ status: 409, code: "review_required" });
      await rate(ch.chapter_id);
    }
    await expect(mockRequest("GET", `${url}/metrics`, {})).resolves.toBeTruthy();
  });

  it("sessions without a seed have no gate", async () => {
    const url = await start();
    await toPreDone(url);
    await expect(mockRequest("GET", `${url}/metrics`, {})).resolves.toBeTruthy();
  });

  it("reading the session does not freeze targets before a reopen", async () => {
    const url = await start("keyword-adoption-v2");
    await accept(url);
    const state = (await mockRequest("GET", url, {})) as { last_seq: number };
    await mockRequest("POST", `${url}/submit`, { doc: text(150), final_seq: state.last_seq });
    await mockRequest("GET", url, {});
    await mockRequest("POST", `${url}/reopen`, { via: "button" });
    await accept(url);
    await toPreDone(url);
    await mockRequest("GET", url, {});
    const { adoption } = (await mockRequest("GET", `${url}/review`, {})) as { adoption: { targets: Target[] } };
    expect(adoption.targets).toHaveLength(2);
    expect(adoption.targets[1].end_seq).toBe(((await mockRequest("GET", url, {})) as { last_seq: number }).last_seq);
  });
});

const lockedBy = async (url: string) => ((await mockRequest("GET", url, {})) as { results_locked_by?: string[] | null }).results_locked_by;

describe("mock results_locked_by (server tests/test_reveal.py)", () => {
  it.each(["keyword-adoption-v1", "keyword-adoption-v2"])("%s: null before PRE, locked at pre_done, [] after rating and reveal", async (p) => {
    const url = await start(p);
    await accept(url);
    expect(await lockedBy(url)).toBeNull();
    await toPreDone(url);
    expect(await lockedBy(url)).toEqual(["adoption_review"]);
    await expect(mockRequest("GET", `${url}/metrics`, {})).rejects.toMatchObject({ status: 409, code: "review_required", details: { locked_by: ["adoption_review"] } });
    await rateAll(url);
    expect(await lockedBy(url)).toEqual([]);
    await mockRequest("GET", `${url}/metrics`, {});
    expect(await lockedBy(url)).toEqual([]);
  });

  it("sessions without a seed, and seeded ones with nothing to rate, are never locked", async () => {
    const plain = await start();
    await toPreDone(plain);
    const empty = await start("keyword-adoption-v2");
    await toPreDone(empty);
    expect(await lockedBy(plain)).toEqual([]);
    expect(await lockedBy(empty)).toEqual([]);
  });

  it("chapter: locked until every chapter is rated", async () => {
    const { url, manifest, rate } = await chapterFrozen();
    for (const ch of manifest.chapters) {
      expect(await lockedBy(url)).toEqual(["chapter_review"]);
      await rate(ch.chapter_id);
    }
    expect(await lockedBy(url)).toEqual([]);
  });

  it("a chapter response for another manifest does not count (server chapters.py)", () => {
    const manifest = { chapters: [{ chapter_id: "C01" }, { chapter_id: "C02" }] };
    const r = (chapter_id: string, manifest_sha256: string) => ({ chapter_id, manifest_sha256 });
    expect(chapterComplete(manifest, "a", [r("C01", "a"), r("C02", "a")])).toBe(true);
    expect(chapterComplete(manifest, "a", [r("C01", "a"), r("C02", "b")])).toBe(false);
    expect(chapterComplete(manifest, "a", [r("C01", "b"), r("C02", "b")])).toBe(false);
    expect(chapterComplete(manifest, "a", [r("C01", "a")])).toBe(false);
    expect(chapterComplete(null, null, [])).toBe(false);
  });
});
