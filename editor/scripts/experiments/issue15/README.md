# Issue #15: 3-arm reproducible engineering pilot (synthetic, 60 sessions)

> **2026-11-15 design update:** PR #16 retains an opt-in **180-200-character submit range in the current code for NEW junhyun-review keyword-adoption-v2 sessions**, but the proposed **scarlet over-limit text feature has been removed**. The newer research design proposes **optional keywords, >=150 characters, no final length ceiling, voluntary revision and ownership measured both before and after the revision opportunity (T0/T1)**. This is **NOT YET IMPLEMENTED**; see [LENGTH_REVISION_UI_RFC.md](LENGTH_REVISION_UI_RFC.md). All 60-session A/B/C fixture outcomes below were generated under the original 120-200-character conditions and must not be relabeled as observations of either newer design. PR is unmerged.

**Research status:** DRAFT / scripted engineering fixtures only. This is NOT a human study, not independent CoAuthor–writer model interaction, and not independent four-dimension rubric ratings. Do not treat the generated numbers as evidence of rubric validity or psychological ownership.

## Pinned upstream

Base commit: `6e681cf08dbd810872dc1cf646932f1b28b52a63` (PR #13).
The implementation is explicitly grounded in:

- `server/backend/app/adoption.py::select_targets` and `editor/packages/editor-sdk/src/adoption.ts::adoptionTargets` — A selects at most five **accepted text-inserting AI suggestions** (not the first five requests), evenly distributed. V2 end boundary is the next stored request's `base_seq`, or final seq.
- `editor/packages/editor-sdk/src/replay.ts`, `schema.ts`, `hash.ts`, `types.ts` — ProseMirror step replay; `prov` marks, monotone seq, canonical JSON SHA256 event hashes.
- `editor/variants/junhyun-review/buttons.yaml` — `continue`, five candidate sentences, candidate text SHA256, newline-joined candidate-set hash.
- `editor/packages/editor-sdk/src/adoption.ts` — ordinal `adoption-v1` dimensions content, structure, expression, word; `uncertain` distinct from `not_applicable`. Ownership separate.
- `server/backend/app/routes/sessions.py` — **live submit permits only 120-200 characters**. The experimental 250-400-character C arm is OFFLINE; it cannot be submitted unchanged to current backend.

**B/C grouping is not implemented upstream.** Experimental policy `all-events-max5-contiguous-blocks-v0` partitions every request + event into at most five bounded chronological review blocks; it changes no existing app behavior.

## Experimental design

| Arm | Length | Sessions | Review |
| --- | --- | ---: | --- |
| A | 120-200 | 30 | current sampled acceptance episodes |
| B | **same exact** 30 A traces | 30 | at most 5 complete chronological review blocks |
| C | 250-400 | 30 | at most 5 complete chronological review blocks |

- 30 synthetic short + 30 synthetic long sessions; three comparison arms, 90 arm-sessions but **60 independent scripted traces at most**, not human participants.
- Seed `20261115`; short calls sampled uniformly from integer 3-4 (baseline 3 x 0.8-1.5); long calls 4-7 (baseline 5 x 0.8-1.5).
- 10 given fictional situations x 3 scripted writing variants; five *scripted* candidates per request; deterministic rejection, exact acceptance, edited acceptance and accept-then-delete.
- CoAuthor knows the intended final text in this *script*; not blind and not genuine model generation. Thus sample size does **not** create external validity.
- No simulated human ownership ratings and **no fabricated judge scores**. Missingness is recorded as NOT_MEASURED.

## Reproduction

From repo root with Python 3.11+:

```bash
python3 editor/scripts/experiments/issue15/generate.py editor/scripts/experiments/issue15/data
```

The script emits: `manifest.json`, `summary.json`, `index.csv`, `sessions.jsonl`, and `review_packets.jsonl`. Every event includes payload, seq, and SHA256; every document state includes text and JSON hash; A/B/C review packet starts/ends are explicit. The Python generator performs an independent, deterministic **text-level** step replay and checks every event hash. All content is fictional.

Then run the **real SDK** check in the exact upstream checkout:

```bash
cd editor
corepack pnpm install --frozen-lockfile
pnpm exec tsx scripts/experiments/issue15/validate_sdk.mts scripts/experiments/issue15/data/sessions.jsonl
```

This checks imported `replay()`, `editorSchema()`, `sha256Json()`, `eventContentHash()`, and `adoptionTargets()`. SDK parity is not claimed PASS until this second command has been independently run.

## Engineering results at default seed (Python text replay only)

| Diagnostic | A | B | C |
| --- | ---: | ---: | ---: |
| sessions | 30 | 30 (same as A) | 30 |
| simulated AI requests | 105 | 105 | 159 |
| reviewed acceptance anchors / represented requests | 80 | 105 | 159 |
| review units | 80 | 105 | 141 |
| all-event blocks cover entire history | N/A | PASS | PASS |
| text-level replay + event hashes | PASS | PASS | PASS |
| observed text range | 144-196 | 144-196 | 258-399 |
| independent four-item rubric rating reliability | NOT MEASURED | NOT MEASURED | NOT MEASURED |

A anchor/request ratio 80/105 is NOT fraction of raw event history available to reviewers; the selected acceptance episodes may show human edits until next request. This ratio is a **design-exposure proxy only**, not semantic coverage.

## Decision rule

**Do not alter the 120-200 limit on this evidence alone.** This fixture tests whether evidence packets and boundaries are operationally valid; it cannot show that C improves content/structure/expression/word coverage or inter-rater stability. That requires separately prompted writer and CoAuthor model calls, condition-blinded repeated evaluator calls, quote verification and human pilot data. With length and review strategy changed together, interpret A→B as review-policy comparison on identical logs; B→C as length comparison under equal grouping policy.

Related Issue: #15. Existing `adoption-v1` contract is not silently modified.

## Latest status: role-separated evaluation and external CoAuthor comparison

There are **two distinct 60-trace synthetic fixtures** in this draft branch:

1. The original **deterministic engineering fixture** generated by `generate.py` and summarized in this README (A/B/C: 105/105/159 requests; 80/105/141 review units).
2. A **separately executed stochastic role-policy fixture**, with 30 shared short A/B traces + 30 long C traces (A/B/C: 103/103/169 requests, 64/103/145 review units), heuristic coverage audit and **15 one-pass GPT-6 qualitative scores**. See [ROLE_SIMULATION_RESULTS.md](ROLE_SIMULATION_RESULTS.md) and the readable [role simulation sources](role_sim/). Neither fixture uses independent model API calls or human participants; the combined rows must **not** be represented as independent human samples.

A careful comparison with Lee, Liang & Yang's **CoAuthor** dataset, whose **418 English words/session** was an **observed mean** under **minimum 10 minutes of free English writing** (not an assigned target), is in [COAUTHOR_COMPARISON.md](COAUTHOR_COMPARISON.md). Its 11.8 self-initiated GPT-3 queries/session, 63 human writers, 1,445 sessions, and different research construct prevent using 418 English words as a fixed Korean-character target. The long C condition changes **both length and number of requests**, so the simulation does not isolate a causal length benefit.

## Complete local synthetic replay

With the repository's pinned editor and Backend dependencies already installed, use Python 3.11+, Node 24, pnpm, uv and `sha256sum`. From the repository root run:

```bash
bash editor/scripts/experiments/issue15/replay.sh
# Equivalent from editor/
pnpm issue15:replay
```

The runner uses only the local tools and synthetic inputs. It does not install dependencies, connect to an API or database, or call a model. Each run creates a private, Git-ignored `data/replay.<id>/` directory containing `engineering/`, `judge_sim/out/` and `role_sim/data/`. The two old direct output paths `judge_sim/out/` and `role_sim/data/` are ignored as well.

A successful run ends with `Issue #15 synthetic replay: PASS`. It checks 14 Judge protocol tests and 48 scripted ratings, regenerates both 60-session fixtures, validates each against SDK replay/hashes/selection and Backend selection, reproduces the saved 15 GPT labels, and checks five [unchanged expected SHA-256 values](role_sim/expected.sha256). The engineering summary must match [the pinned summary](summary.json). These outputs are synthetic research diagnostics.

The readable [Judge](judge_sim/) and [role simulation](role_sim/) source and fixture files are byte-identical to the corresponding members of the former archives at commit `51d4ce6`. The archived role runner used a copy of `generate.py`; the local runner imports that same source from this directory. See the [Chapter v2 research-condition proposal](ROLE_CONDITIONS_APPROVAL.md) for decisions awaiting approval.

## Deterministic artifact SHA256 (UTF-8 bytes)

At seed `20261115`, regenerated outputs must have these SHA256 values:

```
56f95057a45174a7895f5ffe2e4c36849c429ac84c90946dfc0a890cd7b4cbbc  sessions.jsonl
a2633d64da39e0d7261fa02d8daab03c05c14dd11db128b7b1b6f6f64fc6da9a  review_packets.jsonl
07679d01041dfbcd5fe0ffcd70a097540a21c264f843e2aa04934cdf0cb6c641  index.csv
ac8de9a829425e281e668cf5ad2ecc3a874b1a07400b64d6b409b8fcf1f50e78  manifest.json
1c5425b4bc5d3c2113c4d48454d78c5227f2bb79c47db1979c7ef834d64f5417  summary.json
```

Exactly 60 session JSONL records and 439 review packet JSONL records. These hashes are for **scripted fixtures**, not empirical study observations.
