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
    const response = {chapter_id: "C01", rubric_version: "chapter-contribution-v1", ratings: {content: "3", structure: "uncertain",
      expression: "2", word: "not_applicable"}, ownership: 4};
    write("chapter_reviews.json", [{response: JSON.stringify(response), response_sha256: sha256Json(response)}]);
  }
  rows("m1", "s1", "A", "a", 60);
  rows("m1", "repeat", "A", "b", 90);
  rows("m2", "s2", "A", "a", 50);
  rows("m3", "s3", "B", "a", 70);
  rows("m4", "s4", "B", "a", 70);
  rows("m5", "s5", "B", "a");
  files.set("m5/s5/surveys.json", JSON.stringify({pre: {self_pct: 50}, post: {new_pct: null}}));
  const analysis = analyzeJudgeStudy(files);
  expect(analysis.rq1.local).toMatchObject({A: {total: 2, paired: 2, mean_delta: 5},
    B: {total: 3, paired: 2, missing: 1, pre_completed: 3, post_completed: 2, mean_delta: 20}, difference_of_mean_deltas: 15});
  expect(analysis.rq1.local.approximate_95_interval).toHaveLength(2);
  expect(analysis.rq1.local.claim_yes.difference_of_mean_deltas).toBe(0);
  expect(analysis.rq2.score_status_counts["local/unpublished/structure/human/uncertain"]).toBe(6);
  expect(analysis.rq2.agreement["local/unpublished/content/human_nova"]).toMatchObject({total_pairs: 12, numeric_pairs: 0});
  expect(analysis.rq2.chapters[0].human).not.toHaveProperty("ownership");
});

it("keeps unavailable acknowledgements separate after a later result is published", () => {
  const base = "m/s/";
  const uiVersion = "junhyun-review-replay-judge-ordinal-v2";
  const manifest = {manifest_sha256:"manifest", evidence_sha256:"evidence", manifest:{chapters:[{chapter_id:"C01"}]}};
  const facts = {metrics:null, manifest_sha256:"manifest", evidence_sha256:"evidence",
    results_ui_version:uiVersion, chapter_responses:[]};
  const shown = {arm:"B", status:"unavailable"};
  const receipt = {...shown, confirmed_at:"2026-11-22T00:00:00Z",
    display_sha256:sha256Json({...shown, facts_sha256:sha256Json(facts)})};
  const projection = {mode:"bedrock", manifest_sha256:"manifest", evidence_sha256:"evidence",
    final_doc_sha256:"document", chapters:[{chapter_id:"C01", calls:[]}]};
  const files = new Map<string, string>(Object.entries({
    "meta.json": {member_id:"m",session_id:"s",created_at:"2026-11-21",judge_arm:"B",
      judge_disclosure_version:"chapter-judge-disclosure-v3",judge_disclosure_scope:"local",
      results_ui_version:uiVersion,final_doc_sha256:"document"},
    "surveys.json": {pre:{self_pct:50},post:{new_pct:50}},
    "chapter_manifest.json": manifest,
    "judge_disclosure.json": {EXPOSURE:receipt},
  }).map(([name,value])=>[base+name,JSON.stringify(value)]));
  expect(analyzeJudgeStudy(files).rq1.local.B).toMatchObject({paired:1, unavailable_exposed:1, exposed:0});
  files.set(base+"judge_disclosure.json",JSON.stringify({EXPOSURE:receipt, RESULT:{
    projection:JSON.stringify(projection),projection_sha256:sha256Json(projection),
  }}));
  const result=analyzeJudgeStudy(files);
  expect(result.participant_sessions[0].exposure).toMatchObject({mode:"unavailable", planned_slots:0});
  expect(result.rq1.local.B).toMatchObject({paired:1, unavailable_exposed:1, real_panels_confirmed:0, exposed:0});
  expect(result.rq2.chapters[0].execution_mode).toBe("bedrock");
  expect(result.sessions_by_scope.local.B).toMatchObject({
    assigned: 1, published: 1, unavailable_exposed: 1, real_scores_exposed: 0, post_completed: 1,
  });
});

it.each([["bedrock", "uncertain", 0], ["bedrock", "4", 1], ["mock", "uncertain", 0], ["mock", "4", 1]])(
  "separates %s panel confirmation from numeric score exposure (%s)", (mode, score, exposed) => {
    const base = "m/s/";
    const ui = "junhyun-review-replay-judge-ordinal-v2";
    const manifest = {manifest_sha256:"manifest", evidence_sha256:"evidence", manifest:{chapters:[{chapter_id:"C01"}]}};
    const ratings = {content:score, structure:"uncertain", expression:"not_applicable", word:"uncertain"};
    const calls = ["nova", "deepseek"].flatMap(model_key => [1, 2].map(repeat_index =>
      ({model_key, repeat_index, status:"succeeded", judgment:{ratings, rubric_version:"chapter-contribution-v1"}})));
    const projection = {mode, manifest_sha256:"manifest", evidence_sha256:"evidence",
      final_doc_sha256:"document", chapters:[{chapter_id:"C01", calls}]};
    const shown = {arm:"B", status:"available", presentation:"ordinal-v2", is_demo:mode === "mock",
      chapters:[{chapter_id:"C01", calls:calls.map(({status, judgment}) => ({status, ratings:judgment.ratings}))}]};
    const facts = {metrics:null, manifest_sha256:"manifest", evidence_sha256:"evidence",
      results_ui_version:ui, chapter_responses:[]};
    const receipt = {...shown, display_sha256:sha256Json({...shown, facts_sha256:sha256Json(facts)})};
    const files = new Map(Object.entries({
      "meta.json": {member_id:"m",session_id:"s",created_at:"2026-11-21",judge_arm:"B",
        judge_disclosure_version:"chapter-judge-disclosure-v3",judge_disclosure_scope:"local",
        results_ui_version:ui,final_doc_sha256:"document"},
      "chapter_manifest.json": manifest,
      "judge_disclosure.json": {EXPOSURE:receipt, RESULT:{projection:JSON.stringify(projection), projection_sha256:sha256Json(projection)}},
    }).map(([name,value])=>[base+name,JSON.stringify(value)]));
    const {participant_sessions, rq1} = analyzeJudgeStudy(files);
    expect(participant_sessions[0].exposure).toMatchObject({judged_slots:4, numeric_slots:4 * exposed});
    expect(rq1.local.B).toMatchObject({
      exposed: mode === "bedrock" ? exposed : 0,
      real_panels_confirmed: Number(mode === "bedrock"),
      mock_scores_exposed: mode === "mock" ? exposed : 0,
      mock_exposed: Number(mode === "mock"),
    });
  },
);

it("counts -judge-ab-v7 (automatic Judge wait, contract 2.28.0) as its own cohort beside v6", () => {
  const scope = "chapter-judge-disclosure-ab-v4#study#main";
  const files = new Map<string, string>();
  function rows(session: string, ui: string, when: string, post: number, wait?: unknown) {
    const base = "m1/" + session + "/";
    const write = (name: string, value: unknown) => files.set(base + name, JSON.stringify(value));
    write("meta.json", { member_id: "m1", session_id: session, created_at: when, judge_arm: "A", results_ui_version: ui,
      judge_disclosure_version: "chapter-judge-disclosure-ab-v4", judge_disclosure_scope: scope });
    write("judge_disclosure.json", wait ? { WAIT: wait } : {});
    write("surveys.json", { pre: { self_pct: 50, author_claim: "yes", reason: "PRE" }, post: { new_pct: post, author_claim: "no", reason: "POST" } });
    write("chapter_manifest.json", { manifest: { chapters: [{ chapter_id: "C01" }] } });
    const response = { chapter_id: "C01", rubric_version: "chapter-contribution-ownership-inverse-v2", ratings: { content: "3", structure: "3",
      expression: "2", word: "1" }, ownership: 2 };
    write("chapter_reviews.json", [{ response: JSON.stringify(response), response_sha256: sha256Json(response) }]);
  }
  rows("v6", "junhyun-review-pilot-chapter-judge-ab-v6", "a", 60);
  rows("v7", "junhyun-review-pilot-chapter-judge-ab-v7", "b", 70,
    { first_status: "waiting", wait_started_at: "t0", wait_ended_at: "t1", end_status: "closed", close_reason: "deadline" });
  const { rq1 } = analyzeJudgeStudy(files);
  expect(Object.keys(rq1).sort()).toEqual([scope + "#independent-post-v6", scope + "#independent-post-v7-wait"]);
  expect(rq1[scope + "#independent-post-v6"].A).toMatchObject({ total: 1, mean_delta: 10 });
  expect(rq1[scope + "#independent-post-v7-wait"].A).toMatchObject({ total: 1, mean_delta: 20 });
});
