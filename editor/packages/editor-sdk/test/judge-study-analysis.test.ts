import { expect, it } from "vitest";
import { sha256Json } from "../src/hash";
import { analyzeJudgeStudy } from "../tools/judge-study-analysis";

it("compares first-session assigned-arm deltas and separates missing/non-numeric pairs", () => {
  const files = new Map<string, string>();
  function rows(member: string, session: string, arm: "A" | "B", when: string, post?: number) {
    const base = member + "/" + session + "/";
    const write = (name: string, value: unknown) => files.set(base + name, JSON.stringify(value));
    write("meta.json", { member_id: member, session_id: session, created_at: when, judge_arm: arm,
      judge_disclosure_version: "chapter-judge-disclosure-v1", judge_disclosure_scope: "local" });
    write("judge_disclosure.json", {});
    write("surveys.json", {pre: {self_pct: 50, author_claim: "yes", reason: "PRE"},
      ...(post == null ? {} : {post: {new_pct: post, author_claim: "no", reason: "POST"}})});
    write("chapter_manifest.json", {manifest: {chapters: [{chapter_id: "C01"}]}});
    const response = {chapter_id: "C01", ratings: {content: "3", structure: "uncertain",
      expression: "2", word: "not_applicable"}, ownership: 4};
    write("chapter_reviews.json", [{response: JSON.stringify(response), response_sha256: sha256Json(response)}]);
  }
  rows("m1", "s1", "A", "a", 60);
  rows("m1", "repeat", "A", "b", 90);
  rows("m2", "s2", "A", "a", 50);
  rows("m3", "s3", "B", "a", 70);
  rows("m4", "s4", "B", "a", 70);
  rows("m5", "s5", "B", "a");
  const analysis = analyzeJudgeStudy(files);
  expect(analysis.rq1.local).toMatchObject({A: {total: 2, paired: 2, mean_delta: 5},
    B: {total: 3, paired: 2, missing: 1, mean_delta: 20}, difference_of_mean_deltas: 15});
  expect(analysis.rq1.local.approximate_95_interval).toHaveLength(2);
  expect(analysis.rq1.local.claim_yes.difference_of_mean_deltas).toBe(0);
  expect(analysis.rq2.score_status_counts["local/no_run/structure/human/uncertain"]).toBe(6);
  expect(analysis.rq2.agreement["local/no_run/content/human_nova"]).toMatchObject({total_pairs: 12, numeric_pairs: 0});
  expect(analysis.rq2.chapters[0].human).not.toHaveProperty("ownership");
});
