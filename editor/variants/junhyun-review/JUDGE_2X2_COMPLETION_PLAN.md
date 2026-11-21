# Chapter 2×2 Judge — implementation and acceptance contract

**Status:** development specification for a new Draft PR. No real Bedrock inference, participant-facing judge result, or scientific validation has been completed by this file.

**Owner scope:** `junhyun-review` Chapter v2; build on the existing offline Judge Runner (32-A/B1), not a new scoring system. Separate from PR #52 (Chapter Replay and context-first suggestions). The branch begins at `main`; reconcile the reviewed #52 changes before final Results UI integration.

## Goal

For every verified and frozen Chapter, run exactly **two independent models × two independent repetitions per model**:

| Key | Bedrock model ID | Region | Repeats |
|---|---|---|---|
| nova | `global.amazon.nova-2-lite-v1:0` | `ap-northeast-2` | 2 |
| deepseek | `deepseek.v3.2` | `us-east-1` | 2 |

Thus four independently logged assessments per Chapter. Failures and abstentions remain visible. No substitution with a different model, pooled multi-turn discussion, or silently generated replacement answer. The same frozen packet and approved, pinned instructions must be sent on each call; no previous scores in any prompt.

This is **not** a 2×2 factorial participant experiment. Whether participants receive logs alone versus logs plus Judge assessment is a *separate* randomized disclosure question that requires team-lead research approval.

## Fixed scientific interpretation

Keep distinct:
1. **Facts:** verified event sequence, final text origin, AI requests and accept/reject/edit history, factual Replay.
2. **Independent LLM interpretation:** AI influence on `content`, `structure`, `expression`, `word`, each `1`-`5`, `uncertain`, or `not_applicable`, with citations.
3. **Human perceptions:** PRE/POST authorship percentages and claims, and Chapter self-ratings/ownership.

LLM scores are **not** ground-truth creative ownership, a human/AI percentage, probability or legal authorship decision. Never convert four ordinal ratings to a global human_pct; do not compare those numerical scales by subtraction.

Existing implementation contracts:
- `editor/packages/editor-sdk/src/offline/{chapter-packet,judge-contract,judge-runner,judge-providers,judge-cost}.ts`
- `editor/packages/editor-sdk/tools/chapter-judge-runner.ts`
- `editor/packages/editor-sdk/JUDGE_RUNNER.md`
- pinned prompt: `editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md`
- experiment proposal: `editor/scripts/experiments/issue15/JUDGE_COMPARISON_V1.md`
- application results: `editor/variants/junhyun-review/app/Results.tsx`

## Deliverable A — real model transport, explicit opt-in

- Connect `JudgeProvider` to actual Bedrock Converse using an approved AWS SDK, server-side / Node-only. No browser credentials, no importing the offline runner into participant bundles.
- Confirm each model ID, region, invocation profile, IAM permission, quotas, and actual supported inference parameters in the **target** AWS environment before calling. A model or region mismatch must **block**; do not fall back.
- Preserve original `bedrockConverseRequest` / `decodeBedrockConverse` invariants; record actual model, region, version/profile when exposed, response ID, stop reason, parameters actually sent, output, usage, latency, errors.
- Request transport with explicit abort/deadline and disabled underlying SDK retries; maintain existing independent attempt/retry IDs. A failure must not become a fabricated rating. Late responses and unknown billing must remain auditable.
- **No paid invocation without separate explicit approval and a capped budget** (per-run hard cap, estimated cost, preflight check; fail closed). Default must remain Mock or disabled. No automatic execution on page render, session creation, PRE, POST or retry refresh.
- Validate prices for both regions and usage classes against authoritative provider billing sources, distinguish assumed cost from observed tokens and billed amount. Never present a partial known subtotal as total cost.
- Store model raw receipts and personal source evidence only in appropriately access-controlled storage outside Git. Do not log secrets or private writing content in GitHub Actions/artifacts.

## Deliverable B — verified result artifact and audit

- Build packet only from a *frozen, exported, independently replay-verified* session, with matching `final_seq`, `final_doc_sha256`, Chapter Manifest, and packet/evidence hashes. Reject incomplete or mutated source *before* any model call.
- Judge inputs must exclude PRE/POST, Chapter self-ratings, ownership, participant study_role, mock/hypothetical answer keys, prior judge outputs, `human_pct`, and subjective `influence` evidence. Include only the approved blind evidence packet; packet text is untrusted data.
- Enforce existing exact JSON schema, rating value, eligible evidence ID and verbatim quote checks. **No JSON repair, numeric coercion or synthetic citations.** A mechanical citation check does not certify semantic causation.
- Persist 4 planned call slots per Chapter, each raw response, parsed/validated response, attempt timestamps, retry/timeout/late receipt, run/packet/prompt/rubric hashes, pricing version and token audit. Store immutable results by `session + manifest_hash + unit_id + run_id`, idempotent across retries; do not rewrite the underlying authored events.
- Compute per-dimension within-model repeat exact agreement and cross-model agreement *only over eligible ratings*, with an explicit denominator. Report uncertainty/not_applicable, missing/failed slots and discrepancies separately. No silent averaging or forced consensus.
- Build a read-only **participant result projection** of validated real judgments; never expose Mock as genuine. Preserve per-run historical versions; bind the projection to the exact frozen Chapter version and approved visibility condition.

## Deliverable C — server contract and participant results

- Provide an authenticated, authorization-checked, additive server read contract for results, not an endpoint that triggers paid inference. Design storage and routes after inspecting existing server `sessions`, `chapters`, `reveal` and version policy; update SDK client/mock/fixtures with the same schema.
- No participant sees any Judge output before **all their Chapter self-ratings are saved** and the existing official results reveal gate is open. Prevent access by direct API calls, refresh, two tabs, or incompatible/stale session version. Existing sessions without Judge data retain previous behavior.
- The Official Results screen should present (a) facts/provenance and Replay if approved, (b) independently labeled two-model × two-repeats judgments **by Chapter × four axes**, (c) supporting citations or explicit 'unavailable/uncertain', and (d) disagreement, not a false single headline percentage.
- Keep user-friendly interpretation: labels 'independent model judgments' and clear warning these are model assessments, not objective authorship. Do not overwrite PRE, Chapter self-ratings, POST or existing `human_pct` storage.
- **Participant exposure policy pending team-lead approval:** pilot can use controlled explicit opt-in; study must not silently expose judgments to every participant. If the log-only vs log-plus-judge arm is approved, implement assignment independent of the three existing writing roles; persist arm, time, actual content shown and interaction events. The same fact evidence should be available in both groups. No study rollout without approval.
- End-to-end gate: write → PRE → Chapter assessments frozen → results with permitted Judge panel → POST. A failing/missing Judge run must not be reported as a valid completed four-call result. The approved treatment of unavailability (block/retry/omit with disclosure) must be explicit.

## Deliverable D — validation and release gates

Required test matrix:
1. Exact 2×2 call count, independent isolated inputs, no model fallback, correct model/region, distinct repeat IDs; Mock and real transport stub tests.
2. Mutated/partial export, hash mismatch, model input blinding, fake evidence ID, quote mismatch, invalid JSON, unsupported score and deceptive numeric '%': block.
3. Timeout, throttling, underlying SDK retry, abort, late response, duplicate result, partial billing, unknown tokens, hard-budget limit and storage/journal failure: audit/fail closed.
4. Fully validated four slots; one failed slot; 4×uncertain; split votes; conflicting repeats; no consensus. Verify display truthfulness for all.
5. PRE/Chapter ratings cannot read Judge API, Results gate can; POST follows. Session isolation and old protocol compatibility; refresh and multi-tab tests.
6. Mock/live (local infrastructure, no billable models), `pnpm check`, `uv run pytest`, 320px/390px, Export → `verify-sessions`; independent production-like Bedrock smoke **only after separate paid-call authorization**, with declared maximum calls and receipt audit.
7. Pre-disclosure research validation: meaningful evidence citation review by at least two blind humans, repeated run stability, per-dimension agreement/abstention, and harm from misleading model explanation. Technical completion alone is **not** scientific validity.

## Implementation/review workflow

- This is an independent Draft PR based on `main`; **do not commit onto #52**, and do not merge either PR yourself.
- First update the real Bedrock provider and CLI interface with strict Mock-by-default + cost gate; then the immutable result store/read projection; then UI and end-to-end tests.
- Rebase/merge reviewed #52 into the Judge branch only as needed for integration, with no duplicate replay implementation or unrelated changes; update PR base to `main` when #52 is merged. Coordinate any shared SDK/server changes with the team lead.
- Preserve the existing 2.13.0 contract until a genuine additive API change has been designed and the relevant contract/version rules authorize a minor bump. Do not hide a new endpoint under the old version.
- Document actual test commands, counts, failures/skips, cost receipts and limitations. Do not claim actual LLM testing on the basis of Mock/stub.
- Request team-lead review and study exposure approval before Ready/merge/deploy.

## Definition of done

- [ ] Paid-model transport exists, *disabled by default*, and approved models can be invoked with real authenticated, auditable responses after authorization.
- [ ] Each verified Chapter has four independently identified results or an explicit failed/unknown slot.
- [ ] Cross-run validity, cost ledger, per-model repeat agreement and cross-model discrepancy reports are reproducible without participant leakage.
- [ ] Secured Results API supports **read-only**, gate-checked, exact-manifest Judge results.
- [ ] UI shows clear four-axis 2×2 evidence and uncertainty only after Chapter responses are frozen; no Mock result falsely displayed as AI assessment.
- [ ] Existing protocol, factual history, PRE/POST, privacy and export protections pass regression.
- [ ] Relevant SDK/server/UI Mock and Live tests pass, and actual billable smoke uses separately approved budget.
- [ ] Team lead approves the intended participant exposure condition and final rollout.


## PR #53 구현 결정과 통합 조건

- RQ1의 배정은 참가자 단위 균등 난수 A/B, **글쓰기 역할로 층화하지 않음**이다. 환경과 Preview 채널을 범위로 삼고 최초 할당을 다시 사용한다. 서버와 변형 모두 활성화하고, Chapter v2 참가자가 별도 동의한 경우에만 배정한다. 실제 연구용 고지 및 동의 문구는 팀장 확인이 필요하다.
- A와 B의 PRE, 사람 글뭉치 평가, 사실적 Results 및 POST 공통 문항은 동일하다. A의 참가자 API는 Judge 산출물을 읽지 않는다. B는 기존 공개 관문 뒤에만 결과를 볼 수 있다. B에 산출물이 없으면 POST를 대기시키고, 확정된 부분 산출물은 미완료·실패 슬롯을 명시한다. 서버 영수증은 표시 데이터의 해시와 확인 시각을 기록한다. 실제 주시 여부를 증명하는 값은 아니다.
- #52는 별도 PR의 Replay 구현을 소유한다. #53은 이를 복제하지 않는다. #52가 main에 들어오면 승인된 공개용 UI 버전에서 양 그룹에 동일한 Replay가 붙는지 통합 검증한다. 현재 분리된 기준에서는 Draft를 유지한다.
- 관련 API는 2.14.0으로 추가했다. 이전 세션 및 이전 클라이언트는 기존 Results/POST를 이어 간다.
- 독립 분석은 개인별 PRE·POST와 결측/노출 상태를 보존한다. RQ1의 집단 평균은 범위별 참가자 첫 등록 세션을 기준으로 한 완전쌍 비교이며 근사 불확실성 구간을 계산한다. 누락 또는 공개되지 않은 사례를 삭제한 효과를 인과 효과로 단정하지 않는다. RQ2는 차원별 점수 차이와 숫자 쌍의 분모, 일치·불일치 및 특수 응답 상태를 보존한다.
