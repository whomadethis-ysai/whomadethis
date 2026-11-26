/**
 * The approved consent table (src/consent.ts) against the text files it names
 * (contract/consent/<version>.txt at the repo root). The server checks its own copy
 * (server/backend/app/consent_version.py) against the same files in tests/test_consent_texts.py.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPROVED_CONSENTS, CONSENT_DRAFT_MARKER, isApprovedConsentHash, parseStudyConsent } from "../src/consent";
import { sha256Text } from "../src/hash";

const DIR = new URL("../../../../contract/consent/", import.meta.url);

describe("approved consent texts", () => {
  const files = readdirSync(DIR).filter((name) => name.endsWith(".txt")).sort();
  const versionOf = (name: string) => name.slice(0, -".txt".length);

  it("names only existing consent files", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const version of Object.keys(APPROVED_CONSENTS)) expect(files).toContain(`${version}.txt`);
  });

  it("holds the sha256Text of each approved file and nothing for a draft", () => {
    for (const name of files) {
      const version = versionOf(name);
      const bytes = readFileSync(new URL(name, DIR));
      const text = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
      expect(sha256Text(text)).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(text.includes("\r"), `${name} has CR line endings`).toBe(false);
      expect(text.startsWith("﻿"), `${name} starts with a BOM`).toBe(false);
      if (text.startsWith(CONSENT_DRAFT_MARKER)) {
        expect(Object.hasOwn(APPROVED_CONSENTS, version), `${name} is still a draft: no APPROVED_CONSENTS entry`).toBe(false);
        expect(isApprovedConsentHash(version, sha256Text(text))).toBe(false);
        continue;
      }
      expect(text.endsWith("\n") && !text.endsWith("\n\n"), name).toBe(true);
      expect(parseStudyConsent(text), `${name} cannot be displayed by the onboarding UI`).not.toBeNull();
      expect(APPROVED_CONSENTS[version], `${name} is approved wording: add its hash here and on the server`).toBe(sha256Text(text));
      expect(isApprovedConsentHash(version, sha256Text(text))).toBe(true);
      const altered = text.replace(/[^\s](?=\n$)/u, "!");
      expect(parseStudyConsent(altered)).not.toBeNull();
      expect(isApprovedConsentHash(version, sha256Text(altered))).toBe(false);
    }
  });

  it("refuses unknown versions and other texts", () => {
    expect(isApprovedConsentHash("study-consent-v9", "a".repeat(64))).toBe(false);
    expect(isApprovedConsentHash("study-consent-v1", "a".repeat(64))).toBe(false);
    expect(isApprovedConsentHash("toString", "a".repeat(64))).toBe(false);
  });
});

const clean = "연구 활동 안내\n\n## 자세한 연구 안내\n자료 처리 안내\n\n## 동의 확인\n동의합니다.";

describe("study consent UI format", () => {
  it("renders the required sections, accepting zero or one final LF", () => {
    const expected = {summary:"연구 활동 안내", detailsTitle:"자세한 연구 안내", details:"자료 처리 안내", label:"동의합니다."};
    expect(parseStudyConsent(clean)).toEqual(expected);
    expect(parseStudyConsent(clean + "\n")).toEqual(expected);
  });
  it.each([
    ["CRLF", clean.replaceAll("\n", "\r\n")],
    ["BOM", "\uFEFF" + clean],
    ["missing details heading", clean.replace("## 자세한 연구 안내", "자세한 안내")],
    ["missing agreement heading", clean.replace("## 동의 확인", "동의 확인")],
    ["duplicate details heading", "## 자세한 연구 안내\n" + clean],
    ["duplicate agreement heading", "## 동의 확인\n" + clean],
    ["blank before agreement", clean.replace("확인\n", "확인\n\n")],
    ["blank after agreement", clean + "\n\n"],
    ["missing agreement text", clean.replace("동의합니다.", "")],
    ["extra content", clean + "\n별도 안내"],
    ["unresolved placeholder", clean.replace("자료 처리 안내", "[보존 기간]")],
    ["draft marker", CONSENT_DRAFT_MARKER + "\n\n" + clean],
  ])("rejects %s", (_, text) => { expect(parseStudyConsent(text)).toBeNull(); });
});
