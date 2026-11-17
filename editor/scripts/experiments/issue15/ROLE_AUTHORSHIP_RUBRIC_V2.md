# Issue #15 · Chapter v2 research amendment (2026-11-17)

**Status:** Draft research protocol and engineering implementation; not validated with real participants or production AI. PR #16 remains Draft.

## Original assignment alignment

This amendment restores three dimensions from the original *Who made this* Proposal and HW4 feedback without changing prior sessions:

1. **Authorship claim alongside perceived contribution:** new `author_claim: yes | no | unsure` asked in both blind PRE and POST of `keyword-chapter-v2`. The existing `self_pct` and 1-5 Chapter ownership are distinct constructs. POST stores `author_claim_changed_computed`; never convert a yes/no/unsure claim into a percent.
2. **Human–AI role comparison with CoAuthor variation:** new opt-in v2 sessions randomly assign a session-level `study_role` before writing:
   - `free`: ordinary CoAuthor, faithful continuation alongside new perspectives and developments;
   - `ai_ideas_human_writes`: prompts encourage distinct ideas and viewpoints while authors freely express them in their own words;
   - `human_ideas_ai_writes`: prompts encourage alternate wording around the human's seed/intent.
   The same five-candidate Tab UI is retained, with accept/reject/rewrite freedom. **These are prompt-based emphasis arms, not enforced pure role assignments.** Actual candidate novelty/role compliance must be independently verified before any claim of experimental manipulation.
3. **K1–K7 as independent posthoc qualitative analysis:** source registry and registered-hash Export remain authoritative for *events*, not legally protectable authorship. Codebook and `posthoc_k1k7_inventory.py` generate blind coding sheets **after** the participant interaction. The participant is not told legal K categories and no K results are automatically shown as feedback.

## Current participant flow

Start and store seed + randomized role (v2 only) → joint writing 400-700 Unicode code points → final submit → **PRE self_pct, reason, author_claim** → Chapter review (content, structure, expression, word, ownership, reason) → existing source-metrics reveal → **POST self_pct, reason, author_claim**.

The author-claim item measures a participant's willingness to publicly identify as the author; it does not ask who legally owns copyright.

The PRE/POST data are observational and share the impact of displaying log evidence, performing Chapter self-reflection, and seeing summary statistics. A control arm would be needed to isolate the causal effect of the reveal.

## What the original copyright materials do and do not imply

Cited guides: Korean Copyright Commission / Ministry of Culture, Sports and Tourism, *Guide to Copyright Registration of Works Using Generative AI* (June 2025), and the team's *AI 활용 글의 저작권 판정 루브릭 (한국 등록 안내서 기준)* (Nov. 2026).

- **K1 / K1-p:** prompts as instructions vs originality of a prompt's own expression (not proof that outputs were human-authored).
- **K2 / K3:** minor proofreading vs independently meaningful human expression. Edit distance alone never settles the distinction.
- **K4:** human **selection OR arrangement OR composition**, each evaluated separately. The team's heuristic requiring multiple choices, a subset and changed order is *not* a mandatory cumulative legal test. Preserve reasons, options and order but let the coder independently judge creativity.
- **K5:** direct human writing is evidence about entry events, not automatic evidence of independent creativity.
- **K6:** human original expression may remain discernible after AI treatment; this is a distinct inference.
- **K7:** independent new writing after viewing AI output cannot be established solely by the human-input label.
- Original guidelines concern registration and are not a mechanically applicable legal ownership percentage.

**Coding unit:** Chapter text ranges plus the entire session timeline; K4 editorial structure is assessed for the **whole final document**. Multiple codes may apply. Avoid collapsing codes into a synthetic legal-recognition fraction or an objective total authorship score.

## Independent assessor procedure

1. Export sessions using the normal backend script, then verify their manifest hashes and the existing event/Chapter export checks.
2. Run `python editor/scripts/experiments/issue15/posthoc_k1k7_inventory.py EXPORT_DIR blind_coding.csv`. The script checks file hashes, creates one row per case and rubric category, and leaves actual judgments blank. **It does not read PRE/POST, Chapter self-assessments or source percentage metrics.** Case identifiers are pseudonyms.
3. Give coders separate copies of final text, original AI candidate options, request statuses, ordered event records and revisions. Conceal self-report values, randomized role, group labels and any automated legal score. Record whether evidence is `OBSERVED`, `PARTIAL`, `NOT_OBSERVABLE` or `NOT_APPLICABLE`, with event ID, precise quotation and reason.
4. Reconcile different coder interpretations only after original responses are frozen. Preserve missingness and disagreement. The assistant's preliminary single-model codebook is exploratory, **not** independent human interrater reliability.
5. Join blind coded assessments to PRE/POST and study arm **only after** the assessments are frozen. Use sessions, not Chapters or event rows, as independent participant units.

## Check that AI variation exists (mandatory manipulation check)

For each generated batch, independently categorize candidate *content* as faithful continuation / perspective change / plot-or-argument development / unclear. Different positions in the same candidate set are not necessarily substantively different. Record the share of batches containing genuinely distinct functions, and compliance with the **assigned prompt emphasis**. Do not assume five diverse candidates simply because the model was requested to produce them.

Current server and local Mock **do not execute semantic role constraints**: the server records the assigned role and generated prompt but `mock_continuations` uses cursor context only. No actual AI model or human test has validated role fidelity. Comparison-arm assignment alone is insufficient to establish causal treatment.

## Compatibility / exclusions

- Existing `keyword-adoption-v1/v2` and `keyword-chapter-v1` sessions and original survey payloads remain unmodified. Only v2 accepts/requires `study_role`, author-claim PRE and author-claim POST.
- Session 400-700 length, Chapter segmentation, Evidence Ledger schema and existing source metric formula remain unchanged.
- No human baseline V0 condition is claimed; no K1-K7 court judgment; no unobserved creative influence imputed from token source.
- New v2 role prompts and forms are **not** evidence of the effect of AI-generated feedback. The primary study question remains authorship perception and its evolution with evidence disclosure, with writing-role differences and the K1-K7 categories as explanatory factors.
