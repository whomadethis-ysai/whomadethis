# Issue #15 — A/B/C role-separated behavioral simulation (2026-11-15)

> **Status: completed scripted behavioral simulation, not completed independent LLM/human experiment.** Independent model API calls = 0. GPT-6 read and judged 15 arm-hidden packets once in the same conversation that designed the study; this is not a blind *independent* judge or a repeat reliability test. The 3 additional judges are rule-based classifiers.

## Inputs and reproducibility

- Pinned real source: `main@6e681cf08dbd810872dc1cf646932f1b28b52a63`, existing PR #13; issue #15, PR #16 (draft).
- The exact role agent, rater scripts, README, and 15 manual-judge input cases are stored in **`role_sim_source_bundle.b64`**. To inspect readable source: `python3 editor/scripts/experiments/issue15/unpack_role_sim.py` (SHA256 checked, safe member whitelist, extracts to `role_sim/`).
- Seed `20261115`; Python 3.11+ standard library; no network or paid model credentials.
- Run:
  ```bash
  python3 editor/scripts/experiments/issue15/unpack_role_sim.py
  python3 editor/scripts/experiments/issue15/role_sim/simulate_roles.py
  python3 editor/scripts/experiments/issue15/role_sim/score_evidence.py
  python3 editor/scripts/experiments/issue15/role_sim/manual_judge.py
  python3 editor/scripts/experiments/issue15/role_sim/integrity_audit.py
  ```
- The accompanying `.github/workflows/issue15-synthetic-replay.yml` regenerates all data, checks exact UTF-8 SHA256 hashes, validates the original editor SDK's ProseMirror `replay()`, `adoptionTargets()`, and the server's `select_targets()`, and exports the generated JSONL artifacts. **Do not claim CI PASS for this new simulation until the workflow for the new commit has finished successfully.**
- Archival SHA256: packed source tar.gz `77b5cd2a286f30d7230cd4c8301cdf61196427b83ff7193b221cdfdc4c018c2b`.
- Expected generated `sessions.jsonl` sha256 `22b0a17a036b478ef7b8169085f7fe428bba9e8ae10332e43036cf82a3f32eb9`.

## Three-arm protocol

| Arm | Final chars | AI calls/session | Review rule | Unique traces |
|---|---|---|---|---:|
| A | 120-200 | 3-4 | **current** `accepted-episode-v2`: up to 5 evenly selected text-inserting AI **acceptances** | 30 |
| B | **same A 30 traces** | same | all requests and edits, contiguous max 5 review blocks | same 30 |
| C | 250-400 | 4-7 | all requests and edits, contiguous max 5 review blocks | 30 |

- Fixed question: **최근 내 생각을 바꾼 작은 순간은 무엇인가요?**
- 10 fictional scenarios × 3 simulated writer states. Five continuation candidates per call, matching the number in `buttons.yaml`. Writer and CoAuthor have different RNGs and private state. CoAuthor sees only keyword seed plus current text and has **no future final draft**; writer makes accept/reject/rewrite/delete choices after seeing candidates.
- However CoAuthor proposals are drawn from a small, GPT-authored static sentence bank; **no actual separate LLM model generates proposals.** These are executable behavioral-agent policies, not ecological data.
- All requests/events receive original-schema seq IDs, content hashes, accepted candidate SHA256, ProseMirror-style replace steps, pre/post snapshots. The 250-400-char C arm is **offline**, as current backend rejects final essays >200 chars.

## Executed outputs (structural tests)

| Diagnostic | A | B | C |
|---|---:|---:|---:|
| 30 unique sessions/arm (A=B shared) | 30 | 30 | 30 |
| observed chars | 142-195 | 142-195 | 251-387 |
| AI calls | 103 | 103 | 169 |
| accepted | 64 | 64 | 111 |
| rejected | 39 | 39 | 58 |
| direct review acceptance anchors / full review blocks | 64 | 103 | 145 |
| referenced requests in review units | 64 | 103 | 169 |

60 distinct synthetic documents, 272 AI request simulations and 684 hashed events; Python replay and hash audit PASS. No true human ownership values are created.

## Four-item coverage stress test

**Primary ambiguity: what counts as 'available evidence'?** The same four `adoption-v1` items (content, structure, expression, word) produce very different *coverage* numbers with different evidence-scope definitions. Neither is an empirically validated judgment.

| All 4 item-specific evidence clues in each session | A | B | C |
|---|---:|---:|---:|
| Accepted candidate **only** (rule-based contextual classifier) | **14/30** | **14/30** | **27/30** |
| **All five visible** alternatives from every represented request | **28/30** | **30/30** | **30/30** |

This is expected: B cannot add new accepted proposal types to A's identical 3-4-call short history, but can show rejected proposals and human editing. Exposure to 5 candidates per call can mechanically saturate item applicability without any demonstrated adoption. C has more calls by design, increasing opportunities to match every rubric cue. Do not interpret these coverage numbers as validated scoring or C's scientific superiority.

**Judge-rule sensitivity (contextual versus conservative; all grades and N/A included)**

| Exact-match proportion of algorithmic ratings | A | B | C |
|---|---:|---:|---:|
| content | 73.4% | 83.5% | 77.2% |
| structure | **45.3%** | 66.0% | 69.7% |
| expression | 68.8% | 80.6% | 69.7% |
| word | 73.4% | 83.5% | 77.2% |

This is **rule sensitivity, not LLM/human inter-rater reliability**; the packet denominators and missingness composition differ across conditions.

**One-pass GPT-6 qualitative assessment of 15 arm-hidden packets (5 per arm):**

| Scoreable packets out of five | A | B | C |
|---|---:|---:|---:|
| content | 5 | 5 | 5 |
| structure | 4 | 4 | 3 |
| expression | 3 | 3 | 3 |
| word | 5 | 5 | 5 |

No convincing C improvement in this tiny qualitative read. A/B packets from the same traces are related and sometimes recognizably similar, so blind independence is not guaranteed.

## Interpretation against CoAuthor (Lee et al. 2022)

See [COAUTHOR_COMPARISON.md](COAUTHOR_COMPARISON.md) for source-linked methodological analysis. CoAuthor's **418 English words** and **11.8 GPT-3 queries/session** are observational means from **63 real people and 1,445 sessions**, with writers asked to spend **at least 10 minutes** in an open-ended creative or argumentative task. The 418 English words were **not** an experimental length threshold. The current study's **120-200** and **250-400** limits count **Korean characters**, not English words, and use **3-4** versus **4-7** algorithmically assigned requests. Comparing absolute word/character counts or inferring that 800-1500 Korean characters are necessary is unsupported. Likewise, CoAuthor's 72.6% human-written text is not psychological ownership or our four ordinal adoption ratings.

The apparent C advantage in the permissive accepted-candidate rule detector (**27/30** sessions vs **14/30** A/B) is confounded by **additional candidate exposure** (169 rather than 103 requests), task length and the synthetic sentence bank. The method cannot isolate a length effect. In addition, the current A arm has at most four calls per short session, so its 5-acceptance selection limit never binds. B cannot create new accepted-candidate categories but retains rejected candidates and human edits, which may still matter for real human inference. No preregistered margin or independent evaluation establishes a reason to expand length.

## Decision and limitations

**Do not infer a new limit from this simulation.** B may improve review evidence transparency (rejections and edits are no longer outside the review blocks), but that is not verified improvement in ordinal adoption-rating stability. C appears better to the permissive rule detector for selected-proposal coverage, whereas the GPT-6 15-packet qualitative sample shows no corresponding advantage. The structural/expressive rubrics require validation and clearer handling of rejected-but-influential proposals.

To establish actual reliability, researchers must run separate authenticated writer and CoAuthor model calls, store raw provider responses/settings/model IDs, then independent evaluator calls with input and rubric versions pinned. Human cognitive burden and psychological ownership still require human pilots. Session, not event/block, remains the sampling unit.

**Historical simulation limitation:** the simulated sessions above were run with the **old 120-200-character policy**. PR #16 subsequently added an opt-in **180-200-character submit policy** for new v2 sessions and scarlet overflow text as a separate prospective research-design change; see [LENGTH_REVISION_UI_RFC.md](LENGTH_REVISION_UI_RFC.md). Those new UI conditions have **not** been tested in these 60 simulated sessions. `adoption-v1` rubric, existing saved sessions and original replay data remain unmodified. This PR is not merge-ready until reviewed.
