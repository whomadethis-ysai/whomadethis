// Unit test for the CloudFront function (server SPEC 4.4).
// Run from server/infra: node --test modules/cowrite-env/tests/rewrite-index.test.mjs (CI: check.yml "infra" job)
// The function file is plain CloudFront JS (no exports), so it is loaded as text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../functions/rewrite-index.js", import.meta.url), "utf8");
const handler = new Function(`${source}\nreturn handler;`)();

const request = (uri, querystring = {}) => ({ request: { uri, querystring, headers: {} } });

test("a folder path gets index.html", () => {
  assert.equal(handler(request("/v/seung-wmt/")).uri, "/v/seung-wmt/index.html");
  assert.equal(handler(request("/v/_template/write/")).uri, "/v/_template/write/index.html");
});

test("a file path is left alone", () => {
  assert.equal(handler(request("/v/seung-wmt/_next/static/chunks/app.js")).uri, "/v/seung-wmt/_next/static/chunks/app.js");
  assert.equal(handler(request("/v/seung-wmt/404.html")).uri, "/v/seung-wmt/404.html");
});

test("a path without an extension redirects to the slash path", () => {
  const res = handler(request("/v/seung-wmt"));
  assert.equal(res.statusCode, 301);
  assert.equal(res.headers.location.value, "/v/seung-wmt/");
});

test("the redirect keeps the query string", () => {
  const res = handler(request("/v/seung-wmt", { sid: { value: "abc" }, debug: { value: "" } }));
  assert.equal(res.statusCode, 301);
  assert.equal(res.headers.location.value, "/v/seung-wmt/?sid=abc&debug");
});

test("preview builds under /p/ get the same treatment (editor SPEC 8.7)", () => {
  assert.equal(handler(request("/p/seung-wmt/try-tab/")).uri, "/p/seung-wmt/try-tab/index.html");
  assert.equal(handler(request("/p/seung-wmt/try-tab/_next/static/a.js")).uri, "/p/seung-wmt/try-tab/_next/static/a.js");
  const res = handler(request("/p/seung-wmt/try-tab", { sid: { value: "abc" } }));
  assert.equal(res.statusCode, 301);
  assert.equal(res.headers.location.value, "/p/seung-wmt/try-tab/?sid=abc");
});

test("the study onboarding at /onboarding/ gets the same treatment", () => {
  assert.equal(handler(request("/onboarding/")).uri, "/onboarding/index.html");
  assert.equal(handler(request("/onboarding/_next/static/a.js")).uri, "/onboarding/_next/static/a.js");
  const res = handler(request("/onboarding", { stage: { value: "tutorial" } }));
  assert.equal(res.statusCode, 301);
  assert.equal(res.headers.location.value, "/onboarding/?stage=tutorial");
});
