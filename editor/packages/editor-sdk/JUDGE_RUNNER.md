# 독립 2×2 Chapter Judge Runner

새 코드는 SDK의 `src/offline/`, `tools/`, `test/` 안에만 있다. 일반 SDK 진입점과 참가자 화면에서는 import하지 않는다. 32-A Packet 계약·원본 이벤트/해시·연구 프로토콜·기존 팀장 관리 스크립트는 변경하지 않는다. CLI 기본값은 Mock이며, 이번 PR의 Bedrock 전송은 Stub으로만 검증한다.

## 실행 조건과 독립성

- 승인된 두 구성만 사용한다: Nova `global.amazon.nova-2-lite-v1:0` / `ap-northeast-2`, DeepSeek `deepseek.v3.2` / `us-east-1`. ID/리전은 실행 설정에 명시한다. 승인 목록 밖 ID, gpt-oss, 자동 대체는 거절한다. 두 모델의 리전을 고정한다. 실제 모델 권한과 요금은 승인 이후 별도 검증한다.
- 각 Chapter × 두 모델 × 각각 두 번 = 네 개의 독립 호출이다. 12 Chapter는 48개 호출이다. 과거 보호 문서의 단일 모델·3회 계획과 구분되며 이번 사용자 지시가 실행 설정의 기준이다. 모델별 생성 응답이나 이전 반복을 다음 입력에 넣지 않는다. 호출마다 system 하나와 user Packet 하나만 구성한다.
- `JUDGE_PROMPT_V1.md`의 승인된 바이트 SHA를 고정했다. 지시/루브릭 부분을 그대로 추출해 두 모델에 똑같이 제공하고 원본·추출 Prompt·루브릭 해시를 기록한다. 프롬프트가 바뀌면 실행을 거절한다.
- Runner는 32-A `verifyBlindChapterPacket`으로 모든 선택 Packet과 원본을 먼저 검증한다. 검증 실패가 하나라도 있으면 모델 호출 전 중단한다. 검증한 입력을 복사해 고정하고 외부 콜백이 원본을 바꿔도 평가 payload는 바뀌지 않는다.
- 원본 사건의 seq/해시나 influence를 수정하지 않는다. 32-A가 제거한 자기보고·그 파생 연결/설명·기존 Judge 결과·비공개 감사 자료를 모델 입력에 다시 넣지 않는다. 본문 자체의 자기주장을 의미적으로 식별·삭제하지는 않는다.

## 응답과 감사 기록

기존 응답 형식은 네 차원의 `ratings`, `rationale`만 허용한다. 점수 문자열 `1`~`5`, `uncertain`, `not_applicable`을 구분한다. 숫자 점수는 기존 Packet의 direct/candidate/global excerpt ID와 실제 포함된 비어 있지 않은 인용이 있어야 한다. uncertain/not_applicable은 인용 ID/문장을 null로 둔다. 네 차원·필드·값·인용을 엄격하게 검사하고 JSON 보정, 문자열/숫자 강제 변환, 코드 펜스 제거를 하지 않는다.

`uncertainty`에는 모델이 낸 uncertain/not_applicable과 원문 설명을 보존한다. 숫자 평정에서는 별도 수치적 신뢰도를 추정하지 않는다. 인용의 존재는 기계적으로 검증하지만 의미적 관련성은 항상 `not_verified`다.

검증에 성공한 응답만 기존 `chapter-judge-rating-v1` 형식으로 unit_id/Packet SHA/judge_id/repeat_index/루브릭을 결합하고 response_sha256을 계산한다. Mock judge_id에는 mock 접두사가 있으며 실제 모델 평가자로 오인하지 않게 한다. 이 정규 평가 기록과 파싱 결과, Provider 원문은 서로 구분한다.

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

1. **서버부터 확인한다.** SDK와 Backend 계약은 2.28.0이다. 이 절은 수동 v6 이하 경로를 다룬다(Judge 공개는 2.22.0, Chapter v6 공개는 2.24.0, 본 연구의 Chapter v6와 A/B 공개는 2.25.0에서 추가. 2.26.0은 참가자 동의·온보딩 API를 더했고 Judge 동작은 바꾸지 않음). 승인된 배포에 앞서 대상 API의 `GET /api/v1/health`에서 `contract_version`과 `git_sha`를 대조한다. 서버의 `JUDGE_DISCLOSURE_ENABLED` 기본값은 false다. 동의와 배정은 지정 Judge UI 세션(`junhyun-review-replay-judge-ordinal-v2`, Chapter v6의 `junhyun-review-pilot-chapter-judge-ab-v6`)에서 로컬, 파일럿 Preview, 본 연구(`study`, Chapter v6 A/B만, 아래)일 때 유효하다. 일반 파일럿 /v는 v6에 한해 `JUDGE_STANDARD_PILOT_ENABLED`(기본 false)도 켜졌을 때만 동의를 받는다. 이 값은 운영에서 꺼 두며, 켜는 것은 일반 파일럿 연구 조건에 대한 별도 팀장 결정이다. Preview 정책은 이 값과 무관하다. 본 연구(`study`, 팀장 결정 2026-11-25)는 Chapter v6 A/B(`junhyun-review-pilot-chapter-judge-ab-v6`)에 한해 `JUDGE_DISCLOSURE_ENABLED`만으로 동의를 받고(`JUDGE_STANDARD_PILOT_ENABLED`는 보지 않음), ordinal-v2는 받지 않는다. 본 연구의 배정 범위는 `chapter-judge-disclosure-ab-v4#study#main`이라 파일럿 군과 섞이지 않는다. 본 연구 서버는 `BEDROCK_MODEL_ID`가 카탈로그 모델(`deepseek.v3.2`)이 아니면 시작하지 않으므로, 아래 확인 명령과 게시도 그 값을 함께 준 설정에서 돌린다. v6의 공개 버전은 `chapter-judge-disclosure-ab-v4`(철회한 v5 A/B와 같은 배정 키), B 화면은 `bar-dots-v1`이다. 승인된 서버 실행 환경에서 아래 명령으로 실제 설정을 확인할 수 있다. 값은 프로세스가 읽는 실행 설정과 동일해야 한다.

   ```bash
   # server/backend
   uv run --offline --frozen python -c 'from app.config import CONTRACT_VERSION, get_settings; s = get_settings(); print(CONTRACT_VERSION, s.app_env, s.judge_disclosure_enabled, s.judge_standard_pilot_enabled, s.study_variants)'
   ```

2. **변형을 그다음 빌드한다.** 승인된 빌드에만 `NEXT_PUBLIC_JUDGE_DISCLOSURE=1`을 준다. Chapter v6 동의 체크박스는 이 빌드 플래그와 서버 `GET /api/v1/sessions/judge-consent`의 `enabled`가 모두 참일 때만 나타난다. 빌드 플래그가 켜져도 서버가 이 환경·채널에서 동의를 받지 않으면 체크박스가 숨겨지고 일반 v6 세션을 만든다(local·pilot·study. 계약 2.24.0까지의 `study` 서버는 `chapter_v6`가 false라 Chapter v3였다). 빌드 시 번들에 포함되는 값이므로 기존 정적 번들에는 런타임 값을 바꿔도 적용되지 않는다. 참가자 Results는 저장된 동의·UI 버전·배정으로 Backend가 계산한 baseline의 `judge_disclosure_active`를 따른다. 신규 참여가 비활성화되거나 동의하지 않으면 기존 Chapter 평가와 POST 흐름이 동작한다. 이미 동의한 세션의 배정과 공개 영수증은 저장된 자극의 일부다.

3. **Runner로 검증된 내보내기를 사용한다.** 원본 Export의 승인된 Manifest SHA와 파일 SHA, Chapter evidence, 선택된 unit ID를 확인한다. `scripts.judge_converse`는 Runner의 비공개 표준입력 어댑터다. 직접 사용 가능한 CLI 옵션은 없다. 유료 승인 없이 실행하면 종료한다. 유료 실행 전 계정의 모델·리전·IAM 가용성, 추론 설정, 확인된 요금표, 상한, 각 호출 1회와 자동 재시도 0을 검증한다. 위 Bedrock 절의 Runner 설정과 `COWRITE_JUDGE_BILLABLE_TRANSPORT` 가드가 모두 필요하다. 실패·비용 불명·검증 실패는 시도별로 구분한다. 전송자의 stderr 마지막 4 KiB에서 인식한 실패 유형만 남기며 원문·경로·인증정보는 감사 시도 오류에 복사하지 않는다.

4. **게시 전 대상과 파일을 대조한다.** 담당자는 승인된 Backend와 같은 `APP_ENV`, `DDB_TABLE`, `DDB_ENDPOINT_URL`, `JUDGE_DISCLOSURE_ENABLED`(본 연구는 `BEDROCK_MODEL_ID`도) 설정과 해당 테이블에 필요한 권한을 확인한다. 게시는 로컬·파일럿·본 연구에서만 된다. 로컬 Mock 투영은 로컬에만 게시할 수 있다. `uv run python -m scripts.publish_judge --help`에서 확인한 인자는 `source`와 신뢰된 `sha256`이다. 위 게시 명령으로 원본 Import SHA를 검사하면 게시기가 저장 세션의 동의, 동결된 Manifest·Evidence·최종 문서 지문, 성공 슬롯을 확인한 뒤 `RESULT`를 조건부로 한 번 쓴다. 같은 투영의 재시도는 최초 게시 정보를 유지한다. 오류가 나면 실행 ID·Import SHA·대상 세션을 읽기 전용 Export로 확인한다. 일부 세션이 먼저 게시됐을 수 있고, 다른 투영으로 덮어쓰거나 기존 `RESULT`를 자동 철회하는 기능은 없다. 참가자가 먼저 확인한 `unavailable` 영수증도 이후 게시로 바뀌지 않는다.

코드 병합, 파일럿 기능 활성화, 일반 파일럿 /v의 Judge 공개(`JUDGE_STANDARD_PILOT_ENABLED`), 유료 Bedrock 실행, 11월 24일 실험 적용은 각각 별도의 팀장 결정이다. 본 연구에서 A/B 공개를 허용하는 것은 2026-11-25에 정했고, 실제로 켜는 값은 본 연구 태스크 정의의 `--judge-disclosure-enabled`다(`server/infra/README.md` "본 연구 배포"). 배포 워크플로와 서버 운영 설정은 팀장이 관리한다.

## v7 Worker subprocess (contract 2.28.0)

The Python shell owns JOB, lease, fencing, CONTROL, the Bedrock call, durable audit, and
actual publication. The Node child reads one private Export and reuses the V1 Packet,
request, response and citation validation, sealing, and participant-import projection.

Main includes the #92 server JOB/CALL builders, participant preparation API, WAIT
and `validated_units` progress accounting. The #84 browser wait remains a development
adapter. The operating Python shell and its API-to-screen integration are follow-ups.
Study accepts v7 sessions only when the server enables `JUDGE_ENQUEUE_ENABLED`;
consult the main SPEC for version and environment rules.

| Rule | Manual v6 and earlier | Automatic v7 |
|---|---|---|
| Selection | Explicit sample IDs | Every frozen Chapter in one session |
| Invocation | Existing approved path | Python shell via JSON Lines |
| Execution | Existing sequence | Up to 2 in flight per model, 4 total |
| Retry | Existing manual rules | At most 2 tries per slot including the initial try, shared between technical retry and D02 |
| Publication | Existing manual review | Python shell publishes at most once, using the fenced transaction |
| Audit | Existing manual rules | V1 validation before publication, independent Replay audit before RQ2 analysis |
| Spend | Existing approval | Shell approval, reservation, and CONTROL |

Build from `editor/` with `pnpm --filter @whomade/editor-sdk build:judge-worker`.
The bundle is `editor/dist/judge-worker-entry.mjs`; deploy that file to
`/srv/editor/dist/judge-worker-entry.mjs` and run it with Node 22 or newer.
One child serves one session. The fixed V1 Prompt is embedded at build time and
still goes through the existing approved prompt and rubric hash checks.

From `server/backend`, the scoped exporter is
`uv run python -m scripts.export --out <dir> --session <member>/<sid>`, or
`scripts.export.export_session(out, member, sid)`. Use a fresh private directory
(or an empty output directory). The exporter stages the output before publishing
the directory and queries just the session and its v7 Worker partition. It
rechecks an incomplete paged read and rejects a remaining event gap before emitting
a manifest. The full Export retains its existing research reporting behavior for gaps. The shell
hashes the exact root `manifest.json` bytes, hands that digest to Node, and removes
the temporary Export after process termination on every exit path. Node keeps
packets, request bodies and candidate results in memory and does not write files.
DynamoDB/S3 clients, IAM, and deployment changes belong to the Python integration.

### JSON Lines handoff

See `tools/judge-worker-protocol.ts` and
`contract/judge-worker/` at the repository root. UTF-8, LF, one object per line,
at most 1,000,000 bytes per object. Standard output is IPC only. Bound child
stderr capture to 4 KiB and keep request/response bodies out of diagnostic logs.

| Direction | Operation | Shell and child agreement |
|---|---|---|
| Shell → Node | `start` | Protocol `judge-worker-ipc-v1`, scoped Export path and manifest SHA, member, SID, stable JOB run ID, V1 settings, prices, mode, prior records and used tries. The used-try key is `unit_id#model_key#repeat_index`. |
| Node → Shell | `invoke` | Correlation `id`, slot, `try`, `round`, stable attempt and independent call IDs, Packet SHA, existing Converse request and decimal-string `reserve_usd` for `call_start_items`. |
| Shell → Node | `reply` | Same `id`. Success carries the Converse receipt. Rejections use the reason mapping below. |
| Node → Shell | `record` | Same `id` and V1 validation, outcome, usage, cost and hashes; raw provider response remains with the shell. |
| Shell → Node | `stop` | Deadline, lease loss, pause, or cancellation. The child stops dispatching and emits one partial result for an orderly stop. |
| Node → Shell | `result` | One participant-import array, canonical import SHA-256, and every SlotSummary. Empty import means zero publishable successes. |

On a valid `record` the shell applies `call_finish_items` with the active fence.
It processes records in output order before evaluating additional-round eligibility
or accepting `result`. If persistence fails, decline new calls and do not publish
that result. The protocol has no record ACK. The shell owns durability and must
retain the prior records and a consistent scoped CALL snapshot for takeover. The
child verifies slot/attempt identity, Packet and request hashes, and reseals the
matched persisted judgment before accepting a prior success. Changes to WAIT or
human responses may change the Export hash without changing the frozen Packet.

| Reply or event | Effect |
|---|---|
| `retry_later` | Confirmed pre-call contention: same try and attempt ID, new IPC correlation ID, with a limited retry after 1.5 s. |
| `budget` | Pre-call denial; no consumed try and no supplemental round for an unreached slot. |
| `transport_error` | A durably started CALL. Only `detail` codes `throttle` / `throttled`, `timeout`, `5xx`, and `unknown_billing` may consume an approved technical retry. |
| IPC reply timeout (75 s) | Billing and CALL state require shell reconciliation. Node marks the invocation uncertain and does not authorize another try. |
| `lease_lost`, `deadline`, `paused`, `cancel` | Stop dispatch and seal only previously validated results. A result after cancellation is a handoff, not authorization to publish. |
| Invalid IPC or stdin EOF before result | Stop, exit nonzero, and do not emit a successful partial result. |

The initial round completes all four slots per Chapter, including permitted
technical retries. If there are zero validated evaluations and all four slots
have ended, D02 can grant one extra round for slots with one consumed try,
including invalid format or citation results. The shell takes eligibility from
`extra_round_slots` before starting the round and recomputes it after takeover.
An abandoned prior-epoch CALL consumes its try. Late or invalid results never
increment `validated_units`. The new lease never treats a previously confirmed
success as a new invocation. The remaining slots of an extra-round eligibility
snapshot are serviced independently; confirm the snapshot semantics with the
shell owner before deployment.

The shell checks fencing, deadline room, duplicate CALL identity, CONTROL and
session/day budget before creating each CALL and contacting the provider. The
configuration targets (subject to rehearsal) are 0.5 vCPU / 1 GB, 1 concurrent
session, a 300 s deadline from freeze, a new-call cutoff 80 s before the deadline
and a publish cutoff 15 s before it, with USD 0.60/session and USD 15/day caps
and a USD 50/month alarm. The shell handles `call_late_request` and validates
the binding and projection before the single fenced `publish_transaction` write.
The import SHA uses the existing RFC 8785 JSON hashing, with no trailing newline
(`sha256Json` in Node, `app.hashing.jcs_bytes` in Python); it does not replace
the manual CLI's file-byte hash. The existing manual publisher deliberately
rejects Worker-managed sessions. The shell integration must reuse its validation
before constructing the RESULT item; the subprocess itself performs no publication.

The #90 withdrawal tool covers participant records and their existing blob versions.
The Worker extension must invalidate the running lease before any further state write,
then remove the session's `JW#<member>#<sid>` JOB/CALL/ATTEMPT and queue pointer,
temporary Export/Packet, stored responses, partial or late imports, and relevant
S3 object versions according to the approved withdrawal policy. The shell owns
process termination, temporary directory cleanup, and prevention of late
publication. No deletion mechanism or production readiness API connection is
included in this subprocess.

To exercise the bundled subprocess against DynamoDB Local, build first and run
`uv run pytest tests/test_judge_worker_ipc.py tests/test_export.py tests/test_judge_job.py`
from `server/backend`. The Python harness supplies synthetic Converse receipts
and runs the same sealed result validation and transaction builders. It is not
the operating Worker and does not assess real model performance or AWS costs.

Set `JUDGE_TEST_REAL_IPC_TIMEOUT=1` and run the IPC tests with `-k real_wire_timeout`
to exercise the real 75-second deadline on a withheld synthetic reply.
