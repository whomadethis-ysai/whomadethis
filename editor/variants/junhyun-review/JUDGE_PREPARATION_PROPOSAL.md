# 본 연구 V1 자동 평가와 결과 대기

팀장이 D01–D05를 승인했다. #84는 개발 전용 대기 화면과 합성 검증을 제공한다. 실제 서버와의 연결, 운영 활성화, Worker 구현은 후속 작업이다. [#83 최종 승인](https://github.com/whomadethis-ysai/whomadethis/issues/83#issuecomment-7184155710) · [#92 서버 계약 2.28.0](https://github.com/whomadethis-ysai/whomadethis/pull/92)

## D01 · Worker 구조

- study 전용 Fargate 서비스 1개, 잠정 0.5 vCPU·1 GB, 동시 세션 1개, 모델별 호출 2개·전체 4개다. 기존 DynamoDB JOB과 조건부 lease를 사용하며 별도 SQS는 두지 않는다.
- **Python 셸**은 JOB·lease·fencing·예산 및 승인·실제 Bedrock 호출·deadline·게시·운영 감사를 맡는다. **Node Runner**는 세션 Export 검증, V1 Packet·평가 계획, 응답 형식·인용 검증, 봉인과 participant-import를 맡는다. 기존 TypeScript 검증기를 재사용한다.
- 프로세스는 `judge-worker-ipc-v1` UTF-8 JSON Lines로 통신한다. 시작 `start`, 호출 요청 `invoke`와 `reply`, 검증 기록 `record`, 종료 요청 `stop`, 부분 허용 최종 `result`를 공유 fixture로 검증한다. stdout은 IPC, stderr는 본문 없는 진단으로 분리한다.
- 후속 Runner PR에서 팀장 설계안의 R1–R9를 검증한다. 번들 가능한 IPC 진입점, 모델당 동시성, 승인된 재시도, Packet SHA가 맞는 이전 호출·시도 재사용, 호출별 예약, stop/abort와 5초 이내 부분 반환, 검증된 요금표, 공통 타입·fixture, 모델 요청의 참가자 정보 배제를 포함한다. Python 셸과 서버·ECS·IAM은 팀장 범위다.

## D02 · 커버리지 우선 평가 및 게시

- PRE 이후 `POST /sessions/{sid}/chapters`의 Manifest/Evidence 동결 트랜잭션에서 v7 Judge 동의 세션당 JOB과 큐 포인터를 한 번 기록하고 deadline을 고정한다. A/B에 같은 평가 및 저장 조건을 적용한다.
- 문서의 모든 확정 글뭉치에서 기존 V1 슬롯 4개를 독립 실행한다. Nova 2 Lite `global.` 2회와 DeepSeek V3.2 2회다. 모델·리전·루브릭·검증을 유지한다. 한 슬롯이 성공해도 나머지 최초 슬롯은 계속 실행한다.
- **추가 라운드**는 최초 네 슬롯(해당 기술적 재시도 포함)이 모두 종료된 뒤 유효 평가가 0개인 글뭉치에서 한 번만 실행한다. 응답 형식·인용 검증 실패도 이 조건에서 복구 대상이다. `SLOT_MAX_TRIES=2`는 최초 포함 총 2회다. 앞서 전송 재시도를 사용한 슬롯에는 새 시도를 추가할 수 없다. 글뭉치당 최대 8회, 최종 유효 독립 평가 최대 4개다.
- 최초 실패 원인과 추가 라운드 여부·사유, 모델·반복·호출/시도 ID, 응답 및 검증, 비용·토큰·사용량 미확정, 최종 커버리지를 구분한다. 첫 실패를 덮어쓰거나 점수에 따라 다시 뽑지 않는다. 최초 성공률과 복구 후 성공률을 분리하고 남은 실패는 결측으로 보존한다.
- 유효한 평가가 하나 이상이면 그 **글뭉치의 커버리지**가 확보된다. 공식 RESULT는 모든 슬롯과 허용 라운드가 종료되거나 **publish_cutoff**에 이르렀을 때 한 번만 확정한다. 성공 슬롯이 하나 이상이면 기존 부분 성공 규칙으로 게시한다. 전체 실패는 unavailable이다. deadline 뒤에는 JOB을 닫으며 RESULT를 게시하지 않는다. 완료·부분·종료 사유는 내부 기록이다.
- v7 자동 게시 전 동결 원천·Packet·응답·인용·봉인·projection을 검증한다. RQ2 전 독립 Replay 감사와 분석 제외 사유가 필요하다. A군은 점수를 받지 않으며 B군은 유효한 평가만 본다. 최초 RESULT와 EXPOSURE의 상태·해시·시각을 보존한다. v6 이하 수동 실행·게시 규칙은 계속 적용된다.

## D03 · 단일 세션 Export 인수 조건

#83에서 담당을 확정한 별도 Worker PR의 구현은 `export_session(out: Path, member: str, sid: str) -> dict[str, str]` 및 `uv run python -m scripts.export --out <dir> --session <member>/<sid>`다. DynamoDB에서 `PK=M#<member>`, `SK begins_with S#<sid>#`를 `ConsistentRead` Query로 끝 페이지까지 읽는다. 다른 참가자·세션을 읽거나 전체 Scan을 하지 않는다.

전체 Export와 직렬화를 공유한다. 동일 시점·fixture에서 해당 세션 폴더의 파일 목록·바이트·SHA-256이 같아야 한다. 범위가 다른 루트 manifest는 별도로 검증한다. 가변 연구 기록으로 루트 manifest가 달라도 동결 Packet SHA가 같으면 승인된 기존 호출을 재사용할 수 있다. PRE/POST·사람 평가·배정 정보는 모델 Packet에서 제외한다. #90 자료 삭제와의 연계에서는 진행 JOB 취소 및 fencing, 임시 Export 삭제, CALL 원문과 파생 결과의 보존·삭제 범위를 후속 계약에서 함께 확인한다. 개별 세션 Query의 구현과 IAM 집행 범위는 별도로 검증한다.

## D04 · 마감과 비용 잠정값

Manifest 동결 + 300초가 deadline이다. 새 호출 시작 마감은 deadline − 80초, 게시 마감은 deadline − 15초다. 세션 $0.60, 일 $15, Bedrock 월 $50 예산 알림을 잠정값으로 둔다. 추가 라운드도 동일한 호출 마감·예산·lease·fencing을 따른다. 커버리지 확보를 위해 마감이나 예산을 연장하지 않는다.

리허설에서 모델별 호출 시간, 세션 총 평가 시간과 실제 비용, 글뭉치 최초 성공 시간, 최초 전체 실패율, 추가 라운드 비율·복구율, 자기평가 시간, 실제 대기 시간, deadline 종료율, 슬롯 완결률, 커버리지와 사용량 미확정을 측정한다. 숫자는 V1 실측 뒤 확정한다.

## D05 · 참가자 계약과 진행률

- #92의 실제 API는 `POST /api/v1/sessions/{sid}/judge-preparation`, 본문 `{}`이다. SDK는 `api.judgePreparation(sid, signal)`을 제공한다. 본인 v7 세션만 조회하고, 공개 관문 전에는 `409 review_required`와 `details.locked_by`를 돌려준다. 다른 프로토콜은 `409 wrong_protocol`, 동시 쓰기 충돌은 `503 retry_later`다. 공개 후 재진입은 `done`이다.
- waiting은 `{"status":"waiting","deadline_at":"…","progress_percent":33}`, 종료는 `{"status":"done"}`이다. waiting의 `progress_percent`는 필수 정수(0–99)다. 누락, 범위 오류, 알 수 없는 상태는 조회 실패다. `ready`, `closed`와 종료 사유는 서버 기록에 남는다. 실제 연결에서는 새로고침이나 다른 탭에서 받은 `GET /metrics`의 `409 judge_preparing`을 대기 복귀로 처리한다.
- N은 확정 글뭉치 수, C는 V1 검증을 통과한 평가가 하나 이상 있는 글뭉치 수다. 대기 중 진행률은 `round(100*C/(N+1))`이며 상한은 99%다. 서버는 유효 CALL을 저장하는 트랜잭션에서 JOB의 집합 `validated_units`에 글뭉치 ID를 추가한다. API는 JOB 읽기로 계산하고 CALL Query는 독립 감사에 사용한다. 진행률을 위해 별도 API·집계 테이블·모델 호출을 추가하지 않는다.
- 화면의 기본 조회 간격은 3초이며 v7 대기 화면에서만 명시적으로 1초를 사용한다. 이전 요청 완료 후 다음 요청을 예약하고, v7 실패 뒤 2초·4초 간격으로 다시 확인한 후 세 번째 실패에서 수동 재시도한다. 숨긴 탭은 새 조회를 멈추고 복귀 시 확인한다. 이전 스냅샷이 진행률을 낮추지 않는다. N=5의 대기는 0·17·33·50·67·83%다. 서버 `done`에서만 조회를 끝내고 100%를 약 500ms 표시한 뒤 기존 공식 결과·영수증·POST로 이동한다. 100%는 준비 절차 종료를 뜻한다. 클라이언트 시각과 deadline은 종료를 확정하지 않는다.
- A/B 모두 같은 문구·진행률·전환 규칙을 쓴다. 참가자 응답에서 점수·모델·슬롯 수·실패·재시도와 내부 상태를 제외한다. A군도 진행률을 통해 커버리지를 간접적으로 알 수 있다는 점은 승인된 v7 연구 조건이며 v6와 코호트를 분리한다.
- #92의 v7 UI 버전은 `junhyun-review-pilot-chapter-judge-ab-v7`이다. local과 `JUDGE_ENQUEUE_ENABLED=true`인 study가 허용되며 일반 pilot은 v6를 유지한다. #84의 1초 조회와 진행률은 개발 어댑터로 검증한다. 실제 SDK API 연결과 v7 운영 사용은 팀장 병합 순서에 따라 후속 PR에서 수행한다.
- #86의 전체 연구 단계는 대기까지 2/4, 공식 결과 3/4, POST 4/4다. 여기에 결과 준비 절차의 0–100%는 별도 표시다. #88의 첫 화면 표시 기록은 공식 화면에서만 남긴다. #81의 일반 연구 동의와 별도 Judge 동의를 유지하며 #89 Batch는 대기 흐름과 분리한다.
