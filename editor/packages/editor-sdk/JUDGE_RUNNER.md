# 독립 2×2 Chapter Judge Runner

새 코드는 SDK의 `src/offline/`, `tools/`, `test/` 안에만 있다. 일반 SDK 진입점과 참가자 화면에서는 import하지 않는다. 32-A Packet 계약·원본 이벤트/해시·연구 프로토콜·기존 팀장 관리 스크립트는 변경하지 않는다. CLI 기본값은 Mock이며, 이번 PR의 Bedrock 전송은 Stub으로만 검증한다.

## 실행 조건과 독립성

- 승인된 두 구성만 사용한다: Nova `global.amazon.nova-2-lite-v1:0` / `ap-northeast-2`, DeepSeek `deepseek.v3.2` / `us-east-1`. ID/리전은 실행 설정에 명시한다. 승인 목록 밖 ID, gpt-oss, 자동 대체는 거절한다. 두 모델의 리전을 고정한다. 실제 모델 권한과 요금은 승인 이후 별도 검증한다.
- 각 Chapter × 두 모델 × 각각 두 번 = 네 개의 독립 호출이다. 12 Chapter는 48개 호출이다. 과거 보호 문서의 단일 모델·3회 계획과 구분되며 이번 사용자 지시가 실행 설정의 기준이다. 모델별 생성 응답이나 이전 반복을 다음 입력에 넣지 않는다. 호출마다 system 하나와 user Packet 하나만 구성한다.
- `JUDGE_PROMPT_V1.md`의 승인된 바이트 SHA를 고정했다. 지시/루브릭 부분을 그대로 추출해 두 모델에 똑같이 제공하고 원본·추출 Prompt·루브릭 해시를 기록한다. 프롬프트가 바뀌면 실행을 거절한다. 이것은 V1 방법(`judge-v1-2x2`)이다. 자동 실행의 B6 방법(`judge-b6-pnoexample-2x2`, 계약 2.30.0, #106 팀원 결정 11/29)은 `server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt` 파일 전체를 system으로 쓰고 그 해시(`f07f7bdc…`, 버전 `chapter-judge-prompt-p-noexample-v1`)를 고정한다. 루브릭 해시는 V1과 같다. 워커 번들은 두 지시문을 모두 넣고 JOB의 방법으로 고른다. 수동 CLI `tools/chapter-judge-runner.ts`는 V1 전용이다.
- Runner는 32-A `verifyBlindChapterPacket`으로 모든 선택 Packet과 원본을 먼저 검증한다. 검증 실패가 하나라도 있으면 모델 호출 전 중단한다. 검증한 입력을 복사해 고정하고 외부 콜백이 원본을 바꿔도 평가 payload는 바뀌지 않는다.
- 원본 사건의 seq/해시나 influence를 수정하지 않는다. 32-A가 제거한 자기보고·그 파생 연결/설명·기존 Judge 결과·비공개 감사 자료를 모델 입력에 다시 넣지 않는다. 본문 자체의 자기주장을 의미적으로 식별·삭제하지는 않는다.

## 응답과 감사 기록

기존 응답 형식은 네 차원의 `ratings`, `rationale`만 허용한다. 점수 문자열 `1`~`5`, `uncertain`, `not_applicable`을 구분한다. 숫자 점수는 기존 Packet의 direct/candidate/global excerpt ID와 실제 포함된 비어 있지 않은 인용이 있어야 한다. uncertain/not_applicable은 인용 ID/문장을 null로 둔다. 네 차원·필드·값·인용을 엄격하게 검사하고 JSON 보정, 문자열/숫자 강제 변환, 코드 펜스 제거를 하지 않는다. 이 엄격 규칙은 V1 방법 그대로다(V1은 코드 펜스를 절대 벗기지 않는다). B6 방법은 같은 인용 계약을 B6 wire에 적용하는 팀원 검증기(`phase1_validation.dual()`, vendoring한 그대로)를 쓴다: 원문 그대로인 `RAW_STRICT`와, 응답 전체를 감싼 바깥 코드 펜스 정확히 하나만 벗긴 `SINGLE_FENCE_NORMALIZED`를 모두 기록하고, 판정은 `SINGLE_FENCE_NORMALIZED.strict_valid`다. 그 밖의 보정은 B6에서도 하지 않는다. 원문 해시, 정규화 여부, 검증기 버전(`chapter-judge-validator-b6-fence1-v1`)을 함께 남긴다.

`uncertainty`에는 모델이 낸 uncertain/not_applicable과 원문 설명을 보존한다. 숫자 평정에서는 별도 수치적 신뢰도를 추정하지 않는다. 인용의 존재는 기계적으로 검증하지만 의미적 관련성은 항상 `not_verified`다.

검증에 성공한 응답만 기존 `chapter-judge-rating-v1` 형식으로 unit_id/Packet SHA/judge_id/repeat_index/루브릭을 결합하고 response_sha256을 계산한다. B6는 봉인 전에 근거 별칭(E/A/D)을 영수증으로 V1 `EV:` ID로 되돌리고, 되돌린 판정이 V1 검증을 다시 통과해야 V1 Packet으로 봉인한다. 그래서 게시와 리포트는 V1 의미 그대로다. 되돌릴 수 없으면 그 시도는 `failed`(`mapping_invariant`, 재시도 없음)이고, 감사 기록은 B6 전용 `judge-call-record-v2`다(V1 기록의 키는 그대로). Mock judge_id에는 mock 접두사가 있으며 실제 모델 평가자로 오인하지 않게 한다. 이 정규 평가 기록과 파싱 결과, Provider 원문은 서로 구분한다.

각 독립 호출에는 run/unit/Packet SHA, 모델/Provider/리전, Prompt/루브릭 버전·해시, 반복 1/2, 독립 호출 ID를 붙인다. 재시도는 같은 호출 ID의 다른 attempt ID/ retry_index로 남긴다. 기본 재시도는 0이며 설정한 경우 Provider가 retryable로 분류한 전송 오류만 재시도한다. 스키마/인용 실패를 다시 뽑아 조용히 정상 처리하지 않는다.

호출 전에 `attempt_started`, 종료 시 `attempt_finished`를 JSONL에 추가한다. 원본 응답·해시·파싱 결과·검증 결과·오류·설정·시각·사용량·가격 해시·비용 상태를 보존한다. 실패도 제외하지 않는다. 감사 쓰기가 실패하면 후속 호출을 중단한다. 시간 초과는 AbortSignal로 알리고 unknown 사용량으로 기록한다. Provider가 취소를 무시하고 응답하면 `late_response`로 원본과 사용량을 추가하되 평가는 수락하지 않는다. 비용 집계는 같은 attempt의 늦은 영수증을 한 번만 반영한다. 중단되어 시작만 남은 시도도 unknown 비용으로 집계한다.

CLI의 `judge/attempts.jsonl`은 추가 전용 원본 감사다. `judge/costs.json`은 재계산 가능한 집계이며 늦은 영수증이 들어오면 갱신한다. 프로세스가 강제로 종료된 경우 공급자가 실제 청구했는지는 B2에서 별도로 대사해야 한다. 정규화된 parsed_response 및 raw_response는 실패해도 보존한다. 판단 출력에 원본 Packet/전체 원본 문서/비공개 계보를 중복 저장하지 않는다.

Mock 실행에서 `provider=scripted-mock`, `actual_model_id=null`, `execution_mode=mock`이며 `model_id`는 목표 모델 설정이다. 실제 Nova/DeepSeek 응답을 받았다고 주장하지 않는다. 기본 Mock은 네 차원 모두 uncertain이며 과학적 평정 성능을 모사하지 않는다.

## Bedrock 어댑터 설계

`bedrockConverseRequest`가 승인된 모델 ID와 리전으로 단일 대화와 추론 설정을 만든다. Node CLI는 승인된 실행에서만 기존 Python boto3를 호출하며, 자동 재시도를 끈다. 원본 영수증, 오류, 토큰과 누락된 과금 정보는 감사에 남긴다. 연결 어댑터는 로컬 Stub으로 확인했고 실제 계정 호출은 승인 이후 검증한다.

공식 구조 참고: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html . 이 참고는 두 ID의 실제 계정/리전 지원을 확인했다는 뜻이 아니다.

## USD 계산과 unknown

잠정 요금은 사용자 예시이며 공식 확인값이 아니다. `user-provisional-2026-11-18-v1`, 적용 대상 리전·설정일·출처를 고정하고 official_effective_date/verified_on은 null로 둔다. 공식 재확인 위치는 https://aws.amazon.com/bedrock/pricing/ 이다. Decimal 문자열과 BigInt picoUSD로 계산하며 합산 전에 센트 단위로 반올림하지 않는다.

`input_tokens × input_rate / 1,000,000 + output_tokens × output_rate / 1,000,000`으로 모델별 독립 계산한다. 사용량 누락·잘못된 토큰 수·리전 가격 누락·미해결 추가 청구는 `status=unknown`, `estimated_usd=null`이다. `known_subtotal_usd`는 확인된 부분의 소계일 뿐 전체 비용이 아니다. 추론/캐시/기타 청구의 출력 토큰 포함 여부가 확인되지 않으면 임의로 더하거나 무료라고 간주하지 않는다. 전체 Provider 반환과 미해결 항목을 함께 보존한다.

요금 적용이 확인되지 않은 service tier/performance 구성이나 Provider 영수증에 숨은 SDK 재시도도 비용 unknown으로 표시한다. B2에서 서비스 자체 재시도를 비활성화하고 실제 청구 항목을 대사해야 한다.

호출별, 모델별, Chapter×모델의 두 반복 합계, Chapter 네 호출 합계, 문서별, 파일럿 전체를 집계한다. 재시도·실패의 알려진 사용량도 비용에 포함한다. 부분 Chapter 선택은 전체 문서 비용으로 표시하지 않는다. 사전 계산은 검증 Manifest의 실제 Chapter 수를 사용한 전체 문서 예상도 따로 제공한다.

**가정 예시: 호출마다 입력 10,000 / 출력 1,000 토큰, 추가 청구·재시도 없음.** Mock 기본 사용량도 실제 토큰 계측이 아닌 이 가정이다.

| 단위 | Nova USD | DeepSeek USD | 합계 USD |
|---|---:|---:|---:|
| 모델별 한 번 | 0.00550 | 0.00805 | — |
| 모델별 두 번 | 0.01100 | 0.01610 | 0.02710 / Chapter |
| Manifest가 4 Chapter인 글 한 편 | 0.04400 | 0.06440 | 0.10840 |
| 12 Chapter 파일럿 | 0.13200 | 0.19320 | 0.32520 |

일반 문서는 실제 Manifest Chapter 수 N에 대해 위 가정에서 `0.02710 × N USD`다. 실제 Packet의 토큰 수나 실제 청구액을 이 값으로 단정하지 않는다.

## Mock CLI (editor/에서)

```bash
node --import tsx packages/editor-sdk/tools/chapter-judge-runner.ts \
  /tmp/verified-export <신뢰한_manifest_파일_SHA> /tmp/selected-unit-ids.json /tmp/new-run-output [/tmp/config.json]
pnpm --filter @whomade/editor-sdk exec vitest run test/judge-runner.test.ts
```

선택 파일은 검증된 unit_id 문자열 배열이다. 연구 표본을 자동 선정하지 않으며 연구 파일럿에는 명시적으로 승인된 12개 ID를 제공한다. config는 run_id, 정확한 두 models, settings, prices, max_retries, mock_tokens(input/output)를 선택 설정한다. 출력은 Git 작업 트리 밖의 새 폴더에 쓰고, `packets/`, `private-source-audit/`, `judge/`로 분리한다. private-source-audit는 모델 입력 금지다. 실행 기록의 시각·실행 ID는 실제 실행을 구분한다. 동일 ID/입력/Mock 응답/주입 시계를 쓰는 테스트에서는 전체 결과가 재현된다. temperature=0 자체는 실제 모델 결정론의 증거가 아니다.

## 참가자 공개용 산출물과 분석

Runner는 비공개 출력 디렉터리의 `judge/participant-import.json`에 검증된 세션·Manifest·Evidence·문서 해시에 묶인 슬롯을 만든다. 종료되지 않은 슬롯, 실패, 검증 오류를 명시한다. Runner는 파일의 SHA-256을 출력과 `judge/participant-import-sha256.json`에 기록한다. 권한이 있는 실험 담당자가 이 SHA와 함께 `uv run python -m scripts.publish_judge FILE SHA256`을 실행한다. 게시에는 세션별 성공 슬롯이 하나 이상 필요하다. 같은 해시의 재전송은 멱등이며 최초 게시 시각, 실행 ID, 투영과 원본 파일 SHA를 보존한다. 참가자에게는 원본 응답이나 비공개 출처 연결표를 반환하지 않는다.

Export의 `judge_disclosure.json`은 참가자가 아닌 연구자용이다. `node --import tsx packages/editor-sdk/tools/judge-study-analysis.ts EXPORT MANIFEST_SHA NEW_OUTPUT`으로 배정 기준 RQ1과 차원별 RQ2를 만든다. 측정 코호트(환경·채널별 배정 범위. Chapter v6는 v5와 배정 키를 공유하지만 같은 범위 안에서도 따로 셈)마다 참가자별 첫 등록 세션으로 RQ1 비교를 계산하고, 누락·실제 공개 확인·Mock 공개·공개 불가를 따로 센다. 공개 불가 영수증은 이후 게시와 독립적으로 유지된다. RQ2는 실제 비교한 점수쌍의 분모를 기록한다. RQ2는 사람 평가의 `rubric_version`이 세션 루브릭(META 저장값, 없으면 예전 세션은 `chapter-contribution-v1`)과 같고 Judge 결과의 `rubric_version`이 `chapter-contribution-v1`인 글뭉치만 쓴다. 사람 평가가 다르거나 세션 루브릭을 정할 수 없으면 `human_rubric_mismatch`, Judge 결과가 v1이 아니면 `judge_rubric_mismatch`로 뺀다. 철회한 단일 B(`chapter-judge-disclosure-b-only-v1`) 범위는 완료쌍 기술통계만 내고 A/B 효과는 계산하지 않는다. Chapter v6의 소유감 역방향 루브릭(`chapter-contribution-ownership-inverse-v2`, 1 = 나, 5 = AI)은 사람 평가 전용이고 원점수를 그대로 둔다. Judge 지시문의 기준은 v1 그대로다.

## 유료 실행 전 확인

별도 승인 이후에만 CLI config의 `bedrock` 객체에 `authorization`, `max_estimated_usd`를 넣고 `COWRITE_JUDGE_BILLABLE_TRANSPORT=explicitly-approved`를 사용한다. Runner는 실제 Converse 요청의 UTF-8 바이트와 요청 형식 여유분, 설정된 최대 출력 토큰으로 각 호출의 예산을 잡는다. 선택 항목 `input_token_upper_bound`로 이 예비 입력량을 더 제한할 수 있다. 검증 요금표와 자동 재시도 0이 필요하다. 입력량이나 예상 총액이 상한을 넘으면 호출 전에 중단하고 `judge/budget.json`에 이유를 남긴다. 이 추정은 토크나이저 실측이나 청구 보장이 아니다. 전송 오류의 안전한 진단 분류는 감사 시도 기록에 남긴다. 타깃 계정의 IAM, 리전, 추론설정·토큰 상한, 부가 비용, 실제 청구 대사가 유료 실행 전후에 필요하다.

계정 승인 이후에는 실제 usage·캐시·추론 토큰, 모델 버전과 오류 영수증을 대사한다. 반복 견고성과 근거의 의미적 관련성은 인간 코더를 포함한 별도 품질 검증 대상이다.

## 파일럿·본 연구 공개 활성화와 운영 승인

1. **서버부터 확인한다.** SDK와 Backend 계약은 2.30.0이다. 이 절은 수동 v6 이하 경로를 다룬다(Judge 공개는 2.22.0, Chapter v6 공개는 2.24.0, 본 연구의 Chapter v6와 A/B 공개는 2.25.0에서 추가. 2.26.0은 참가자 동의·온보딩 API를 더했고 Judge 동작은 바꾸지 않음. 2.30.0의 Judge 방법 선택은 자동 v7에만 있고 수동 경로는 V1 그대로). 승인된 배포에 앞서 대상 API의 `GET /api/v1/health`에서 `contract_version`과 `git_sha`를 대조한다. 서버의 `JUDGE_DISCLOSURE_ENABLED` 기본값은 false다. 동의와 배정은 지정 Judge UI 세션(`junhyun-review-replay-judge-ordinal-v2`, Chapter v6의 `junhyun-review-pilot-chapter-judge-ab-v6`)에서 로컬, 파일럿 Preview, 본 연구(`study`, Chapter v6 A/B만, 아래)일 때 유효하다. 일반 파일럿 /v는 v6에 한해 `JUDGE_STANDARD_PILOT_ENABLED`(기본 false)도 켜졌을 때만 동의를 받는다. 이 값은 운영에서 꺼 두며, 켜는 것은 일반 파일럿 연구 조건에 대한 별도 팀장 결정이다. Preview 정책은 이 값과 무관하다. 본 연구(`study`, 팀장 결정 2026-11-25)는 Chapter v6 A/B(`junhyun-review-pilot-chapter-judge-ab-v6`)에 한해 `JUDGE_DISCLOSURE_ENABLED`만으로 동의를 받고(`JUDGE_STANDARD_PILOT_ENABLED`는 보지 않음), ordinal-v2는 받지 않는다. 본 연구의 배정 범위는 `chapter-judge-disclosure-ab-v4#study#main`이라 파일럿 군과 섞이지 않는다. 본 연구 서버는 `BEDROCK_MODEL_ID`가 카탈로그 모델(`deepseek.v3.2`)이 아니면 시작하지 않으므로, 아래 확인 명령과 게시도 그 값을 함께 준 설정에서 돌린다. v6의 공개 버전은 `chapter-judge-disclosure-ab-v4`(철회한 v5 A/B와 같은 배정 키), B 화면은 `bar-dots-v1`이다. 승인된 서버 실행 환경에서 아래 명령으로 실제 설정을 확인할 수 있다. 값은 프로세스가 읽는 실행 설정과 동일해야 한다.

   ```bash
   # server/backend
   uv run --offline --frozen python -c 'from app.config import CONTRACT_VERSION, get_settings; s = get_settings(); print(CONTRACT_VERSION, s.app_env, s.judge_disclosure_enabled, s.judge_standard_pilot_enabled, s.study_variants)'
   ```

2. **변형을 그다음 빌드한다.** 승인된 빌드에만 `NEXT_PUBLIC_JUDGE_DISCLOSURE=1`을 준다. Chapter v6 동의 체크박스는 이 빌드 플래그와 서버 `GET /api/v1/sessions/judge-consent`의 `enabled`가 모두 참일 때만 나타난다. 빌드 플래그가 켜져도 서버가 이 환경·채널에서 동의를 받지 않으면 체크박스가 숨겨지고 일반 v6 세션을 만든다(local·pilot·study. 계약 2.24.0까지의 `study` 서버는 `chapter_v6`가 false라 Chapter v3였다). 빌드 시 번들에 포함되는 값이므로 기존 정적 번들에는 런타임 값을 바꿔도 적용되지 않는다. 참가자 Results는 저장된 동의·UI 버전·배정으로 Backend가 계산한 baseline의 `judge_disclosure_active`를 따른다. 신규 참여가 비활성화되거나 동의하지 않으면 기존 Chapter 평가와 POST 흐름이 동작한다. 이미 동의한 세션의 배정과 공개 영수증은 저장된 자극의 일부다.

3. **Runner로 검증된 내보내기를 사용한다.** 원본 Export의 승인된 Manifest SHA와 파일 SHA, Chapter evidence, 선택된 unit ID를 확인한다. `scripts.judge_converse`는 Runner의 비공개 표준입력 어댑터다. 직접 사용 가능한 CLI 옵션은 없다. 유료 승인 없이 실행하면 종료한다. 유료 실행 전 계정의 모델·리전·IAM 가용성, 추론 설정, 확인된 요금표, 상한, 각 호출 1회와 자동 재시도 0을 검증한다. 위 Bedrock 절의 Runner 설정과 `COWRITE_JUDGE_BILLABLE_TRANSPORT` 가드가 모두 필요하다. 실패·비용 불명·검증 실패는 시도별로 구분한다. 전송자의 stderr 마지막 4 KiB에서 인식한 실패 유형만 남기며 원문·경로·인증정보는 감사 시도 오류에 복사하지 않는다.

4. **게시 전 대상과 파일을 대조한다.** 담당자는 승인된 Backend와 같은 `APP_ENV`, `DDB_TABLE`, `DDB_ENDPOINT_URL`, `JUDGE_DISCLOSURE_ENABLED`(본 연구는 `BEDROCK_MODEL_ID`도) 설정과 해당 테이블에 필요한 권한을 확인한다. 게시는 로컬·파일럿·본 연구에서만 된다. 로컬 Mock 투영은 로컬에만 게시할 수 있다. `uv run python -m scripts.publish_judge --help`에서 확인한 인자는 `source`와 신뢰된 `sha256`이다. 위 게시 명령으로 원본 Import SHA를 검사하면 게시기가 저장 세션의 동의, 동결된 Manifest·Evidence·최종 문서 지문, 성공 슬롯을 확인한 뒤 `RESULT`를 조건부로 한 번 쓴다. 같은 투영의 재시도는 최초 게시 정보를 유지한다. 오류가 나면 실행 ID·Import SHA·대상 세션을 읽기 전용 Export로 확인한다. 일부 세션이 먼저 게시됐을 수 있고, 다른 투영으로 덮어쓰거나 기존 `RESULT`를 자동 철회하는 기능은 없다. 참가자가 먼저 확인한 `unavailable` 영수증도 이후 게시로 바뀌지 않는다.

코드 병합, 파일럿 기능 활성화, 일반 파일럿 /v의 Judge 공개(`JUDGE_STANDARD_PILOT_ENABLED`), 유료 Bedrock 실행, 11월 24일 실험 적용은 각각 별도의 팀장 결정이다. 본 연구에서 A/B 공개를 허용하는 것은 2026-11-25에 정했고, 실제로 켜는 값은 본 연구 태스크 정의의 `--judge-disclosure-enabled`다(`server/infra/README.md` "본 연구 배포"). 배포 워크플로와 서버 운영 설정은 팀장이 관리한다.

## v7 자동 평가 Runner (계약 2.28.0)

Python 셸은 JOB, lease, fencing, CONTROL, Bedrock 호출, 감사 기록 저장과 게시를 맡는다.
Node 자식 프로세스는 세션 하나의 비공개 Export를 읽고 기존 V1 Packet, 요청 구성,
응답·인용 검증, 봉인 및 참가자 게시용 투영을 재사용한다.

main에는 #92의 서버 JOB/CALL 빌더, 참가자 대기 상태 API, WAIT 기록,
`validated_units` 진행률 집계가 있다. #84 대기 화면은 개발용 어댑터로 동작한다.
운영 Python 셸은 `server/backend/judge_worker/`(계약 2.29.0, `python -m judge_worker [--once]`. JOB마다 방법을 고르는 것은 2.30.0, server SPEC 5.13)이고, 배포와 실제 상태 API의 화면 연결은 후속 작업이다. 본 연구의 v7 세션은
서버에서 `JUDGE_ENQUEUE_ENABLED`가 켜져 있을 때만 허용된다. 환경별 규칙은 main SPEC을 따른다.

| 구분 | 수동 v6 이하 | 자동 v7 |
|---|---|---|
| 대상 | 명시적으로 고른 표본 ID | 한 세션의 동결된 모든 글뭉치 |
| 호출 | 기존 승인된 경로 | Python 셸과 JSON Lines IPC |
| 동시성 | 기존 순차 실행 | 모델별 최대 2건, 전체 최대 4건 |
| 재시도 | 기존 수동 규칙 | 최초 호출을 포함해 슬롯당 최대 2회. 기술 재시도와 D02 추가 라운드가 상한을 공유 |
| 게시 | 기존 수동 검토 | Python 셸이 fencing을 적용한 트랜잭션으로 한 번 게시 |
| 감사 | 기존 수동 규칙 | 게시 전 V1 검증, RQ2 분석 전 독립 Replay 감사 |
| 비용 | 기존 승인 절차 | Python 셸의 승인, 비용 예약 및 CONTROL |

`editor/`에서 `pnpm --filter @whomade/editor-sdk build:judge-worker`를 실행하면
`editor/dist/judge-worker-entry.mjs`가 생성된다. Node 22 이상으로 실행하며
운영 배치 경로는 Python 셸 통합 때 정한다. 세션마다 자식 프로세스를 하나 사용한다.
빌드에 포함한 V1 Prompt는 기존 승인 Prompt·Rubric 해시로 검증한다.

`server/backend`에서 `uv run python -m scripts.export --out <dir> --session <member>/<sid>` 또는
`scripts.export.export_session(out, member, sid)`를 사용한다. 출력은 새 비공개 폴더나 빈 폴더다.
대상 세션과 해당 v7 Worker 파티션만 Query한다. 이벤트가 빠진 읽기는 같은 범위에서 다시 시도한다.
결손이 남으면 단일 Export는 manifest 작성 전에 거절한다. 전체 Export의 연구용 결손 보고 동작은 그대로다.
셸이 루트 `manifest.json` 원문 바이트의 해시를 Node에 전달하고 종료 경로마다 임시 Export를 정리한다.
Node는 Packet, 요청 본문 및 후보 결과를 메모리에 둔다. DynamoDB·S3 접근과 IAM은 셸 통합에서 맡는다.

### JSON Lines 인계

메시지 타입은 `tools/judge-worker-protocol.ts`, 공유 시나리오는 저장소 루트
`contract/judge-worker/`에 있다. 한 줄에 UTF-8 JSON 객체 하나를 LF로 구분하며,
객체당 최대 1,000,000바이트다. stdout은 IPC 전용이다. 셸은 stderr를 4 KiB로 제한하고
요청이나 응답 본문을 진단에 남기지 않는다.

| 방향 | 메시지 | 계약 |
|---|---|---|
| 셸 → Node | `start` | 프로토콜 `judge-worker-ipc-v1`, 단일 Export 경로·manifest SHA, member·SID, 고정 JOB run ID, V1 설정·요금표·모드, 기존 기록 및 사용한 try. 슬롯 키는 `unit_id#model_key#repeat_index`. |
| Node → 셸 | `invoke` | 상관 ID, 슬롯, `try`, `round`, 고정 attempt·independent-call ID, Packet SHA, 기존 Converse 요청, `call_start_items`용 십진 문자열 `reserve_usd`. |
| 셸 → Node | `reply` | 같은 상관 ID. 성공 시 Converse 영수증, 거절 시 아래 사유. |
| Node → 셸 | `record` | 같은 상관 ID와 V1 검증·결과·사용량·비용·해시. 원본 응답은 셸에서 보존. |
| 셸 → Node | `stop` | 마감, lease 상실, 일시 중지 또는 취소. Node가 추가 호출을 멈추고 당시 검증된 결과로 부분 결과를 반환. |
| Node → 셸 | `result` | 참가자 게시용 import 배열, 정규화한 import SHA-256, 모든 SlotSummary. 게시할 유효 평가가 0건이면 배열이 비어 있음. |

셸은 활성 fencing 아래 `call_finish_items`로 `record`를 순서대로 저장한 뒤 추가 호출을
승인하거나 `result`를 처리한다. 저장에 실패하면 새 호출과 게시를 중단한다.
`record` ACK는 없다. 인계 시 셸이 일관된 CALL 스냅샷과 이전 레코드를 제공한다.
Node는 슬롯·시도 ID, Packet·요청 해시를 확인하고 저장된 평가를 다시 봉인해 이전 성공을 검증한다.
WAIT와 사람 응답 기록이 바뀌면 Export 해시는 바뀔 수 있고 동결 Packet 해시는 유지된다.

| 응답 또는 상황 | 처리 |
|---|---|
| `retry_later` | 호출 시작 전 경합. IPC 상관 ID를 새로 발급하고 약 1.5초 뒤 제한적으로 같은 try와 attempt ID를 다시 요청한다. |
| `budget` | CALL 생성 전 거절. 이미 확정된 시도의 상태와 ID를 요약과 import에 유지한다. 이력이 없으면 결측이며 새 try를 소비하지 않는다. |
| `transport_error` | 영속 CALL이 시작됐을 때 사용한다. `throttle` / `throttled`, `timeout`, `5xx`, `unknown_billing` 코드만 승인된 기술 재시도 후보다. |
| IPC 무응답 75초 | 요약은 무응답 시도의 ID와 `unknown_billing`을 남긴다. 확정된 try 수와 이전 감사 레코드는 유지한다. 게시용 V1 import에는 해당 슬롯을 `missing`으로 표현한다. 셸이 CALL·청구를 대사하며 Node는 그 시도를 재호출하지 않는다. |
| `lease_lost`, `deadline`, `paused`, `cancel` | 호출을 중단하고 당시 검증된 결과만 봉인한다. 취소 뒤의 부분 결과는 셸의 인계 자료다. |
| 잘못된 IPC, 결과 전 stdin EOF | 비정상 종료하며 성공한 부분 결과를 보내지 않는다. |

최초 라운드는 글뭉치마다 네 슬롯과 허용된 기술 재시도를 끝낸다. 유효 평가가
0건일 때만 D02 추가 라운드를 허용한다. 이전 시도가 한 번인 슬롯은 형식·인용 검증
실패를 포함해 추가 후보가 될 수 있다. 셸은 첫 추가 호출 전에 `extra_round_slots`의
적격 목록을 같은 lease에서 한 번 확정하고 새 lease에서는 영속 CALL로 판정을 다시 수행한다.
이전 epoch의 미완료 CALL은 try를 소비한다. 유효하지 않거나 늦은 결과는
`validated_units`를 올리지 않으며 이미 확정된 성공 슬롯을 재호출하지 않는다.

셸은 매 호출 전에 fencing, 마감 여유, CALL 중복, CONTROL 및 세션·일 비용 상한을 검사한다.
리허설 전 잠정값은 0.5 vCPU/1 GB, 동시 세션 1개, 동결 뒤 300초 마감, 마감 80초 전
신규 호출 종료 및 15초 전 게시 종료다. 비용은 세션 USD 1.00, 하루 USD 30 상한과
월 USD 50 경보를 사용한다. lease 상실 후의 응답은 셸이 `call_late_items`(JOB이 열려 있을 때만, 취소 뒤에는 쓰지 않음)로 대사한다. 요금표 날짜(`configured_on`·`official_effective_date`·`verified_on`)는 `YYYY-MM-DD`만 받으며(`isPriceDate`), 셸의 `check_prices`도 같은 규칙이다.
자동 게시 전 기존 수동 게시 검증을 공용 함수로 추출하고 350 KB 검사까지 적용한 뒤
`publish_transaction`으로 한 번 쓴다. 수동 게시기는 Worker JOB 세션을 거절한다.
import SHA는 Node `sha256Json`과 Python `app.hashing.jcs_bytes`의 RFC 8785 규칙을
따르며 마지막 줄바꿈이 없다. 수동 CLI 파일 바이트 해시 규칙은 그대로다.

셸에서 자식을 다시 실행할 때마다 새 lease를 claim한다. stop과 같은 청크에서 수신하여
검증을 끝내지 못한 성공·전송 오류 응답은 요약에 시도 ID와 `unknown_billing`을 남긴다.
취소 전에 명시적으로 거절된 호출은 이전 확정 시도에 영향을 주지 않는다. lease가 유효한
상태에서 stop 이후 들어온 응답의 검증·비용 대사는 셸 통합에서 정한다.

#96의 `withdraw_member` v3은 `JW#<member>#<sid>`의 JOB·ATTEMPT·CALL,
`JUDGEQ#study` 큐 포인터와 `blobs/judge/<member>/<sid>/` 원문 객체의 모든 버전과 삭제
마커까지 지운다. 잡고 있거나 잡을 수 있는 JOB이 있으면 종료 코드 2로 멈춘다. 워커를
중단하거나 CONTROL을 일시 정지한 뒤 `--judge-stopped`로 확인한다(서버 SPEC 6.4).
임시 Export 및 Packet 정리와 탈퇴 후 늦은 쓰기·재게시 차단은 운영 셸 통합에서 검증한다.

DynamoDB Local에서 검사할 때 번들을 먼저 빌드하고, `server/backend`에서
`uv run pytest tests/test_judge_worker_ipc.py tests/test_export.py tests/test_judge_job.py`를
실행한다. 번들이 없으면 IPC 테스트는 빌드 명령을 안내하며 실패한다. Python 하네스는
합성 Converse 응답과 실제 서버 트랜잭션 빌더를 사용한다. 실모델 성능과 비용은 W09에서 측정한다.
`JUDGE_TEST_REAL_IPC_TIMEOUT=1`과 `-k real_wire_timeout`을 사용하면 두 번째 시도의
합성 응답을 보류하고 실제 75초 무응답을 검증한다.
