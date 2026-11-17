# Issue #15 — Independent evaluator contract (PRE-REGISTRATION DRAFT, not executed)

This file defines the **future**, independently executed judge study. Existing `adoption-v1` server ratings are **participant self-reports**, not ground truth, and must never be silently filled by this analysis. The 60 scripted traces are an **engineering fixture**, not genuine model-human interactions.

## A/B/C inputs

- A: given one original `accepted-episode-v2` acceptance and the accepted candidate set, show the accepted prestate and the state at the next request's saved `base_seq` (or final_seq). 0 accepted = no selected episodes. Never replace A with a first-five-requests sample.
- B: show the **identical** short session's complete, contiguous chronology, divided into at most 5 bounded review packets. Include the precise list of AI request candidates, accepted index, rejects and human edits, plus before/after doc snapshot and hashes. The blocks are methodological, NOT implemented by the current SDK/backend.
- C: same as B on longer independent sessions. Current backend disallows >200 chars, so all C traces are offline.
- The model's *assigned role* (writer/CoAuthor/judge) does NOT establish independence by itself. Independent model API calls, independent context, non-leaking input and immutable responses are required for a real evaluation.
- Hide explicit A/B/C labels, target length, candidate condition, generator source and any author/participant ratings from judges. Text length remains potentially identifiable; log this limitation.
- Same question: **최근 내 생각을 바꾼 작은 순간은 무엇인가요?** Seeds/intent visible as originally in writer session; don't present author "true" feelings.

## Rubric (pin editor/packages/editor-sdk/src/adoption.ts)

`adoption-v1` — four **independent**, ordinal items. **Do not compute a percentage of authorship**.

| id | item | what may be rated |
|---|---|---|
| content | 주제·핵심 내용 | new AI-proposed claims, stance, material |
| structure | 전개 방식 | AI-proposed order, logic, narrative |
| expression | 표현·관용어구 | distinctive AI-proposed turns of phrase |
| word | 단어 | individual AI-proposed words |

Possible ratings: `"1"` none, `"2"` small, `"3"` partial, `"4"` most, `"5"` almost unchanged; `"uncertain"` evidence insufficient, `"not_applicable"` no such element was proposed. The 1-5 rating measures **adoption of a proposal**, not independent creativity/quality. If the proposal provides content but no structural suggestion, structure should be `not_applicable` regardless of the final essay's rhetorical structure.

The evaluator is instructed to:
1. Use **only** provided, replay-verified evidence (candidate texts, actual accept/reject decisions, edit steps, before and after snapshots). Never treat author persona as ground truth.
2. Distinguish `not_applicable` from `uncertain` and actual non-adoption (`"1"`). AI rejection might be represented in B/C review context, but a rejected suggestion can still inspire subsequent human text; text provenance does not by itself prove conceptual origin.
3. For each dimension, quote concrete before/after words (or candidate text) **verbatim** and give a short explanation. Missing quote is allowed only for non-applicable/uncertain with reason.
4. Never infer psychological ownership, participant feelings, copyrightability, legal human authorship, or percentage contributions.

For every judge call, store immutable `model_id`, provider, model version if supported, prompt SHA256, parameter settings (`temperature`, `top_p`, `seed` where available), timestamp, input hash, raw output, retry status, response hash, token use/cost, and four dimension results. Keep different judges and repeat runs blinded from each other's answers.

## Required JSONL for future ratings (NOT PRESENT in fixture)

One line per `review_unit_id` x `judge_id` x `repeat_index`:

```json
{
  "review_unit_id": "session_id:condition:segment_index",
  "judge_id": "provider:model:version",
  "repeat_index": 1,
  "ratings": {"content": "uncertain", "structure": "not_applicable", "expression": "2", "word": "3"},
  "evidence": {
    "content": {"quote": null, "explanation": "evidence insufficient"},
    "structure": {"quote": null, "explanation": "no structural proposal"},
    "expression": {"quote": "verbatim substring", "explanation": "limited retained phrase"},
    "word": {"quote": "verbatim substring", "explanation": "some lexical retention"}
  },
  "input_sha256": "...",
  "prompt_sha256": "...",
  "raw_model_response": {},
  "model_parameters": {},
  "timestamp_utc": "..."
}
```

The JSON example is **format only** and not a scored study result. Inputs must be validated against original candidate/snapshot material; fabricated/mismatched quotes are rejected, never auto-fixed.

## Preregistered analysis unit and metrics

- **Unit of independence = session**, not an event, rating, paragraph or block. A/B paired; C separate.
- Raw `A review anchor / total calls` is only an engineering proxy. Primary scientific outcome is **per-session item evidence coverage** (any review block with independently verified item-evaluable proposal), with per-block coverage as a secondary outcome.
- Report each item separately (content/structure/expression/word). Distinguish `uncertain` and `not_applicable`; each may decline or rise differently. Do not drop uncertain cases from denominators silently.
- Reliability: independent judge exact agreement and **weighted Cohen kappa** on the 1-5 subset; report how excluded cases `uncertain`/`not_applicable` change this estimand. Include repeat agreement by same judge and reviewer-item matrices.
- Discriminability: within-session cross-item rating association and response-category variation, plus designed counterexamples (content retained but words rewritten, copy later deleted, rejected idea reused). Do not equate larger score differences with higher validity.
- Participant burden: active-writing and review times separately, review order and per-block time; not measurable from scripted timestamps.
- Paired bootstrap by **session_id** for A vs B. For B/C, stratify or match on scenario and writing variant while resampling *sessions*; avoid treating repeated variants of one original script as independent creative products.
- Choose minimum important improvement threshold and sample-size/power before any human study. If B is as reliable as C, longer writing has no demonstrated added benefit. Avoid asserting that C is better just because it contains more events.

## Decision status

NO independently generated CoAuthor/author conversations. NO judge calls. NO human participants. Current fixture only establishes engineering replay, target parity, full event partition and reproducible packet construction. The live-model and human test remain pending explicit research approval, model access and cost/privacy constraints.


## 2026-11-17 amendment: independent Chapter LLM assessment (not this historical A/B/C protocol)

The earlier **A/B/C** design above compares *review packet coverage and writing length*; it must **not** be confused with the separate proposed randomized disclosure factor `log_only` vs `log_plus_judge`. Their estimands and units differ. New Chapter judgment work is specified in [JUDGE_COMPARISON_V1.md](JUDGE_COMPARISON_V1.md), not silently inserted into the original adoption-v1 evaluator rubric. Existing `adoption-v1` measures *per-proposal adoption*; Chapter `chapter-contribution-v1` measures *per-Chapter perceived AI influence*. The offline scripted test bundle checks JSONL seals, four item labels, evidence quotations and agreement computations only. Its perfect repeat stability is by construction and **not a demonstration that an LLM is stable or valid**. PRE/POST global self_pct cannot be subtracted from a Chapter-specific 1-5 LLM judgment.

---

## 2026-11-17 Bedrock 단일 모델 가용성 제약

기존의 **복수 독립 LLM 평가자** 설계는 가능한 경우의 확장안으로 유지하되, 현재 확인·공유된 파일럿 사용 가능 모델인 **Amazon Nova 2 Lite 1종**을 넘는 모델 접근은 가정하지 않는다. AWS 전체 허용 목록은 아직 확인되지 않았다. 로컬 PR #16의 `mock`는 실제 Bedrock 응답이 아니다.

실제 초기 평가기 검증 순서는 원본 로그의 블라인드 패킷 고정 → Nova 2 Lite 단일 모델의 반복 독립 호출(제안: 12 통제 단위 × 3회 = 36회) → 근거/재현성/표시 변경 견고성 검사 → 블라인드 인간 코딩이다. 같은 모델로 글을 생성하고 평가해도 **서로 독립된 모델 계열이라고 주장할 수 없다.** 교차 공급자 `kappa`는 **NOT MEASURED**로 기록한다.

전체 문서의 구조적 문맥은 제공하되 참가자 `influence` 표시·그 유래의 Ledger 연결은 제외한다. 기존 평가 루브릭/서열 척도 및 `uncertain`, `not_applicable` 규칙은 바꾸지 않는다. 실제 호출·권한·연결·예산/동의는 미확정이다.

상세: [BEDROCK_SINGLE_MODEL_JUDGE_PLAN_V1.md](BEDROCK_SINGLE_MODEL_JUDGE_PLAN_V1.md).
