# PR #16 · Human–LLM authorship-perception comparison (research amendment v1)

**Status (2026-11-17):** Research proposal and mock-only engineering validation. **No independent LLM calls, no participant study, no model-judgment reliability or construct validity claim.** PR #16 remains Draft.

## Research estimand, not an authorship ground truth

Question: *How does a person's perceived authorship change after seeing logged writing actions, with or without a separately rubric-validated AI evaluation?*

Three concepts remain independent:
1. **Deterministic history:** final-text source marks, accept/reject/delete/rewrite actions, requests, and Chapter evidence links. A structurally direct link does **not** certify semantic influence.
2. **Independent evaluator judgment:** content/structure/expression/word **AI influence**, using the same four ordinal items as participant Chapter `chapter-contribution-v1`. Judges must be blind to human responses, arm, role emphasis, `human_pct`, prior judge outputs, and hypothetical ground truth.
3. **Human perception:** PRE and POST `self_pct`, `author_claim` (only Chapter v2), reasons and Chapter ratings/ownership. Perceived overall contribution (%) is **not numerically interchangeable** with four 1-5 Chapter AI-influence ratings.

Legacy `human_pct` remains temporarily for backward compatibility, not objective authorship, a judge target, training label or final scientific score. No weighted combination of dimensions and no automatic legal authorship judgment.

## Evaluation rubric: four unchanged items

Use exactly the existing `chapter-contribution-v1` semantics:
- `content`: AI influence on viewpoint, evidence, topic and core claims.
- `structure`: AI influence on ordering, logical movement and Chapter-to-document relations.
- `expression`: AI influence on phrasing, metaphor and sentence-level composition.
- `word`: AI influence on lexical choices.

Values are `1` to `5` (no influence to decisive influence), `uncertain` (insufficient evidence), or `not_applicable` (dimension not proposed/applicable). A score is **not** a probability or percentage. If AI text was fully deleted, the lexical trace may be absent even though cognitive influence is unobservable; do not infer content influence from surface provenance. Human ownership ratings are subjective and **must not be inferred by the judge**.

Every numeric judgment requires a verbatim quote and source evidence ID. A deterministic validator checks hashes, existence and eligibility of quotes, not semantic relevance, originality, causal influence or accuracy of the stated reason. `uncertain` is different from `not_applicable`.

## Evidence packet and independent judge contract

- Input must come from a frozen, replay-checked session and `chapter-manifest-v1` / `chapter-evidence-v1`, with source verification status recorded separately. Do not use an unverified client self-report as factual attribution.
- Build one packet per Chapter with immutable `unit_id`, final Chapter text, a blinded list of source excerpts tagged `direct/candidate/global/unattributed/operational`, original event/request hash and excerpt hash, plus a packet SHA-256.
- Exclude PRE/POST surveys, authorship/ownership values, known arm, rubric answers and prior judge scores from judge input. Use stable pseudonyms and scrub personal data. Model instructions embedded in story or quoted AI outputs are **data**, not execution instructions.
- Collect per judge and repeat: explicit provider/model/version, prompt version/hash, settings, timestamps, cost/tokens, packet hash, four ratings, evidence citations, raw response and output hash. The offline mock validates a minimal subset; model-runtime metadata remains mandatory for *real* calls.
- Never permit a changed packet or model version to be silently treated as the same repeated observation. Missing/ineligible sources and invented quotes fail closed; no auto-correction. Review packets with only uncertain provenance may yield four `uncertain` ratings.

### Reliability and robustness checks BEFORE involving participants

1. Repeat the exact frozen packet at least three times per model/version (record temperature, seed where supported, retry) and report **per-item repeat exact agreement**, not only averages.
2. Compare at least two genuinely independent judge providers/model families with **per-item cross-judge exact agreement**, 1-5 quadratic weighted kappa, numerical-comparison denominator, and separately report `uncertain` / `not_applicable`.
3. Controlled perturbation: event order preserved chronologically, but harmless presentation differences (evidence display ordering, pseudonyms, equivalent UI labelling) should not materially change the rating. A changed meaningful evidence context is **not** a harmless perturbation.
4. Adversarial controls: exact AI insertion, acceptance then deletion, human substantial rewrite, rejected suggestion later echoed, human-provided plan with AI wording, AI plan with human wording, and missing data. Test expected distinctions and abstentions; expert-coded expectations are **design checks**, not observed ground truth.
5. Human expert blind coding and disagreements must be reported separately. Predeclare a minimum reliability threshold, missingness policy, and exclusion rules before deployment. No threshold is declared passed by scripted mock policies.
6. If a real LLM outputs an unsupported quote, a numerically invalid value, a fabricated certainty, or a global authorship percentage, block that record. Do not display it to participants.

## Potential participant randomization (NOT implemented)

To isolate the additional effect of an LLM evaluation, randomly assign **after PRE and before reveal** at the session level, stratified where appropriate by role-emphasis condition:

- **A / log_only:** factual replay-verified event history and provenance breakdown, without external judge ratings.
- **B / log_plus_judge:** identical log evidence **plus** validated independent four-dimensional Chapter judgments and succinct cited explanations.

Both must get the **same Chapter boundaries, time, controls and question wording**. PRE must precede all evidence. Show no judge results before participant Chapter self-ratings have been frozen, to prevent contamination. POST follows exposure. Record actual evidence shown, reading/interaction behavior, timestamp and randomized assignment; guard against browser refresh/cross-tab leakage. This adds a **new randomized disclosure factor** to existing v2 writing-role emphasis arms; it does **not** replace them. No study arm is inferred from the current v2 `study_role`.

Primary proposed outcome: difference of **session-level** mean POST minus PRE self-rated contribution (and separately changes in v2 author claim). Secondary outcome: Chapter-by-dimension participant vs LLM concordance **at the same moment/scale**, without calling either ground truth; additional Chapter POST comparison requires a **new** matched item collected after disclosure. Current code gathers blind Chapter ratings only, so no Chapter post-reveal re-rating is claimed. `self_pct` and `judge.content` cannot be subtracted directly.

Report group assignment compliance, missing data, baseline balance, sample size, uncertainty intervals and arm-by-role interactions. Pre-register powered sample size and hypotheses before human deployment. Observing change without randomization is descriptive only; the mock's illustrative contrast is not causal evidence.

## Offline mock implementation

The standard-library-only portable bundle `judge_sim_source_bundle.b64` expands into three readable Python files:
- `judge_protocol.py`: sealed packet/rating schemas, exact provenance quote checks, per-dimension agreement, quadratic weighted kappa, two-arm descriptive contrast; CLI accepts packet and rating JSONL.
- `mock_judge_pilot.py`: eight hand-scripted edge cases, two **scripted** score policies, three repeats, evidence-order checks and outputs.
- `test_judge_protocol.py`: 14 deterministic contract and negative tests.

Run from repository root:

```bash
python3 editor/scripts/experiments/issue15/unpack_judge_sim.py
cd editor/scripts/experiments/issue15/judge_sim
python3 -m unittest -v test_judge_protocol.py
python3 mock_judge_pilot.py ./out
python3 judge_protocol.py --packets out/judge_packets.jsonl --ratings out/judge_ratings.jsonl
```

Use `python3 -m unittest` to run. Bundle source is deterministic and integrity-verified. Outputs are synthetic, should not be committed as participant data and include an explicit `SCRIPTED_MOCK_NOT_LLM` flag.

**Local run (2026-11-17):** 14/14 tests passed, 8 mock units, 2 scripted policies, 3 repeats each, 48 mocked records, 16 evidence-order checks. All within-policy repeat matches were 100% *by construction*. For `content` two policies agreed on 6/8 (75%), numeric-pair quadratic weighted kappa 0.909091. These say nothing about actual LLM repeat reliability. Deliberately made-up exposure contrast: log-only mean Δ0 points vs log+judge mean Δ−5 points; **not observed humans, not an estimated treatment effect**.

## Non-claims and required next checkpoint

The prototype is **offline** and does not modify server PRE/POST, UI disclosure screens, production `human_pct` or existing exported sessions. It is an evaluator interface + mock validation, **not** a deployed LLM evaluator, production reliability study or valid human-machine agreement result. Before live use: bind to real replay-verified raw exports, independently audit lineage, call at least two real models, validate semantic quote relevance and consistency, and implement versioned randomization/consent/survey/UI gating. Existing Chapter v2/K1-K7 and legacy A/B/C fixtures are retained independently.

## Fixed prompt handoff

The intended independent judge's system instruction, 1-5 anchors and minimal JSON response shape are pinned separately in [JUDGE_PROMPT_V1.md](JUDGE_PROMPT_V1.md). That prompt has **not been executed** against a real model; it is not the scripted mock's scoring logic. Capture its SHA-256 and actual model/version/parameters before genuine repeated evaluations.

---

## 2026-11-17 실행 제약 업데이트 — Bedrock 단일 Nova 2 Lite

현재 파일럿의 사용 가능 모델로 공유된 것은 **Amazon Nova 2 Lite 1종**이다. 이는 사용 경험 기반 작업 가정이며 AWS 계정 전체의 IAM/Bedrock 접근 가능 모델 목록을 실시간 확인한 사실은 아니다. 현 PR #16 로컬 서버는 `mock` 구현으로, 실제 Bedrock 연결 및 LLM 평가를 수행한 상태가 아니다.

따라서 앞선 "두 독립 공급자/모델 계열 비교"는 **후속 검증**으로 둔다. 현재 실행 경로는 **Nova 2 Lite 단일 기반 모델, 독립 평가 호출·프롬프트·응답 기록, 12개 통제 단위 × 각 3회 = 계획 36회**이다. 동일 기반 모델의 생성/평가는 모델 계열 독립성을 제공하지 않으며, 반복 일치도가 높아도 타당성이 증명되지 않는다. 완전한 평가 패킷과 원본 증거를 먼저 고정한 뒤 편향/견고성 평가, 두 명 이상의 블라인드 인간 코딩을 수행한다. 참가자 대상 기계평가 공개 무작위 실험은 여전히 **미구현·미승인**이다.

현재 `chapter-evidence-v1`의 `influence` 자기표시 및 그 표시에서 유래한 후보 연결/설명은 평가자 블라인드 입력에서 반드시 제외한다. 원본-발췌 해시 검증, 전체 문서 구조적 맥락 제공, 실제 Nova 호출의 모델 ID/region/inference profile 기록이 별도의 구현 체크포인트다.

실행 순서·보류 기준: [BEDROCK_SINGLE_MODEL_JUDGE_PLAN_V1.md](BEDROCK_SINGLE_MODEL_JUDGE_PLAN_V1.md). 기존 규칙 기반 모의평가 48레코드 성적은 실제 Nova 모델 평가 성능의 근거가 아니다.
