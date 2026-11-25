import { afterEach, describe, expect, it, vi } from "vitest";
import { mockRequest } from "../src/mock";
import { roundedSurveyPercent, unifiedReasonAnswer, validUnifiedPayload } from "../src/unified-survey";

const pre = {self_pct:70, ownership:4, reason:"", reason_tags:["idea_topic_self"]};
const copyright = {registration_guess:"partial", ai_pct:55, coauthor:2};
afterEach(() => vi.unstubAllEnvs());

describe("proposed versioned shared instrument", () => {
  it.each([[72,70],[73,75],[88,90],[99,100],[0,0],[100,100],[101,null],[-1,null],[1.1,null],["",null],[null,null]])("normalizes %s only inside the whole-number range", (input, expected) => {
    expect(roundedSurveyPercent(input)).toBe(expected);
  });
  it("requires exact step, ownership, and tagged reasons", () => {
    expect(validUnifiedPayload("pre", pre, false)).toBe(true);
    expect(validUnifiedPayload("pre", {...pre,...copyright}, true)).toBe(true);
    for (const invalid of [{self_pct:72}, {ownership:null}, {ownership:6}, {reason_tags:[]}, {reason_tags:["wrote_most"]},
      {reason_tags:["other"]}, {reason_other:"irrelevant"}, {author_claim:"yes"}, {reason_tags:["idea_topic_self","idea_topic_self"]}]) {
      expect(validUnifiedPayload("pre", {...pre,...invalid}, false)).toBe(false);
    }
    expect(validUnifiedPayload("pre", {...pre,reason_tags:["other"],reason_other:"   "}, false)).toBe(false);
    expect(validUnifiedPayload("pre", {...pre,reason_tags:["other"],reason_other:"합성"}, false)).toBe(true);
    expect(validUnifiedPayload("pre", {...pre,...copyright,ai_pct:54}, true)).toBe(false);
    expect(unifiedReasonAnswer({tags:["idea_topic_self"],other:"discarded",note:"  합성  "})).toEqual({reason_tags:["idea_topic_self"],reason:"합성"});
  });
  it("does not accept reported change or any copyright-only item for the Chapter instrument", () => {
    const post = {new_pct:90, ownership:2, reason:"", reason_tags:["other"], reason_other:"합성", liked:"", disliked:""};
    expect(validUnifiedPayload("post",post,false)).toBe(true);
    expect(validUnifiedPayload("post",{...post,changed:false},false)).toBe(false);
    expect(validUnifiedPayload("post",{...post,self_quadrant:"aligned_low"},false)).toBe(false);
    expect(validUnifiedPayload("post",{...post,...copyright,self_quadrant:"aligned_low",solo_difference:4},true)).toBe(true);
  });
  it("stamps eligible sessions at creation; an existing v9 and an earlier version retain their instrument",async () => {
    const create = async (version: string) => (await mockRequest("POST","/sessions",
      {variant:"rubric-copyright",topic:"합성",results_ui_version:version}) as {session_id:string}).session_id;
    const old = await create("rubric-copyright-results-v9");
    vi.stubEnv("NODE_ENV","development");
    vi.stubEnv("NEXT_PUBLIC_UNIFIED_SURVEY_PREVIEW","1");
    const early = await create("rubric-copyright-results-v8");
    const current = await create("rubric-copyright-results-v9");
    expect(await mockRequest("GET",`/sessions/${current}`,undefined)).toHaveProperty("survey_version","common-authorship-v1");
    await expect(mockRequest("POST",`/sessions/${current}/reopen`,{via:"browser"},"study")).rejects.toMatchObject({status:403,code:"reopen_disabled"});
    for (const sid of [old,early]) {
      expect(await mockRequest("GET",`/sessions/${sid}`,undefined)).not.toHaveProperty("survey_version");
      await expect(mockRequest("POST",`/sessions/${sid}/survey/unified/pre`,pre)).rejects.toMatchObject({status:404});
    }
    vi.stubEnv("NODE_ENV","production");
    const production = await create("rubric-copyright-results-v9");
    expect(await mockRequest("GET",`/sessions/${production}`,undefined)).not.toHaveProperty("survey_version");
  });
});
