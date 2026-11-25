# 실제 참가자 온보딩 화면 검증

공통 시작 경로는 `/v/rubric-copyright/onboarding/`입니다. 이 경로는 기존 대화형 변형과 함께 정적으로 빌드됩니다. 로그인 → 연구 참여 동의 → 글쓰기 방식 선택 → 사용법 → 서버에 저장된 방식의 기존 에디터 순서입니다. 온보딩에서 글쓰기 세션을 만들지 않습니다. 세션은 기존 Topic 화면에서 시작합니다.

| 화면 | 320×720 | 390×844 |
| --- | --- | --- |
| 참여 코드 로그인 | [320px](320-01-login.png) | [390px](390-01-login.png) |
| 연구 참여 동의 | [320px](320-02-consent.png) | [390px](390-02-consent.png) |
| 글쓰기 방식 선택 | [320px](320-03-choice.png) | [390px](390-03-choice.png) |
| 대화형 사용법과 마지막 카드 | [사용법](320-04-rubric-copyright-tutorial.png) · [시작](320-05-rubric-copyright-start.png) | [사용법](390-04-rubric-copyright-tutorial.png) · [시작](390-05-rubric-copyright-start.png) |
| 이어쓰기형 사용법과 마지막 카드 | [사용법](320-04-junhyun-review-tutorial.png) · [시작](320-05-junhyun-review-start.png) | [사용법](390-04-junhyun-review-tutorial.png) · [시작](390-05-junhyun-review-start.png) |

[동의 체크 누락](390-02a-consent-error.png) · [서버 최초 선택으로 이어쓰기형 복원](390-04a-restored.png) · [미승인 동의문 차단](unapproved-official.png)

캡처에 쓰인 동의문과 계정은 합성입니다. 코드 입력란은 값을 입력하기 전에 촬영했습니다. 동의 화면과 방식 선택은 내용을 확인할 수 있게 세로 전체를 촬영했습니다. 기존 [독립 HTML 증거](../onboarding-evidence/README.md)는 별도로 보존합니다.

## 재현

`editor/variants/rubric-copyright`에서 실행합니다. 브라우저 검사는 CI 밖에서 실행합니다.

```sh
pnpm exec playwright test --config playwright.onboarding.config.ts
ONBOARDING_CAPTURES=/absolute/path/to/captures pnpm exec playwright test --config playwright.onboarding.config.ts
```

설치된 Chrome에서 두 화면 폭으로 각각 양쪽 흐름을 완주합니다. 데스크톱 1440×900, 가로 화면 844×390, 320px의 루트 글꼴을 32px로 설정한 환경도 검사합니다. 루트 글꼴 변경은 브라우저 확대 검증과 별개입니다. 키보드와 접근성 트리, 동의 체크 누락 포커스, 저장 503 재시도, 409 후 서버 최초 선택 복원, 새로고침, 미승인 상태 및 해시 불일치를 확인합니다. 실기기 Safari 및 실제 스크린리더는 미실행입니다.

Chrome 검증은 실제 UI와 SDK를 실행하고 합성 인증 및 동의 응답을 가로챕니다. 동의문 해시는 Node의 SHA-256 결과와 대조합니다. 두 에디터 진입 주소까지 확인하고 실제 에디터에는 기존 Mock 회귀를 별도로 실행합니다. 백엔드 검증은 실제 FastAPI에 요청을 보내 로컬 DynamoDB의 격리 테이블에 저장합니다. study 승인 강제, 버전별 기록, 승인 해시 불일치, 선택 방식과 직접 세션 생성 요청의 불일치, 테스트 계정 구분은 백엔드 테스트에 포함됩니다.

## 동의문 승인과 운영 연결

- `contract/consent/study-consent-v1.txt`가 UTF-8/LF 원천입니다. 빌드 시 그 파일 전체를 읽고 SDK `sha256Text()`로 같은 원문의 바이트를 해시합니다. 상세 접기 제목 `## 자세한 연구 안내`와 체크박스 앞 `## 동의 확인`도 같은 원천을 사용합니다. [검토 초안](../PARTICIPANT_CONSENT_REVIEW_DRAFT.md)에 형식과 미확정 항목을 기록했습니다.
- 정식 승인문이나 등록된 해시가 없으므로 실제 화면은 중단됩니다. 긍정 흐름은 일반 API와 분리된 브라우저 검증 경로에서만 합성 원문을 사용합니다. 서버와 SDK 승인 목록은 비어 있습니다.
- 운영 진입 주소는 팀장이 결정합니다. study의 같은 origin에서 이 경로를 진입 페이지로 연결하면 기존 SDK 로그인 저장 정책으로 두 에디터에서 인증이 이어집니다. `REQUIRED_CONSENT_VERSION`을 승인한 버전으로 설정한 뒤 두 방식이 `STUDY_VARIANTS`에 포함됐는지 확인해야 합니다.
- 직접 글쓰기 URL의 신규 세션 생성은 기존 백엔드 관문으로 강제됩니다. 두 Topic은 403 동의 필요 또는 방식 불일치에만 이 온보딩으로 돌아가는 링크를 제공합니다. 기존 세션 조회와 재개는 기존 상태에 따릅니다. 동의 버전이 바뀐 뒤 진행 중인 세션을 어떻게 처리할지는 운영 연결 전에 팀장이 확정해야 합니다.
- 온보딩에는 글쓰기 연구의 1/4–4/4 진행률을 넣지 않았습니다. 결과 준비 대기 및 공개 영수증은 기존 연구 흐름에 따릅니다.
