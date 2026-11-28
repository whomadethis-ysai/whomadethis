# 본 연구 V1 자동 평가와 결과 대기

팀장이 D01–D05를 승인했다. #84는 개발 전용 대기 화면과 합성 검증을 제공한다. W08은 #92의 기존 상태 API를 화면에 연결한다. 운영 Python 셸과 참가자 모집·활성화는 후속이다. [#83 최종 승인](https://github.com/whomadethis-ysai/whomadethis/issues/83#issuecomment-7184155710) · [#92 서버 계약 2.28.0](https://github.com/whomadethis-ysai/whomadethis/pull/92)

## D01 · Worker 구조

- study 전용 Fargate 서비스 1개, 잠정 0.5 vCPU·1 GB, 동시 세션 1개, 모델별 호출 2개·전체 4개다. 기존 DynamoDB JOB과 조건부 lease를 사용하며 별도 SQS는 두지 않는다.
- **Python 셸**은 JOB·lease·fencing·예산 및 승인·실제 Bedrock 호출·deadline·게시·운영 감사를 맡는다. **Node Runner**는 세션 Export 검증, V1 Packet·평가 계획, 응답 형식·인용 검증, 봉인과 participant-import를 맡는다. 기존 TypeScript 검증기를 재사용한다.
- 프로세스는 `judge-worker-ipc-v1` UTF-8 JSON Lines로 통신한다. 시작 `start`, 호출 요청 `invoke`와 `reply`, 검증 기록 `record`, 종료 요청 `stop`, 부분 허용 최종 `result`를 공유 fixture로 검증한다. stdout은 IPC, stderr는 본문 없는 진단으로 분리한다.
- Runner PR #95에서 팀장 설계안의 R1–R9를 검증한다. 번들 가능한 IPC 진입점, 모델당 동시성, 승인된 재시도, Packet SHA가 맞는 이전 호출·시도 재사용, 호출별 예약, stop/abort와 5초 이내 부분 반환, 검증된 요금표, 공통 타입·fixture, 모델 요청의 참가자 정보 배제를 포함한다. Python 셸과 서버·ECS·IAM은 팀장 범위다.

## D02 · 커버리지 우선 평가 및 게시

- PRE 이후 `POST /sessions/{sid}/chapters`의 Manifest/Evidence 동결 트랜잭션에서 v7 Judge 동의 세션당 JOB과 큐 포인터를 한 번 기록하고 deadline을 고정한다. A/B에 같은 평가 및 저장 조건을 적용한다.
- 문서의 모든 확정 글뭉치에서 기존 V1 슬롯 4개를 독립 실행한다. Nova 2 Lite `global.` 2회와 DeepSeek V3.2 2회다. 모델·리전·루브릭·검증을 유지한다. 한 슬롯이 성공해도 나머지 최초 슬롯은 계속 실행한다.
- **추가 라운드**는 최초 네 슬롯(해당 기술적 재시도 포함)이 모두 종료된 뒤 유효 평가가 0개인 글뭉치에서 한 번만 실행한다. 응답 형식·인용 검증 실패도 이 조건에서 복구 대상이다. `SLOT_MAX_TRIES=2`는 최초 포함 총 2회다. 앞서 전송 재시도를 사용한 슬롯에는 새 시도를 추가할 수 없다. 글뭉치당 최대 8회, 최종 유효 독립 평가 최대 4개다.
- 최초 실패 원인과 추가 라운드 여부·사유, 모델·반복·호출/시도 ID, 응답 및 검증, 비용·토큰·사용량 미확정, 최종 커버리지를 구분한다. 첫 실패를 덮어쓰거나 점수에 따라 다시 뽑지 않는다. 최초 성공률과 복구 후 성공률을 분리하고 남은 실패는 결측으로 보존한다.
- 유효한 평가가 하나 이상이면 그 **글뭉치의 커버리지**가 확보된다. 공식 RESULT는 모든 슬롯과 허용 라운드가 종료되거나 **publish_cutoff**에 이르렀을 때 한 번만 확정한다. 성공 슬롯이 하나 이상이면 기존 부분 성공 규칙으로 게시한다. 전체 실패는 unavailable이다. deadline 뒤에는 JOB을 닫으며 RESULT를 게시하지 않는다. 완료·부분·종료 사유는 내부 기록이다.
- v7 자동 게시 전 동결 원천·Packet·응답·인용·봉인·projection을 검증한다. RQ2 전 독립 Replay 감사와 분석 제외 사유가 필요하다. A군은 점수를 받지 않으며 B군은 유효한 평가만 본다. 최초 RESULT와 EXPOSURE의 상태·해시·시각을 보존한다. v6 이하 수동 실행·게시 규칙은 계속 적용된다.

## D03 · 단일 세션 Export 인수 조건

#83에서 담당을 확정한 별도 Worker PR의 구현은 `export_session(out: Path, member: str, sid: str) -> dict[str, str]` 및 `uv run python -m scripts.export --out <dir> --session <member>/<sid>`다. DynamoDB에서 `PK=M#<member>`, `SK begins_with S#<sid>#`를 `ConsistentRead` Query로 끝 페이지까지 읽는다. 다른 참가자·세션을 읽거나 전체 Scan을 하지 않는다.

전체 Export와 직렬화를 공유한다. 동일 시점·fixture에서 해당 세션 폴더의 파일 목록·바이트·SHA-256이 같아야 한다. 범위가 다른 루트 manifest는 별도로 검증한다. 가변 연구 기록으로 루트 manifest가 달라도 동결 Packet SHA가 같으면 승인된 기존 호출을 재사용할 수 있다. PRE/POST·사람 평가·배정 정보는 모델 Packet에서 제외한다. #96의 탈퇴 도구는 JW JOB·ATTEMPT·CALL, 해당 큐 포인터와 평가 blob의 이전 버전까지 대상으로 삼는다. CALL의 원문 참조는 해당 세션의 `blobs/judge/<member>/<sid>/` 아래로 제한한다. 진행 중 JOB 취소, 늦은 쓰기·재게시 방지, 임시 Export 정리는 W07에서 결합 검증한다. 개별 세션 Query의 구현과 IAM 집행 범위는 별도로 검증한다.

## D04 · 마감과 비용 잠정값

Manifest 동결 + 300초가 deadline이다. 새 호출 시작 마감은 deadline − 80초, 게시 마감은 deadline − 15초다. 세션 $1.00, 일 $30 상한과 Bedrock 월 $50 예산 알림을 둔다(처음 잠정값 $0.60·$15에서 11/27 팀장 결정으로 넉넉하게 올림; 정상 세션 최악 약 $0.55). 추가 라운드도 동일한 호출 마감·예산·lease·fencing을 따른다. 커버리지 확보를 위해 마감이나 예산을 연장하지 않는다.

리허설에서 모델별 호출 시간, 세션 총 평가 시간과 실제 비용, 글뭉치 최초 성공 시간, 최초 전체 실패율, 추가 라운드 비율·복구율, 자기평가 시간, 실제 대기 시간, deadline 종료율, 슬롯 완결률, 커버리지와 사용량 미확정을 측정한다. 숫자는 V1 실측 뒤 확정한다.

## D05 · 참가자 계약과 진행률

- #92의 실제 API는 `POST /api/v1/sessions/{sid}/judge-preparation`, 본문 `{}`이다. SDK는 `api.judgePreparation(sid, signal)`을 제공한다. 본인 v7 세션만 조회하고, 공개 관문 전에는 `409 review_required`와 `details.locked_by`를 돌려준다. 다른 프로토콜은 `409 wrong_protocol`, 동시 쓰기 충돌은 `503 retry_later`다. 공개 후 재진입은 `done`이다.
- waiting은 `{"status":"waiting","deadline_at":"…","progress_percent":33}`, 종료는 `{"status":"done"}`이다. waiting의 `progress_percent`는 필수 정수(0–99)다. 누락, 범위 오류, 알 수 없는 상태는 조회 실패다. `ready`, `closed`와 종료 사유는 서버 기록에 남는다. 새로고침이나 다른 탭에서 `GET /metrics`의 `409 judge_preparing`을 만나면 한 번 대기로 돌아간다. 재발하면 공식 결과 대신 기존 오류와 수동 확인을 제공한다.
- N은 확정 글뭉치 수, C는 V1 검증을 통과한 평가가 하나 이상 있는 글뭉치 수다. 대기 중 진행률은 `round(100*C/(N+1))`이며 상한은 99%다. 서버는 유효 CALL을 저장하는 트랜잭션에서 JOB의 집합 `validated_units`에 글뭉치 ID를 추가한다. API는 JOB 읽기로 계산하고 CALL Query는 독립 감사에 사용한다. 진행률을 위해 별도 API·집계 테이블·모델 호출을 추가하지 않는다.
- 화면의 기본 조회 간격은 3초이며 v7 대기 화면에서만 명시적으로 1초를 사용한다. 이전 요청 완료 후 다음 요청을 예약하고, v7 실패 뒤 2초·4초 간격으로 다시 확인한 후 세 번째 실패에서 수동 재시도한다. 숨긴 탭은 새 조회를 멈추고 복귀 시 확인한다. 이전 스냅샷이 진행률을 낮추지 않는다. N=5의 대기는 0·17·33·50·67·83%다. 서버 `done`에서만 조회를 끝내고 100%를 약 500ms 표시한 뒤 기존 공식 결과·영수증·POST로 이동한다. 100%는 준비 절차 종료를 뜻한다. 클라이언트 시각과 deadline은 종료를 확정하지 않는다.
- A/B 모두 같은 문구·진행률·전환 규칙을 쓴다. 참가자 응답에서 점수·모델·슬롯 수·실패·재시도와 내부 상태를 제외한다. A군도 진행률을 통해 커버리지를 간접적으로 알 수 있다는 점은 승인된 v7 연구 조건이며 v6와 코호트를 분리한다.
- #92의 v7 UI 버전은 `junhyun-review-pilot-chapter-judge-ab-v7`이다. local과 `JUDGE_ENQUEUE_ENABLED=true`인 study가 허용되며 일반 pilot은 v6를 유지한다. W08은 기존 reveal 조회에서 저장된 버전을 함께 읽고, 별도 Judge 동의가 활성인 Chapter v7의 미공개 상태에만 실제 SDK API를 호출한다. #84 합성 어댑터는 개발 전용으로 유지한다. 일반 신규 생성은 현행 버전을 유지하며 운영 활성화는 팀장 승인 순서를 따른다.
- #86의 전체 연구 단계는 대기까지 2/4, 공식 결과 3/4, POST 4/4다. 여기에 결과 준비 절차의 0–100%는 별도 표시다. #88의 첫 화면 표시 기록은 공식 화면에서만 남긴다. #81의 일반 연구 동의와 별도 Judge 동의를 유지하며 #89 Batch는 대기 흐름과 분리한다.


## W08 로컬 리허설과 검증 경계

- 대기는 기존 Chapter 평가와 Replay 뒤 결과 보기 동작에서 시작한다. `sessionStorage`는 같은 탭의 화면 선택만 복원하며, 저장된 버전·평가 잠금·공개 여부는 서버가 결정한다. 세션 전환 시 대기 컴포넌트가 분리되고 이전 요청을 취소한다.
- `review_required`는 `details.locked_by`를 적용하고 reveal 상태를 다시 읽는다. `wrong_protocol`은 저장 버전을 다시 확인하며 v7이면 공개를 막는다. 인증은 SDK의 공통 처리, 서버 경합과 네트워크 실패는 제한된 재확인을 사용한다.
- 아래 Chrome 명령은 별도 loopback FastAPI(8012), Next(3012), DynamoDB Local의 전용 임시 테이블을 사용한다. 브라우저는 승인 버전을 생성 요청에서 선택하고 실제 응답을 받는다. 상태를 진행시키는 합성 CALL·RESULT는 서버 트랜잭션 빌더를 사용한다. 팀장이 담당하는 운영 게시 검증기는 W07에 남는다. 로컬 참가자의 승인 동의문 저장과 study 정책의 실제 강제 테스트는 서로 다른 검증이다.

```bash
# editor/variants/junhyun-review
pnpm exec playwright test --config e2e/playwright.v7.config.ts
# #95를 결합한 별도 검증 트리에서는 editor에서 Worker 번들을 먼저 빌드한다.
W08_WITH_RUNNER=1 pnpm exec playwright test --config e2e/playwright.v7.config.ts --grep 'B runner'
# server/backend, DynamoDB Local
W08_TEST_LOAD=1 W08_TEST_REAL_DEADLINE=1 uv run pytest -qs tests/test_judge_v7_load.py
uv run python -m tests.judge_v7_live plan
```

브라우저 합성 사례에서는 RESULT·WAIT·EXPOSURE·DISPLAY·POST를 내보내고 기존 `verify-sessions`로 다시 검증한다. 운영 공개 전 검증과 RQ2 전 독립 Replay 감사의 책임은 분리된다. W08은 새 분석 지표나 Export 스키마를 추가하지 않는다.

## W09 승인 후 실모델 리허설 인수표

A·B 합성 세션 한 개씩을 사용하며, 문서당 최대 5개 글뭉치로 최초 20슬롯을 계획한다. 위 `plan` 명령은 네트워크와 모델에 연결하지 않고 요청 수와 잠정 상한을 출력한다. 추가 라운드·기술 재시도는 같은 try/예산/마감으로 제한한다.

| 시작 전 확인 | 시험 및 증거 |
|---|---|
| 팀장 승인 ID, 검증 요금표, 승인된 모델·리전, 합성 자료 및 보존·삭제 방침 | 승인 정보와 청구 출처를 대사한다. 입력·출력 토큰, 예약·실제 비용, 사용량 미확정을 나눠 기록한다. 두 표본의 각 관측치를 남긴다. |
| W07 lease·fencing·CONTROL, 일/세션 상한, 추가 라운드 승인 순서, 공용 게시 검증 350 KB 및 원자적 RESULT | 강제 종료, lease 만료와 인계, Node 자식 종료, timeout/throttle, S3 실패, 예산 소진, 일시 중단, deadline, 늦은 응답을 팀장 셸에서 재현한다. 같은 try의 재과금 및 사후 게시가 없어야 한다. |
| API와 Worker 스모크, 번들·동의문 버전, v6 재접속과 A/B 공개 관문 | 모델별 지연, 글뭉치 최초 성공, 세션 종료, 참가자 대기, 부분·전체 실패와 deadline 종료를 함께 기록한다. 모델 지연과 참여 대기 시간을 구분한다. |
| 비상 정지, 취소 뒤 fencing, JW·S3 모든 버전·임시 파일 정리, Export·독립 감사 | 합성 탈퇴 후 늦은 쓰기와 재게시가 막혔는지 확인한다. 검증에 실패한 세션은 분석 제외 사유를 남긴다. |

팀장이 API → 운영 Worker → Worker 스모크 → v7 변형 순으로 배포를 승인한다. 이전 v6 신규 생성 정책의 정리는 그 뒤 결정한다. 이 PR의 로컬 합성 검증으로 유료 실행이나 참가자 모집을 승인할 수 없다.
