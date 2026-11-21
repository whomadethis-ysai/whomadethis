# 32-C Chapter 통합 분석 리포트

`editor/`에서 실행한다. `--judge-run`에는 `packets/`, `private-source-audit/`, `judge/`가 함께 있는 Judge Runner 출력의 최상위 경로를 넣는다.

```bash
node --import tsx packages/editor-sdk/tools/chapter-research-report.ts \
  --export /tmp/verified-export \
  --export-manifest-sha256 <신뢰한_Export_Manifest_바이트_SHA256> \
  --judge-run /tmp/judge-run \
  --output /tmp/new-research-report
```

출력은 Git 작업 트리 밖에 있는 새 디렉터리여야 한다. 도구는 로컬 파일만 읽으며 원본 아래에 쓰지 않는다. 생성 결과에는 참가자 이유와 Judge 인용이 들어 있으므로 비공개 연구 자료로 취급한다. 폴더명은 `document-001`처럼 번호를 부여한다. 생성 시각은 `report-manifest.json`에만 들어가며 나머지 산출물의 바이트 SHA-256을 같은 매니페스트에서 확인할 수 있다.

- Export의 외부 앵커 및 파일 바이트를 검사한 뒤 Chapter를 재생하고 기존 Packet·Private Audit을 다시 만들어 대조한다. 상위 파일·실행·모델·Prompt·Rubric 연결에 모순이 있으면 리포트 생성을 중단한다.
- Judge 로그와 최종 선택의 내부 일관성은 검증할 수 있다. 현재 Runner는 공급자 원본의 외부 서명이나 별도 Judge 실행 앵커를 제공하지 않는다. 리포트는 수집자가 보관한 Judge Run 디렉터리를 사용해야 한다. 성공한 Mock 평정은 감사 가능한 wire text(`raw_response.text` 또는 문자열 원문)를 요구한다. 현재 계약의 `mock`과 `bedrock-unconnected`만 지원하며 실제 호출은 0건으로 표시한다.
- 사람 또는 Judge의 개별 평정에 누락, 인용 실패, 불완전한 반복이나 유효하지 않은 값이 있으면 해당 챕터를 핵심 비교에서 제외한다. 보조 그래프 및 일치도는 사용 가능한 유효 원본 평정을 사용한다. 일치도는 반복별 숫자 쌍을 사용하며 각각의 분모와 제외 수를 제공한다.
- 공통 완료 사례의 부분 누적합은 빠진 챕터 위치에서 선을 끊는다. 보고서의 제외 표, 합계 CSV, SVG 마커가 같은 챕터 순서를 사용한다.
- 참가자 자기평가 섹션은 챕터별 AI 출처 잔존 글자 수와 소유감을 별도 패널로 보여 준다. PRE·POST 그래프는 자기평가 퍼센트와 저자 주장 변화만 표시한다. 결측 응답에는 점이나 연결선을 그리지 않는다.
- 비용은 재시도·실패를 포함한 감사 로그로 다시 집계한다. 늦은 응답의 비용은 같은 시도에 귀속된다. `known_subtotal_usd`와 미확인 건수는 총비용 해석에 함께 사용한다.

## 합성 실행

```bash
node --import tsx packages/editor-sdk/test/chapter-report-fixture.ts /tmp/new-chapter-fixture
pnpm test
```

fixture 생성기가 출력한 세 값을 리포트 명령의 입력으로 사용한다. 합성 문서 세 편에서 전체/부분/빈 핵심 차트, 합계의 차원 상쇄, 반복 차이, 불완전한 반복, 인용 실패, 타임아웃, 재시도, 늦은 결과 및 비용을 확인한다.
