# V1 Judge 대기 Chrome 증거

합성 동의 세션과 합성 SDK Mock 결과를 사용했다. 320×720, 390×844, 1440×900에서 대기·결과·오류 화면을 촬영했다.

| 조건 | 대기 | 종료 |
| --- | --- | --- |
| 320px B, 서버 deadline | [대기](320-B-deadline-waiting.png) | [공식 결과](320-B-deadline-official.png) |
| 390px B, 정상 게시 | [대기](390-B-complete-waiting.png) | [공식 결과](390-B-complete-official.png) |
| 390px B, 일부 성공 | [대기](390-B-partial-waiting.png) | [공식 결과](390-B-partial-official.png) |
| 1440px A, 최종 실패 | [대기](1440-A-failed-waiting.png) · [상태 조회 오류와 재시도](1440-A-failed-network-retry.png) | [공식 결과](1440-A-failed-official.png) |

합성 상태 조회 어댑터는 waiting/ready/closed만 보낸다. 별도 Judge 동의·A/B 배정·결과 조회·표시 해시·최초 EXPOSURE·POST는 SDK Mock으로 검증한다. 점수 자료는 격리 Mock worker에서 직접 조성하며 실제 서버 게시·Worker는 실행하지 않는다.

```sh
# editor/variants/junhyun-review 에서 실행
E2E_ONLY=mock pnpm exec playwright test judge-preparation.spec.ts --project=mock
# 캡처도 만들려면 V1_WAIT_CAPTURE에 저장 경로 지정
```
