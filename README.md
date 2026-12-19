# Who Made This?

*Agency, Transparency, and Authorship in Human–AI Collaborative Writing*

> **In English.** CoWrite is a research editor for writing short pieces with AI. It records every edit and whether each character came from the writer or the AI, but keeps that hidden while you write. Writers first estimate how much of the text is theirs, then see what the record shows, and then estimate again.
>
> In a small exploratory study (15 participants, 17 AI co-written pieces, no comparison group), most writers rated their own share higher than the record did, and they pointed to their ideas and direction more often than to the text they typed. When they changed their estimate after seeing the result, it often moved toward the number on screen.
>
> Built with Next.js, TipTap/ProseMirror, FastAPI, DynamoDB, Amazon Bedrock and Terraform. The interface and the documents below are in Korean. The source is public for reading only; there is no open-source license.

**AI와 함께 쓴 글에서 "내가 몇 % 썼다"는 느낌은 실제 기록과 얼마나 맞을까?**

CoWrite는 이 질문을 확인하려고 만든 연구용 글쓰기 에디터입니다. 참가자가 AI와 함께 짧은 글을 쓰는 동안 모든 편집과 AI 사용을 기록하고, 글자마다 사람이 썼는지 AI가 썼는지 표시해 둡니다. 글을 제출하면 먼저 스스로 평가한 기여도를 묻고(자기평가), 그다음 기록으로 계산한 실제 출처를 보여 준 뒤 다시 평가하게 합니다(재평가). 이렇게 해서 두 가지를 봅니다.

- 느낀 기여도와 기록된 출처가 얼마나 다른가
- 실제 출처를 본 뒤 판단이 어떻게 바뀌는가

본 연구(유저 스터디)는 2026년 12월 `study.whomadethis.dev`에서 진행했고, 분석과 발표까지 모두 마쳤습니다.

## 연구 결과 요약

참가자 15명이 AI와 함께 쓴 글 17편을 살펴본 탐색적 연구입니다. 대부분 자기 몫을 기록보다 높게 평가했고, 그 근거로 직접 쓴 글자보다 아이디어와 방향을 더 많이 들었습니다. 결과를 본 뒤 평가를 바꾼 경우에는 화면에 보여 준 숫자 쪽으로 움직이는 일이 많았습니다. 비교 집단이 없는 작은 연구라 일반화하기는 어렵습니다.

## 데모

본 연구 사이트에서 녹화한 실제 화면입니다. AI 답은 본 연구 모델(DeepSeek V3.2)이 준 그대로입니다. 리허설 계정으로 녹화해 분석에는 들어가지 않습니다.

<table>
  <tr>
    <th width="50%">💬 chat (대화형) · 약 50초</th>
    <th width="50%">✍️ continue (이어쓰기형) · 약 50초</th>
  </tr>
  <tr>
    <td><img src="docs/demo/chat.gif" alt="대화형 데모: AI와 대화하며 문장 카드를 본문에 넣고, 자기평가 뒤 저작권 기준 결과와 내 예상을 비교" width="100%"></td>
    <td><img src="docs/demo/continue.gif" alt="이어쓰기형 데모: 키워드로 시작해 Tab으로 이어쓰기 후보를 고르고, 글뭉치별 평가 뒤 출처 결과를 확인" width="100%"></td>
  </tr>
  <tr>
    <td valign="top">AI에게 요청 → 문장 카드를 본문에 넣기 → "이 부분 다듬기" → 자기평가 → 결과(잠정 결론, 내 예상과 비교, AI 단독 초안, 저작권 기준 문장별 판정) → 재평가 → 4분면</td>
    <td valign="top">주제·키워드로 시작 → Tab으로 후보 고르기 → 자기평가 → 글뭉치별 평가(작성 과정 Replay 전체 재생) → 결과(출처 비율, 어절별 출처, 글뭉치 Replay) → 재평가</td>
  </tr>
</table>

<details>
<summary><b>🚪 참여 과정</b>: 참여 코드 → 동의 → 방식 선택 → 사용법 (약 30초)</summary>
<br>
<p align="center"><img src="docs/demo/onboarding.gif" alt="참여 과정 데모: 참여 코드 입력, 동의, 글쓰기 방식 선택, 사용법" width="80%"></p>
</details>

녹화 방법과 장면별 설명은 [`docs/demo/README.md`](docs/demo/README.md)에 있습니다.

## 참가자가 겪는 흐름

```text
참여 코드 → 동의 → 글쓰기 방식 고르기(continue / chat) → 사용법
  → 주제 → 글쓰기 → 제출 → 자기평가(PRE) → 결과 공개 → 재평가(POST) → 완료
```

- **쓰는 동안에는 사람 글과 AI 글이 똑같이 보입니다.** 출처가 보이면 자기평가가 영향을 받기 때문입니다. 출처는 결과 화면에서만 색으로 보여 줍니다.
- **기여도 입력은 값 없이 시작합니다.** 슬라이더가 50% 같은 기본값에서 시작하면 그 값에 끌리기 때문입니다.
- 참가자는 같은 참여 코드로 두 방식을 모두, 여러 편 쓸 수 있습니다(한 번에 한 편).

## 두 가지 글쓰기 방식

참가자는 온보딩에서 방식을 골랐습니다. 두 방식은 AI가 글에 들어오는 방법이 다릅니다.

| | continue (이어쓰기형) | chat (대화형) |
|---|---|---|
| 주소 | `/v/continue/` | `/v/chat/` |
| AI 사용 방법 | Tab을 누르면 AI가 커서 뒤에 이어질 문장 후보 5개를 보여 주고, 하나를 골라 넣음 | 오른쪽 대화창에 요청을 쓰면 AI가 2–3문장을 문장 카드로 답하고, 카드를 골라 본문에 넣음. 본문을 선택해 "이 부분 다듬기"도 가능 |
| 시작 | 키워드와 쓰려는 방향을 먼저 적음 | 주제만 정하고 바로 씀 |
| 글 길이 | 400–700자 | 120–700자 |
| 자기평가 뒤 | 글을 몇 개의 글뭉치로 나눠, 글뭉치마다 AI가 핵심 내용·전개·표현·단어 선택에 준 영향(1–5)과 소유감을 평가한 뒤 결과를 봄 | 결과 화면에서 내가 예상한 기여도·저작권 등록 예상을 기준 결과와 나란히 봄 |
| 결과 화면 | 글자 출처 비율, AI 제안 요청·수락 기록, 단계별 AI 글자 | 문화체육관광부·한국저작권위원회 「생성형 인공지능 활용 저작물의 저작권 등록 안내서」(2025.6) 기준의 문장별 잠정 분석, 같은 요청으로 AI가 혼자 쓴 글과의 비교 |
| 저장소 폴더 | `editor/variants/junhyun-review/` | `editor/variants/rubric-copyright/` |

폴더 이름이 주소와 다른 것은, 기록에 남는 변형 이름(폴더 이름)은 그대로 두고 참가자에게 보이는 주소만 방식 이름으로 바꿨기 때문입니다. 두 방식 모두 AI 모델은 Amazon Bedrock의 DeepSeek V3.2입니다.

## 무엇을 기록하나

- **모든 편집:** 문서를 바꾸는 편집은 ProseMirror step으로, 세션마다 1부터 빈틈없는 번호(`seq`)를 붙여 저장합니다. 저장된 기록을 처음부터 재생하면 제출한 글이 그대로 다시 만들어져야 하고, 분석 전에 이것을 검증합니다(`pnpm verify-sessions`).
- **글자마다 출처:** 사람이 친 글자, AI가 넣은 글자, AI 글을 사람이 고친 글자를 구분해 표시합니다.
- **AI 요청과 응답:** 보낸 요청, AI가 준 답, 수락·거절·닫기를 모두 남기고, 실제로 넣은 글이 받은 답과 같은지 확인합니다.
- **설문과 화면 노출:** 자기평가·재평가 응답과, 결과 화면을 언제 무엇을 보여 줬는지를 서버 시각으로 남깁니다.

기록이 의심스러우면 조용히 정상 처리하지 않고 거절하거나 표시를 남깁니다. 분석용 export의 파일과 필드는 [`docs/ANALYSIS-DATA.md`](docs/ANALYSIS-DATA.md)에 있습니다. **참가자 데이터는 이 저장소에 없습니다.** 저장소의 예시·테스트 자료는 지어냈거나 팀이 시험하며 쓴 글입니다.

## 시스템 구성

![CoWrite 본 연구 AWS 구성: CloudFront, 내부 ALB, Fargate와 데이터 저장소, 배포 경로](server/infra/docs/cowrite-aws-architecture.drawio.svg)

- **화면:** Next.js 정적 사이트(온보딩, continue, chat)를 S3에 올리고 CloudFront로 내보냅니다. 화면은 공통 SDK(`editor/packages/editor-sdk`) 위에 만들어, 기록·출처·연구 흐름은 SDK가 맡고 변형은 화면만 가집니다.
- **서버:** FastAPI(Python)를 ECS Fargate에서 돌립니다. 기록은 DynamoDB와 S3, AI 호출은 Bedrock입니다. API는 CloudFront를 거쳐서만 들어옵니다.
- **배포:** 릴리즈 태그 `study-vX.Y` 하나가 코드와 본 연구 설정을 함께 고정하고, GitHub Actions가 그 태그를 배포하게 했습니다. 본 연구는 `study-v1.1`로 진행했습니다.
- **인프라:** Terraform(`server/infra`). 그림의 번호별 설명과 배포 절차는 [`server/infra/README.md`](server/infra/README.md)에 있습니다.

팀원이 변형을 만들어 써 보던 파일럿 환경은 2026-12-05에 내렸습니다.

## 내 컴퓨터에서 실행하기

AWS 없이 실행됩니다. AI는 가짜 답(mock)을 씁니다.

```bash
cd editor
node scripts/check-setup.mjs        # 준비물 확인 (Node.js 24, pnpm, Docker, uv 등)
pnpm install
pnpm dev:all rubric-copyright       # DB + API + chat 화면 → http://localhost:3000/v/chat/ (토큰 dev-member1)
pnpm dev:all junhyun-review         # continue 화면 → http://localhost:3000/v/continue/
pnpm dev:all rubric-copyright --mock   # 서버 없이 화면만 → http://localhost:3001/v/chat/
```

새 변형을 만드는 방법은 [`editor/variants/AGENTS.md`](editor/variants/AGENTS.md)에 있습니다. 개발자가 아니어도 AI(Claude Code, Codex)에게 이 문서를 읽고 따르게 하면 됩니다.

## 저장소 구성

```text
whomadethis/
├── editor/
│   ├── packages/editor-sdk/   # 공통 SDK: 기록, 출처 표시, 서버 통신, 연구 흐름, 공통 화면 부품
│   ├── variants/
│   │   ├── junhyun-review/    # continue (이어쓰기형)
│   │   ├── rubric-copyright/  # chat (대화형)
│   │   └── _template/         # 새 변형의 기본 틀
│   ├── apps/
│   │   ├── onboarding/            # 참여 코드·동의·방식 선택·사용법
│   │   └── research-dashboard/    # 연구 대시보드의 Astryx 버전
│   └── archive/variants/      # 연구 준비 중 만들었다가 보관한 변형
├── server/
│   ├── backend/   # FastAPI: 기록 저장, AI 요청, 지표, export·검증 스크립트
│   └── infra/     # Terraform (계정 공통, study, 기록용 pilot)
├── research-dashboard/   # export를 읽어 관측값과 검증 상태를 보는 로컬 대시보드
├── contract/             # 서버와 SDK가 함께 지키는 계약 사례, 참가자 동의서 원문
└── docs/                 # 로드맵, 분석 데이터 안내
```

## 문서 안내

| 문서 | 누가 읽나 | 내용 |
|---|---|---|
| [`docs/ANALYSIS-DATA.md`](docs/ANALYSIS-DATA.md) | 데이터를 분석하는 연구팀 | export 폴더의 파일·필드, 분석에서 뺄 세션, 시간 기준, 코더 시트 |
| [`server/infra/README.md`](server/infra/README.md) | 팀장과 AI | AWS 구성 설명, Terraform 환경, 배포 절차 |
| [`research-dashboard/README.md`](research-dashboard/README.md) | 연구팀 | 로컬 연구 대시보드 |
| [`editor/variants/AGENTS.md`](editor/variants/AGENTS.md) | 팀원과 팀원의 AI | 변형 만들기, 바꿔도 되는 것, 연구 조건 |
| `editor/variants/<변형>/AGENTS.md` | 그 변형을 만든 사람 | 그 변형의 아이디어·가설·바꾼 것 |
| [`AGENTS.md`](AGENTS.md), `editor/AGENTS.md`, `server/AGENTS.md` | 팀장과 AI | 저장소 규칙, 정해 둔 것과 이유, 실행 명령 |
| `server/docs/SPEC.md`, `editor/docs/SPEC.md` | 팀장과 AI | 서버·에디터 설계 상세 |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | 모두 | 지금까지의 단계(로컬 → 배포 → 변형 비교 → 본 연구 → 분석과 발표) |
| [`docs/demo/README.md`](docs/demo/README.md) | 모두 | 본 연구 사이트 데모 영상(참여 과정, chat, continue)과 녹화 방법 |

`CLAUDE.md` 파일들은 Claude Code가 같은 폴더의 `AGENTS.md`를 읽게 하는 한 줄짜리 연결 파일입니다.

## 라이선스

이 저장소에는 오픈소스 라이선스가 없습니다. 수업 프로젝트와 연구 과정을 학습·참고용으로 공개한 것이며, 코드·문서·참가자 동의문·데모 영상을 복제·수정·재배포할 권리는 주지 않습니다. 재사용하고 싶다면 GitHub 이슈로 문의해 주세요.

Copyright (c) 2026 Who made this team. All rights reserved.
