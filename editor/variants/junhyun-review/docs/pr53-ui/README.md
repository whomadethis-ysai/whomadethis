# PR #53 참가자 UI 브라우저 캡처

캡처한 소스 커밋은 `840e43d2ac04b47aafad4aa2470f693a4336728d`입니다. Chrome 기반 Playwright로 실제 화면을 렌더링해 저장했습니다. 모든 화면은 합성 글·응답과 로컬 Mock Judge를 사용했습니다. 실제 참가자 데이터와 유료 모델 출력은 포함되지 않습니다.

데스크톱은 1280×800, 모바일은 390×844 또는 320×720 뷰포트입니다. 전체 페이지 PNG의 높이는 화면 내용에 따릅니다. 07–09는 실제 도표 영역을 확대한 캡처입니다.

A는 공통 작성 기록·Replay를 보며 B에는 같은 기록 아래 기계 점수축이 추가됩니다. Case A–D는 첫 글뭉치, E–F 및 사람의 축 밖 응답은 두 번째 글뭉치, 호출·검증 실패는 세 번째 글뭉치에 있습니다. 이후의 글뭉치는 미실행 슬롯을 표시합니다.

| 이미지 | 화면 | 목적 |
| --- | --- | --- |
| [01-pre-desktop.png](01-pre-desktop.png) | 데스크톱 | 공개 전 자기 기여율·저자 주장·이유 |
| [02-chapter-rating-desktop.png](02-chapter-rating-desktop.png) | 데스크톱 | 네 차원과 펼친 점수 기준 |
| [03-chapter-replay-desktop.png](03-chapter-replay-desktop.png) | 데스크톱 | 누적 Replay와 작성 과정 |
| [04-results-a-desktop.png](04-results-a-desktop.png) | 데스크톱 A | Judge 없이 공통 사실 결과 |
| [05-results-b-desktop.png](05-results-b-desktop.png) | 데스크톱 B | 공통 결과와 Judge 비교 전체 |
| [06-post-desktop.png](06-post-desktop.png) | 데스크톱 | 공개 이후 핵심 문항과 추가 문항 |
| [07-results-b-overlap-all.png](07-results-b-overlap-all.png) | 데스크톱 B 확대 | Case B · 사람과 기계 모두 3점 |
| [08-results-b-overlap-four.png](08-results-b-overlap-four.png) | 데스크톱 B 확대 | Case A · 사람 2점, 기계 네 번 모두 4점 |
| [09-results-b-mixed.png](09-results-b-mixed.png) | 데스크톱 B 확대 | Case A–D · 동일·분산 점수와 1·5점 경계 |
| [10-chapter-rating-mobile.png](10-chapter-rating-mobile.png) | 390px | 모바일의 점수 기준과 평가 폼 |
| [11-results-a-mobile.png](11-results-a-mobile.png) | 390px A | 모바일 공통 사실 결과 |
| [12-results-b-mobile.png](12-results-b-mobile.png) | 390px B | 모바일 Judge 점수·실패 및 자료 없음 |
| [13-results-b-320px.png](13-results-b-320px.png) | 320px B | 가장 좁은 화면의 축·마커·예외 상태 |
| [14-post-mobile.png](14-post-mobile.png) | 390px | 모바일 POST 전체 |

## 미리보기

<a href="02-chapter-rating-desktop.png"><img src="02-chapter-rating-desktop.png" alt="네 차원과 펼친 점수 기준" width="360"></a>

<a href="04-results-a-desktop.png"><img src="04-results-a-desktop.png" alt="Judge 없이 공통 사실 결과" width="360"></a>

<a href="05-results-b-desktop.png"><img src="05-results-b-desktop.png" alt="공통 결과와 Judge 비교 전체" width="360"></a>

<a href="07-results-b-overlap-all.png"><img src="07-results-b-overlap-all.png" alt="Case B · 사람과 기계 모두 3점" width="360"></a>

<a href="12-results-b-mobile.png"><img src="12-results-b-mobile.png" alt="모바일 Judge 점수·실패 및 자료 없음" width="360"></a>

## 재생성

의존성·Chrome을 설치하고 저장소 루트에서 DynamoDB Local을 먼저 켭니다. 새 임시 테이블로 실행하며 3000, 3001, 8010번 포트가 필요합니다.

```sh
(cd server && docker compose up -d)
bash editor/variants/junhyun-review/e2e/capture-pr53.sh
```

기본 캡처 경로는 이 디렉터리입니다. 별도 위치에는 `JUDGE_UI_CAPTURE=/절대/경로`를 지정합니다. 테스트가 마커 개수, 5점 등간격 및 수직선, 고정 슬롯, 겹침·잘림, 새로고침·리사이즈, 접근성 이름과 상태를 확인합니다. PNG 원본은 별도로 크기·CRC 검증과 브라우저 디코딩을 마쳤습니다.
