# 변형(variant) 만들기 안내

팀원이 자기 에디터 변형을 만들 때 읽는 문서입니다. 사람도, 함께 일하는 AI(Claude Code·Codex)도 이 문서를 따릅니다.
상위 규칙(`editor/AGENTS.md`, 저장소 루트 `AGENTS.md`)에 더해 적용됩니다.

## 한 줄 요약

**화면은 마음대로 바꿔도 됩니다. 연구 흐름과 기록은 SDK가 하고, `pnpm check`와 브라우저 테스트가 지켜 줍니다.** 화면에 필요한 기능이 SDK나 서버에 없으면 직접 더해서 같은 PR로 올릴 수 있습니다(10장).

## 0. 함께 일하는 AI에게 (먼저 읽기)

팀원은 개발자가 아닐 수 있고, 대부분 AI에게 말로 요청해서 작업합니다(바이브 코딩). AI는 아래를 지킵니다.

**말하는 방식**
- 쉬운 한국어로 설명합니다. 파일 이름·명령은 꼭 필요할 때만, 하는 일을 먼저 말합니다.
- 정해야 할 것이 있으면 기술 용어 대신 화면과 동작으로 묻습니다. 예: "'이어 쓰기'를 누르면 ① 선택한 글을 고쳐 줄까요, ② 커서 뒤에 이어질 문장 후보를 보여 줄까요?"
- 끝나면 실제로 돌린 확인 결과(아래 "끝낼 때")를 말합니다. 돌리지 않은 것을 "됐다"고 하지 않습니다.

**작업 범위**
- 팀원의 변형 폴더(`editor/variants/<변형 이름>/`) 안을 고칩니다. 예외: 새 변형을 만들 때 `editor/pnpm-lock.yaml`이 함께 바뀌는 것.
- 필요하면 SDK(`editor/packages/editor-sdk/`)와 서버(`server/backend/`)도 고칠 수 있습니다(10장). 고치기 전에 팀원에게 "공통 부분(SDK·서버)도 고쳐야 해요. 팀장이 리뷰하고 다듬어서 합쳐요"라고 알리고 진행합니다.
- 그 밖의 파일(`server/infra/`, `.github/`, `editor/scripts/`, SDK 검사 도구 `src/testing.ts`, 다른 사람 변형, 규칙·설계 문서)이 필요해 보이면 **고치지 말고 멈춥니다.** 변형 폴더의 `AGENTS.md` "백엔드 요청"에 무엇이 왜 필요한지 적고, 팀원에게 "팀장에게 요청해야 해요"라고 알립니다.
- **화면 부품은 Astryx로만** 만듭니다(4장). Astryx에 없는 모양이 필요하면 먼저 부품 조합과 `[data-astryx-theme]` 값으로 만들어 봅니다. 그래도 안 되면 멈추고 "팀장에게 예외(`ASTRYX_RAW_ALLOWED`)를 요청해야 해요"라고 알립니다.

**우회 금지.** 검사나 테스트를 통과시키려고 아래를 하지 않습니다. 막히면 멈추고 팀원에게 이유를 설명합니다.
- 쓰는 화면에서 사람 글과 AI 글을 조금이라도 다르게 보이게 하기. 방법을 가리지 않습니다: 출처 속성(`data-prov`, `data-origin`, `data-suggestion-id`, `data-stage`, `data-edited`, `data-after-ai`, `data-influence`)에 거는 CSS(이스케이프·`:is()` 같은 변형 포함), JS로 클래스·style 붙이기, 투명도·필터·밑줄·커서 모양, AI 글만 감싸기 등.
- 브라우저 테스트의 `await expectProvenanceHidden(page);` 줄 지우기·건너뛰기, `e2e/labels.ts`의 `FIXED` 값 바꾸기, 테스트를 `skip`·`only`로 빼기.
- `scripts/check-rules.mjs`(특히 `PROVENANCE_VISIBLE` 목록), SDK 검사 도구 `src/testing.ts`, CI 고치기. SDK나 서버를 고쳐서 연구 조건이나 검사를 피해 가는 것도 같은 우회입니다.
- 승인 없이 패키지 추가하기(6장).
- `[디자인]` 검사를 피하려고 `createElement("button")`, `dangerouslySetInnerHTML`, 다른 이름으로 감싼 raw 요소, 다른 UI 라이브러리를 쓰기.
- 결과 화면의 고정 문구·SDK 컴포넌트를 지우거나 숨기기(`{false && ...}`, `display: none` 포함).

**요청이 연구 조건(3장)과 부딪힐 때**
거절하고, 이유와 대안을 쉬운 말로 말합니다. 예: "AI가 쓴 글을 회색으로 보이게 하면, 나중에 '내가 몇 % 썼나'를 스스로 평가할 때 영향을 받아 연구 데이터를 쓸 수 없어요. AI 글은 제출 뒤 결과 화면에서 색으로 보여 줘요. 꼭 필요하면 팀장 승인을 받아야 해요(예: 지금은 보관한 `seung-hallmark`가 승인받은 예외였어요)."

**끝낼 때 (매번)**
1. `pnpm check <변형 이름>` → "모두 통과"
2. `pnpm e2e <변형 이름> --mock` → 모두 passed
3. 화면을 바꿨으면 `e2e/labels.ts`의 `SCREEN`을 새 문구에 맞추고(5장), 2를 다시 돌림
4. SDK나 서버를 고쳤으면 10장의 확인(`pnpm check` 전체, 서버 테스트 등)도 함
5. 변형 폴더의 `AGENTS.md`(아이디어·가설·바꾼 것)에 이번 변경을 한두 줄 적음
6. git 커밋(9장). push·PR은 팀원에게 먼저 묻고 함

## 1. 준비물 확인

처음 한 번, `editor/` 폴더에서 실행합니다(pnpm이 없어도 됩니다).

```bash
node scripts/check-setup.mjs    # 또는 pnpm check-setup
```

빠진 것이 있으면 무엇을 설치할지 알려 줍니다. 필요한 것:

| 언제 | 준비물 |
|---|---|
| 항상 (화면 작업) | macOS 또는 Linux(Windows는 WSL2 안에서), Node.js 24, pnpm 12(`corepack enable pnpm`), git(이름·이메일 설정), Chrome(브라우저 테스트), `pnpm install` |
| 올리기(PR) | GitHub 계정, GitHub CLI 로그인(`gh auth login`) |
| 서버까지 켜서 볼 때 | Docker Desktop(실행 중), uv(Python은 uv가 알아서 받음) |

### Windows에서 처음 준비하기 (한 번만)

Windows에서는 그 안에 작은 리눅스 컴퓨터(WSL2의 Ubuntu)를 만들고, **모든 작업을 그 안에서** 합니다. 준비도 AI와 같이 합니다. 아직 Windows PC로 끝까지 따라 해 보지 않은 안내입니다. 막히면 팀장에게 알려 주세요.

**시작하기**
1. Windows에 AI 도구(Claude Code 또는 Codex)를 설치하고 켭니다(설치 방법은 각 도구의 공식 안내, 확인 필요).
2. 아래 회색 상자 오른쪽 위의 복사 버튼을 누릅니다.
3. AI에게 그대로 붙여 넣고 보냅니다. 그다음은 AI가 한 단계씩 안내합니다.

내가 직접 할 일은 관리자 권한 창에서 "예" 누르기, 컴퓨터 다시 시작, Ubuntu 이름·비밀번호 정하기, Docker 설정에서 한 번 켜기, 로그인(AI 도구, GitHub)뿐입니다. **Ubuntu 비밀번호는 꼭 기억해 두고, AI에게는 알려 주지 않습니다.**

```text
Windows에서 WSL2(Ubuntu)를 준비하려고 해. 아래 순서대로 같이 해 줘.
나는 개발자가 아니야. 쉬운 한국어로, 한 번에 한 단계씩 진행해 줘.
명령은 네가 직접 실행하고, [내가 할 일]은 어디서 무엇을 누르는지 알려 준 뒤 내가 끝냈다고 할 때까지 기다려 줘.
비밀번호는 절대 묻거나 대신 입력하지 마.

1. WSL2 설치: 관리자 권한으로 `wsl --install`을 실행해 줘.
   [내가 할 일] "이 앱이 디바이스를 변경하도록 허용하시겠어요?" 창에서 "예" 누르기
   [내가 할 일] 컴퓨터 다시 시작하기
   재시작하면 이 대화가 끊겨. 재시작 전에 "다시 켜면 AI에게 'WSL 준비 2단계부터 이어서 해 줘'라고 말하세요"라고 알려 주고, 이 글 전체를 다시 붙여 넣으라고 말해 줘.

2. Ubuntu 사용자 만들기: 재시작 후 Ubuntu 창이 열리면 사용자 이름과 비밀번호를 물어봐. 창이 안 열리면 열어 줘.
   [내가 할 일] 영어 소문자 이름 정하기 (Windows 계정과 상관없음)
   [내가 할 일] 비밀번호 정하기 (칠 때 화면에 안 보이는 게 정상, 꼭 기억하기)

3. Docker Desktop 설치: `winget install Docker.DockerDesktop`으로 설치해 줘. winget이 없으면 다른 설치 방법을 알려 줘.
   [내가 할 일] Docker Desktop 앱 켜기
   [내가 할 일] 설정(Settings) → Resources → WSL integration에서 Ubuntu 켜기

4. Ubuntu 안에 AI 도구 설치: 너와 같은 AI 도구를 Ubuntu 안에 설치해 줘.
   [내가 할 일] Ubuntu 창에서 AI 도구를 켜고 로그인하기

5. 마지막으로, Ubuntu 창의 AI에게 보낼 말을 알려 줘. 이 문장 그대로:
   "GitHub CLI(gh)를 설치하고 로그인을 도와줘. 그다음 whomadethis-ysai/whomadethis 저장소를 홈 폴더(~)에 받고, editor/variants/AGENTS.md를 읽고 준비물 확인하고 설치해 줘."
   이제부터는 Ubuntu 창의 AI와 작업하고, Windows의 AI는 닫아도 된다고 알려 줘.
```

**Ubuntu 창의 AI가 이어서 할 일** (위 상자의 5번 문장을 받은 AI가 이 문서를 읽고 따릅니다)

- 저장소는 Ubuntu 안(홈 폴더 `~`)에 받습니다. `C:\` 아래(`/mnt/c/...`)에 두면 느리고, 고친 내용이 화면에 바로 반영되지 않을 수 있습니다.
- 그다음은 Mac과 같습니다. `node scripts/check-setup.mjs`를 돌리고 빠진 것(Node.js, git, uv 등)을 설치합니다. 설치 중 비밀번호(`sudo`)를 물으면 사람이 직접 넣게 안내합니다.
- 브라우저 테스트용 Chrome은 Ubuntu 안에 따로 설치합니다(Windows의 Chrome과 별개).
- 개발 서버 주소(`http://localhost:...`)는 Windows의 브라우저에서 그대로 열립니다.
- GitHub 로그인(`gh auth login`)은 화면에 나온 주소와 코드를 사람이 Windows 브라우저에서 열어 입력합니다.

## 2. 시작하기

`editor/` 폴더에서 실행합니다.

```bash
pnpm new-variant <내 이름>-<아이디어> --branch   # 예: pnpm new-variant jiwoo-question --branch
pnpm install
pnpm dev:all <변형 이름> --mock          # 서버 없이 화면만 → http://localhost:3001/v/<변형 이름>/ (영문·숫자 아무 토큰)
pnpm dev:all <변형 이름>                 # DB + API + 내 변형 → http://localhost:3000/v/<변형 이름>/ (토큰 dev-member1)
```

- 변형 이름: 소문자·숫자·하이픈만, `<만든 사람>-<아이디어>` 형식(하이픈 1개 이상). 앞부분은 이름이나 별명 등 자유롭게 정합니다(형식만 검사). **폴더 이름이 곧 변형 이름**이고 연구 기록에 그대로 남습니다. 보관한 예전 변형(`editor/archive/variants/`, 예: `seung-wmt`)과 같은 이름은 쓸 수 없습니다(기록이 섞이지 않게). 보관한 변형은 빌드·검사·배포하지 않으니 읽지 않아도 됩니다.
- `--branch`: git 브랜치 `variant/<변형 이름>`을 만들고 그 브랜치로 바꾼 뒤 폴더를 만듭니다(9장).
- `OWNER` 파일에는 내 GitHub 아이디가 자동으로 들어갑니다(`gh` 로그인 필요). 비어 있으면 경고가 나오니 직접 적거나 `--owner <아이디>`를 씁니다.
- 새 변형을 만들면 `editor/pnpm-lock.yaml`도 바뀝니다(수십 줄). 정상이니 함께 커밋하세요.
- 로그인 토큰(로컬): `dev-member1` ~ `dev-member4`, `dev-lead`. mock 모드는 영문·숫자로 된 아무 토큰이나 됩니다(한글·공백이 들어가면 "토큰이 맞지 않아요").
- 끄기: 그 창에서 Ctrl+C.
- **눈으로 확인하기:** 위 주소를 열고 토큰을 넣은 뒤, 주제 입력 → 글쓰기(기본 120–200자, 저작권 변형은 120–700자, `junhyun-review`는 400–700자. AI 버튼은 글을 선택한 뒤) → 제출 → 자기평가 → 결과 → 재평가까지 한 번 끝까지 가 봅니다.
- 내 변형 폴더 안의 `AGENTS.md`(아이디어·가설·바꾼 것·소감)를 채워 주세요.

## 3. 꼭 지켜야 하는 것 (연구 조건)

어기면 연구 데이터를 쓸 수 없게 됩니다. `pnpm check`가 `[연구]`로 시작하는 오류로, 브라우저 테스트가 `[연구]` 실패로 잡아 줍니다.

1. **화면 순서는 SDK의 `useResearchFlow()`로만.** 로그인 → 주제 → 글쓰기 → 자기평가 → 결과 → 재평가 → 완료. 자기평가 전에 결과를 보여 주면 안 됩니다.
2. **글쓰기는 SDK의 `useCowriteEditor()` + `<EditorContent>`로만.** 직접 에디터를 만들면 기록이 빠집니다.
3. **쓰는 동안 사람 글과 AI 글은 똑같이 보여야 합니다.** 출처 속성(`data-prov`, `data-origin`, `data-suggestion-id`, `data-stage`, `data-edited`, `data-after-ai`, `data-influence`)을 스타일·코드에서 쓰지 않습니다. 출처는 결과 화면에서만 보여 줍니다. 브라우저 테스트(`expectProvenanceHidden`)가 실제로 그려진 모양(색, 투명도, 굵기, 밑줄, 테두리 등)을 비교합니다. 예외는 팀장이 승인한 변형뿐입니다(지금은 없음. 쓰는 동안 출처를 보여 주는 것 자체가 연구 조건이던 `seung-hallmark`는 보관함).
4. **기여도 입력은 SDK의 `<PercentField>`로만**(자기평가·재평가 두 곳). 값 없이 시작해야 해서 다른 슬라이더로 바꾸면 안 됩니다.
5. **결과 화면 제목과 안내 문구는 그대로**: "텍스트 출처 비율 (임시 지표)", "글자의 출처만 센 값입니다. …", 검증 안내. 결과 화면에는 `<ProvenanceText>`, `<ProvenanceLegend>`, `<VerificationBadge>`가 있어야 합니다.
6. **저장 상태는 SDK의 `<SyncStatus>`로 보여 줍니다.**
7. **새 글은 `createSession({ variant: VARIANT, ... })`로**, 결과를 연 시각·재평가를 연 시각은 `markOnce(...)`로 기록합니다(`_template`의 `Results.tsx` 참고). 본 연구 변형은 여기에 더해 SDK `useRecordDisplay`(또는 `recordDisplay`)로 **서버에도** 남깁니다(계약 2.27.0): 결과 화면이 값을 처음 다 보여 준 때 `"results_shown"`(그때 화면에 보인 값을 `summary`로. 숫자·코드만, 글 본문은 넣지 않음, 8 KB 이하), 재평가(POST) 화면을 처음 열 때 `"post_opened"`, 사전·사후 비교를 처음 보여 줄 때 `"comparison_shown"`. 서버 시각으로 세션·종류마다 처음 것이 유지돼서, 새로고침하거나 탭을 다시 열어도 시각이 바뀌지 않습니다. 다시 불러오기 뒤처럼 보인 값이 바뀌면 바뀐 `summary`를 그대로 넘기면 SDK가 다시 보내고 서버가 옆에 남깁니다(같은 화면 상태는 같은 `summary`가 되게 만듭니다). 기록에 실패해도 화면은 그대로 진행합니다(분석은 서버의 첫 결과 응답 시각으로 대신함). `rubric-copyright`·`junhyun-review`가 이렇게 씀. `_template`은 아직 쓰지 않지만 새 변형은 쓰는 것을 권합니다. 결과 화면을 바꾸면 `results_ui_version`도 올립니다(같은 버전이면 다른 화면을 구분할 수 없음).
8. **SDK와 서버를 고칠 때도 위 연구 조건과 기존 동작은 그대로 둡니다.** 새 기능은 켜야만 동작하게 더합니다(10장). 연구 조건을 바꾸는 기능(예: 새 화면 순서)은 PR로 제안할 수 있지만, 기본값은 지금 흐름이고 팀장 승인 후에만 합쳐집니다.
9. 서버에 직접 요청(`fetch`)하지 말고 SDK 함수를 씁니다. 외부 폰트·이미지·스크립트(CDN)는 쓰지 않습니다(npm 패키지나 내 폴더 파일로).
10. 제출할 수 있는 글 길이는 기본 120–200자입니다(공백 포함). SDK와 서버도 검사합니다. 예외: 저작권 변형(`rubric-copyright`, 그 미리보기였던 `seungwoo-rubric-copyright`)의 새 세션은 120–700자(#66), `junhyun-review`의 새 세션은 글뭉치 평가(`keyword-chapter-v2`)라 400–700자입니다(팀장 승인 2026-11-23, #75). 허용 범위는 서버 `app/protocols.py`와 SDK `protocols.ts`의 표 하나로 정해지고, 변형이 바꾸려면 팀장에게 요청합니다. 범위는 세션에 저장되어 화면은 `cw.submitRange`로 읽습니다.

## 4. 내 폴더에서 바꿔도 되는 것

| 바꿔도 됨 | 예 |
|---|---|
| 화면 모양 전부 | 배치, 색, 글꼴, 아이콘, 애니메이션, 디자인 라이브러리 |
| 화면 문구 | 버튼 이름, 안내 문구, 제목 (결과 화면 문구는 제외, 3장) |
| AI 버튼 | `buttons.yaml` (아래 표) |
| AI 응답 후처리·자체 지표 | `app/hooks.ts`의 `variantHooks` |
| continue 버튼의 키보드 | `useCowriteEditor({ ..., continueButton })`를 주면 Tab·↑↓·Enter·Esc·Shift+Tab을 SDK가 처리. 후보 목록 모양은 내 화면에서(`cw.ai.status === "choosing"`) |
| 제출 버튼을 끌지와 그 이유 | `cw.submitBlockReason`(첫 번째 이유 문구, 없으면 `null`)을 버튼 옆에 보여 주고 버튼을 끔. 글자 수 범위는 `cw.submitRange`(`{min, max}`, 세션에 저장된 값), 조건 전체는 `cw.submitChecks`(글자 수 → 연결 → AI 진행 중 → 글뭉치 문단 → 초안 확정 → 기록 준비 순서). `_template`이 이렇게 씀 |
| 오류를 한국어 문장으로 | SDK `errorMessage(e)`(오류 코드별 문장, 모르는 코드는 기본 문장. 화면에 맞게 `{fallback, overrides}`) |
| 내 변형만의 기록 | `logEvent(이름, 내용)` → `x_<이름>` 이벤트로 남음 |
| 테스트 | `e2e/`의 `SCREEN` 문구, 내 화면에 맞는 테스트 순서(`FIXED`와 `expectProvenanceHidden` 줄은 그대로) |

**`buttons.yaml`** (`version: 1`, 버튼 1~10개, 파일 32 KB 이하. 서버와 `pnpm check`가 검사)

| 항목 | 쓸 수 있는 값 |
|---|---|
| `id` | 영어 소문자·숫자·`_`, 1~32자, 겹치지 않게 |
| `label` | 화면에 보일 이름, 1~20자 |
| `stage` | `idea`(아이디어) · `structure`(구성) · `sentence`(문장) · `revision`(다듬기). 결과 지표에서 단계별로 셈 |
| `input` | `selection`(선택한 글) · `topic`(주제) · `document`(글 전체, continue는 커서 앞까지) |
| `output` | `replace`: 선택한 글을 AI 답으로 바꾸기(본문 안에서 비교 후 [바꾸기]/[그대로 두기]). `input: selection`만 · `panel`: 답을 카드로 받고 "커서 위치에 넣기"(`cw.outlines`, `cw.insertOutline`, 예: `rubric-copyright`) · `continue`: Tab으로 커서 뒤 이어쓰기 후보 1~5개(`candidates`, 예: `junhyun-review`). `input: document`만 |
| `candidates` | `continue`에서만, 1~5(기본 1) |
| `temperature` | 0~1(기본 0.2). 높을수록 답이 다양함 |
| `max_tokens` | 1~2000(기본 600). 답의 최대 길이 |
| `prompt` | 필수. `{{selection}}`, `{{topic}}`, `{{document}}`만 쓸 수 있음. review 단계 버튼(`phase: review`, PRE 뒤 결과 화면 전용)만 `{{topic}}`, `{{text_chars}}`(제출한 글의 글자 수. 서버가 숫자만 넣고 글은 AI에 주지 않음), `{{instructions}}`(참가자가 글을 쓰는 동안 AI에게 보낸 요청 글만 순서대로. 거절·실패한 요청은 빼고, 글·선택한 부분·AI 답은 넣지 않음. 서버가 안내문으로 감쌈. 요청이 없으면 `(요청 없음)`), `{{form}}`(제출한 글의 형식과 시점, 예: `수필·에세이, 1인칭`. 서버가 글을 따로 분류해 정해진 값만 넣고 글은 AI에 주지 않음. 분류하지 못하면 `알 수 없음`) |

- 화면 코드의 양: `replace`는 기본 틀 그대로 동작합니다. `panel`은 카드 목록 화면이, `continue`는 후보 목록 화면(약 100줄)이 더 필요합니다. 팀원에게 "어떻게 동작하길 원하는지"를 먼저 물어 고릅니다.
- **mock 모드의 AI는 프롬프트를 읽지 않습니다.** 단계별로 정해진 가짜 답을 줍니다(다듬기: 첫 단어 앞에 `[수정]`, 문장: 뒤에 `(mock 문장)`, 구성: 문장 순서 뒤집기, 아이디어: `[mock] 개요…`, 이어쓰기: 준비된 문장). 프롬프트가 실제 모델에서 잘 동작하는지는 파일럿 사이트에서 확인했는데, 파일럿은 2026-12-05에 운영을 마쳐 지금은 mock으로만 확인합니다(9장 "배포").

**어디에 무엇이 있나** (기본 틀 `_template`에서 복사한 경우)

| 화면 / 부분 | 파일 | 테스트 문구(`e2e/labels.ts`의 `SCREEN`) |
|---|---|---|
| 화면 전환(어떤 화면을 보여 줄지) | `app/page.tsx` | |
| Astryx 테마·한국어 설정 | `app/providers.tsx` (SDK `CowriteProviders`로 감쌈. 지우지 않음) | |
| 여러 화면이 같이 쓰는 부품 | `app/ui.tsx` (상단 막대 `Header`, 로딩 `Loading`, 가운데 카드 화면 `CardPage`, 결과 화면 폭 `ColumnPage`, 화면 제목 `PageTitle`, 글자 수 막대 `LengthMeter`, AI 도구 아이콘 `ToolIcon`) | |
| 로그인 | `app/Login.tsx` | `tokenLabel`, `loginButton` |
| 주제 입력 | `app/Topic.tsx` | `topicHeading`, `topicLabel`, `startButton` |
| 글쓰기(본문, AI 도구, 글자 수, 제출) | `app/Writer.tsx` | `writingMain`, `toolsAside`, `counterMeter`, `submitButton`, `submitLengthHint`, `selectFirstHint`, `readonlyNotice`, `vocabButton` |
| 자기평가(PRE)·재평가(POST) | `app/Surveys.tsx` (이전 단계로 버튼은 `useResearchFlow().back`이 있을 때만: PRE → 글쓰기, POST → 결과) | `preHeading`, `preRating`, `preReason`, `preDone`, `preBack`, `postUnchanged`, `postRating`, `postReason`, `postSubmit`, `postBack` |
| 결과 | `app/Results.tsx` | `reassessButton` |
| 배치와 색·글꼴 값(토큰) | `app/globals.css` (배치 클래스 이름은 `mt-`로 시작. 부품 모양은 Astryx가 그리고, 여기서는 `[data-astryx-theme]`·`:root` 값만 바꿈) | |

- 글쓰기 화면 배치: `Writer.tsx`의 `mt-work`(본문 `main` + AI 도구 `aside`)와 하단 `mt-bar`, `globals.css`의 `.mt-work`, `.mt-paper`, `.mt-tools`, `.mt-bar`. 순서를 바꾸면 키보드 이동 순서도 맞게 HTML 순서까지 바꿉니다.
- 버튼 아래 안내 문구("고칠 부분을 먼저 선택하세요." 등)는 `Writer.tsx`에 있습니다. 버튼을 바꾸면 문구도 맞게 고칩니다.
- AI 도구 버튼(Astryx `Button`)은 이름이 한 줄입니다. 기본 틀 배치(도구 칸 320px)에는 한글 19자까지 들어가고, 더 길면 끝이 "…"로 잘립니다. 18자를 넘는 이름에는 마우스를 올리면 전체 이름이 보이는 툴팁이 붙습니다(`Writer.tsx`의 `LABEL_FITS`). `buttons.yaml`의 `label`은 짧게 씁니다.
- "제출하기"는 글쓰기 화면(`submitButton`)과 재평가 화면(`postSubmit`) 두 곳에 있습니다.

**색 바꾸기: 색 변수가 두 묶음입니다.**
- SDK 공통 부분(저장 상태, 제안 비교, 슬라이더, 결과 화면): `globals.css`의 `:root { --cw-…: …; }`. 목록과 뜻은 SDK `packages/editor-sdk/src/ui/styles.css` 맨 위.
- Astryx 부분(버튼, 바탕, 카드, 글자색): `globals.css`의 `[data-astryx-theme] { --color-accent: …; --color-background-body: …; }` 등. 기본 틀 `globals.css`에서 `var(--color-`로 찾으면 쓰는 변수가 보입니다.
- 역할(주요 동작 / AI / 주의)은 서로 구분되게. 색을 직접 정하면 글자가 바탕 위에서 잘 읽히는지 확인(글자 대비 4.5:1 이상, 7장). Astryx 기본 색은 그대로 쓰면 됩니다.

**화면 부품은 Astryx로 만듭니다(모든 변형 공통).** Astryx는 Meta의 디자인 시스템(버튼, 입력칸, 카드, 표 등)입니다. 사용법은 https://astryx.atmeta.com, 버전은 0.7.10 고정입니다. 배치와 분위기(색, 글꼴 크기, 간격)는 바꿔도 되고 화면을 처음부터 새로 짜도 되지만, 부품은 Astryx 것을 씁니다. 부품 목록은 `editor/variants/<내 변형>/node_modules/@astryxdesign/core/dist/` 폴더 이름(pnpm은 변형마다 따로 설치해요. 예: `editor/variants/_template/node_modules/@astryxdesign/core/dist/`)과 기본 틀 코드에서 찾습니다. 저장 상태, 기여도 입력, 결과 화면 출처 표시, 제안 막대, 모델 선택은 SDK 부품을 그대로 씁니다(SDK가 Astryx로 그림). 규칙에 어긋나면 `pnpm check`가 `[디자인]`으로 알려 줍니다(아직 옮기지 않은 변형은 경고, 다 옮기면 오류).

## 5. 확인하기

```bash
pnpm check <변형 이름>          # 내 변형: 타입·SDK 테스트·규칙([연구])·빌드 (약 10초)
pnpm e2e <변형 이름> --mock     # 브라우저 테스트 mock 4개 (서버 없이, 3001번만 씀)
pnpm e2e <변형 이름>            # mock 4개 + live 6개. live는 다른 창에 pnpm dev:all <변형 이름>을 켜 둔 채로
pnpm check                      # 모든 변형 (팀장. PR의 CI는 바꾼 변형만 검사)
```

- 브라우저 테스트는 개발 서버를 스스로 켜고 끕니다. **같은 변형의 개발 서버(`pnpm dev:all <변형> --mock`)가 켜져 있으면 실패**하니 끄고 돌립니다. live는 3000번에 다른 변형이 떠 있어도 실패합니다.
- 기본 틀의 테스트는 "어휘 변경"(`vocabButton`, `output: replace`, `stage: revision`) 버튼으로 AI 글을 만듭니다. 이 버튼을 지우거나 바꾸면 `labels.ts`의 `SCREEN.vocabButton`을 다른 `replace` 버튼 이름으로 바꾸고, `replace` 버튼이 하나도 없으면 테스트에서 AI 글을 만드는 부분(`acceptVocab` 등)을 내 버튼 방식에 맞게 고칩니다(예: `junhyun-review`, `rubric-copyright`의 `e2e/`).
- 기본 틀에서 복사한 `live.spec.ts`에는 각각 2~3분 걸리는 테스트 2개가 있어 평소에는 건너뜁니다(결과에 `2 skipped`). 팀장이 SDK를 바꿀 때 `E2E_SLOW=1 pnpm e2e _template`로 돌립니다.
- 검사와 테스트를 돌리면 변형 폴더에 `.next/`, `.next-mock/`, `out/`, `test-results/`가 생깁니다. git에 올라가지 않습니다.

**브라우저 테스트가 실패하면** 먼저 메시지를 봅니다.

- `[연구]`로 시작하면: 연구 조건이 깨졌습니다(3장). 테스트가 아니라 화면을 고칩니다. 메시지에 무엇이 달라 보이는지(예: `opacity가 내 글과 달라요`) 나옵니다.
- 실패한 문구가 `labels.ts`의 `SCREEN`에 있으면: 화면 문구를 바꿨기 때문입니다. `SCREEN` 값을 새 문구로 고칩니다.
- 실패한 문구가 `FIXED`에 있으면: 연구 조건이나 SDK 화면이 깨졌습니다. `labels.ts`가 아니라 화면을 고칩니다.
- 테스트는 접근성 이름(라벨, 버튼 이름, 제목)으로 화면을 찾습니다. 버튼에 글자 대신 아이콘만 둘 때도 `aria-label`로 이름을 붙여 주세요.
- 테스트에서 커서를 글의 처음·끝으로 옮길 때는 `"Meta+ArrowUp"` 같은 키를 직접 쓰지 말고 `DOC_START`·`DOC_END`(`@whomade/editor-sdk/testing`)를 씁니다. GitHub의 검사는 Linux에서 돌아서 macOS 키가 듣지 않습니다. 실패한 검사의 화면·기록은 GitHub Actions 실행 페이지의 `e2e-results` 파일에서 볼 수 있습니다.

## 6. 패키지(라이브러리) 추가

UI 라이브러리는 Astryx 하나만 씁니다. 아이콘·애니메이션 같은 보조 라이브러리만 승인 대상입니다.

새 라이브러리(디자인 시스템, 아이콘 등)는 **팀장 승인 후** 내 변형에만 설치합니다.

```bash
pnpm --filter <변형 이름> add --save-exact <패키지>@<버전>
```

- 버전은 고정합니다(`--save-exact`). 기본 틀에 없는 패키지가 범위 버전(`^1.2.3`)이면 `pnpm check`가 오류를 내고, 고정 버전이어도 "팀장 승인 확인" 경고를 냅니다. PR에 승인받은 것을 적습니다.
- `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`: 나온 지 하루가 안 된 버전입니다. 보안 설정이니 예외를 두지 말고, 하루 이상 지난 버전을 고르세요. pnpm이 `pnpm-workspace.yaml`에 `minimumReleaseAgeExclude`를 넣었다면 지우세요.
- `ERR_PNPM_IGNORED_BUILDS`: 패키지의 설치 스크립트가 막혔다는 뜻입니다. 무엇을 하는 스크립트인지 확인한 뒤 팀장에게 알려 주세요(`pnpm-workspace.yaml`의 `allowBuilds`에 적음).

## 7. 디자인 라이브러리를 쓸 때 자주 생기는 문제

기본 틀(Astryx)을 만들며 실제로 겪은 것들입니다. 다른 라이브러리에서도 비슷하게 생깁니다.

| 증상 | 원인과 해결 |
|---|---|
| 한글 글꼴이 안 바뀜 | 라이브러리가 글꼴 변수를 자기 요소에서 다시 정함. 그 요소 선택자(예: `[data-astryx-theme]`)에서 글꼴 변수를 Pretendard로 덮어쓰기 |
| 본문 글자가 갑자기 작아짐 | 라이브러리가 모든 `<p>`에 크기를 줌. `.내본문 .tiptap p { font: inherit; }` |
| 포커스 테두리가 두 겹 | 내 전역 `:focus-visible`과 라이브러리 것이 겹침. 전역 규칙을 빼고 내가 만든 요소에만 주기 |
| 라이브러리가 외부 글꼴(Google Fonts)을 불러옴 | 그 CSS(예: `fonts.css`)를 import하지 말고 Pretendard 사용 |
| `--cw-*`를 바꿨는데 버튼·바탕 색이 그대로 | Astryx 색은 `[data-astryx-theme]`의 `--color-*`로 바꿈(4장 "색 바꾸기") |
| SDK 컴포넌트(저장 상태, 제안 막대, 슬라이더) 모양이 어색함 | 내 `globals.css`의 `:root`에서 `--cw-*` 색·모서리 값을 라이브러리 색에 맞추기. 역할(주요 동작 / AI / 주의)은 서로 구분되게 |
| `[디자인] <select> 대신 …` 같은 메시지 | 메시지에 적힌 Astryx 부품으로 바꿈. 맞는 부품이 없으면 팀장에게 예외를 요청 |
| Selector로 바꾼 뒤 테스트의 `selectOption`이 실패 | `getByRole('combobox', { name })`을 클릭한 뒤 `getByRole('option', { name })`을 클릭해서 고름 |
| 기여도 입력을 Astryx Slider로 바꾸고 싶음 | 안 됨. 값 없이 시작해야 하는 연구 조건 때문에 SDK `PercentField`만 씀 |
| 다크 모드로 보임(원하지 않을 때) | 라이트 모드로 고정(예: `<html data-theme="light">`, 테마 `mode="light"`) |

**어두운 테마를 만들 때:** `globals.css`의 `:root`에서 `--cw-*` 값을 바꾸고 `color-scheme: dark;`를 넣습니다. 일부 변수는 두 가지로 쓰여서 두 조합 모두 읽히는지 확인해야 합니다(SDK `ui/styles.css` 맨 위 설명).
- `--cw-action`·`--cw-action-strong`: 버튼 바탕(그 위 글자는 `--cw-on-action`)이면서 링크·포커스 색
- `--cw-ai`·`--cw-ai-strong`: AI 버튼 바탕(그 위 글자는 `--cw-on-ai`)이면서 옅은 AI 바탕(`--cw-ai-tint`) 위 글자색
- 글자 대비는 4.5:1 이상이어야 합니다. AI에게 "이 두 색의 대비 비율을 계산해 줘"라고 요청해 확인하세요.

## 8. 막혔을 때

| 메시지·상황 | 해결 |
|---|---|
| `command not found: pnpm` 등 | `node scripts/check-setup.mjs`로 빠진 것 확인(1장) |
| Windows에서 명령이 안 됨, "WSL2 안에서 작업하세요" | Windows용 터미널이 아니라 Ubuntu 창에서 AI 도구를 켜고 작업(1장 "Windows에서 처음 준비하기") |
| `3000번 포트를 이미 다른 개발 서버가 쓰고 있어요` | 다른 창의 개발 서버를 Ctrl+C로 끄기. 서버까지 켜는 변형은 한 번에 하나씩 |
| `Docker를 켜지 못했어요` | Docker Desktop 실행 후 다시 |
| 로그인 화면에서 "서버에 연결하지 못했어요" | API가 꺼져 있음. `pnpm dev:all <변형 이름>`으로 켜기(또는 `--mock`) |
| 다른 변형에서 쓰던 글이 안 보임 | 정상입니다. 글은 시작한 변형에서만 열립니다 |
| `[연구] ...` 오류·실패 | 3장의 연구 조건을 어김. 메시지대로 화면을 고치기(우회 금지, 0장) |
| 제출이 안 됨 / "120-200자일 때 제출할 수 있어요" (세션 범위에 따라 숫자가 달라짐) | 글 길이(공백 포함) 확인. 범위는 세션마다 저장된 값(`cw.submitRange`, 저작권 변형 120–700자, `junhyun-review` 400–700자) |
| 브라우저 테스트가 시작도 못 하고 실패 | 같은 변형의 개발 서버를 끄고 다시(5장) |
| live 테스트에서 AI 답이 안 옴(`[수정]`을 못 찾음), 화면에 "…초 뒤에 다시 쓸 수 있어요" | 로컬 서버의 AI 사용 한도(계정마다 분당 10회, 하루 200회)에 걸림. live 테스트를 여러 번 돌리면 생김. 잠시 기다리거나, 팀장에게 알림 |

## 9. 올리기 (git, PR)

GitHub 저장소에 팀원으로 초대받은 뒤 할 수 있습니다. AI에게 "올려 줘"라고 하면 아래 순서로 하고, push 전에 무엇을 올리는지 먼저 보여 줍니다.

```bash
git switch variant/<변형 이름>          # 내 브랜치인지 확인 (new-variant --branch로 만들었으면 이미 이 브랜치)
pnpm check <변형 이름>                  # 통과해야 올림
pnpm e2e <변형 이름> --mock
git add editor/variants/<변형 이름> editor/pnpm-lock.yaml
git add editor/packages/editor-sdk server/backend   # SDK·서버를 고친 경우만 (10장)
git commit -m "<변형 이름>: 바꾼 것 한 줄"
git push -u origin variant/<변형 이름>
gh pr create --fill                     # PR 만들기 (처음 한 번). 이후에는 push만 하면 PR에 반영
```

- `main`에 직접 push하지 않습니다. 내 브랜치만 올립니다.
- 커밋에는 내 변형 폴더, `pnpm-lock.yaml`, (고쳤다면) SDK와 `server/backend/`만 들어가야 합니다. `git status`에 다른 파일이 보이면 올리기 전에 멈추고 팀원에게 알립니다.
- SDK나 서버를 고쳤으면 PR 설명에 **"SDK·서버 변경"** 칸을 둡니다(10장).
- PR을 만들면 GitHub에서 같은 검사(`pnpm check`, 브라우저 mock 테스트)가 자동으로 돌고, 팀장이 리뷰한 뒤 합칩니다. SDK를 고친 PR은 모든 변형을, 서버를 고친 PR은 서버 테스트도 검사합니다. `server/infra/`·`.github/`·`editor/scripts/`·다른 사람 변형 폴더가 바뀌어 있으면 리뷰에서 되돌립니다.
- **배포와 미리보기는 지금 쓰지 않습니다.** 파일럿 사이트가 2026-12-05에 운영을 마쳐, 합쳐진 변형이 올라갈 곳이 없습니다. 내 컴퓨터에서 `pnpm dev:all <변형 이름>`으로 봅니다. 아래 두 항목은 파일럿을 운영하던 때의 절차입니다.
- **배포(파일럿 운영 때):** 팀장이 PR을 합친 뒤 배포하면 내 변형이 파일럿 사이트 `https://<사이트 주소>/v/<변형 이름>/`에 올라갑니다. 파일럿 배포는 팀장이 자기 컴퓨터에서 하므로(2026-11-27부터 파일럿 배포에는 GitHub Actions를 쓰지 않음) 합친 직후 바로 바뀌지 않을 수 있고, 다 되면 팀장이 알려 줍니다. 거기서는 팀장에게 받은 내 토큰으로 들어가고, AI 버튼은 실제 모델이 답합니다. 합치기 전에는 지금처럼 내 컴퓨터에서 `pnpm dev:all <변형 이름>`으로 봅니다. 내 브랜치에 push하는 것만으로는 배포되지 않습니다.
- **미리보기(파일럿 운영 때. 합치기 전에 여러 버전 써 보기):** `preview/<변형 이름>/<버전>` 브랜치를 만들어 push한 뒤 팀장에게 "미리보기 배포해 주세요"라고 요청하면, 팀장이 `https://<사이트 주소>/p/<변형 이름>/<버전>/`에 그 버전을 올리고 알려 줍니다(push만으로는 올라가지 않음). 버전 이름은 영어 소문자·숫자·하이픈만(예: `v2`, `try-tab`). 다른 버전을 또 따면 주소가 하나 더 생기고, 같은 브랜치에 다시 push하고 다시 요청하면 그 주소가 새 내용으로 바뀝니다. 배포할 때마다 그 코드가 보관 태그(`archive/preview/<변형 이름>/<버전>/<커밋>`)로 저장소에 남습니다.
  ```bash
  git switch -c preview/<변형 이름>/<버전>    # 지금 작업 상태에서 버전 따기
  git push -u origin preview/<변형 이름>/<버전>   # 그다음 팀장에게 배포 요청
  ```
  - 다 쓴 버전은 직접 지우지 말고 팀장에게 "지워 주세요"라고 요청합니다. 팀장이 보관 태그를 확인한 뒤 주소와 브랜치를 지웁니다(머리 커밋의 태그가 없는 브랜치는 지우지 않음).
  - 같은 파일럿 서버와 기록 저장소를 씁니다. 미리보기에서 쓴 글은 "어느 버전에서 썼는지"가 함께 남고, 본 변형(`/v/`)이나 다른 버전의 글은 열리지 않습니다(각자 따로 시작).
  - 미리보기 기능이 들어간 뒤의 `main`에서 딴 브랜치만 배포됩니다. 팀장이 "main을 받아 주세요"라고 하면(배포에 쓰는 스크립트가 `main`과 같아야 함) `git pull origin main` 후 다시 push합니다.
  - SDK·서버를 고친 버전은 미리볼 수 없습니다(서버는 하나뿐). 그런 변경은 PR로 합친 뒤에 봅니다.
- 다른 사람이 `main`을 바꾼 뒤 내 PR에 충돌이 나면: AI에게 "main을 내 브랜치에 합쳐 줘"라고 요청합니다(`git pull origin main`). 내 폴더 밖의 충돌은 팀장에게 묻습니다.

## 10. SDK·서버를 고칠 때

내 변형에 필요한 기능이 SDK(`editor/packages/editor-sdk/`)나 서버(`server/backend/`)에 없으면, 직접 더해서 내 변형 PR에 함께 올릴 수 있습니다. 새 화면 부품, `useCowriteEditor()` 옵션, 새 API, 새 설문 항목, 새 기록 종류 등이 해당됩니다. 팀장이 리뷰하면서 **기존 코드도 그대로 쓰고 새 코드도 쓸 수 있게** 다듬어(일반화) 합칩니다. 다듬는 커밋이 내 브랜치에 올라올 수 있으니, 이어서 작업하기 전에 `git pull`합니다.

**고치지 않는 곳** (필요하면 "백엔드 요청"에 적고 팀장에게): `server/infra/`(AWS), `.github/`(CI), `editor/scripts/`(검사 도구), SDK `src/testing.ts`(연구 조건 검사), 다른 사람 변형, 규칙·설계 문서(`AGENTS.md`, `README.md`, SPEC, ROADMAP. 내 변형 폴더의 `AGENTS.md`는 제외).

**지킬 것**
- **기존 동작은 그대로, 새 동작은 켜야만.** 다른 변형과 지금 흐름이 똑같이 동작해야 합니다. 새 옵션·설정은 주지 않으면 예전과 같게(기본값 유지), 기존 부품·API·응답 필드의 이름과 뜻을 바꾸거나 지우지 않습니다.
- **연구 기록 원칙**(루트 `AGENTS.md` 2장)은 SDK·서버 안에서도 같습니다. 이벤트 `seq`는 빈틈없이, 저장된 기록을 재생하면 최종 문서가 재현되어야 하고, 글자마다 `prov` 출처가 붙고, 이상한 기록을 조용히 정상 처리하지 않습니다. 새 종류의 기록을 더할 때도 이 원칙을 지킵니다.
- 3장 연구 조건(쓰는 동안 출처 숨김, 화면 순서, `PercentField`)을 바꾸는 기능은 PR로 **제안**할 수 있습니다. 기본값은 지금 동작으로 두고, PR 설명에 "연구 조건 변경"이라고 적습니다. 팀장 승인 후에만 합쳐집니다.
- 서버 API를 바꾸면 그 API를 쓰는 SDK 코드도 같은 PR에서 고칩니다. 추가만 했으면 `CONTRACT_VERSION`(SDK `src/api.ts`와 서버 `app/config.py`, 두 곳 같은 값)의 가운데 숫자(minor)를 올립니다. 호환이 깨지는 변경은 하지 않습니다.
- 서버 로그에 토큰이나 글 내용을 남기지 않습니다. 비밀 값은 저장소에 넣지 않습니다.
- 새 패키지 추가는 SDK·서버에서도 팀장 승인 후(6장).
- 변형에서는 `@whomade/editor-sdk`(새 것은 `src/index.ts`에서 내보내기)로 가져다 씁니다. `packages/` 상대 경로는 `pnpm check`가 막습니다.
- 큰 기능(여러 화면·API에 걸친 것)은 PR 전에 GitHub 이슈로 설계를 공유하면 리뷰가 빨라집니다(예: #10).

**확인 (끝낼 때 0장의 확인에 더해)**
```bash
pnpm check                      # 모든 변형 + SDK 테스트 (내 변형만이 아니라 전체)
pnpm e2e <변형 이름> --mock     # 내 변형
pnpm e2e _template --mock       # 기본 틀이 그대로 동작하는지
# 서버를 고쳤으면 (server/backend에서, Docker 켜고 server에서 docker compose up -d)
uv run pytest
uv run ruff check . && uv run ruff format --check .
# SDK나 서버를 고쳤으면 live 테스트까지 (editor에서): 먼저 켜 둔 API를 끄고 새 코드로 다시 켭니다(아래)
pnpm dev:all <변형 이름>        # 다른 창. "API(:8010)를 켜는 중이에요"가 나와야 새 코드
pnpm e2e <변형 이름>            # mock 4개 + live 6개
```
- **live 테스트가 필요한 이유:** mock 모드(`src/mock.ts`)는 서버의 기록 검사(이벤트 형식·해시·seq)를 하지 않고, GitHub의 자동 검사도 mock만 돌립니다. 그래서 SDK만 고쳤어도 실제 서버와 주고받는 것은 live로만 확인됩니다.
- **새 기능을 켠 테스트:** 새 기능은 기본값에서 꺼져 있으므로, 기존 테스트는 새 코드를 지나가지 않습니다. 내 변형이 그 기능을 켜 두고, `e2e/`에 새 기능을 실제로 쓰는 테스트를 넣습니다. 서버와 주고받는 기능(새 API, 새 기록·설문 저장, 요청 필드 변경)은 **live 테스트(`e2e/live.spec.ts`)에서 그 기능을 실제로 실행하고, 서버가 받아 저장했는지(다시 불러왔을 때 보이는지, 응답 값)까지 확인**해야 합니다. mock 테스트만으로는 부족합니다.
- **글(문서)을 바꾸는 기능이면** 기록이 재현되는지도 확인합니다. live 테스트로 새 기능을 쓴 세션을 만든 뒤 `editor/AGENTS.md`의 "기록 재현 검증 전체 순서"(export → `pnpm verify-sessions`)를 돌려 `verified`가 나와야 합니다. 결과를 서버에 기록하는 마지막 단계(`reconcile --apply-verification`)는 하지 않습니다.
- **API는 고친 뒤 자동으로 바뀌지 않습니다.** 켜 둔 `pnpm dev:all` 창은 Ctrl+C로 끕니다. 그래도 `dev:all`이 "API(:8010)가 이미 켜져 있어서 그대로 써요"라고 하면 다른 곳에 예전 API가 떠 있는 것입니다. `lsof -nP -iTCP:8010 -sTCP:LISTEN`으로 찾아서 그 프로그램을 끈 뒤 다시 켭니다(무엇인지 팀원에게 먼저 알림). 이렇게 하지 않으면 live 테스트가 고치기 전 서버를 검사합니다.
새로 더한 기능에는 테스트를 하나 이상 넣습니다(SDK는 `test/`, 서버는 `server/backend/tests/`). mock 모드에서도 보이게 하려면 SDK `src/mock.ts`에 가짜 응답을 더합니다.

**PR 설명의 "SDK·서버 변경" 칸** (AI가 채움)
- 무엇을 더했나(파일, 부품·옵션·API 이름)
- 왜 필요한가(내 화면에서 어떻게 쓰나)
- 기존 동작이 그대로인 이유(기본값, 바꾸거나 지운 것 없음)
- 연구 기록 원칙(루트 2장)과 연구 조건(3장)에 영향이 없는 이유. 영향이 있으면 "연구 조건 변경"으로 표시하고 무엇이 바뀌는지
- 돌린 확인과 결과
