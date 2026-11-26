# 본 연구 V1 자동 평가 및 결과 대기 계약 제안

Issue #83 · 이 PR은 개발 전용 V1 결과 대기 화면을 제공한다. 아래 Worker 구조는 [팀장 결정](https://github.com/whomadethis-ysai/whomadethis/issues/83#issuecomment-7164188582)을 기록한다. Worker 실행기·단일 세션 Export·운영 상태 API 연결은 별도 작업이다.

## 자동 평가와 공개

- PRE 이후 `POST /sessions/{sid}/chapters`가 Manifest/Evidence를 동결하는 성공 트랜잭션 안에서 별도 Judge 동의가 있는 세션의 JOB을 한 번만 등록한다. 서버가 그때 deadline을 고정한다. 동의한 A/B 양쪽과 참가자의 모든 해당 세션이 대상이다.
- 승인된 글뭉치별 V1 Packet과 검증기를 사용한다. 독립 호출은 글뭉치마다 Nova 2 Lite `global.` 프로필 2회, DeepSeek V3.2 2회다. 모델·리전·인용 검사·봉인·기존 게시 계약을 유지한다.
- 세션과 확정 문서 해시에서 멱등 작업 키를 만들고, 경합과 재시작에서도 동일 시도를 중복 호출하지 않도록 기록한다. 재시도 횟수에 상한을 둔다. 요청 승인, 사용량 미확정, 타임아웃, 늦은 응답은 시도 단위로 보존한다.
- 모든 슬롯이 종료(성공 또는 재시도 소진)됐거나 서버 deadline에 도달했을 때 게시를 한 번만 결정한다. 성공 슬롯이 하나 이상이면 기존 부분 성공 정책대로 게시하며 첫 `RESULT` 쓰기를 보존한다. 전체 실패는 기존 unavailable 정책을 따른다. 완결·부분 성공·종료 사유는 별도 기록한다. A/B 모두 같은 작업·deadline·종료 정책을 사용한다. A군에 작업 상세, 점수, 모델 정보를 제공하지 않는다.

## 참가자 준비 계약

- 응답에는 `waiting`, `ready`, `closed` 세 가지 공통 상태만 둔다. 내부 진행·군 배정·점수·표시 DTO는 보내지 않는다. 실제 API 경로는 서버 구현에서 확정한다.
- 사람 평가 관문이 열린 뒤 동의 세션만 준비를 조회한다. `waiting` 동안 metrics·Judge 결과·EXPOSURE를 보내지 않는다. `ready` 또는 `closed` 이후 기존 `getJudgeResults`로 공식 자료를 읽고, 실제 표시 후 기존 해시와 상태로 EXPOSURE를 확인한다. POST는 영수증 후 연다.
- 서버는 결과 표시 계약과 deadline을 고정한다. `closed`의 서버 종료 사유는 실패와 deadline을 구분한다. 이미 본 결과를 재방문하거나 POST에서 돌아오면 다시 대기하지 않는다. 늦은 게시가 최초 공개 자극을 바꾸지 않는다.
- 현재 개발 어댑터에서 조회 간격은 기본 3초, 일시 오류 후 지수 간격은 최대 두 번 늘어난다. 숨긴 탭에서 조회를 예약하지 않고 복귀 시 확인한다. 계속 실패하면 다시 확인 버튼을 표시한다. 클라이언트의 타이머는 unavailable을 확정하지 않는다. 운영 상한과 간격은 리허설의 평가 소요 시간 상위 95%와 사람 평가 시간을 보고 확정한다.
- 탭의 대기 복원 표시는 임시 `sessionStorage`에 둔다. 최초 표시 값과 해시를 보존하는 기존 `localStorage` 계약과 분리한다. 저장소 실패 때 공식 공개 결과를 만들어 대체하지 않는다.

## 연구 코호트와 연동

신규 대기 자극에 사용할 결과 버전은 `junhyun-review-pilot-chapter-judge-ab-v7`이며 활성화와 서버 계약은 팀장 구현 범위다. 공통 설문 버전은 별도 식별자다. 이전 공개와 새 대기 코호트를 합산하지 않고, R06의 배정과 실제 노출을 각각 본다. 기존 RQ2에는 승인된 V1만 쓴다. 기존 unavailable은 그대로 보존한다.

서버 기록 제안은 작업 시작·완료·게시, 참가자 대기 시작·종료, deadline, 종료 사유, 일부 성공·전체 완결, 최초 표시 상태와 해시, 최초 EXPOSURE다. #86의 진행률과 통합되면 대기는 2/4, 공식 결과는 3/4다. #81 인증·연구 참여 동의와 Judge 별도 동의를 유지한다.

## 확정 Worker 구조와 구현 인계

- **실행 위치** — study 전용 ECS Fargate 서비스 한 개. `desired_count=1`, 0.25 vCPU, 0.5 GB 메모리로 편집 API와 분리한다. 기존 DynamoDB 테이블의 JOB 항목과 조건부 lease를 사용한다. SQS와 팀장 PC 실행은 구성에 포함하지 않는다.
- **런타임** — Node 오케스트레이터 + 기존 Python 스크립트 호출. 이미지에는 Node·editor-sdk·Python·uv·`server/backend/scripts`·승인된 `JUDGE_PROMPT_V1.md`가 필요하다. Bedrock 호출은 기존 `scripts.judge_converse`, 게시 검증·쓰기는 기존 `scripts.publish_judge`를 사용한다. V1 Packet·봉인·게시 호환성을 유지한다.
- **입력과 권한** — JOB에 해당하는 한 세션을 DynamoDB Query로 읽어 Export한다. 같은 합성 fixture에서 전체 Scan Export의 해당 세션 폴더와 바이트 단위 동등성을 검증한다. Worker는 이 Query와 필요한 객체·게시·모델 경로에만 접근하도록 설계한다. IAM이 세션별 범위를 실제 강제하는지는 팀장의 IAM 설계에서 확인한다.
- **후속 구현** — 단일 세션 Export와 V1 Worker 진입점을 별도로 개발한다. 팀장은 ECS·이미지·IAM, 트랜잭션의 JOB 등록, 상태 API, `-judge-ab-v7`과 대기·종료·deadline 기록을 구현한다. 이 PR의 개발 어댑터를 실제 API로 교체하는 작업은 계약 확정 뒤 별도로 진행한다. deadline 길이와 재시도 상한은 실측으로 정한다.

## 리뷰 검증 위치

| 리뷰 | 근거 |
| --- | --- |
| 공통 준비 상태와 기존 조회 | `app/JudgePreparation.tsx`, `app/Results.tsx`. 대기 세 가지 상태, 기존 결과 조회와 해시. |
| 재진입·새로고침·저장소 | `app/Results.tsx`. 준비 힌트·최초 표시 분리, 드러난 결과의 대기 생략. |
| 조회 장애·숨긴 탭 | `app/JudgePreparation.tsx` 및 Chrome, 제한된 backoff·탭 복귀·요청 종료. |
| 실제 SDK Mock A/B | `e2e/judge-preparation.spec.ts`. 동의 세션과 실제 조회·잘못된 해시 거절·POST 관문. 게시 자료 조성은 격리 worker fixture다. |
| 버전·운영 시간·실제 API | 팀장 결정 및 구현 대기. |
| V1 프롬프트와 Batch ID·방법 비교 | 독립 Batch 연구 PR. |
