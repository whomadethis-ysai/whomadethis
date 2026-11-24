/**
 * Review protocols as one table (same as server/backend/app/protocols.py; both are checked
 * against test/fixtures/protocols.json). Everything is decided from what the session stored:
 * `review_enabled`, the keyword seed's protocol and `submit_min_chars`/`submit_max_chars`.
 */
import { SUBMIT_MAX_CHARS, SUBMIT_MIN_CHARS, type ResultsLock } from "./types";

/** One allowed `submit_min_chars`/`submit_max_chars` pair at creation. null = not sent (120/200 applies). */
export interface SubmitPolicy {
  readonly min_chars: number | null;
  readonly max_chars: number | null;
  /** null = any variant. */
  readonly variants: readonly string[] | null;
}

export interface Protocol {
  readonly id: string;
  /** Which review runs after PRE, before results. */
  readonly review_kind: "adoption" | "chapter";
  readonly selection_policy: "accepted-even-v1" | "accepted-episode-v2" | null;
  readonly submit_policies: readonly SubmitPolicy[];
  readonly creatable: boolean;
  /** The server checks the document shape on submit (Chapter: paragraphs of plain text). */
  readonly document_check: boolean;
}

const LEGACY: SubmitPolicy = { min_chars: null, max_chars: null, variants: null };
const JR = ["junhyun-review"] as const;
/**
 * The copyright-rubric variants: one list for every place that special-cases them (same as the
 * server's `protocols.COPYRIGHT_VARIANTS`). seungwoo-rubric-copyright was the preview of a copy of
 * rubric-copyright with its own survey items and results screen; that screen is rubric-copyright
 * results v9 now. Both names stay: their sessions are data.
 */
export const COPYRIGHT_VARIANTS = ["rubric-copyright", "seungwoo-rubric-copyright"] as const;
export type CopyrightVariant = (typeof COPYRIGHT_VARIANTS)[number];
export function isCopyrightVariant(variant: unknown): variant is CopyrightVariant {
  return (COPYRIGHT_VARIANTS as readonly unknown[]).includes(variant);
}
/**
 * Sessions without a keyword seed: the 120–200 default (nothing stored), or the copyright variants'
 * longer 120–700 text (stored, so earlier rubric-copyright sessions keep 120–200). Same as the
 * server's NO_SEED_SUBMIT.
 */
export const NO_SEED_SUBMIT: readonly SubmitPolicy[] = [LEGACY, { min_chars: 120, max_chars: 700, variants: COPYRIGHT_VARIANTS }];

export const PROTOCOLS = {
  "keyword-adoption-v1": {
    id: "keyword-adoption-v1", review_kind: "adoption", selection_policy: "accepted-even-v1",
    submit_policies: [LEGACY], creatable: true, document_check: false,
  },
  "keyword-adoption-v2": {
    id: "keyword-adoption-v2", review_kind: "adoption", selection_policy: "accepted-episode-v2",
    submit_policies: [LEGACY, { min_chars: 180, max_chars: null, variants: JR }], creatable: true, document_check: false,
  },
  "keyword-chapter-v1": {
    id: "keyword-chapter-v1", review_kind: "chapter", selection_policy: null,
    submit_policies: [{ min_chars: 400, max_chars: 700, variants: JR }], creatable: true, document_check: true,
  },
  "keyword-chapter-v2": {
    id: "keyword-chapter-v2", review_kind: "chapter", selection_policy: null,
    submit_policies: [{ min_chars: 400, max_chars: 700, variants: JR }], creatable: true, document_check: true,
  },
} as const satisfies Record<string, Protocol>;

export type ProtocolId = keyof typeof PROTOCOLS;

/** The results lock each review kind sets until it is complete (server app/reveal.py LOCK_OF). */
export const RESULTS_LOCK: Record<Protocol["review_kind"], ResultsLock> = { adoption: "adoption_review", chapter: "chapter_review" };

export function isProtocolId(value: unknown): value is ProtocolId {
  return typeof value === "string" && Object.hasOwn(PROTOCOLS, value);
}

/** The seed's protocol; null without a seed. An unknown id throws (never treated as a normal session). */
export function protocolOf(seed: { protocol: string } | null | undefined): Protocol | null {
  if (!seed) return null;
  if (!isProtocolId(seed.protocol)) throw new Error(`unknown keyword protocol: ${String(seed.protocol)}`);
  return PROTOCOLS[seed.protocol];
}

/** Submittable length: the session's stored fields first, else 120-200. */
export function submitRange(session: { submit_min_chars?: number; submit_max_chars?: number }): { min: number; max: number } {
  return { min: session.submit_min_chars ?? SUBMIT_MIN_CHARS, max: session.submit_max_chars ?? SUBMIT_MAX_CHARS };
}

/**
 * none: no review. baseline-v1: a human baseline is frozen first, review after reveal.
 * keyword: a keyword seed, review before reveal (the protocol says which).
 */
export type ReviewMode = "none" | "baseline-v1" | "keyword";
export function reviewMode(state: { reviewEnabled: boolean; seed: unknown }): ReviewMode {
  if (!state.reviewEnabled) return "none";
  return state.seed ? "keyword" : "baseline-v1";
}

/** AI and submit wait until the human baseline is frozen (baseline-v1 only). */
export function baselineMissing(state: { reviewEnabled: boolean; seed: unknown; baseline: unknown }): boolean {
  return reviewMode(state) === "baseline-v1" && !state.baseline;
}

/**
 * Session creation rules (mock mode; the server has the same). Fields are compared as sent:
 * an absent field matches null in the table, an explicit null does not.
 */
export function creationAllowed(body: { variant?: unknown; review_enabled?: unknown; keyword_seed?: unknown; submit_min_chars?: unknown; submit_max_chars?: unknown }): boolean {
  const seed = body.keyword_seed as { protocol?: unknown } | null | undefined;
  if (seed != null && body.review_enabled !== true) return false;
  let policies: readonly SubmitPolicy[] = NO_SEED_SUBMIT;
  if (seed != null) {
    if (!isProtocolId(seed.protocol)) return false;
    const protocol: Protocol = PROTOCOLS[seed.protocol];
    if (!protocol.creatable) return false;
    policies = protocol.submit_policies;
  }
  const same = (want: number | null, got: unknown) => (want === null ? got === undefined : got === want);
  return policies.some((p) => same(p.min_chars, body.submit_min_chars) && same(p.max_chars, body.submit_max_chars)
    && (p.variants === null || p.variants.includes(String(body.variant))));
}

/**
 * A Chapter session (paragraph check before submit): the seed's protocol when known, else the
 * stored 400-700 range, which the server allows only for Chapter protocols.
 */
export function isChapterSession(
  session: { submit_min_chars?: number; submit_max_chars?: number },
  seed: { protocol: string } | null | undefined,
): boolean {
  if (seed && isProtocolId(seed.protocol)) return PROTOCOLS[seed.protocol].review_kind === "chapter";
  const { min, max } = submitRange(session);
  return min === 400 && max === 700;
}
