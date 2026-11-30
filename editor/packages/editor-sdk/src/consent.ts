/**
 * The approved study consent texts (contract 2.26.0): consent version -> SHA-256 of the exact
 * bytes of contract/consent/<version>.txt at the repo root, the one source of the text. Same table
 * as the server's app/consent_version.py APPROVED_CONSENTS; test/consent.test.ts (and the
 * server's tests/test_consent_texts.py) compare it with the files. A file that still starts with
 * CONSENT_DRAFT_MARKER is a placeholder and has no entry. Add the hash to both tables in the same
 * commit that puts the approved wording in the file; never edit an approved file afterwards (new
 * wording gets a new version id).
 *
 * Screens show the file's text unchanged and send `sha256Text(text)` as `consent_text_sha256`.
 * In the study the server stores only these versions with these hashes (400 invalid_request,
 * details.rule consent_not_approved / consent_text_mismatch); elsewhere any well-formed pair. The
 * mock does not check this table.
 */
export const APPROVED_CONSENTS: Readonly<Record<string, string>> = Object.freeze({
  "study-consent-v1": "2ca9434575bb8ffb012167faa0d3df31a49e93f4eeac1027ab7897425cfa047b",
  "study-consent-v2": "76e2eb8e14af505dce6770eda71178e7b7a41b190b1ca16461f24cf3edb0ec30",
  "study-consent-v3": "fc05767e959c0ef98cdcd042ff3c0bc40bfb4e966576230fa523adae1a4f9592",
  "study-consent-v4": "48172877c1ec723bcfecf980e1fdc5ab3a2bdc4fa83227f6fb957bb41cc09779",
});

/** First line of a consent file that is still a placeholder (server DRAFT_MARKER); never approved. */
export const CONSENT_DRAFT_MARKER = "초안 — 승인 전 문구";

/** True when `text` is the approved text of `version` (its sha256Text is in APPROVED_CONSENTS). */
export function isApprovedConsentHash(version: string, textSha256: string): boolean {
  return Object.hasOwn(APPROVED_CONSENTS, version) && APPROVED_CONSENTS[version] === textSha256;
}

/**
 * Approved UI format: BOM-free UTF-8, LF only. Each reserved heading occurs once, is
 * separated from the previous section by a blank line, and the agreement is last.
 * The agreement heading is followed by one line, with zero or one trailing LF.
 * Brackets are reserved for unresolved placeholders. A draft marker is never allowed.
 */
export function parseStudyConsent(text: string) {
  if (/[\r\uFEFF\uFFFD\[\]]/.test(text) || text.includes(CONSENT_DRAFT_MARKER)) return null;
  const summaryHeading = "## 자세한 연구 안내";
  const agreementHeading = "## 동의 확인";
  const lines = text.split("\n");
  if ([summaryHeading, agreementHeading].some(heading => lines.filter(line => line === heading).length !== 1)) return null;
  const match = /^([\s\S]+?)\n\n## (자세한 연구 안내)\n([\s\S]+?)\n\n## 동의 확인\n([^\n]+)\n?$/.exec(text);
  if (!match || match[0] !== text || !match[1].trim() || !match[3].trim() || !match[4].trim()) return null;
  return { summary: match[1], detailsTitle: match[2], details: match[3], label: match[4] };
}
