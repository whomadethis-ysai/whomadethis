# V1 Judge 결과 대기 Chrome 증거

별도 Judge 동의가 있는 합성 세션과 SDK Mock의 합성 게시 자료를 사용했다. Chrome에서 320×720, 390×844, 1440×900을 확인했다.

| 조건 | 캡처 |
| --- | --- |
| 공통 대기 | [390px 대기](390-B-complete-waiting.png). A/B에서 같은 문구·로딩 요소·요청 관문을 검사했다. |
| A군 종료 | [1440px 사실만 공개](1440-A-failed-official.png) · [조회 실패 후 다시 확인](1440-A-failed-network-retry.png) |
| B군 전체 성공 | [390px Judge 패널](390-B-complete-official.png). 네 성공 점수가 3점에서 겹쳐 ×4로 표시된다. |
| B군 부분 성공 | [390px Judge 패널](390-B-partial-official.png). 성공 점수 하나와 실패 슬롯 셋을 구별한다. |
| 새로고침 후 ready | [390px 공식 결과가 열림](390-B-complete-ready-resumed.png) |
| 마감 후 최초 unavailable | [320px 첫 표시](320-B-deadline-unavailable.png). 영수증이 저장되기 전이라 ‘재평가하기’가 비활성이다. |
| 게시 경합과 POST에서 돌아오기 | [320px 최초 상태 유지](320-B-deadline-late-publication.png). 늦게 게시한 뒤 실제 Mock이 최초 해시를 저장해 재평가를 연다. POST에서 복귀한 캡처는 이 파일과 바이트까지 같아 한 장을 보존했다. |

대기 어댑터는 `waiting`·`ready`·`closed`만 반환한다. 공개 상태와 해시 검증, EXPOSURE 및 POST는 실제 SDK Mock을 통과한다. B군 마감 시험은 화면에 unavailable이 표시된 뒤 EXPOSURE 요청을 잠시 보류하고 정상 결과를 게시한 뒤 동일 요청을 전달한다. 새로고침, 동일 요청 재전송 및 POST 복귀에서 해시와 `confirmed_at`을 대조한다. 운영 Worker·서버 대기 API·유료 모델은 이 캡처에서 실행하지 않았다.

```sh
# editor/variants/junhyun-review에서 실행
V1_WAIT_CAPTURE=/absolute/output E2E_ONLY=mock pnpm exec playwright test judge-preparation.spec.ts --project=mock
```
