# PR #16 · Chapter 기여 평가 MVP (Phase 2)

> **2026-11-17 후속 연구 보완:** 새 `keyword-chapter-v2` 선택형 세션에서만 저자 주장 PRE/POST 문항과 3개 역할 강조 조건을 적용합니다. K1-K7은 사후 독립 코딩용 근거 목록으로만 사용합니다. 기존 Chapter v1·adoption 세션의 질문과 데이터는 유지합니다. 상세: [ROLE_AUTHORSHIP_RUBRIC_V2.md](ROLE_AUTHORSHIP_RUBRIC_V2.md), [posthoc_k1k7_inventory.py](posthoc_k1k7_inventory.py).
>
> **이번 v2 변경은 코드 수정 단계이며 로컬 전체 테스트, 실제 모델 생성, 사람 파일럿 실행을 완료했다고 주장하지 않습니다.** 아래 과거 테스트 수치는 Chapter v1 기준입니다.

## 적용 범위

- **신규 선택형 세션만** `keyword-chapter-v1` + 작성 400-700자 정책 적용. 기존 `keyword-adoption-v1/v2` 및 과거 세션은 유지.
- 전체 기록은 기존 `seq`, `content_sha256`, ProseMirror step, `prov` 및 `influence` 계약으로 보존.
- 최종 문서만을 기준으로 1-5개 Chapter 자동 분할. 3-5개는 *충분한 내용 경계가 있을 때의 목표*이며, 억지로 분할하지 않음.
- `chapterEvidence`가 전 이벤트와 AI 요청을 각 1개 ledger 항목으로 대사하며 다중 연결, 후보 연결, 미귀속 및 운영 사건을 구분.
- PRE 전에는 기여 출처·Chapter 증거를 노출하지 않음. PRE 이후 manifest와 evidence 지문을 불변으로 고정, 모든 Chapter 응답 저장 후 결과 공개, POST 재평가.
- `chapter-contribution-v1`: 내용·전개·표현·단어에 대한 **주관적 AI 영향 인식**, 소유감과 근거. 기존 `adoption-v1`의 제안별 채택도와 서로 다른 구성개념.
- Server는 최종 문서/코드 포인트/ProseMirror 위치와 manifest를 검증. 이벤트-글뭉치 연결은 서버가 직접 검증하지 않으며 `evidence_verified: false`를 유지. 독립 Export 감사가 필요함.
- 자동 생성 AI 평가 점수, 법적 저자성 판정, 사람의 심리적 상태 추정은 없음.

## 파일

- SDK: `chapter-analysis.ts` (1단계), `chapter-review.ts` (2단계), `api.ts`, `index.ts`, `types.ts`, `adoption.ts`, `session.ts`, `editor.ts`, `mock.ts`
- Server: `routes/chapters.py`, `routes/surveys.py`, `routes/review.py`, `routes/sessions.py`, `main.py`, `adoption.py`, `scripts/export.py`
- UI: `Topic.tsx` (선택형 파일럿), `Writer.tsx`, `ChapterReview.tsx`, `Results.tsx`
- Tests: `test_chapter_review.py`, `chapter-review.test.ts`, `chapter-pilot.spec.ts`, 1단계 `chapter-analysis.test.ts` 및 `validate_chapters.mts`
- Audit: `verify_chapter_export.mts`; 기존 `pnpm verify-sessions`는 보존

## 전체 검증 명령 (완전한 repository checkout에서만 실행)

```bash
cd server/backend
uv run ruff check app/routes/chapters.py tests/test_chapter_review.py
uv run ruff format --check app/routes/chapters.py tests/test_chapter_review.py
uv run pytest tests/test_chapter_review.py tests/test_sessions.py

cd ../../editor
corepack pnpm install --frozen-lockfile
pnpm --filter @whomade/editor-sdk typecheck
pnpm --filter @whomade/editor-sdk test
pnpm check junhyun-review
pnpm e2e junhyun-review --mock
# 실제 API와 DynamoDB Local을 새 PR 코드로 구동한 후:
pnpm e2e junhyun-review

# 실제 세션 생성 후:
cd ../server/backend
uv run python -m scripts.export --out /tmp/chapter-export
cd ../../editor
pnpm verify-sessions --input /tmp/chapter-export --output /tmp/verify-events
pnpm exec tsx scripts/experiments/issue15/verify_chapter_export.mts /tmp/chapter-export
```

## 테스트 수락 조건

1. 기존 수락 사건별 연구 세션의 작성/저장/공개 흐름 불변
2. 신규 세션에서 AI 수락 0회여도 최소 1 Chapter 평가 완료 가능
3. PRE 완료 이전 Chapter/출처 데이터는 조회 차단
4. Chapter 전체 응답이 저장되기 전에 `/metrics`는 409 `review_required`
5. 같은 응답 재시도 성공, 다른 응답 재저장 거부, 공개 이후 수정 거부
6. 전체 로그/AI 요청 개수 대사, 원본 해시 및 최종 문서 해시 검증
7. 완성된 문서의 코드 포인트가 구간 중복·누락 없이 정확히 한 Chapter에 포함
8. Export의 manifest와 evidence SHA-256를 독립 재생으로 재검증

## 알려진 제한

- 실질적 내용 이동/복사/전면 재서술과 거절된 아이디어의 인지적 영향은 결정적으로 확인할 수 없습니다. 연결 불가 사건을 보존해야 합니다.
- 한글·이모지 위치는 코드 포인트와 UTF-16 ProseMirror 좌표를 분리 검증합니다.
- 문단 내 `hardBreak` 또는 inline atom은 이번 프로토콜에서 *거부*합니다(암묵 변환 금지).
- 400-700자는 파일럿의 임시 과제 범위이며 최적 분량이라는 증거는 아닙니다.
- 상세 Chapter 증거를 피험자가 얼마나 펼쳐 보았는지 추가로 기록하지 않습니다. 파일럿에서 인터페이스 측정 여부를 검토해야 합니다.
- 기술적 정확성과 인간-AI 기여 인식 척도의 타당성은 다릅니다. 인간 참가자·독립 모델 평가 및 반복 측정이 필요합니다.
- 사용자의 원격 GitHub PR 브랜치에 이 패키지를 push하지 않았습니다.


## 실제 checkout 통합 시 보완한 것

- 적용 스크립트의 Mock 들여쓰기 anchor 불일치 뒤 남은 변경을 수동으로 적용했습니다. 자동 커밋·push는 하지 않았습니다.
- Chapter 프로토콜에 400/700 정책이 반드시 함께 있어야 하며, 레거시 정책에 새 상한만 붙이는 요청도 거부합니다. 399·400·700·701자를 서버·브라우저에서 검사합니다(이모지·문단 포함).
- Chapter E2E를 Playwright Mock/Live 프로젝트에 등록했습니다. PRE 전 접근 거부, 부분 평가 중 공개 거부, 응답 재전송·불변성·새로고침 복원·POST까지 검사합니다.
- 이벤트 Ledger는 원래 `content_sha256`에 묶이고, 요청 Ledger는 API가 공개한 전체 요청 레코드의 지문에 묶입니다. 원본 이벤트와 요청은 수정하지 않습니다. 후보 본문/지문 불일치도 거부합니다.
- 직접/후보 연결뿐 아니라 전역 문맥·미귀속·운영 사건을 보존하고, UI에서 연결되지 않은 사건과 재생으로 복원한 수정 전후 글도 열어 볼 수 있습니다. 전역은 요청 문맥 범위이며 모든 Chapter에 대한 영향 판정이 아닙니다.
- 기존 DB의 `model_id`를 조회 API에 추가 전달합니다(없는 과거 값은 null). Ledger와 Export 독립 감사도 이 값을 보존합니다. 후보별 모델·요청 재시도별 모델/라우팅 이력은 현재 `AiRecord`/`Candidate` 계약에서 제공되지 않으므로 추정하지 않습니다. 원시 Export의 요청·응답 시도 기록은 그대로 보존합니다.
- 서버는 문서/좌표/해시/건수와 응답을 검증하되, 의미적 귀속이나 심리적 기여를 인증하지 않습니다. 독립 감사 통과도 이를 대신하지 않습니다.

## 실제 파일럿에서 별도로 확인할 것 (이번 작업에서 미실행)

실제 사이트에는 접근·자동화·데이터 변경을 하지 않았습니다. 아래는 팀장 병합·배포 후 승인된 테스트 계정으로 사람이 실행할 시나리오입니다.

1. 같은 배포에서 기존 adoption-v1 세션을 다시 열어 기존 평가·결과가 유지되는지, 신규 일반 세션은 기존 길이 정책인지 확인합니다.
2. Chapter 선택 시에만 400–700자를 적용하고 399/701자는 거부하며, 이모지와 문단을 포함한 400/700자는 제출되는지 확인합니다.
3. 실제 모델에 여러 번 요청해 수락·거절·재수정·삭제·재열기를 섞습니다. 요청/후보/시도 식별자를 Export 원시 기록과 대사합니다. 모델 ID는 실제 저장값으로 확인하고 서비스 표시 이름으로 대체하지 않습니다.
4. 여러 Chapter 중 일부만 평가했을 때 결과가 차단되고, 새로고침·두 탭에서도 응답이 바뀌지 않으며 모두 저장한 뒤에만 공개되는지 확인합니다.
5. 최종 Export에서 기본 문서 재생과 Chapter 독립 감사를 함께 실행합니다. 실제 모델 응답의 지연·실패·재시도와 후보별 모델 식별 누락 여부도 별도로 확인합니다.
6. 참가자가 직접/후보/전역/미귀속의 차이를 이해하는지, 1–5개 Chapter의 경계가 자연스러운지, 평가 부담·소요 시간·소유감 문항이 적절한지 관찰합니다. 기술 테스트만으로 척도 타당성이나 실제 모델 품질을 판정하지 않습니다.


## 로컬 통합 검증 기록

- 환경: Windows + WSL2 Ubuntu, Node 24.22.3, pnpm 12.18.0, Python 3.14.4, Chrome 157.0.8103.78.
- 시작점: `research/issue15-reproducible-length-pilot@be17a7ac37071b79fa9c954122dda294e9c2da25`, 미저장 변경 없음.
- 서버·로컬 AI는 이 브랜치의 mock 구현입니다. 실제 파일럿 사이트/Bedrock/Nova 호출, 커밋, push, PR 수정은 하지 않았습니다.
- 기존 저장소·합성 산출물은 보존했습니다. 합성 기록 재생성은 `/tmp/pr16-chapter-synthetic`에만 수행했습니다.
- 최종 E2E 전용 DB: `cowrite-pr16-final-20261117`, blob 폴더: `/tmp/pr16-chapter-final-blobs-20261117`. 기존 기본 DB는 사용하지 않았습니다. 검증 자료는 삭제하지 않았습니다.
- 최종 Chapter Export: `/tmp/pr16-chapter-export-SI05bp`, 재생 결과: `/tmp/pr16-chapter-replay-PY0Ac4`. 중간 개발 검증의 별도 DB/Export도 삭제하지 않았습니다. `/tmp`는 임시 저장소이므로 영구 보관이 필요하면 별도 보관해야 합니다.
- 개발 서버 세션의 `sdk_tree_sha256=dev`는 SDK 버전 비교 연구에 사용하지 않습니다. 빌드 검사에서는 변형의 정식 build 스크립트로 SDK 해시를 주입했습니다.

| 실제 실행 | 결과 | 의미 |
|---|---|---|
| `uv run pytest` | 119 passed, 경고 1개 | Chapter 생성·길이·PRE/결과 게이트·응답 불변성·모델 미기록 처리 및 기존 adoption-v1/v2 포함 |
| `uv run ruff check .` / `uv run ruff format --check .` | 모두 통과, 40 files already formatted | 서버 코드·형식 |
| `pnpm check junhyun-review` | 모두 통과 | 요청한 변형의 최종 타입·SDK·규칙·빌드 |
| `pnpm e2e _template --mock` | 4 passed | 최종 SDK의 기본 틀 Mock 회귀 |
| `pnpm check` | 모두 통과 | 전체 변형 타입·규칙·빌드와 SDK 69 tests |
| `pnpm e2e junhyun-review` | 12 passed (Mock 8 + Live 4) | Chapter 파일럿과 기존 일반 세션, Unicode 399/400/700/701자, 수동 줄바꿈 제출 거부 |
| `E2E_SLOW=1 pnpm e2e _template` | 12 passed (Mock 4 + Live 8) | 기존 기본 틀, 오프라인·새로고침·다른 탭·lease 공백 복구까지 |
| `pnpm verify-sessions` (Chapter Live E2E에서 실행) | Chapter 세션 verified | 이벤트 seq/해시·스냅샷·최종 문서 재현 |
| `verify_chapter_export.mts` | verified 1, skipped 0, PASS | 최종 파일 해시·Manifest·Evidence·응답 대사 |
| `validate_sdk.mts` | 60 sessions / 608 events PASS | 기존 합성 기록의 SDK 재현·adoption 계약 |
| `validate_chapters.mts` | 60 sessions / 608 events / 264 AI requests / missing 0 | 전체 기록 Ledger 대사 |
| Export 변조 복사본 6종 | 모두 거부 | 모델 ID 변경, 후보 본문 변경, 요청 누락, 응답 누락, 이벤트 해시 변조, 이벤트 변조 후 재해시 |

변조 검사는 원본 Export를 바꾸지 않고 `/tmp` 복사본으로 실행했습니다. 파일 목록의 체크섬을 새로 계산한 경우에도 고정된 Evidence 지문과 대조해 거부하는지 확인했습니다. 결과 로그: `/tmp/pr16-negative-audit-final.json`.

초기 오류는 설치 anchor 불일치, 테스트용 버튼 파일 누락, 계약 버전 기대값 누락, E2E 등록 누락, 중복 alert 선택이었습니다. 이들을 수정한 뒤 재검증했습니다. 검사를 skip하거나 기준을 낮추지 않았습니다. pytest의 의존성 사용 중단 예정 경고는 남아 있으며, 새 의존성은 추가하지 않았습니다. 전체 검사와 E2E가 동시에 실행됐을 때 임시 trace CSS를 제품 CSS처럼 검사한 경고가 있었으나 검사 자체는 통과했습니다.

## 변경 파일 목록

- `editor/packages/editor-sdk/src/adoption.ts`
- `editor/packages/editor-sdk/src/api.ts`
- `editor/packages/editor-sdk/src/chapter-analysis.ts`
- `editor/packages/editor-sdk/src/chapter-review.ts`
- `editor/packages/editor-sdk/src/editor.ts`
- `editor/packages/editor-sdk/src/index.ts`
- `editor/packages/editor-sdk/src/mock.ts`
- `editor/packages/editor-sdk/src/session.ts`
- `editor/packages/editor-sdk/src/types.ts`
- `editor/packages/editor-sdk/test/chapter-analysis.test.ts`
- `editor/packages/editor-sdk/test/chapter-review.test.ts`
- `editor/scripts/experiments/issue15/CHAPTER_IMPLEMENTATION.md`
- `editor/scripts/experiments/issue15/CHAPTER_MVP.md`
- `editor/scripts/experiments/issue15/build_chapter_report.mts`
- `editor/scripts/experiments/issue15/validate_chapters.mts`
- `editor/scripts/experiments/issue15/verify_chapter_export.mts`
- `editor/variants/junhyun-review/AGENTS.md`
- `editor/variants/junhyun-review/app/ChapterReview.tsx`
- `editor/variants/junhyun-review/app/Results.tsx`
- `editor/variants/junhyun-review/app/Topic.tsx`
- `editor/variants/junhyun-review/app/Writer.tsx`
- `editor/variants/junhyun-review/e2e/chapter-pilot.spec.ts`
- `editor/variants/junhyun-review/playwright.config.ts`
- `server/backend/app/adoption.py`
- `server/backend/app/config.py`
- `server/backend/app/main.py`
- `server/backend/app/routes/ai.py`
- `server/backend/app/routes/chapters.py`
- `server/backend/app/routes/review.py`
- `server/backend/app/routes/sessions.py`
- `server/backend/app/routes/surveys.py`
- `server/backend/scripts/export.py`
- `server/backend/tests/test_chapter_review.py`
- `server/backend/tests/test_sessions.py`


## 2026-11-17 amendment: blinded independent judge comparison (offline only)

See [JUDGE_COMPARISON_V1.md](JUDGE_COMPARISON_V1.md). This additive research design distinguishes replay-verifiable records, LLM rubric judgments and participant authorship perception, retaining the legacy `human_pct` solely for compatibility. A portable, checksum-verified scripted judge fixture + validator + regression tests is available in [`judge_sim/`](judge_sim/), runnable with [`replay.sh`](replay.sh). **No production judge endpoint, real LLM run, randomization/reveal UI or participant survey extension has been implemented; neither the legacy Chapter v1 tests above nor the mock run establishes judge validity.** The proposed `log_only` and `log_plus_judge` conditions are disclosure arms, separate from the already implemented Chapter v2 writing-role emphases. PR remains Draft.

---

## 2026-11-17 추가 연구 체크포인트 — 단일 Bedrock 모델 평가

현재 사용 가능 모델로 공유된 **Amazon Nova 2 Lite 1종**으로 평가기 실험을 준비하고, 복수 공급자 평가를 필수 선행 조건에서 후속 검증으로 옮겼다. 현재 소스의 생성/평가 엔드포인트는 실제 Bedrock이 아닌 로컬 Mock 구현임을 유지한다. 동일 기반 모델을 생성/평가에 쓰는 경우 모델 계열 독립성은 없으며, 평가 호출의 논리적 분리만 수행한다.

실제 호출은 **0회**, 인간 평가/본 실험 **0건**이다. 계획 규모는 12개 통제 평가 단위 × Nova 1개 모델 × 3회 반복 = 36회이다. blind 패킷에서 참가자 자기표시 유래 `influence` 연결을 제거하고, 전체 문맥 및 원본-발췌 증거 해시를 검증하는 것이 첫 구현 단계이다. 실제 Bedrock 권한/모델 ID/readback은 아직 확인하지 않았다.

참고: [BEDROCK_SINGLE_MODEL_JUDGE_PLAN_V1.md](BEDROCK_SINGLE_MODEL_JUDGE_PLAN_V1.md). PR은 Draft 유지, 실제 모델 검증 및 승인 전 공개/배포 금지.
