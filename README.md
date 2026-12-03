# whomadethis (CoWrite)

사람과 AI가 함께 짧은 글(120~200자)을 쓰는 연구용 에디터입니다. 글을 쓰는 동안 모든 편집과 AI 사용을 기록하고, 제출한 뒤 "내가 몇 % 썼다고 느끼는지"(자기평가)와 기록된 실제 출처를 비교합니다.

팀원은 각자 에디터 화면을 바꿔 본 **변형(variant)**을 만들고, 같은 형식의 기록으로 비교해 최종 실험 에디터를 고릅니다.

## 팀원이라면: 여기서 시작

코딩을 몰라도 됩니다. AI(Claude Code 또는 Codex)에게 말로 요청해서 만듭니다.

1. **준비물 확인.** 터미널에서 이 저장소의 `editor` 폴더로 가서 실행합니다. 빠진 것이 있으면 설치 방법을 알려 줍니다.

   Windows라면 먼저 [`editor/variants/AGENTS.md`](editor/variants/AGENTS.md) 1장 "Windows에서 처음 준비하기"를 AI와 같이 합니다(그 뒤 모든 작업은 Ubuntu 창 안에서 합니다).

   ```bash
   cd editor
   node scripts/check-setup.mjs
   ```

2. **AI에게 요청.** 이 저장소 폴더에서 AI를 켜고, 예를 들어 이렇게 말합니다.

   > `editor/variants/AGENTS.md`를 읽고 그대로 따라 줘. 내 이름은 jiwoo고, `jiwoo-question` 변형을 만들고 싶어. 글쓰기 화면 오른쪽에 '오늘의 질문' 카드를 두고, AI 버튼은 3개만 있으면 좋겠어.

   AI가 변형을 만들고, 화면을 띄우고, 검사까지 돌린 뒤 결과를 알려 줍니다.

3. **눈으로 확인.** AI가 알려 주는 주소(예: http://localhost:3001/v/jiwoo-question/)를 브라우저로 열어 글쓰기부터 결과 화면까지 한 번 가 봅니다.

4. **올리기.** 마음에 들면 AI에게 "올려 줘"라고 합니다. 내 브랜치에 올리고 PR을 만들면, 자동 검사와 팀장 리뷰를 거쳐 합쳐집니다.

**꼭 지킬 것 세 가지** (자동 검사가 막아 줍니다)
- 글을 쓰는 동안 AI가 쓴 글과 내가 쓴 글은 똑같이 보여야 합니다. 달라 보이면 자기평가 연구가 깨집니다.
- 내 변형 폴더(`editor/variants/<내 변형>/`) 밖은 고치지 않습니다. 예외: 필요한 기능은 SDK·서버에 더해서 같은 PR로 올릴 수 있고(기존 동작은 그대로, 새 기능은 켜야만 동작하게), 팀장이 리뷰하며 다듬어 합칩니다. 그 밖에 필요한 게 있으면 팀장에게 요청합니다.
- 새 라이브러리는 팀장 승인 후에만 넣습니다.

자세한 안내: [`editor/variants/AGENTS.md`](editor/variants/AGENTS.md) (사람과 AI가 함께 읽는 팀원용 안내서)

## 문서 안내

| 문서 | 누가 읽나 | 내용 |
|---|---|---|
| `README.md` (이 문서) | 모두 | 무엇인지, 어디서 시작하는지 |
| [`editor/variants/AGENTS.md`](editor/variants/AGENTS.md) | **팀원과 팀원의 AI** | 준비물, 변형 만들기, 바꿔도 되는 것, 연구 조건, 확인·올리기 |
| `editor/variants/<변형>/AGENTS.md` | 그 변형을 만든 사람 | 그 변형의 아이디어·가설·바꾼 것 |
| [`AGENTS.md`](AGENTS.md), `editor/AGENTS.md`, `server/AGENTS.md` | 팀장과 AI | 저장소 전체 규칙, 정해 둔 것(결정과 이유), 실행 명령 |
| `server/docs/SPEC.md`, `editor/docs/SPEC.md` | 팀장과 AI (팀원은 읽지 않아도 됨) | 서버·에디터 설계 상세 |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | 모두 | 큰 단계(로컬 → 배포 → 팀원 사용 → 변형 비교) |
| [`docs/ANALYSIS-DATA.md`](docs/ANALYSIS-DATA.md) | 데이터를 분석하는 연구팀 | 본 연구 export 폴더의 파일·필드, 분석에서 뺄 세션과 코호트 기준, 시간 기준, 검증 결과·코더 시트 (`study-v1.1` 기준) |

`CLAUDE.md` 파일들은 Claude Code가 같은 폴더의 `AGENTS.md`를 읽게 하는 한 줄짜리 연결 파일입니다.

## 구성

```text
whomadethis/
├── server/      # 공용 백엔드 (기록 저장, AI 요청, 지표). 팀원도 PR로 더할 수 있음
└── editor/
    ├── packages/editor-sdk/   # 공통 SDK: 기록·출처·연구 흐름·공통 화면 부품. 팀원도 PR로 더할 수 있음
    ├── variants/              # 에디터 변형. 팀원은 자기 폴더만 수정
    │   ├── _template/             # 기본 틀 (새 변형은 이것을 복사)
    │   ├── junhyun-review/        # 키워드로 시작하는 이어쓰기 + Chapter 평가 (다른 연구 조건, Chapter v6)
    │   └── rubric-copyright/      # AI 대화 + 저작권 안내서 기준 비교 (결과 v9)
    └── archive/variants/      # 보관한 변형: 빌드·검사·배포하지 않음 (editor/archive/AGENTS.md)
        └── seung-wmt/, seung-meta-template/, seung-coauthor/, seung-hallmark/, rubric-copyright/ (결과 v1–v8)
```

본 연구(`study.whomadethis.dev`)는 `junhyun-review`와 `rubric-copyright` 두 변형만 운영합니다.

파일럿 사이트 https://pilot.whomadethis.dev/v/<변형>/ 에서 팀원이 받은 토큰으로 실제 AI(Amazon Nova 2 Lite)와 함께 써 볼 수 있습니다. `main`에 합쳐진 변경은 팀장이 배포합니다. 내 컴퓨터에서 실행할 때는 AI가 가짜 답(mock)을 씁니다.
