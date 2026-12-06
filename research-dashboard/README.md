# WhoMadeThis Research Dashboard

연구자 PC에서 R01–R12와 별도 팀 공동 개발 트랙 T01–T05의 관측값, 검증 상태, 승인과 설계 공백을 확인하는 읽기 전용 대시보드입니다. 참가자용 앱과 별도로 실행되며, 연구 데이터를 프로젝트에 쓰거나 서버로 전송하지 않습니다. 팀원과는 팀장이 따로 만든 집계 스냅샷으로만 공유합니다(아래 "팀원과 공유").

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
- **버전과 필터.** 실험 ID, 변형, 프로토콜, 결과 화면 버전, 공개 범위와 분석·루브릭·과제 버전을 합쳐 비교 코호트를 정합니다. 사용자는 필터에서 다른 코호트를 선택할 수 있습니다. 날짜·참가자·세션·Chapter·모델 등의 필터는 기술통계를 좁힙니다. RQ1 집단 간 비교는 전체 비교 코호트에서 표시하고, Mock/실모델 공개 범위가 섞이면 비교를 차단합니다. 본 연구 테스트 계정의 세션(`meta.json`의 `is_test: true`, 서버 `STUDY_TEST_MEMBERS`)은 코호트 이름 끝에 `테스트 계정`이 붙은 따로 된 코호트로 들어가고 자동 선택되지 않습니다(`totals.test`에 개수, 세션 행의 `test`).
- **RQ1.** #53과 동일한 분석을 사용해 공개 범위의 첫 등록과 완결 쌍을 연결합니다. 최초 세션이 불완결인 참가자를 재참여 데이터로 치환하지 않습니다. 95% 구간은 충분한 쌍이 있을 때 기존 CLI와 같은 근사 구간을 사용합니다. 일부 등록·영수증의 검증 실패, 이탈, 실제 노출, Mock은 따로 확인할 수 있습니다. 표시 영수증은 참가자의 이해를 입증하지 않습니다.
- **RQ2.** 동결 Evidence, 승인 프롬프트와 루브릭, 네 슬롯의 모델·반복·Packet 및 응답 해시와 인용을 대조합니다. 숫자 응답 쌍만 정확 일치율과 평균 절대 차이에 포함합니다. 모델별 반복, 사람–모델, 두 모델 사이를 차원별로 유지합니다. Mock·실행 기록·미실행과 각 예외는 분리합니다. 인용 문구 일치를 기계 판단의 의미 타당성으로 해석하지 않습니다. 비용과 토큰 등 세부 원본은 기존 독립 Runner의 별도 비공개 산출물에 남습니다.
- **연구 계획.** `registry.mts`는 데이터 유무와 독립된 기준입니다. 최초 Proposal(3쪽)과 HW4 피드백(2쪽)은 이번 보완에서 사용자가 공유한 원문을 직접 대조했습니다. PDF 자체는 저장소에 없으므로 팀원이 재검증하려면 별도 원문 공유가 필요합니다. [원문 대조표 및 11/17 회의의 미확정 사항](docs/RESEARCH_SOURCE_ALIGNMENT.md)을 참고하세요. Issue #55의 창작 과제 문구는 팀 확정 전 제안, 인간·AI 독립 초안 비교는 이번 스터디 범위 밖입니다. 레지스트리 수정은 Git 이력으로 남기며 창작 기여나 법적 권리의 정답으로 환산하지 않습니다.

- **팀 공동 개발(#64·#71–#73).** T01–T05는 과제·화면·루브릭 버전, 자유 지시와 문장 카드, PRE/POST 설문, 공식 잠정 문장 분류·범위·코더 입력, AI 단독 초안 비교를 추적합니다. `rubric-copyright`와 미리보기 범위의 `seungwoo-rubric-copyright`는 다른 코호트입니다. AI 기여율·공동저자·이유 선택은 미리보기와 `rubric-copyright` 결과 v9(`rubric-copyright-results-v9`)부터만 물으므로, 그 세션에서 빠지면 결측으로 세고 결과 v1–v8 세션만 있으면 "해당 없음"입니다. 저장 당시 v4/v5와 현재 공식 v5 재분석을 함께 표시합니다. 부분 삭제와 `ai_new_in_polish`, 인용 제거 감사, 공식 겹침 및 `unique-words-suffix-v2`를 Replay된 기록에서 재현합니다. 자기 기여율과 AI 기여율은 별도 응답입니다.
- **코더 자료.** 세션 상세의 공식 코더 입력 시트에서 두 코더가 코드를 입력할 수 있습니다. 작성한 파일과 별도로 확인한 SHA-256을 `--coder-sheet <CSV> <SHA256>` 인자로 전달하세요. CSV는 Git 밖에 두며, 대시보드는 공식 v5 문장·출처·분류와 일치하는 행의 실제 코더 셀만 읽습니다. 누락 행, 미입력 코드, 검증 실패로 제외된 세션을 구분합니다. 이미 제외된 세션의 행은 감사에 기록하고 정상 세션의 코드를 유지합니다. 시트 SHA-256, 형식, 행 중복 및 정상 세션의 근거 불일치가 있으면 시트를 차단합니다. 코더 판정과 공식 잠정 범위는 법적 권리 판단과 별개로 표시합니다.
- **Judge 최초 공개.** `facts_only`, `unavailable`, `available`의 최초 영수증과 게시 기록을 별도로 표시합니다. 사후 게시된 점수는 최초 점수 공개 분모에 포함되지 않습니다. 사후 RESULT가 검증에 실패해도 유효한 최초 배정·완료쌍과 `facts_only`/`unavailable` 영수증을 보존합니다. `available` 노출은 검증된 RESULT와 표시 해시가 모두 필요합니다. `disclosure` 필터로 기술통계를 좁힐 수 있으며 이 필터에서는 A/B 전체 비교를 표시하지 않습니다.

내보내기 메뉴에서 검증된 집계 CSV, 통계 요약·품질 JSON, Research Coverage Report와 Design Gap Report를 받을 수 있습니다. 두 연구 계획 보고서는 완료 자료 0건에서도 생성됩니다. 개별 차트의 PNG와 인쇄 화면의 PDF 저장을 지원합니다. 통계 내보내기는 참가자의 이유 원문을 포함하지 않습니다.

## 팀원과 공유 (파일럿 /dash/)

> 파일럿 사이트는 2026-12-05에 운영을 마쳤습니다. 이 절의 주소는 더 열리지 않고, 아래는 운영하던 때의 절차입니다.

팀원은 파일럿 사이트에서 **집계만 담긴 스냅샷**을 봅니다. Export와 검증은 계속 팀장 PC에서 하고, 원본(Export 폴더, 가명, 세션 ID, 글, 설문 이유, 코더 시트)은 팀장 PC를 떠나지 않습니다. 올라가는 것은 팀장이 만든 JSON 파일 하나와, 자료가 없는 화면 파일뿐입니다.

| 단계 | 어디서 | 볼 수 있는 것 |
|---|---|---|
| 로컬(원본) | 팀장 PC `127.0.0.1:4175` | 전부: 모든 필터, Participant Explorer, 세션 상세·Replay, 세션별 행, 데이터 품질 JSON |
| 공유(집계, `tier: "aggregate"`) | 파일럿 사이트 `/dash/index.html` | 비교 코호트별 집계 값, 검증 상태와 건수, Research Coverage·Design Gap 내용. 바꿀 수 있는 것은 비교 코호트와 연구 영역뿐 |

공유 스냅샷(`research-dashboard-share-v1`)에서 빼는 것:

- 세션 하나를 가리키는 행(세션 링크가 있는 행)과 값이 없는 행. 그래프에는 뺀 행의 개수만 남습니다.
- 세션 목록, 참가자·세션 선택 목록, 세션 상세, 설문 이유 원문, 코더 시트의 제외 세션 목록(건수만 남김), RQ1의 참가자별 저자 주장 변화 목록.
- 만든 뒤에 한 번 더 검사합니다. Export에 있는 가명·세션 ID·참가자가 쓴 문구(12자 이상)가 스냅샷에 하나라도 남아 있으면 파일을 쓰지 않고 멈춥니다. 가명은 `-`, `_`, `/`, `:`로 이어 붙인 이름 안에 있어도 잡습니다(예: 결과 화면 버전 `u03-private-ui`). 변형·버전 이름이 코호트 이름으로 그대로 나가기 때문입니다.

집계 값은 표본이 적은 코호트에서도 그대로 나옵니다(예: 3명의 평균). 누가 참여했는지 아는 팀 안에서만 공유하는 전제이고, 열람 계정은 서버의 `RESEARCH_VIEWERS`로 정합니다(기본은 아무도 없음).

### 1. 스냅샷 만들기 (팀장 PC)

```bash
cd editor
node --import tsx ../research-dashboard/publish-snapshot.mts /absolute/path/to/export "$EXPORT_MANIFEST_SHA256" \
  --out /absolute/path/outside/git/snapshot.json
# 코더 시트를 함께 쓸 때: --coder-sheet <CSV> <SHA256> (server.mts와 같은 인자)
```

- 크기와 SHA-256을 출력합니다. `--out`이 Git 작업 트리 안이면 거절합니다. 화면 파일 폴더(2번의 `build-hosted.mts --out`, `index.html`이나 `build-info.json`이 있는 폴더) 안이어도 거절합니다. 그 폴더는 공개 사이트 버킷에 올라가므로 스냅샷을 두면 토큰 없이 누구나 읽게 됩니다.
- Export 신뢰가 깨졌거나(앵커·파일 해시), 코더 시트 검증이 실패했거나, 8 MiB를 넘으면 파일을 쓰지 않고 멈춥니다. 신뢰된 Export 안에서 검증에 실패한 개별 세션은 로컬 화면과 같이 건수와 검증 상태로만 들어갑니다.
- `git_sha`는 지금 커밋이고, 대시보드나 SDK 코드가 커밋과 다르면 `-dirty`가 붙습니다(`--git-sha`로 직접 줄 수 있음).

### 2. 올리기 (팀장 PC, 팀장 자격 증명)

스냅샷은 **비공개 데이터 버킷**의 `research/dashboard/snapshot.json`에, 화면 파일은 사이트 버킷의 `dash/`에 올립니다. 버킷 이름과 배포 ID는 `server/infra/README.md`의 "데이터 버킷 prefix"와 Terraform 출력(`cloudfront_distribution_id`)을 따릅니다.

```bash
aws s3 cp /absolute/path/outside/git/snapshot.json \
  "s3://<데이터 버킷>/research/dashboard/snapshot.json" --content-type application/json

node --import tsx ../research-dashboard/build-hosted.mts --out /absolute/path/outside/git/dash --git-sha "$(git rev-parse --short HEAD)"
aws s3 sync /absolute/path/outside/git/dash "s3://<사이트 버킷>/dash/" --exclude "*" \
  --include index.html --include app.js --include styles.css --include pretendard.woff2 --include build-info.json
aws cloudfront create-invalidation --distribution-id "<CloudFront 배포 ID>" --paths '/dash/*'
```

- `build-hosted.mts`는 `index.html`, `app.js`, `styles.css`, `pretendard.woff2`, `build-info.json`만 만듭니다. 연구 자료는 들어 있지 않고, 경로가 모두 상대 경로라 `/dash/` 아래에서 동작합니다. 화면 파일은 화면 코드가 바뀔 때만 다시 올립니다.
- 화면 파일 폴더에는 이 다섯 파일만 둡니다. 다른 파일이 있으면 `build-hosted.mts`가 멈추고, `sync`도 다섯 파일만 올리게 적었습니다. 스냅샷이나 Export를 이 폴더에 두지 않습니다.
- 화면 파일을 다시 올리면 매번 `/dash/*`를 무효화합니다. `app.js`·`styles.css` 주소의 `?v=<내용 해시>`는 브라우저 캐시만 새로 고칩니다. CloudFront는 이 경로에서 쿼리 문자열을 캐시 키에 넣지 않으므로, 무효화하지 않으면 새 `index.html`에 예전 `app.js`가 함께 나갈 수 있습니다. 스냅샷(`/api/*`)은 캐시하지 않아 무효화가 필요 없습니다.
- 스냅샷을 바꾸려면 1번을 다시 하고 같은 키에 덮어씁니다. 서버는 이 파일을 고치지 않고 그대로 돌려줍니다.

### 3. 팀원이 보기

`https://pilot.whomadethis.dev/dash/index.html`을 엽니다. 에디터에 로그인한 브라우저면 같은 토큰(`localStorage`의 `cowrite:token`)을 그대로 쓰고, 없으면 토큰을 묻습니다. 토큰은 그 키에만 저장합니다. "열람 대상이 아닙니다" 화면의 "다른 토큰으로 열기"로 넣은 토큰은 저장하지 않고 그 탭에서만 씁니다. 저장된 토큰은 에디터 로그인이기도 해서, 바꾸면 변형 화면이 다른 계정으로 기록하기 때문입니다(새로 고치면 원래 계정으로 돌아갑니다).

| 화면 | 뜻 |
|---|---|
| "공유용 집계 스냅샷 · 생성 … · Export 앵커 …" 띠 | 정상. 언제 만든 스냅샷인지와 어떤 Export에서 나왔는지 |
| 토큰을 확인하세요 | 토큰이 틀렸거나 만료됨(401) |
| 열람 대상이 아닙니다 | 계정이 `RESEARCH_VIEWERS`에 없음(403 `research_forbidden`) |
| 아직 공유된 스냅샷이 없습니다 | 팀장이 아직 올리지 않음(404) |
| 스냅샷을 불러오지 못했습니다 / 네트워크 오류 | 서버나 연결 문제. 잠시 뒤 다시 시도 |

Participant Explorer, 세션 상세, 세션별 검증 표, 데이터 품질 JSON은 공유 화면에서 "로컬 대시보드 전용" 안내로 바뀝니다. 집계 CSV, 통계 요약 JSON, Research Coverage·Design Gap Report, 그래프 PNG, 인쇄는 그대로 쓸 수 있습니다.

## Astryx 버전 (`/astryx/`, `/dash/astryx/`)

같은 자료와 기능을 Astryx 컴포넌트로 그린 별도 화면입니다. 기존 화면(`/`, `/dash/`)은 그대로 두고 나란히 씁니다. 화면 코드는 `editor/apps/research-dashboard`(pnpm 패키지 `@whomade/research-dashboard-ui`, Next.js 정적 export)에 있습니다. 변형이 아니므로 `[연구]` 변형 규칙 검사와 배포 대상이 아니고, `pnpm check`의 `[디자인]` 검사(Astryx 부품만, Astryx 버전 고정)만 받습니다. CI는 이 검사와 타입 검사, 빌드만 합니다. 사이트에는 팀장이 아래 순서로 직접 올립니다.

### 로컬 (팀장 PC)

```bash
cd editor
pnpm --filter @whomade/research-dashboard-ui build        # editor/apps/research-dashboard/out/ (경로 /astryx/)
node --import tsx ../research-dashboard/server.mts /absolute/path/to/export "$EXPORT_MANIFEST_SHA256"
```

[127.0.0.1:4175/astryx/](http://127.0.0.1:4175/astryx/)를 엽니다. 같은 서버가 같은 `/api/report`·`/api/session`을 주므로 자료, 필터, 세션 상세, 내보내기가 기존 화면과 같습니다. 인자와 `--coder-sheet`, `RESEARCH_DASHBOARD_PORT`도 같습니다.

- 빌드가 없으면 `/astryx/`가 빌드 명령을 알려 주는 404 화면을 보여 줍니다. 서버는 요청마다 `out/`을 읽으므로 다시 빌드한 뒤 새로 고치면 됩니다.
- 화면 이동은 주소의 `#` 뒤(`#overview`, `#area?area=R03`)로 해서 새로 고쳐도 같은 화면이 열립니다.
- `/astryx/` 아래는 Next.js 정적 export가 쓰는 인라인 스크립트·스타일을 허용하는 CSP(`script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'`, 나머지는 `'self'` 또는 `'none'`)를 씁니다. 기존 화면의 CSP와 `127.0.0.1`·`Sec-Fetch-Site` 검사는 그대로입니다.

### 팀원과 공유 (`/dash/astryx/`)

스냅샷은 위 "팀원과 공유"의 1–2번에서 올린 파일 하나를 함께 씁니다. 같은 API(`GET /api/v1/research/dashboard`)와 같은 규칙(공유용 집계 스냅샷 띠, 비교 코호트와 연구 영역만 바꿈, 참가자·세션 화면과 세션별 내보내기는 "로컬 대시보드 전용", 토큰과 401·403·404·네트워크 오류 화면, "다른 토큰으로 열기"는 그 탭에서만)을 따릅니다. 화면 파일만 따로 만들어 올립니다.

```bash
cd editor
node --import tsx ../research-dashboard/build-hosted-astryx.mts --out /absolute/path/outside/git/dash-astryx --git-sha "$(git rev-parse --short HEAD)"

D=/absolute/path/outside/git/dash-astryx
for t in "html:text/html; charset=utf-8" "js:text/javascript; charset=utf-8" "css:text/css; charset=utf-8" \
         "woff2:font/woff2" "json:application/json; charset=utf-8" "txt:text/plain; charset=utf-8" \
         "svg:image/svg+xml" "png:image/png" "ico:image/x-icon"; do
  aws s3 sync "$D" "s3://<사이트 버킷>/dash/astryx/" --exclude "*" --include "*.${t%%:*}" --content-type "${t#*:}"
done
aws cloudfront create-invalidation --distribution-id "<CloudFront 배포 ID>" --paths '/dash/*'
```

- `build-hosted-astryx.mts`는 `DASH_BASE_PATH=/dash/astryx`, `DASH_MODE=hosted`로 패키지를 빌드해 `--out`에 복사하고 `build-info.json`(파일마다 크기, SHA-256, 올릴 때의 Content-Type)을 더합니다. 빌드 결과는 패키지 안의 `out-hosted/`(`DASH_DIST_DIR`, gitignore)에 따로 내보낸 뒤 복사하고 지우므로, 로컬 서버가 `/astryx/`로 보여 주는 `out/`은 건드리지 않습니다. 빌드 중에 멈춰 `out-hosted/`가 남아도 다음 실행이 먼저 지웁니다(빌드 캐시 `.next/`는 로컬 빌드와 함께 씁니다).
- `--out`은 비어 있거나 예전에 이 스크립트가 만든 화면 파일만 있어야 합니다(`build-info.json`에 적힌 파일). 다른 파일이 있거나 Git 작업 트리의 `editor/apps/research-dashboard` 안이면 멈춥니다. 이 폴더는 공개 사이트 버킷에 올라가므로 스냅샷이나 Export를 두지 않습니다.
- 빌드 결과가 `/dash/astryx/_next/`를 가리키지 않거나 `dashboard-mode`가 `hosted`가 아니면 복사하지 않고 멈춥니다. 정해 둔 형식(위 반복문의 목록) 밖의 파일이 있어도 멈춥니다. 사이트가 `nosniff`를 보내므로 형식을 추측하게 두지 않으려고 확장자마다 Content-Type을 지정해 올립니다.
- 사이트의 `/dash/`에는 index 재작성이 없어 `/dash/astryx/`가 아니라 `https://pilot.whomadethis.dev/dash/astryx/index.html`을 엽니다.
- 예전 빌드의 `_next/` 파일은 지우지 않아도 됩니다(연구 자료가 없고, 새 `index.html`은 새 파일만 가리킴). 화면 파일을 다시 올리면 매번 `/dash/*`를 무효화합니다.

## 로컬 테스트

```bash
cd editor
pnpm --filter @whomade/editor-sdk exec tsc -p ../../../research-dashboard/tsconfig.json
node --import tsx --test-isolation=none --test ../research-dashboard/test/report.test.mts   # test/share.test.mts도 함께 실행
node --import tsx ../research-dashboard/test/browser.mts ../research-dashboard/docs/screenshots
pnpm --filter @whomade/research-dashboard-ui typecheck   # Astryx 버전
pnpm check
```

Chrome 브라우저 테스트의 Fixture A는 완료·이탈·반복과 Judge 검증 실패·미실행이 포함된 합성 A/B 데이터입니다. Fixture B는 신뢰된 SHA-256으로 검증한 빈 Export이며, 해시를 통과했지만 Replay가 실패한 세션과 신뢰 앵커가 깨진 Export를 별도의 합성 변형으로 검사합니다. 공유 화면은 사이트와 같은 CSP·`nosniff`로 `/dash/` 아래에 올린 화면 파일과 스냅샷 API(200/401/403/404/503, 연결 실패)를 흉내 낸 서버로 검사합니다. [브라우저 PNG 목록](docs/screenshots/README.md)을 참조하세요. 같은 명령이 Astryx 버전도 검사합니다. 로컬은 `/astryx/`(빌드가 없으면 먼저 빌드하고, 그래도 실패할 때만 이유를 출력하고 건너뜀)에서 화면 제목, 메뉴, 필터, 세션 상세, 1280·390 너비의 가로 넘침, 콘솔 오류를, 공유는 `build-hosted-astryx.mts`로 만든 `/dash/astryx/`를 같은 가짜 사이트에서 200/401/403/404/연결 실패로 확인합니다. `test/astryx.test.mts`(단위 테스트, `report.test.mts`가 함께 실행)는 `/astryx/` 경로 처리와 화면 파일 폴더 검사를 봅니다.
