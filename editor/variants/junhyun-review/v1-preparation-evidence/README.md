# V1 Judge 결과 대기 Chrome 증거

별도 Judge 동의가 있는 합성 세션과 SDK Mock의 합성 게시 자료를 사용했다. Chrome에서 320×720, 390×844, 1440×900을 확인했다.

## 이전 대기 화면 및 공식 결과

대기 화면은 Spinner를 사용하던 이전 스냅샷이다. 공식 Judge 패널과 영수증 회귀의 기준으로 보존한다.

| 조건 | 캡처 |
| --- | --- |
| 공통 대기 | [390px 대기](390-B-complete-waiting.png). A/B에서 같은 문구·로딩 요소·요청 관문을 검사했다. |
| A군 종료 | [1440px 사실만 공개](1440-A-failed-official.png) · [조회 실패 후 다시 확인](1440-A-failed-network-retry.png) |
| B군 전체 성공 | [390px Judge 패널](390-B-complete-official.png). 네 성공 점수가 3점에서 겹쳐 ×4로 표시된다. |
| B군 부분 성공 | [390px Judge 패널](390-B-partial-official.png). 성공 점수 하나와 실패 슬롯 셋을 구별한다. |
| 새로고침 후 ready | [390px 공식 결과가 열림](390-B-complete-ready-resumed.png) |
| 마감 후 최초 unavailable | [320px 첫 표시](320-B-deadline-unavailable.png). 영수증이 저장되기 전이라 ‘재평가하기’가 비활성이다. |
| 게시 경합과 POST에서 돌아오기 | [320px 최초 상태 유지](320-B-deadline-late-publication.png). 늦게 게시한 뒤 실제 Mock이 최초 해시를 저장해 재평가를 연다. POST에서 복귀한 캡처는 이 파일과 바이트까지 같아 한 장을 보존했다. |

공개 상태와 해시 검증, EXPOSURE 및 POST는 실제 SDK Mock을 통과한다. B군 마감 시험은 화면에 unavailable이 표시된 뒤 EXPOSURE 요청을 잠시 보류하고 정상 결과를 게시한 뒤 동일 요청을 전달한다. 새로고침, 동일 요청 재전송 및 POST 복귀에서 해시와 `confirmed_at`을 대조한다. 운영 Worker·서버 대기 API·유료 모델은 이 캡처에서 실행하지 않았다.

## 승인된 v7 진행률의 개발 전용 검증

동결된 글뭉치 5개의 합성 사례를 사용했다. 참가자용 테스트 응답은 `waiting`의 `deadline_at`과 정수 `progress_percent`, 또는 `done`이다. 테스트 응답에 점수나 모델·실패 상세를 실어 나르지 않는다. 진행률은 승인된 v7 계약이다. 이 캡처는 개발 전용 어댑터를 사용했다.

| 상태 | 캡처 |
| --- | --- |
| 첫 조회 | [0%](progress/00.png) |
| 글뭉치 2개에 유효 평가가 있음 | [33%](progress/33.png). 새로고침 복원 화면과 같은 이미지다. |
| 글뭉치 5개에 유효 평가가 있음 | [83%](progress/83.png). 정리 단계가 남아 있다. |
| 서버 `done` 수신 직후 | [100% 전환](progress/done.png). 브라우저 시계를 제어해 499ms까지 공식 요청 0건, 500ms 경과 뒤 자동 이동을 확인했다. |
| 부분 성공·전체 실패 | [부분 성공 패널](390-B-partial-official.png), [전체 실패의 B군 미공개 화면](320-B-deadline-late-publication.png). 같은 표시 화면을 한 번만 보존했다. |
| 조회 실패·복구 | [수동 다시 확인](1440-A-failed-network-retry.png). 유효하지 않은 응답과 503 합성 응답이 제한된 재시도를 거친다. |

```sh
# editor/variants/junhyun-review에서 실행
V1_WAIT_CAPTURE=/absolute/output E2E_ONLY=mock pnpm exec playwright test judge-preparation.spec.ts --project=mock
```

## 최종 리뷰 검증

- 같은 Chrome 경로에서 v7의 명시적 조회 간격은 1,003ms, 1,003ms였다. 격리 작업 트리에서 호출부의 `pollMs`만 생략해 컴포넌트 기본값을 검증했을 때는 3,003ms, 3,003ms였다. 1,200ms 이상 걸린 합성 응답에도 최대 동시 요청은 1건이었다.
- 개발용 JS 청크 응답을 보류한 동안 준비 상태, metrics, Judge 결과, EXPOSURE 요청은 각각 0건이었다. 청크를 풀자 기존 Progress Bar가 이어졌다. 브라우저 시계를 제어한 테스트에서 `done`의 100% 표시 후 499ms까지 공식 요청은 없었고, 500ms에 전환을 허용했다.
- 전후 production 정적 산출물은 각각 JS 청크 22개다. 이전 빌드에서는 한 청크에 진행률 문구, `progress_percent`, 대기 복원 키, 개발 응답 오류가 있었다. 수정 후 정적·동적 청크에서 해당 표식과 개발 테스트 훅을 찾지 못했다. 테스트 플래그를 넣어 다시 빌드해도, 정적 Chrome의 기존 v6 동의 세션은 준비 조회 없이 기존 Judge 결과·EXPOSURE·POST로 이어졌다.
- #92 결합 빌드의 `progress_percent`와 `judge-preparation`은 승인된 SDK 계약에서 나온다. 같은 산출물에 개발용 UI 문구·저장 키·테스트 훅은 없었다.
