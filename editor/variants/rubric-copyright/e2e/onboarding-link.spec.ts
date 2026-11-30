import { expect, test } from "@playwright/test";

// The 대화형 Topic sends a participant without consent or with another chosen method to the shared
// onboarding (/onboarding/, editor/apps/onboarding). A preview build has no onboarding to link to.
for (const code of ["consent_required", "variant_not_allowed"] as const) {
  for (const [url, href] of [
    ["http://localhost:3017/v/chat/", "/onboarding/"],
    ["http://localhost:3019/p/rubric-copyright/onboarding-review/", null],
  ] as const) {
    test(`대화형 Topic ${code} → 온보딩 (${new URL(url).port})`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.route("**/__onboarding_test__/api/v1/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname.split("/api/v1")[1];
        if ((await request.headerValue("authorization")) !== "Bearer synthetic-onboarding") {
          return route.fulfill({ status: 401, json: { error: { code: "unauthorized" } } });
        }
        if (path === "/me") return route.fulfill({ json: { member_id: "fixture-user1" } });
        if (path === "/sessions" && request.method() === "POST") {
          return route.fulfill({ status: 403, json: { error: { code, details: {
            rule: code === "consent_required" ? "consent_missing" : "onboarding_variant_mismatch",
          } } } });
        }
        errors.push(`${request.method()} ${path} unexpected`);
        return route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
      });
      await page.goto(url);
      await page.getByLabel("토큰", { exact: true }).pressSequentially("synthetic-onboarding");
      await page.getByRole("button", { name: "들어가기" }).click();
      await page.getByLabel("주제", { exact: true }).fill("합성 Topic");
      await page.getByRole("button", { name: "쓰기 시작" }).click();
      if (href) await expect(page.getByRole("link", { name: "연구 참여 안내로 이동" })).toHaveAttribute("href", href);
      else await expect(page.getByText("이 미리보기에는 연구 참여 안내가 연결되어 있지 않아요.")).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
}

// Contract 2.31.0: one writing at a time in the study. A refused start links to the unfinished
// session's own editor (it may be the other method) and not to the onboarding.
test("대화형 Topic session_in_progress → 쓰던 글 이어 쓰기 (3017)", async ({ page }) => {
  await page.route("**/__onboarding_test__/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split("/api/v1")[1];
    if (path === "/me") return route.fulfill({ json: { member_id: "fixture-user1" } });
    if (path === "/sessions" && request.method() === "POST") {
      return route.fulfill({ status: 409, json: { error: { code: "session_in_progress", details: {
        session_id: "11111111-2222-3333-4444-555555555555", variant: "junhyun-review", status: "pre_done",
      } } } });
    }
    return route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
  });
  await page.goto("http://localhost:3017/v/chat/");
  await page.getByLabel("토큰", { exact: true }).pressSequentially("synthetic-onboarding");
  await page.getByRole("button", { name: "들어가기" }).click();
  await page.getByLabel("주제", { exact: true }).fill("합성 Topic");
  await page.getByRole("button", { name: "쓰기 시작" }).click();
  await expect(page.getByText("쓰던 글이 있어요. 그 글을 사후 평가까지 마친 뒤 새 글을 시작할 수 있어요.").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "쓰던 글 이어 쓰기" }))
    .toHaveAttribute("href", "/v/continue/?sid=11111111-2222-3333-4444-555555555555");
  await expect(page.getByRole("link", { name: "연구 참여 안내로 이동" })).toHaveCount(0);
});

// Before starting a writing the participant can go back and pick the other method (rehearsal
// 2026-11-30); a preview build has no onboarding, so no such button.
test("대화형 Topic → 글쓰기 방식 다시 고르기", async ({ page }) => {
  await page.route("**/__onboarding_test__/api/v1/**", (route) =>
    new URL(route.request().url()).pathname.endsWith("/me")
      ? route.fulfill({ json: { member_id: "fixture-user1" } })
      : route.fulfill({ status: 404, json: { error: { code: "not_found" } } }));
  await page.route("**/onboarding/", (route) => route.fulfill({ body: "<title>Onboarding</title>" }));
  for (const [url, shown] of [["http://localhost:3019/p/rubric-copyright/onboarding-review/", false], ["http://localhost:3017/v/chat/", true]] as const) {
    await page.goto(url);
    await page.getByLabel("토큰", { exact: true }).pressSequentially("synthetic-onboarding");
    await page.getByRole("button", { name: "들어가기" }).click();
    await expect(page.getByLabel("주제", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "글쓰기 방식 다시 고르기" })).toHaveCount(shown ? 1 : 0);
  }
  await page.getByRole("button", { name: "글쓰기 방식 다시 고르기" }).click();
  await expect(page).toHaveURL("http://localhost:3017/onboarding/");
});
