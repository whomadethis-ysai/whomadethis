# 실제 참가자 온보딩 화면 검증

공통 시작 경로는 `/v/rubric-copyright/onboarding/`입니다. 이 경로는 기존 대화형 변형과 함께 정적으로 빌드됩니다. 로그인 → 연구 참여 동의 → 글쓰기 방식 선택 → 사용법 → 서버에 저장된 방식의 기존 에디터 순서입니다. 온보딩에서 글쓰기 세션을 만들지 않습니다. 세션은 기존 Topic 화면에서 시작합니다.

## 승인 원문 및 2차 검토 화면

공식 원문 검사는 합성 계정으로 Chrome에서 실행했습니다. 동의 화면은 아래 세 해상도에서 로고, 계정 ID, 나가기 버튼과 가로 넘침을 확인했습니다.

| 화면 | Chrome 캡처 |
| --- | --- |
| 연구 참여 안내와 동의 확인 | [320px](approved-320-consent.png) · [390px](approved-390-consent.png) · [1440px](approved-1440-consent.png) |
| 자세한 연구 안내 펼침 | [390px](approved-390-details.png) |
| 승인 원문에 동의한 뒤 방식 선택 | [390px](approved-390-choice.png) |
| 최초 선택 409 충돌 후 안내 | [390px](approved-review-390-choice-conflict.png) · 기존 합성 동의 fixture |
| 합성 `pageshow` 복원 후 시작 | [390px](approved-390-pageshow.png) |
| Topic 진입 | [대화형](approved-390-rubric-copyright-topic.png) · [이어쓰기형](approved-390-junhyun-review-topic.png) |

격리 FastAPI와 DynamoDB Local에서 `REQUIRED_CONSENT_VERSION=study-consent-v1`을 적용했습니다. 두 변형의 Chrome 흐름에서 동의 전 직접 Topic의 신규 세션 생성이 403으로 거절되고, 승인 원문에 동의하고 방식을 저장한 뒤 같은 Topic에서 세션 생성이 200으로 완료됐습니다.

BFCache 양성 테스트는 두 번째 이동 요청까지 확인합니다. 복원 핸들러만 비활성화한 별도 트리에서는 해당 요청이 발생하지 않아 실패했고, 핸들러를 되돌리면 통과했습니다.

## 승인 전 화면 기록

| 화면 | 320×720 | 390×844 |
| --- | --- | --- |
| 참여 코드 로그인 | [320px](320-01-login.png) | [390px](390-01-login.png) |
| 연구 참여 동의 | [320px](320-02-consent.png) | [390px](390-02-consent.png) |
| 글쓰기 방식 선택 | [320px](320-03-choice.png) | [390px](390-03-choice.png) |
| 대화형 사용법과 마지막 카드 | [사용법](320-04-rubric-copyright-tutorial.png) · [시작](320-05-rubric-copyright-start.png) | [사용법](390-04-rubric-copyright-tutorial.png) · [시작](390-05-rubric-copyright-start.png) |
| 이어쓰기형 사용법과 마지막 카드 | [사용법](320-04-junhyun-review-tutorial.png) · [시작](320-05-junhyun-review-start.png) | [사용법](390-04-junhyun-review-tutorial.png) · [시작](390-05-junhyun-review-start.png) |

[동의 체크 누락](390-02a-consent-error.png) · [다른 탭에서 확정된 최초 선택 안내](390-choice-conflict.png) · [다른 변형 Preview 진입 제한](preview-unavailable.png) · [미승인 동의문 차단](unapproved-official.png)

이 절의 동의문과 계정은 승인 전 검증용 합성 자료입니다. 코드 입력란은 값을 입력하기 전에 촬영했습니다. 동의 화면과 방식 선택은 내용을 확인할 수 있게 세로 전체를 촬영했습니다. 기존 [독립 HTML 증거](../onboarding-evidence/README.md)는 별도로 보존합니다.

## 재현

기본 Mock 프로젝트에 실제 UI 테스트를 포함했습니다. 두 변형의 Topic 오류 복귀도 해당 기본 Mock 프로젝트에 있습니다.

```sh
# editor/에서 실행
pnpm e2e rubric-copyright --mock
pnpm e2e junhyun-review --mock

# editor/variants/rubric-copyright에서 실제 UI와 캡처만 재현
E2E_ONLY=mock ONBOARDING_CAPTURES=/absolute/path/to/captures pnpm exec playwright test onboarding.spec.ts --project=mock
```

설치된 Chrome에서 두 화면 폭으로 각각 양쪽 흐름을 완주합니다. 데스크톱 1440×900, 가로 화면 844×390, 320px의 루트 글꼴을 32px로 설정한 환경도 검사합니다. 루트 글꼴 변경은 브라우저 확대 검증과 별개입니다. 키보드와 접근성 트리, 동의 체크 누락 포커스, 저장 503 재시도, 409 후 서버 최초 선택 복원, 새로고침, 미승인 상태 및 해시 불일치를 확인합니다. 실기기 Safari 및 실제 스크린리더는 미실행입니다.

Chrome 검증은 실제 UI와 SDK를 실행하고 합성 인증 및 동의 응답을 가로챕니다. 동의문 해시는 Node의 SHA-256 결과와 대조합니다. 두 에디터 진입 주소까지 확인하고 실제 에디터에는 기존 Mock 회귀를 별도로 실행합니다. 백엔드 검증은 실제 FastAPI에 요청을 보내 로컬 DynamoDB의 격리 테이블에 저장합니다. study 승인 강제, 버전별 기록, 승인 해시 불일치, 선택 방식과 직접 세션 생성 요청의 불일치, 테스트 계정 구분은 백엔드 테스트에 포함됩니다.

## 동의문 승인과 운영 연결

- `contract/consent/study-consent-v1.txt`가 UTF-8/LF 원천입니다. 빌드 시 그 파일 전체를 읽고 SDK `sha256Text()`로 같은 원문의 바이트를 해시합니다. 상세 접기 제목 `## 자세한 연구 안내`와 체크박스 앞 `## 동의 확인`도 같은 원천을 사용합니다. [검토 초안](../PARTICIPANT_CONSENT_REVIEW_DRAFT.md)은 승인 전 이력입니다.
- 승인된 `study-consent-v1`은 서버와 SDK에 같은 SHA-256으로 등록되어 있습니다. 유효하지 않은 원문이나 승인 해시가 다른 서버 기록은 차단합니다. 합성 동의문을 사용하는 테스트는 승인 원문 표시 및 입력 테스트와 구분합니다.
- 참가자에게는 `https://study.whomadethis.dev`만 안내합니다. 팀장이 study 루트에서 이 경로로 연결하면 같은 origin의 기존 SDK 로그인 상태가 두 에디터에 이어집니다. `REQUIRED_CONSENT_VERSION`을 승인한 버전으로 설정한 뒤 두 방식이 `STUDY_VARIANTS`에 포함됐는지 확인해야 합니다.
- 직접 글쓰기 URL의 신규 세션 생성은 기존 백엔드 관문으로 강제됩니다. 두 Topic은 403 동의 필요 또는 방식 불일치에만 이 온보딩으로 돌아가는 링크를 제공합니다. 기존 세션 조회와 재개는 기존 상태에 따릅니다. 버전 변경은 신규 세션에 적용하며 진행 중인 세션은 계속 진행합니다. 배포 시 서버 요구 버전과 에디터 빌드의 `CONSENT_VERSION`을 맞추고, 이전 원문과 해시는 보존합니다.
- 온보딩에는 글쓰기 연구의 1/4–4/4 진행률을 넣지 않았습니다. 결과 준비 대기 및 공개 영수증은 기존 연구 흐름에 따릅니다.

Preview에서는 현재 빌드가 보장하는 같은 변형의 주소만 사용합니다. 다른 변형의 대응 Preview가 확인되지 않으면 안내를 표시하고 시작을 비활성화합니다. 일반 로컬·파일럿·study는 같은 origin의 기존 `/v/` 경로를 사용합니다.

기본 E2E는 실제 시작 버튼의 이동 요청에 HTTP 204를 반환해 같은 문서를 유지한 상태에서 `pageshow.persisted=false`와 `true`를 각각 발생시킵니다. `true` 이후에만 다시 이동하고 동의·선택 PUT은 각각 한 번입니다. 정적 study 배포에서 실제 BFCache 복귀는 별도로 확인합니다.
