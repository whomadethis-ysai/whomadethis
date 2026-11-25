# Issue #83 Chrome 화면

합성 세션과 격리된 어댑터로 촬영했다. 320×720, 390×844 및 1440×900에서 가로 넘침과 콘솔 오류를 검사했다. 대기와 네트워크 오류 화면에는 양 군에 같은 안내를 보여 준다.

| 화면 크기 | 대기 | 연결 오류와 재시도 | 최종 결과 |
|---|---|---|---|
| 320×720 | [B군 대기](320-B-waiting.png) | [재시도](320-B-network-retry.png) | [B군 deadline 이후 미공개](320-B-deadline-judge.png) |
| 390×844 | [B군 대기](390-B-waiting.png) | [재시도](390-B-network-retry.png) | [B군 합성 점수 공개](390-B-published-judge.png) |
| 1440×900 | [A군 대기](1440-A-waiting.png) | [재시도](1440-A-network-retry.png) | [A군의 기존 결과 화면](1440-A-failed.png) |

A군 최종 캡처에는 실행 실패 정보와 기계 점수가 나타나지 않는다. B군 점수와 모든 문서·응답은 합성 자료다. 실제 모델·운영 서버를 사용하지 않았다.

```bash
# editor/에서 실행
BATCH_UI_CAPTURE=/path/outside-git pnpm e2e junhyun-review --mock
```
