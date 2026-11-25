/**
 * The approved consent table (src/consent.ts) against the text files it names
 * (contract/consent/<version>.txt at the repo root). The server checks its own copy
 * (server/backend/app/consent_version.py) against the same files in tests/test_consent_texts.py.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPROVED_CONSENTS, CONSENT_DRAFT_MARKER, isApprovedConsentHash } from "../src/consent";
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
      const text = readFileSync(new URL(name, DIR), "utf8");
      expect(text.includes("\r"), `${name} has CR line endings`).toBe(false);
      expect(text.startsWith("﻿"), `${name} starts with a BOM`).toBe(false);
      if (text.startsWith(CONSENT_DRAFT_MARKER)) {
        expect(Object.hasOwn(APPROVED_CONSENTS, version), `${name} is still a draft: no APPROVED_CONSENTS entry`).toBe(false);
        expect(isApprovedConsentHash(version, sha256Text(text))).toBe(false);
        continue;
      }
      expect(APPROVED_CONSENTS[version], `${name} is approved wording: add its hash here and on the server`).toBe(sha256Text(text));
      expect(isApprovedConsentHash(version, sha256Text(text))).toBe(true);
    }
  });

  it("refuses unknown versions and other texts", () => {
    expect(isApprovedConsentHash("study-consent-v9", "a".repeat(64))).toBe(false);
    expect(isApprovedConsentHash("study-consent-v1", "a".repeat(64))).toBe(false);
    expect(isApprovedConsentHash("toString", "a".repeat(64))).toBe(false);
  });
});
