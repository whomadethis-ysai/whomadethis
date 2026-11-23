# WhoMadeThis Research Dashboard

연구자 PC에서 R01–R12와 별도 팀 공동 개발 트랙 T01–T05의 관측값, 검증 상태, 승인과 설계 공백을 확인하는 읽기 전용 대시보드입니다. 참가자용 앱과 별도로 실행되며, 연구 데이터를 프로젝트에 쓰거나 서버로 전송하지 않습니다.

## 실행

저장소의 기존 Node.js 24와 pnpm 환경을 사용합니다. `editor`의 의존성을 설치하면 SDK, TSX, Pretendard 및 브라우저 테스트에서 쓰는 Playwright를 함께 사용할 수 있습니다.

```bash
cd editor
pnpm install --frozen-lockfile
node --import tsx ../research-dashboard/server.mts
```

[127.0.0.1:4175](http://127.0.0.1:4175/)에서 자료 미연결 상태를 볼 수 있습니다. 수집 자료를 분석할 때는 Git 작업 트리 밖의 Export와 신뢰할 수 있는 생산자가 별도로 제공한 Manifest SHA-256을 전달합니다.

```bash
node --import tsx ../research-dashboard/server.mts /absolute/path/to/export "$EXPORT_MANIFEST_SHA256"
```

`RESEARCH_DASHBOARD_PORT`로 포트를 바꿀 수 있습니다. 입력은 시작 시 읽으므로 Export를 교체하면 로컬 프로세스를 다시 시작합니다. 입력 파일과 다운로드한 산출물은 Git 밖의 연구용 폴더에 보관합니다. 참가자 탐색기 원본과 인쇄 결과에는 가명, 글 및 이유가 들어갈 수 있습니다.

## 검증과 분석 범위

- **Export 신뢰.** 신뢰된 Manifest 앵커와 모든 파일의 SHA-256을 확인합니다. 앵커나 파일 해시가 깨지면 분석이 차단됩니다. 신뢰된 빈 Export와 내용 검증에 실패한 개별 세션은 별도로 표시합니다. 원본은 읽기 전용입니다. 대시보드는 독립적인 `verify-export-session.mts`를 사용합니다. 공통 `verify-sessions.mts`는 main 구현을 유지합니다.
- **완료 단위.** POST 상태와 유효한 PRE/POST 쌍, 이벤트·스냅샷·최종 문서 Replay 검증, 적용 프로토콜의 Chapter Manifest·Evidence·평가 독립 검증이 필요합니다. Judge 일부 실패는 기술통계에서 별도 상태로 집계합니다. 세션 수, 고유 참가자 수, 반복과 전체 배정자 수는 별도입니다.
- **버전과 필터.** 실험 ID, 변형, 프로토콜, 결과 화면 버전, 공개 범위와 분석·루브릭·과제 버전을 합쳐 비교 코호트를 정합니다. 사용자는 필터에서 다른 코호트를 선택할 수 있습니다. 날짜·참가자·세션·Chapter·모델 등의 필터는 기술통계를 좁힙니다. RQ1 집단 간 비교는 전체 비교 코호트에서 표시하고, Mock/실모델 공개 범위가 섞이면 비교를 차단합니다.
- **RQ1.** #53과 동일한 분석을 사용해 공개 범위의 첫 등록과 완결 쌍을 연결합니다. 최초 세션이 불완결인 참가자를 재참여 데이터로 치환하지 않습니다. 95% 구간은 충분한 쌍이 있을 때 기존 CLI와 같은 근사 구간을 사용합니다. 일부 등록·영수증의 검증 실패, 이탈, 실제 노출, Mock은 따로 확인할 수 있습니다. 표시 영수증은 참가자의 이해를 입증하지 않습니다.
- **RQ2.** 동결 Evidence, 승인 프롬프트와 루브릭, 네 슬롯의 모델·반복·Packet 및 응답 해시와 인용을 대조합니다. 숫자 응답 쌍만 정확 일치율과 평균 절대 차이에 포함합니다. 모델별 반복, 사람–모델, 두 모델 사이를 차원별로 유지합니다. Mock·실행 기록·미실행과 각 예외는 분리합니다. 인용 문구 일치를 기계 판단의 의미 타당성으로 해석하지 않습니다. 비용과 토큰 등 세부 원본은 기존 독립 Runner의 별도 비공개 산출물에 남습니다.
- **연구 계획.** `registry.mts`는 데이터 유무와 독립된 기준입니다. 최초 Proposal(3쪽)과 HW4 피드백(2쪽)은 이번 보완에서 사용자가 공유한 원문을 직접 대조했습니다. PDF 자체는 저장소에 없으므로 팀원이 재검증하려면 별도 원문 공유가 필요합니다. [원문 대조표 및 11/17 회의의 미확정 사항](docs/RESEARCH_SOURCE_ALIGNMENT.md)을 참고하세요. Issue #55의 창작 과제 문구는 팀 확정 전 제안, 인간·AI 독립 초안 비교는 이번 스터디 범위 밖입니다. 레지스트리 수정은 Git 이력으로 남기며 창작 기여나 법적 권리의 정답으로 환산하지 않습니다.

- **팀 공동 개발(#64·#71–#73).** T01–T05는 과제·화면·루브릭 버전, 자유 지시와 문장 카드, PRE/POST 설문, 공식 잠정 문장 분류·범위·코더 입력, AI 단독 초안 비교를 추적합니다. `rubric-copyright`와 미리보기 범위의 `seungwoo-rubric-copyright`는 다른 코호트입니다. 저장 당시 v4/v5와 현재 공식 v5 재분석을 함께 표시합니다. 부분 삭제와 `ai_new_in_polish`, 인용 제거 감사, 공식 겹침 및 `unique-words-suffix-v2`를 Replay된 기록에서 재현합니다. 자기 기여율과 AI 기여율은 별도 응답입니다.
- **코더 자료.** 세션 상세의 공식 코더 입력 시트에서 두 코더가 코드를 입력할 수 있습니다. 작성한 파일과 별도로 확인한 SHA-256을 `--coder-sheet <CSV> <SHA256>` 인자로 전달하세요. CSV는 Git 밖에 두며, 대시보드는 공식 v5 문장·출처·분류와 일치하는 행의 실제 코더 셀만 읽습니다. 누락 행, 미입력 코드, 검증 실패로 제외된 세션을 구분합니다. 이미 제외된 세션의 행은 감사에 기록하고 정상 세션의 코드를 유지합니다. 시트 SHA-256, 형식, 행 중복 및 정상 세션의 근거 불일치가 있으면 시트를 차단합니다. 코더 판정과 공식 잠정 범위는 법적 권리 판단과 별개로 표시합니다.
- **Judge 최초 공개.** `facts_only`, `unavailable`, `available`의 최초 영수증과 게시 기록을 별도로 표시합니다. 사후 게시된 점수는 최초 점수 공개 분모에 포함되지 않습니다. 사후 RESULT가 검증에 실패해도 유효한 최초 배정·완료쌍과 `facts_only`/`unavailable` 영수증을 보존합니다. `available` 노출은 검증된 RESULT와 표시 해시가 모두 필요합니다. `disclosure` 필터로 기술통계를 좁힐 수 있으며 이 필터에서는 A/B 전체 비교를 표시하지 않습니다.

내보내기 메뉴에서 검증된 집계 CSV, 통계 요약·품질 JSON, Research Coverage Report와 Design Gap Report를 받을 수 있습니다. 두 연구 계획 보고서는 완료 자료 0건에서도 생성됩니다. 개별 차트의 PNG와 인쇄 화면의 PDF 저장을 지원합니다. 통계 내보내기는 참가자의 이유 원문을 포함하지 않습니다.

## 로컬 테스트

```bash
cd editor
pnpm --filter @whomade/editor-sdk exec tsc -p ../../../research-dashboard/tsconfig.json
node --import tsx --test-isolation=none --test ../research-dashboard/test/report.test.mts
node --import tsx ../research-dashboard/test/browser.mts ../research-dashboard/docs/screenshots
pnpm check
```

Chrome 브라우저 테스트의 Fixture A는 완료·이탈·반복과 Judge 검증 실패·미실행이 포함된 합성 A/B 데이터입니다. Fixture B는 신뢰된 SHA-256으로 검증한 빈 Export이며, 해시를 통과했지만 Replay가 실패한 세션과 신뢰 앵커가 깨진 Export를 별도의 합성 변형으로 검사합니다. [브라우저 PNG 목록](docs/screenshots/README.md)을 참조하세요.
