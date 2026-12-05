# whomadethis (CoWrite)

사람과 AI가 함께 짧은 글을 쓰는 연구용 에디터입니다. 글을 쓰는 동안 모든 편집과 AI 사용을 기록하고, 제출한 뒤 "내가 몇 % 썼다고 느끼는지"(자기평가)와 기록된 실제 출처를 비교합니다. 그다음 실제 출처를 보여 주고 다시 평가(재평가)하게 해서, 결과를 본 뒤 생각이 어떻게 달라지는지도 봅니다.

## 지금 상태

- **본 연구는 끝났고, 분석 단계입니다.** 본 연구는 `study.whomadethis.dev`에서 두 가지 글쓰기 방식으로 진행했습니다. 참가자는 글마다 방식을 골라 썼고, 원하면 다른 방식으로도 더 쓸 수 있었습니다.

  | 방식 | 변형 | 글 길이 | 어떻게 쓰나 |
  |---|---|---|---|
  | 대화형 | `rubric-copyright` | 120–700자 | AI와 대화하며 받은 글을 본문에 넣고, 결과 화면에서 저작권 등록 안내서 기준과 비교 |
  | 이어쓰기형 | `junhyun-review` | 400–700자 | 키워드로 시작해 AI가 이어 쓴 후보를 고르고, 글뭉치(Chapter)별로 평가 |

  AI 모델은 Amazon Bedrock의 DeepSeek V3.2입니다. 배포는 릴리즈 태그 `study-vX.Y`로 했고, 태그 하나가 코드와 본 연구 설정을 함께 고정합니다.
- **파일럿 환경(`pilot.whomadethis.dev`)은 미리보기(`/p/…`)와 함께 운영을 마치고 2026-12-05에 내렸습니다.** 팀원이 변형을 만들어 실제 AI로 써 보던 환경입니다. 저장소에 남아 있는 파일럿 배포 설정(`server/infra/envs/pilot`, 워크플로 `backend-deploy`·`deploy-variants`·`deploy-preview`·`cleanup-preview`)은 기록용이고, 워크플로는 자동으로 돌지 않게 해 두었습니다. 그래서 새 변형은 합쳐져도 배포되는 곳이 없고, 내 컴퓨터에서만 실행합니다.
- **참가자 데이터는 이 저장소에 없습니다.** 저장소의 예시·테스트 자료는 모두 지어낸 것입니다. 분석용 export의 형식은 [`docs/ANALYSIS-DATA.md`](docs/ANALYSIS-DATA.md)에 있습니다.
- **내 컴퓨터에서는 AWS 없이 실행됩니다.** 이때 AI는 가짜 답(mock)을 씁니다.

## 변형(variant) 만들기

연구를 준비하는 동안 팀원은 각자 에디터 화면을 바꿔 본 **변형**을 만들고, 같은 형식의 기록으로 비교해 본 연구 에디터를 골랐습니다. 새 변형은 지금도 같은 방법으로 만들어 내 컴퓨터에서 실행할 수 있습니다. 코딩을 몰라도 됩니다. AI(Claude Code 또는 Codex)에게 말로 요청해서 만듭니다.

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
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | 모두 | 큰 단계와 지금 위치(로컬 → 배포 → 팀원 사용 → 변형 비교 → 본 연구 → 분석) |
| [`server/infra/README.md`](server/infra/README.md) | 팀장과 AI | AWS 구성도, Terraform 환경(`pilot`, `study`), 배포 절차 |
| [`research-dashboard/README.md`](research-dashboard/README.md) | 연구팀 | export를 읽어 관측값과 검증 상태를 보여 주는 로컬 대시보드 |
| [`docs/ANALYSIS-DATA.md`](docs/ANALYSIS-DATA.md) | 데이터를 분석하는 연구팀 | 본 연구 export 폴더의 파일·필드, 분석에서 뺄 세션과 코호트 기준, 시간 기준, 검증 결과·코더 시트 (`study-v1.1` 기준) |

`CLAUDE.md` 파일들은 Claude Code가 같은 폴더의 `AGENTS.md`를 읽게 하는 한 줄짜리 연결 파일입니다.

## 구성

```text
whomadethis/
├── server/
│   ├── backend/   # 공용 백엔드 (기록 저장, AI 요청, 지표)
│   └── infra/     # AWS 인프라 (Terraform: 계정 공통, pilot, study) – 팀장 전용
├── editor/
│   ├── packages/editor-sdk/   # 공통 SDK: 기록·출처·연구 흐름·공통 화면 부품
│   ├── variants/              # 에디터 변형
│   │   ├── _template/             # 기본 틀 (새 변형은 이것을 복사)
│   │   ├── junhyun-review/        # 이어쓰기형: 키워드로 시작하는 이어쓰기 + Chapter 평가
│   │   └── rubric-copyright/      # 대화형: AI 대화 + 저작권 안내서 기준 비교
│   ├── apps/
│   │   ├── onboarding/            # 본 연구 참가자 동의·방식 선택·튜토리얼
│   │   └── research-dashboard/    # 연구 대시보드의 Astryx 버전
│   └── archive/variants/      # 보관한 변형: 빌드·검사·배포하지 않음 (editor/archive/AGENTS.md)
├── research-dashboard/   # 연구 대시보드 (연구자 PC에서 export를 읽음)
├── contract/             # 서버와 SDK가 함께 지키는 계약 사례, 참가자 동의서 문안, Judge 워커 시나리오
└── docs/                 # 로드맵, 분석 데이터 안내, 제안서
```
