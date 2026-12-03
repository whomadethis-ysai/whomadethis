# 분석용 데이터 사전 (export)

이 문서는 본 연구 데이터를 분석하는 연구팀원을 위한 안내예요. 팀원은 DB에 접근하지 않아요. 팀장이 건네는 **export 폴더** 하나가 분석의 전부예요.

- **export 폴더란**: 서버 DB와 저장소에 있는 세션 기록을 참가자·세션별 파일로 풀어 놓은 폴더예요. 폴더 구조는 `<member_id>/<session_id>/파일`이에요(1장).
- **누가 어떻게 만드나**: 팀장이 `export-study.sh`를 돌려요. 이 스크립트는 export(`scripts.export`) → 재현 검증(`pnpm verify-sessions`) → S3 `exports/` 아래 보관 순서로 진행해요. 팀장은 그 결과 폴더를 그대로 건네줘요. 검증 결과와 코더 시트는 5장에 있어요. (`export-study.sh`는 팀장 운영 스크립트예요. 저장소 `main`에는 들어 있지 않아요.)
- **📝 표시**: 참가자가 쓴 글이나 AI가 만든 글이 들어 있는 필드·파일이에요. 이런 파일은 비공개로 다뤄요. 저장소 밖에만 두고, 다른 사람과 공유하거나 그대로 인용하지 않아요.
- **보관 기간**: 팀원이 받은 사본은 연구 결과가 나올 때까지 두고, 그 뒤 S3 보관본과 함께 한꺼번에 지워요(6.3).
- **이 문서가 다루는 릴리즈**: 본 연구 릴리즈 태그 `study-v1.1`(2026-12-01 배포), 계약 버전 `2.31.0`이에요. 버전 값은 3.6에 모았어요.
- **필드의 출처**: 리허설 export(29세션)의 구조 덤프(값 없이 키와 타입만)와 서버·에디터 코드, `server/docs/SPEC.md`, `AGENTS.md`예요. 덤프에 없고 코드·SPEC에만 있는 필드는 "(코드)" 또는 "(SPEC x.x)"로 출처를 붙였어요. 키 이름, 코드 값(상태·버전·종류 등), 시각 형식, 개수는 리허설 export 원본과 다시 대조했어요(2026-12-01). 글이 든 값은 이 문서에 옮기지 않았어요.

표시 규칙:

- 📝 = 참가자 글 또는 AI 글이 들어 있음(위 설명).
- 타입은 JSON 기준이에요: `str`, `int`, `float`, `bool`, `list`, `dict`, `null`.
- 서버 시각은 모두 UTC ISO 문자열(밀리초, 끝에 `Z`)이에요. 그래서 문자열 비교가 곧 시각 비교예요(SPEC 6.1). 이벤트 `ts` 같은 클라이언트 시각은 4장을 보세요.
- "있을 때만"인 필드는 키 자체가 없을 수 있어요. 값이 `null`인 것과 다르게 다뤄요.
- "정규화 해시"는 값을 정규 JSON(RFC 8785: 키 정렬, 공백 없음, 한글 그대로)으로 쓴 UTF-8 바이트의 SHA-256이에요. Python으로는 `hashlib.sha256(json.dumps(값, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()`와 같아요(소수가 없는 값 기준). 파일 바이트를 그대로 해시한 값(`manifest.json` `files`)과는 달라서, 스냅샷 파일의 바이트 해시는 `final_doc_sha256`과 맞지 않아요. `buttons_sha256`·`task_text_sha256`·`proposed_sha256`처럼 글 하나의 해시는 그 글 UTF-8 바이트의 SHA-256이에요(continue의 `proposed_sha256`은 후보 글을 `\n`으로 이은 글의 해시). 이벤트·스냅샷·최종 문서 해시는 재현 검증(5.1)이 이미 확인하므로 직접 계산할 필요는 없어요.

## 빠른 시작

**자주 묻는 질문은 이 파일에서 찾아요**

| 질문 | 파일·필드 |
|---|---|
| 누가, 어떤 방식으로, 언제 썼나 | `meta.json` `member_id`, `variant`, `created_at`, `submitted_at` (1.3) |
| 최종 글은 | `meta.json` `final_text` 📝, 문서 구조는 `snapshots/<final_seq>.json` 📝 (1.3, 1.10) |
| 자기평가(PRE·POST) 답은 | `surveys.json` (1.7) |
| 결과 화면에 무엇을 보여 줬나 | `display.json` `results_shown.summary`, 저장된 지표는 `metrics.json` (1.8, 1.9) |
| AI를 얼마나, 어떻게 썼나 | `ai.jsonl` `status`·`stage`, `metrics.json` `ai_suggestions`, 이벤트 `ai_accept` 등 (1.6, 1.4). 대화형의 대화 버튼(`chat`)은 답이 패널 카드로 와서 `status`가 끝까지 `panel`이에요(결과 화면의 AI 단독 초안 `solo` 요청도 `panel`이라 `button_id`로 구분해요). 글에 넣었는지는 이벤트 `outline_copy`와 최종 스냅샷의 `prov` mark로 봐요. `ai.jsonl` 줄은 시간순이 아니에요. 요청 순서는 REQ 행의 `started_at`으로 정렬해요 |
| 글뭉치(Chapter)별 평가는 | `chapter_manifest.json`, `chapter_reviews.json` (1.13, 1.14) |
| 처음 고른 방식은 | `participant.json` `onboarding[].chosen_variant` (1.2, 2.5) |
| 재현 검증·입력 속도 표시는 | verify 결과 `<session_id>.json` (5.1). export 폴더 밖에 따로 둔 결과 폴더에 있어요 |
| 문장별 저작권 코딩 시트는 | `copyright-sheet.csv`, 세션 요약은 `copyright-sessions.csv` (5.2). 이것도 export 폴더 밖에 따로 둔 시트 폴더에 있어요 |

**뺄 세션 걸러내기** (3.2–3.4)

1. `manifest.json` `env`가 `study`인지 확인해요.
2. `manifest.json` `members`가 있으면(본 연구 분석용 export) 이미 참가자 코드만 들어 있어요. 없으면 `member_id`가 `lead`, `member1`–`member4`, `user1`–`user10`인 세션을 빼요. `meta.json` `is_test`가 `true`이거나 `topic`이 `[smoke]`로 시작해도 빼요. 한 번에 거르려면 verify 결과 `input_audit.test_reasons[]`(코더 시트는 `input_test_reasons`)가 비어 있지 않은 세션을 빼요.
3. `status`가 `writing`이면 빼요. 분석에 따라 `submitted`·`pre_done`·`revealed`도 빼요(3.3 표).
4. 재현 검증이 `verified`이고 `integrity_flags`가 비어 있는 세션만 기본으로 넣어요.
5. `input_audit.automatic_suspect` 같은 표시는 자동으로 빼지 말고 직접 확인해요(3.4).

**코호트 나누기** (3.5, 3.6)

1. `variant` × `results_ui_version`으로 먼저 나눠요(설문 문항이 달라요).
2. 그 안에서 `server_git_sha`·`client_build_git_sha`(릴리즈 태그), `sdk_tree_sha256`, `variant_tree_sha256`, `consent_version`이 다르면 다른 코호트로 둬요.
3. 한 참가자가 여러 편을 썼을 수 있어요. 세션을 참가자 단위로 묶어(반복 측정) 분석해요(2.4).

**시간을 잴 때** (4장): 세션 사이 비교는 서버 시각(`event_times.jsonl` `received_at`, `meta.json` `*_at`), 한 세션 안 간격만 `ts`를 써요.

---

## 1. export 폴더 구조와 파일별 필드

이 장은 export 폴더 하나를 열었을 때 무엇이 어디에 있는지 설명해요. 표시 규칙(📝, 타입, 시각)은 맨 앞 소개를 보세요.

### 1.0 폴더 트리

```text
<export 폴더>/
├── manifest.json                     # 파일 목록·해시, 세션별 이벤트 수, 언제·어디서 만든 export인지
├── <member>/                         # 참가자 코드(user11부터) 또는 팀 계정(lead, member1–member4, user1–user10)
│   ├── participant.json              # 동의·온보딩 기록 (기록이 있는 참가자만)
│   └── <sid>/                        # 세션 하나 = 글 한 편 (UUID)
│       ├── meta.json                 # 세션 정보(버전, 상태, 시각, 최종 글 등)          [모든 세션]
│       ├── events.jsonl              # 편집 이벤트, seq 순 한 줄에 하나                  [모든 세션]
│       ├── event_times.jsonl         # 이벤트마다 서버가 받은 시각                        [모든 세션]
│       ├── ai.jsonl                  # AI 요청(REQ)·응답(RES) 기록                       [모든 세션]
│       ├── surveys.json              # PRE·POST 자기평가 설문                            [모든 세션]
│       ├── metrics.json              # 결과 화면용 지표(결과 공개 전이면 null)            [모든 세션]
│       ├── display.json              # 서버가 기록한 결과·POST 화면 표시                  [모든 세션]
│       ├── snapshots/<seq>.json      # 문서 스냅샷(seq 0, 중간, 최종)                    [모든 세션]
│       ├── baseline.json             # 사람 초안 확정 문서                               [review_enabled 세션 = junhyun-review]
│       ├── reviews.json              # 초안 비교 평가                                    [review_enabled 세션]
│       ├── seed.json                 # 키워드 씨앗(질문·키워드·의도)                      [키워드 씨앗 세션 = junhyun-review]
│       ├── adoption_reviews.json     # 채택도 평가                                       [키워드 씨앗 세션]
│       ├── chapter_manifest.json     # 글뭉치(Chapter) 나누기 확정본                      [Chapter 세션 = junhyun-review]
│       ├── chapter_reviews.json      # 글뭉치별 자기평가                                  [Chapter 세션]
│       ├── judge_disclosure.json     # Judge(기계 평가) 공개 기록                         [Judge 공개 동의 세션만]
│       └── judge_worker.json         # Judge 자동 실행 기록                               [-judge-ab-v7 세션만]
```

어떤 세션에 어떤 파일이 생기는지는 서버 `scripts/export_protocols.py`의 `PROTOCOL_EXPORTS` 순서로 정해져요(코드). 본 연구 두 변형으로 정리하면 이래요.

| 변형 (`meta.json` `variant`) | 공개 주소 | 공통 8종 | `baseline.json`·`reviews.json` | `seed.json`·`adoption_reviews.json` | `chapter_manifest.json`·`chapter_reviews.json` | `judge_*` |
|---|---|---|---|---|---|---|
| `rubric-copyright` (대화형, 결과 v9) | `/v/chat/` | 있음 | 없음 | 없음 | 없음 | 없음 |
| `junhyun-review` (이어쓰기형, Chapter v6) | `/v/continue/` | 있음 | 있음 (`baseline.json`은 `null`, `reviews.json`은 `[]`) | 있음 (`adoption_reviews.json`은 `[]`) | 있음 | Judge 동의 세션만 |

- "공통 8종"은 `meta.json`, `events.jsonl`, `event_times.jsonl`, `ai.jsonl`, `surveys.json`, `metrics.json`, `display.json`, `snapshots/`예요.
- Chapter 세션에도 빈 `adoption_reviews.json`(`[]`)이 생기고, 글뭉치를 확정하기 전에 멈춘 Chapter 세션은 `chapter_manifest.json`이 `null`이에요. 둘 다 일부러 남겨 둔 예전 동작이에요(루트 AGENTS.md 7.3, `export_protocols.py`).
- 본 연구 릴리즈 `study-v1.1`은 Judge 공개를 꺼 두었어요(`server/infra/release/study.env`의 `JUDGE=false`, v6가 최종). 그래서 본 연구 참가자 세션에는 `judge_disclosure.json`·`judge_worker.json`이 보통 없어요. 리허설 export에는 예전 설정으로 만든 세션이 섞여 있어 각각 10개·7개가 있었어요(`judge_disclosure.json` 10개 중 1개는 기록 없는 `{}`).
- 리허설 29세션에는 `writing` 세션과 `chapter_manifest.json`이 `null`인 세션이 없었어요. 둘은 코드 기준 설명이에요.
- `writing` 상태(제출 전)로 멈춘 세션과 팀·리허설 계정 세션도 폴더가 생겨요. 거르는 규칙은 3장에 있어요.

---

### 1.1 `manifest.json` (export 루트)

export 전체의 목차이자 무결성 기준이에요. 팀장의 `scripts.export`가 마지막에 써요(SPEC 5.11).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `exported_at` | str | export가 읽기를 시작한 UTC 시각 |
| `env` | str | 테이블이 `cowrite-<env>`면 `<env>`(예: `study`), 아니면 테이블 이름 |
| `table` | str | 읽은 DynamoDB 테이블 이름 |
| `git_sha` | str 또는 null | export를 돌린 저장소 커밋 |
| `git_dirty` | bool 또는 null | `server/backend`에 커밋 안 된 변경이 있었는지 |
| `files` | dict | `"<상대 경로>": "<sha256>"`. export 안의 모든 파일(이 파일 자신은 빼고) |
| `sessions` | dict | `"<member>/<sid>": {"event_count": int}`. `event_count`는 그 세션 `events.jsonl`의 줄 수 |
| `members` | list (있을 때만) | `--members`로 계정을 골라 만든 export에서, 넘긴 계정 목록 그대로(정렬). 세션이 없는 코드도 들어가요. 기본 `export-study.sh`는 `user11`–`user30`(20개)이고, 2026-12-03 첫 참가자 export는 완료한 17명만 넘겼어요. 범위는 이 목록으로 확인하세요. 없으면 모든 계정을 담은 export예요. 목록에 없는 코드는 쓰다 만 세션까지 통째로 빠져요. 그래서 완료한 참가자만 넘긴 export로는 중도 이탈을 볼 수 없어요 |

- `files`에 없는 파일·폴더가 있거나 해시·이벤트 수가 다르면 `pnpm verify-sessions`와 `pnpm copyright-sheet`가 거절해요(`.DS_Store`만 무시, 루트 AGENTS.md 7.3). 폴더 안에 파일을 더하거나 고치지 말아요.
- `env`가 `study`일 때만 verify-sessions가 팀·리허설 계정을 테스트 세션으로 표시해요(3.1).

### 1.2 `<member>/participant.json`

참가자 단위의 동의·온보딩(방식 선택) 기록이에요. 세션 폴더 옆에 있고, 동의나 온보딩 기록이 있는 참가자만 생겨요(SPEC 5.15).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `member_id` | str | 참가자 코드 |
| `consent` | list | 동의 기록, `agreed_at` 순 |
| `consent[].consent_version` | str | 동의문 버전(예: `study-consent-v4`) |
| `consent[].consent_text_sha256` | str | 보여 준 동의문 원문의 SHA-256. 원문은 저장소 `contract/consent/<버전>.txt` |
| `consent[].agreed_at` | str | 서버가 동의를 받은 시각 |
| `onboarding` | list | 동의 버전마다 처음 고른 방식 기록 |
| `onboarding[].consent_version` | str | 이 선택이 속한 동의 버전 |
| `onboarding[].display_order` | list of str | 화면에 보인 두 방식의 순서(`rubric-copyright`, `junhyun-review` 각 한 번, 50:50 무작위) |
| `onboarding[].chosen_variant` | str | 처음 고른 방식(`rubric-copyright` = 대화형, `junhyun-review` = 이어쓰기형) |
| `onboarding[].shown_at` | str 또는 null | 선택 화면을 보인 시각(선택). 참가자 기기 시계지만 UTC(끝이 `Z`, `toISOString`)로 적혀요(4.1) |
| `onboarding[].chosen_at` | str 또는 null | 고른 시각(선택). `shown_at`과 같은 기기 시계·UTC(`Z`) 형식 |
| `onboarding[].received_at` | str | 서버가 받은 시각 |

- 온보딩 기록은 "처음 고른 방식"이고, 각 글의 실제 방식은 세션 `meta.json`의 `variant`예요(2.4, 2.5).
- 앞 버전 동의자는 다음 세션 전에 새 버전에 다시 동의해서 `consent`가 여러 개일 수 있어요.

---

### 1.3 `meta.json` (세션 정보)

세션 하나의 기본 정보예요. DynamoDB의 세션 META 항목을 그대로 JSON으로 바꾼 것에 `member_id`·`session_id`를 더했어요(코드 `export.py`). 리허설 29개 모두에 있는 필드는 "공통", 일부에만 있는 필드는 언제 생기는지 적었어요.

#### 식별과 상태

| 필드 | 타입 | 뜻 |
|---|---|---|
| `PK`, `SK` | str | DynamoDB 키(`M#<member>`, `S#<sid>#META`). 분석에는 쓰지 않아요 |
| `member_id` | str | 참가자 코드 |
| `session_id` | str | 세션 UUID(폴더 이름과 같음) |
| `variant` | str | 변형 이름: `rubric-copyright` 또는 `junhyun-review` |
| `channel` | str | `main`(본 빌드) 또는 `preview:<변형>/<버전>`(미리보기) |
| `topic` 📝 | str | 참가자가 입력한 주제(최대 100자. 서버는 빈 문자열도 받아요) |
| `status` | str | `writing` → `submitted` → `pre_done` → `revealed` → `post_done`(SPEC 7.8) |
| `replay_status` | str | 재현 검증 상태: `unverified`(기본) / `verified` / `failed`(SPEC 5.11) |
| `replay_checked` | str (있을 때만) | 재현 검증 결과 JSON 문자열(예전 모양, `protocol_audit`·`ai_audit`·`input_audit`·`provenance`는 빠짐). 팀장이 결과를 반영한 세션만 |
| `replay_provenance` | str (있을 때만) | 그 검증 결과의 출처(export manifest 해시, 세션 상태, 검증 도구 버전)를 담은 정렬 JSON 문자열 |
| `is_test` | bool (있을 때만) | 본 연구 테스트 계정(`STUDY_TEST_MEMBERS`)이 만든 세션이면 `true`. 다른 세션에는 키가 없어요 |
| `lease_client`, `lease_until` | str | 마지막으로 기록한 탭의 ID와 lease 만료 시각(운영용) |
| `integrity_flags` | list (있을 때만, SPEC 6.1) | `seq_conflict`, `ai_conflict`, `label_conflict`, `client_recovery`, `replay_failed` 등. 리허설 덤프에는 없었어요. 값 목록과 포함 기준은 3.3, 6.1 |
| `reopen_count`, `reopens` | int, list (있을 때만, SPEC 5.3·6.1) | 제출 뒤 다시 고친 횟수와 그때 지운 최종 문서 정보. 본 연구는 다시 고치기가 꺼져 있어 보통 없어요 |

#### 시각 (모두 서버 UTC)

| 필드 | 타입 | 기록 시점 |
|---|---|---|
| `created_at` | str | 세션 생성. 대화형은 주제를 입력하고 시작한 때, 이어쓰기형은 주제·키워드·의도를 입력하고 시작한 때예요. 시작 전 입력 시간은 `submitted_at − created_at`에 들어가지 않는데, 이어쓰기형은 키워드·의도를 정하는 시간까지 빠져요. 그래서 글쓰기 시간(4.4)을 두 방식 사이에 그대로 비교하지 않아요 |
| `submitted_at` | str (있을 때만, 제출한 세션) | 제출 성공 |
| `pre_submitted_at` | str (있을 때만) | PRE 설문 저장 |
| `metrics_first_served_at` | str (있을 때만) | 지표를 처음 제공(→ `revealed`). 결과 노출 시각의 하한 |
| `post_submitted_at` | str (있을 때만) | POST 설문 저장 |
| `survey_comparison_first_viewed_at` | str (있을 때만) | Chapter v6에서 PRE·POST 비교를 처음 화면에 보인 시각. 비교는 POST 뒤 참가자가 "작성 전후 평가 비교 보기" 버튼을 눌러야 보여요. 누르지 않은 세션에는 키가 없어요 |
| `consent_agreed_at` | str (있을 때만) | 이 세션을 시작할 때의 동의 시각(아래 동의 복사본) |
| `judge_consent_at`, `judge_assigned_at` | str (있을 때만) | Judge 공개 동의·A/B 배정 시각 |

- 결과 화면을 실제로 그린 서버 시각은 `display.json`에 있어요(1.9). 노출 기준 시각은 4.3을 보세요.
- `submitted_at`·`final_text`·`final_doc_s3_key`는 제출할 때 처음 써요. 그래서 `writing` 세션에는 키 자체가 없어요(코드 `routes/sessions.py` `_SUBMIT_FIELDS`). `final_seq`·`final_doc_sha256`만 export가 `null`로 채워 둬요(`scripts/export.py`).

#### 최종 글

| 필드 | 타입 | 뜻 |
|---|---|---|
| `final_text` 📝 | str (있을 때만, 제출한 세션) | 제출한 최종 글의 평문. 문단 사이는 줄바꿈(`\n`) 하나로 이어요 |
| `final_seq` | int 또는 null | 제출 때의 마지막 이벤트 seq. 같은 번호의 `snapshots/<final_seq>.json`이 최종 문서예요. 제출 전에는 키가 있고 값이 `null`이에요(export가 채움) |
| `final_doc_sha256` | str 또는 null | 최종 문서(JSON)의 정규화 해시. 제출 전에는 `null` |
| `final_doc_s3_key` | str (있을 때만, 제출한 세션) | 서버 저장소의 최종 문서 키(export 밖에서는 쓸 일 없음) |
| `last_seq` | int | 서버가 받은 마지막 이벤트 seq |
| `submit_min_chars`, `submit_max_chars` | int | 제출 가능한 글자 수 범위. `rubric-copyright`는 120–700, `junhyun-review` Chapter는 400–700. 글자 수는 문서의 글자만 세요(공백 포함, 문단 나눔 제외, 유니코드 코드 포인트 기준) |

#### 버전과 빌드 해시

| 필드 | 타입 | 뜻 |
|---|---|---|
| `contract_version` | str | 세션을 만들 때의 서버·SDK 계약 버전(본 연구 `2.31.0`) |
| `backend_version` | str | 서버 상수(`0.2.0`, 모든 세션 같음) |
| `server_git_sha` | str (있을 때만) | 세션을 만든 서버 커밋. 로컬은 `""`. 계약 2.27.0 전 세션에는 없음 |
| `sdk_version` | str | 에디터 SDK 버전(`0.1.0`). 팀장의 M6 합성 측정 스크립트(`editor/scripts/m6-client.mts`)로 만든 세션은 `m6-synthetic`이에요(리허설 `lead` 7개) |
| `sdk_tree_sha256` | str | SDK 소스 폴더 해시(64자). 개발 서버로 만든 세션은 `"dev"`, M6 합성·smoke 스크립트 세션은 `0`이 64개라 버전 비교에 쓰지 않아요 |
| `client_build_git_sha` | str (있을 때만) | 화면을 빌드한 커밋(40자). 배포 빌드에서만 있어요 |
| `variant_tree_sha256` | str (있을 때만) | 변형 폴더 해시(64자). 배포 빌드에서만 |
| `schema_version` | str | 에디터 문서 스키마 버전. 브라우저 세션은 64자 해시(리허설 22개 모두 같은 값), M6 합성 세션은 `"1"` |
| `results_ui_version` | str | 결과·설문 화면 버전. 코호트를 나누는 기준이에요: `rubric-copyright-results-v9`, `junhyun-review-pilot-chapter-v6`, Judge 동의 `junhyun-review-pilot-chapter-judge-ab-v6`(v7은 `-judge-ab-v7`) |
| `analysis_version` | str (있을 때만) | 저작권 분석 버전(`rubric-copyright`) |
| `rubric_version` | str | 평가 루브릭 버전. Chapter v6는 `chapter-contribution-ownership-inverse-v2` |
| `task_version` | str (있을 때만) | 과제 문구 버전(예: `junhyun-review-chapter-creative-v1`) |
| `task_text` | str (있을 때만) | 참가자에게 보인 과제 문구 그대로(연구팀이 쓴 글) |
| `task_text_sha256` | str (있을 때만) | `task_text`의 해시 |
| `buttons_yaml` | str | 세션에 고정된 AI 버튼 설정 원문(프롬프트 포함, 연구팀이 쓴 글) |
| `buttons_sha256` | str | `buttons_yaml`의 해시 |

- 같은 `variant`라도 `results_ui_version`이 다르면 설문 문항과 화면이 달라 합쳐 분석하지 않아요(루트 AGENTS.md 7.5). 코호트 나누기는 3.5, `study-v1.1`의 실제 값은 3.6에 있어요.

#### 동의·온보딩 복사본 (계약 2.26.0, 있을 때만)

세션을 만들 때 `participant.json`의 기록 중 하나를 복사해 둔 거예요. 어느 동의 아래에서 쓴 글인지 세션만 보고 알 수 있어요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `consent_version` | str | 이 세션을 시작할 때의 동의문 버전 |
| `consent_agreed_at` | str | 그 동의 시각 |
| `onboarding_chosen_variant` | str | 그 동의 버전에서 처음 고른 방식 |
| `onboarding_display_order` | list of str | 그때 보인 방식 순서 |

#### Chapter·키워드 세션 (`junhyun-review`, 있을 때만)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `review_enabled` | bool | 평가 단계가 있는 세션(`true`) |
| `keyword_seed` 📝 | str | 키워드 씨앗의 JSON 문자열. 풀어 놓은 것이 `seed.json`(1.12) |
| `experiment_id` | str | 역할 배정 실험 ID(본 연구 `chapter-v2-study-v1`) |
| `study_role` | str | 배정된 작성 역할: `free`, `ai_ideas_human_writes`, `human_ideas_ai_writes` |
| `role_assignment_id`, `role_assignment_policy_version` | str | 배정 기록 ID와 배정 방식(`participant-permuted-block-3-v1`) |
| `role_guidance`, `role_guidance_footer` | str | 참가자에게 보인 역할 안내 문구(연구팀 글) |
| `role_guidance_version`, `role_guidance_sha256` | str | 안내 문구 버전·해시 |
| `role_prompt` | str | 이 세션의 AI 프롬프트 앞에 붙는 역할 프롬프트(연구팀 글) |
| `role_prompt_version`, `role_prompt_sha256` | str | 역할 프롬프트 버전·해시 |
| `adoption_targets`, `baseline_seq`, `baseline_doc_key`, `pilot_button_prompts` | (코드·SPEC, 리허설에 없음) | 예전 채택도·초안 확정·파일럿 프롬프트 세션용. 본 연구 Chapter v6에는 보통 없어요 |

- 역할은 참가자가 고르지 않아요. 이어쓰기형 세션을 처음 만들 때 서버가 참가자(와 채널)마다 한 번 배정하고, 여러 편을 써도 같은 역할이에요. 배정 순서대로 3명을 한 블록으로 묶고, 블록마다 세 역할의 순서를 무작위로 섞어요(코드 `app/chapter_study.py`).
- `role_assignment_id`는 `<experiment_id>#<channel>#<블록 번호>#<블록 안 자리>`예요(둘 다 0부터, 자리는 0–2). 번호는 같은 채널의 모든 계정(팀·리허설 계정 포함)이 함께 써요. 그래서 참가자 export에서는 번호가 비어 보일 수 있어요.
- 역할의 뜻: `free`는 자유 공동작성, `ai_ideas_human_writes`는 AI가 낸 아이디어를 참고해 자기 문장으로 쓰기, `human_ideas_ai_writes`는 자기 논지·구성을 지키며 AI의 표현을 쓰기예요. 참가자가 본 문구는 `role_guidance`에 있어요. 참가자가 역할대로 쓰도록 강제하지는 않아서, 실제로 따랐는지는 이벤트와 지표로 확인해요.
- `role_prompt`는 그 세션의 글쓰기 AI 요청마다 프롬프트 맨 앞에 붙어요(`rendered_prompt` = `role_prompt` + 키워드 씨앗 블록 + 버튼 프롬프트). 본 연구에서는 `role_prompt_version`이 세 역할 모두 같아요. 역할은 `study_role`이나 `role_prompt_sha256`으로 구분해요.

#### Judge 공개 동의 세션 (있을 때만, SPEC 5.13)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `judge_arm` | str | 배정 군 `A`(점수 안 봄) / `B`(점수 봄) |
| `judge_disclosure_version` | str | 공개 버전(v6는 `chapter-judge-disclosure-ab-v4`) |
| `judge_disclosure_scope` | str | 배정 범위(본 연구 `chapter-judge-disclosure-ab-v4#study#main`) |
| `judge_consent_at`, `judge_assigned_at` | str | 동의·배정 시각 |

---

### 1.4 `events.jsonl` (편집 이벤트)

참가자 브라우저가 보낸 이벤트를 `seq` 순으로 한 줄에 하나씩 담아요. 서버가 커밋한 이 열이 원본이고, 재생하면 최종 문서가 재현돼야 해요(루트 AGENTS.md 2장). 바이트까지 저장된 그대로라 고치지 않아요.

**한 줄의 공통 필드** (SPEC 7.2)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `event_id` | str | 이벤트 UUID |
| `session_id` | str | 세션 UUID |
| `seq` | int | 세션 안 순번. 1부터 빈틈없이 |
| `ts` | str | 클라이언트 시각(시간대 포함, 리허설은 모두 `+09:00`). **한 세션 안의 간격**에만 써요(4.2) |
| `type` | str | 이벤트 종류(아래 표) |
| `payload` | dict | 종류별 내용 |
| `content_sha256` | str | `{event_id, session_id, seq, ts, type, payload}`의 정규화 해시 |

**이벤트 종류와 payload** (SPEC 7.2. "리허설" 열은 리허설 원본 29세션 2310줄에 그 `type`이 있었는지예요. 있던 `type`: `human_input`, `x_ai_navigate`, `ai_accept`, `ai_reject`, `blur`, `focus`, `outline_copy`, `ai_stale`, `paste_internal`)

| `type` | payload 키 | 뜻 | 리허설 |
|---|---|---|---|
| `human_input` | `steps`, `chars` | 직접 입력·삭제. 300ms 단위로 묶임 | 있음 |
| `undo` / `redo` | `steps`, `chars` | 되돌리기·다시 하기. 본 연구 참가자 export에는 `undo`가 있었어요(`redo`는 없음) | 없음(SPEC) |
| `paste_internal` | `steps`, `chars` | 에디터 안에서 복사한 글 붙여넣기·끌어 옮기기 | 있음 |
| `paste_blocked` | `length` | 외부 붙여넣기를 막음 | 없음(SPEC) |
| `drop_blocked` | (빈 dict) | 에디터 밖 글 끌어 놓기를 막음 | 없음(SPEC) |
| `blur` / `focus` | (빈 dict) | 창 포커스 잃음·얻음. 창이 포커스를 잃거나 탭이 가려지면 `blur`, 돌아오면 `focus`예요. 한 화면에서는 두 종류가 번갈아 남지만, 페이지를 새로 고치거나 그 탭이 기록하지 않는 동안의 것은 남지 않아요. 그래서 두 개수가 다르거나 `blur`가 연달아 나올 수 있어요. 다른 창을 본 것인지 브라우저 조작 때문인지는 기록으로 구분할 수 없어요. 이탈 지표로 쓰기 전에 `blur`–`focus` 간격 분포를 먼저 확인해요 | 있음(payload는 `{}`) |
| `ai_accept` | `suggestion_id`, `base_seq`, `proposed_sha256`, `applied_sha256`, `steps`, `chars`, continue는 `candidate_index`·`candidate_sha256`도 | AI 제안 수락 | 있음 |
| `ai_reject` | `suggestion_id`, `base_seq`, `proposed_sha256`, `reason`(선택: `esc`·`typed`·`cursor_moved`·`click_outside`·`new_request`·`typed_while_waiting`) | 제안 거절. continue에서는 "닫기"(→ `dismissed`) | 있음(`reason`은 `esc`·`click_outside`·`typed_while_waiting`) |
| `ai_reopen` | `suggestion_id`, `base_seq`, `proposed_sha256` | 닫은 continue 후보 다시 열기 | 없음(SPEC) |
| `ai_stale` | `suggestion_id`, `base_seq`, `proposed_sha256`, `reason`(`doc_changed`·`selection_changed`·`resumed`) | 적용할 수 없어 자동 폐기 | 있음(`reason`은 `resumed`만) |
| `ai_error` | `request_id`, `http_status`, `code` | 응답을 받지 못함 | 없음(SPEC) |
| `outline_copy` | `suggestion_id`, `text` 📝, `steps`, `chars`, 일부만 넣으면 `part_index`·`part_count` | 패널 카드의 AI 답을 본문에 넣음. 한 문장만 넣을 때 커서가 문단 맨 앞이 아니고 바로 앞 글자가 공백이 아니면 사람 출처 공백 한 칸이 함께 들어가요. 그때는 `chars.inserted`가 `text` 길이보다 1 커요 | 있음(18줄 모두 `part_index`·`part_count` 있음) |
| `label_mark` | `action`, `label`, `suggestion_id`, `steps`, `chars` | 작가가 직접 붙이는 "AI 영향" 표시 | 없음(SPEC) |
| `client_recovery` | `reason`(`queue_lost`·`queue_corrupt`·`storage_full`), `detail` | 브라우저 보관 실패로 기록을 잃었음을 알림 | 없음(SPEC) |
| `x_<name>` | 변형이 정함 | 변형 정의 이벤트. SDK가 만드는 것: `x_ai_navigate {suggestion_id, index}`(continue 후보 이동), `x_postprocess {suggestion_id, proposed, processed}`. `x_ai_navigate`는 방향키(↑·↓)로 후보를 옮길 때만 남고, 후보를 눌러서 고르면 남지 않아요(2026-12-03 참가자 export에는 없었어요). 이 이벤트가 없으면 어떤 후보를 살펴봤는지는 알 수 없어요. 고른 후보는 `ai_accept`의 `candidate_index`로 봐요 | `x_ai_navigate`만 있음 |

**payload 세부**

| 필드 | 타입 | 뜻 |
|---|---|---|
| `payload.chars.inserted`, `payload.chars.deleted` | int | 문서를 바꾸는 이벤트의 넣은·지운 글자 수(SDK가 계산). 서버 지표는 이 값을 합해요 |
| `payload.steps[]` | list of dict | ProseMirror step. 재현 검증이 이걸 재생해요. 직접 재생할 필요는 없어요. verify 결과가 `verified`인 세션은 `snapshots/<seq>.json`이 재생 결과와 같아요(5.1). 스냅샷 사이 시점의 문서가 필요하면 저장소의 SDK 재생 코드(`editor/packages/editor-sdk/src/replay.ts`)를 써요 |
| `payload.steps[].stepType` | str | step 종류. 리허설에는 `replace`, `addMark`, `removeMark`가 있었어요 |
| `payload.steps[].from`, `.to` | int | 문서 위치(ProseMirror 위치). 문단의 열기·닫기가 각 1칸이고 글자는 UTF-16 단위로 세요 |
| `payload.steps[].structure` | bool | 구조 step 표시(ProseMirror 내부 값) |
| `payload.steps[].slice.content[]` 📝 | list | 넣은 내용. 텍스트 노드(`type`, `text` 📝, `marks[]`)나 문단 노드. 문단 노드는 `content[]` 안에 텍스트 노드가 있거나, 빈 문단이면 `content` 키가 없어요. 지우기만 하는 `replace` step에는 `slice` 키 자체가 없어요 |
| `payload.steps[].slice.openStart`, `.openEnd` | int | 조각의 열린 깊이(ProseMirror 내부 값) |
| `payload.steps[].slice.content[].marks[]` | list | 글자 표시. `type`은 `prov`(출처), `attrs`는 아래 `prov` 속성 |
| `payload.steps[].mark` | dict | mark만 바꾸는 step의 mark(`type`, `attrs`). `addMark`는 그 범위에 있던 같은 종류(`prov`) mark를 새 것으로 바꿔요 |
| `payload.suggestion_id` | str | 관련 AI 요청 ID(= `ai.jsonl`의 요청) |
| `payload.base_seq` | int | 제안이 기준으로 삼은 seq |
| `payload.proposed_sha256` | str | 서버가 준 제안 글의 해시(continue는 후보 묶음 해시) |
| `payload.applied_sha256` | str | 실제로 문서에 넣은 글의 해시 |
| `payload.candidate_index`, `payload.candidate_sha256` | int, str | continue에서 고른 후보 번호(0부터)와 그 해시 |
| `payload.part_index`, `payload.part_count` | int | 패널 답 중 한 문장만 넣었을 때의 위치와 문장 수 |
| `payload.text` 📝 | str | `outline_copy`로 넣은 AI 글 |
| `payload.reason` | str | `ai_reject`·`ai_stale`의 이유 코드 |
| `payload.index` | int | `x_ai_navigate`의 후보 번호 |

**`prov` mark 속성** (SPEC 7.5. 이벤트의 `marks[].attrs`, 스냅샷에도 같음)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `origin` | str | `human` 또는 `ai`. 그 글자를 만든 쪽 |
| `suggestion_id` | str 또는 null | AI 글자면 그 제안 ID |
| `stage` | str 또는 null | AI 글자의 단계: `idea`, `structure`, `sentence`, `revision` |
| `edited` | bool | AI 글자를 수락 뒤 사람이 고쳤으면 `true`. 고친 글자만이 아니라, 고친 자리에 이어진 같은 제안의 AI 글자 전체(같은 문단 안)에 붙어요. AI 글자를 지우거나 덮어쓸 때, 같은 제안의 AI 글자 사이에 글자를 넣을 때 붙어요. AI 글 앞뒤 경계에 친 글자나 문단 나눔으로는 붙지 않아요. 그래서 `true`인 글자 수는 "고친 글자 수"가 아니라 "고침이 닿은 AI 덩어리의 글자 수"예요 |
| `after_ai` | bool | 사람 글자가 AI 글 바로 옆이나 안에서 입력됐으면 `true` |

- 작가가 직접 붙이는 "AI 영향" 표시는 `prov`와 별개인 `influence` mark(`attrs.suggestion_id`)예요(SPEC 7.5.1). 리허설에는 없었어요.
- 출처 규칙은 SDK 버전에 따라 바뀌었어요(루트 AGENTS.md 7.3). 어느 규칙으로 기록됐는지는 `meta.json`의 `sdk_tree_sha256`로 구분해요.

### 1.5 `event_times.jsonl` (이벤트 서버 수신 시각)

`events.jsonl`과 같은 순서로, 이벤트마다 한 줄이에요(계약 2.27.0).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `seq` | int | 이벤트 seq(`events.jsonl`과 짝) |
| `received_at` | str 또는 null | 서버가 그 이벤트를 받은 UTC 시각. 저장된 값이 없으면 `null` |

- 언제 이 값을 쓰는지, 왜 여러 이벤트가 같은 시각인지는 4.2를 보세요.

### 1.6 `ai.jsonl` (AI 요청·응답)

AI 요청 하나는 REQ 한 줄과, 시도마다 RES 한 줄로 기록돼요. 줄 순서는 `SK`(`suggestion_id`) 문자열 순이라 시간순이 아니에요. 요청 순서(첫 요청, n번째 요청, 요청 간격)를 볼 때는 REQ 행을 `started_at`으로 정렬하세요(서버가 화면에 요청 기록을 줄 때와 같은 기준). 두 종류는 `SK`로 구분해요: `S#<sid>#AI#<suggestion_id>#REQ` / `S#<sid>#AI#<suggestion_id>#RES#<attempt>`(SPEC 6.1). 64 KB를 넘어 따로 보관한 원문도 export가 원래 필드 이름으로 채워 넣어요(루트 AGENTS.md 7.3). 이때 참조 필드 `<필드>_s3_key`·`<필드>_sha256`(예: `rendered_prompt_s3_key`·`rendered_prompt_sha256`, `raw_s3_key`·`raw_sha256`, `form_probe_raw_s3_key`·`form_probe_raw_sha256`)도 되살린 필드 옆에 그대로 남아요(코드 `store.py` `load_ai_item`). 리허설에는 없었어요.

**REQ 행 (요청과 상태)**

| 필드 | 타입 | 뜻 |
|---|---|---|
| `PK`, `SK` | str | 키. `SK`에 `suggestion_id`가 들어 있어요 |
| `status` | str | 제안 상태(SPEC 7.7): `accepted`, `rejected`, `dismissed`(continue 닫음), `stale`, `client_error`, `abandoned`, `panel`, `empty`, `failed`. 아직 해소되지 않은 요청은 `processing`(응답 대기)이나 `pending`(replace·continue 답이 와서 해소 대기)으로 남을 수 있어요(`writing` 세션, 도중에 멈춘 요청). 리허설 REQ 131개에는 `accepted` 47, `panel` 38, `dismissed` 34, `stale` 9, `abandoned` 3만 있었어요. `panel`은 답을 패널 카드로 보여 준 요청이에요(`output: panel`). 수락·거절 이벤트가 없어 끝까지 `panel`이고 `resolved_seq`가 없어요. 카드를 본문에 넣었는지는 `outline_copy` 이벤트로 봐요(1.4). `accepted`는 수락한 순간의 상태예요. 수락 뒤 그 글을 모두 지워도 `accepted`로 남아요 |
| `attempt` | int | 시도 번호(만료 뒤 재요청이 이어받으면 2) |
| `button_id` | str | 누른 버튼 ID(`buttons_yaml`의 `id`). 본 연구의 버튼: 대화형 `chat`(AI에게 요청: `idea`·`panel`·지시문), `refine`(이 부분 다듬기: `revision`·`replace`·지시문), `solo`(AI 혼자 쓴 글: `idea`·`panel`, `phase`가 `review`인 AI 단독 초안 요청). 이어쓰기형 `continue`(`sentence`·`continue`, 후보 5개) |
| `stage` | str | 버튼 단계: `idea`, `structure`, `sentence`, `revision`. 버튼마다 고정된 값이에요(요청 내용을 보고 정하지 않음). 대화형 `chat`으로 문장을 통째로 받아도 `idea`예요. 받은 글의 실제 쓰임새를 나누는 데 쓰지 마세요 |
| `output` | str | 버튼 출력 방식: `replace`, `panel`, `continue` |
| `topic` 📝 | str | 요청 때의 주제 |
| `selection` 📝 | str | JSON 문자열 `{"from": int, "to": int, "text": 선택한 글}`. 선택이 없거나 review 요청이면 문자열 `"null"`이에요(리허설 131개 중 119개가 `"null"`, 12개가 JSON 객체 문자열, JSON `null`은 없음). 글을 읽으려면 먼저 `json.loads`로 푸세요 |
| `selection_sha256` | str (있을 때만) | 선택한 글의 해시 |
| `instruction` 📝 | str (있을 때만) | 참가자가 직접 쓴 요청 글(`instruction: true` 버튼, 대화형) |
| `instruction_sha256` | str (있을 때만) | 요청 글의 해시 |
| `instruction_guard` | str (있을 때만) | 앞에 붙인 고정 안내문 버전(예: `instruction-guard-v1`, 단독 초안은 `solo-guard-v1`) |
| `request_document` 📝 | str (있을 때만) | 요청과 함께 보낸 문서 글. 지시문 버튼 요청(`instruction`이 있는 요청)이고 그때 보낸 문서가 비어 있지 않을 때만 있어요 |
| `rendered_prompt` 📝 | str | 모델에 보낸 프롬프트 전체(참가자 글·요청 글이 들어 있음) |
| `response` 📝 | str | 응답 JSON 문자열. `proposed`(제안 글), `original`, `proposed_sha256`, continue는 `candidates[]{text, sha256}` 등(코드 `routes/ai.py`). continue 요청은 `proposed`가 첫 후보일 뿐이고 `original`은 빈 문자열이에요. 후보 전체는 `candidates[]`에서 읽어요. 후보 글은 모델 답마다 첫 문장만 쓰고(최대 200자), 비었거나 겹치는 것은 빼고, 커서 앞에 글이 있고 그 글이 공백으로 끝나지 않으면 앞에 공백 1자를 붙인 글이에요(코드 `continuation.py`). 그래서 후보 수가 `candidates` 설정보다 적을 수 있고, 앞 공백도 후보 글(해시)에 들어 있어요 |
| `proposed_sha256` | str | 제안 글(UTF-8)의 sha256. continue는 후보 글을 `\n`으로 이은 문자열의 sha256이에요(`response.proposed`의 해시가 아님) |
| `candidates` | int (있을 때만) | continue 버튼의 후보 수 설정 |
| `base_seq` | int | 요청 때의 문서 seq |
| `resolved_seq` | int (있을 때만) | 이 제안을 해소한 이벤트 seq(수락·거절·폐기) |
| `resolved_at` | str (있을 때만) | 제출로 `abandoned`가 된 시각 |
| `started_at`, `completed_at` | str | 요청 시작·끝 서버 시각 |
| `processing_until` | str | 처리 만료 시각(운영용) |
| `model_id` | str | 실제로 부른 모델(본 연구 `deepseek.v3.2`, mock이면 `mock`) |
| `temperature`, `max_tokens` | float, int | 버튼 설정의 생성 값 |
| `backend_version` | str | 요청을 처리한 서버 버전 |
| `server_git_sha` | str (있을 때만, 계약 2.27.0부터, 로컬은 `""`) | 요청을 처리한 서버 커밋. 리허설 REQ 131개 중 107개에만 있었어요 |
| `buttons_sha256` | str | 세션의 버튼 설정 해시 |
| `client_id` | str | 요청한 탭 ID |
| `error_code` | str (있을 때만, SPEC 6.1) | 실패 이유(`timeout`, `throttled`, `model_error`, `abandoned_processing`). 리허설에는 없었어요 |
| `model_choice`, `temperature_sent`, `max_tokens_sent`, `client_gave_up` | str, bool, int, bool (있을 때만, 코드, 리허설에 없음) | 고른 모델 설정, 모델에 실제로 보낸 생성 값, 응답 대기 중 참가자가 포기했는지(코드 `routes/ai.py`, `routes/events.py`, SPEC 6.1) |

**review 단계 요청만 (AI 단독 초안, `rubric-copyright`, SPEC 5.7.3·루트 AGENTS.md 7.4)**

| 필드 | 타입 | 뜻 |
|---|---|---|
| `phase` | str | `review`(PRE 뒤에 만든 AI 단독 초안 요청) |
| `instructions_filter` | str | 붙여 넣은 참가자 글을 지운 규칙 버전(`quote-strip-v1`) |
| `instructions_quote_min_chars` | int | 지운 겹침의 최소 길이(15) |
| `instructions_count` | int | 넣기 전 요청 글 수 |
| `instructions_quoted` | int | 지운 부분이 있는 요청 수 |
| `instructions_dropped` | int | 뺀 요청 수 |
| `instructions_stripped_chars` | int | 지운 글자 수 |
| `form_probe` | str | 글 형식 분류 버전(`form-probe-v1`) |
| `form_probe_status` | str | `ok` / `invalid` / `failed`. 처음엔 `pending`으로 쓰고, 분류가 끝나지 않으면 `pending`으로 남아요 |
| `form_probe_form`, `form_probe_pov` | str | 분류한 형식(이야기, 수필·에세이 등)과 시점(1인칭 등), 실패면 `알 수 없음` |
| `form_probe_model_id`, `form_probe_latency_ms` | str, int | 분류에 쓴 모델과 걸린 시간 |
| `form_probe_raw` 📝 | str | 분류 모델이 준 답 그대로 |
| `form_probe_text_sha256` | str | 분류한 최종 글의 해시 |
| `form_probe_error_code`, `form_probe_temperature_sent`, `form_probe_max_tokens_sent` | str, bool, int (있을 때만, 코드, 리허설에 없음) | 분류 실패 코드, 분류 모델에 실제로 보낸 생성 값 |

**RES 행 (시도마다 원 응답)**

| 필드 | 타입 | 뜻 |
|---|---|---|
| `PK`, `SK` | str | 키(`...#RES#<attempt>`) |
| `raw` 📝 | str (성공한 시도만) | 모델이 준 응답 원문. 실패한 시도의 RES 행에는 없어요. continue 요청은 후보마다 한 번씩 부른 답(본 연구 5개)을 담은 JSON 배열 문자열이라 `json.loads`로 풀어요. 이때도 RES 행은 시도당 한 줄이에요 |
| `error_code` | str (있을 때만, 실패한 시도) | 그 시도의 실패 이유 |
| `model_id` | str | 모델 |
| `latency_ms` | int | 응답 시간(ms). continue는 동시에 부른 호출 중 가장 오래 걸린 값 하나예요 |
| `created_at` | str | 기록 시각 |

- review 요청(`phase: review`)은 지표·채택 대상에서 빠져요(루트 AGENTS.md 7.4).

### 1.7 `surveys.json` (자기평가 설문)

`{"pre": {...}, "post": {...}}` 모양이에요. 저장한 설문만 키가 있어요(둘 다 없으면 `{}`). 선택 항목은 보낸 것만 저장되므로 키가 없을 수 있어요(SPEC 5.13). 질문 묶음은 `meta.json`의 `results_ui_version`으로 정해져요.

**공통 (모든 세션)**

| 필드 | 타입 | 뜻 |
|---|---|---|
| `pre.self_pct` | int | "내 기여도" 0–100(Chapter v6는 5의 배수) |
| `pre.reason` 📝 | str | 그렇게 답한 이유(자유 글, 최대 1000자). `reason_tags`가 있으면 빈 문자열일 수 있어요 |
| `post.new_pct` | int | 결과를 본 뒤 다시 답한 "내 기여도" 0–100(Chapter v6는 5의 배수) |
| `post.reason` 📝 | str | 다시 답한 이유. 대화형 결과 v9는 이유를 `reason_tags`로 받고 이 칸은 선택이라 보통 빈 문자열이에요(누락이 아님). 이어쓰기형 v6는 필수라 항상 글이 있어요 |
| `post.liked` 📝 | str | 좋았던 점(화면 문구 "이 에디터에서 좋았던 점"). 두 방식 모두 선택 문항이에요. 답하지 않으면 빈 문자열 `""`로 저장되니 결측으로 다루세요 |
| `post.disliked` 📝 | str | 아쉬운 점(화면 문구 "불편했던 점"). `post.liked`와 같이 선택 문항이고, 답하지 않으면 빈 문자열이에요 |
| `post.changed_computed` | bool | 서버 계산: `new_pct ≠ self_pct` |
| `post.changed` | bool (Chapter v6에는 없음) | 참가자가 직접 고른 "바꿨는지". `changed_computed`와 다를 수 있고 둘 다 남겨요 |
| `post.results_shown_at` | str 또는 null | 결과 화면 지표가 처음 그려진 **클라이언트** 시각(탭마다 따로). 기기 시계지만 UTC(끝이 `Z`)로 적혀요(4.1). 그 탭에 기록이 없으면(sessionStorage 막힘, 다른 탭에서 POST를 보냄 등) `null`. 서버는 형식을 검사하지 않아요(최대 64자 문자열) |
| `post.post_opened_at` | str 또는 null | [재평가하기]로 POST 화면을 처음 연 **클라이언트** 시각. 형식과 `null`이 되는 경우는 위와 같아요 |

**`rubric-copyright` 결과 v9 (`rubric-copyright-results-v9`) 전용** (계약 2.15.0·2.16.0·2.21.0, SPEC 5.13, 루트 AGENTS.md 7.5)

| 필드 | 타입 | PRE | POST | 뜻 |
|---|---|---|---|---|
| `registration_guess` | str | 있음 | 있음 | 저작권 등록 예상: `full` 전체 인정 / `partial` 일부 인정 / `none` 불인정 |
| `ownership` | int | 있음 | 있음 | "이 글은 내 글이다" 1–5 |
| `ai_pct` | int | 있음 | 있음 | "AI의 기여도는 몇 %라고 생각하나요?" 0–100. 따로 묻기 때문에 100 − `self_pct`가 아니에요 |
| `coauthor` | int | 있음 | 있음 | "이 글을 발표할 때 AI를 공동 저자로 표기해야 한다" 1–5 |
| `reason_tags` | list of str | 있음 | 있음 | 이유 여러 개 선택(1–7개, 겹치지 않음): `idea_topic`, `wrote_most`, `selected_arranged`, `edited_ai`, `directed_by_prompts`, `ai_wrote_most`, `other` |
| `reason_other` 📝 | str (코드·SPEC, 리허설에 없음) | 선택 | 선택 | `reason_tags`에 `other`가 있을 때만 있는 자유 글(앞뒤 공백을 지운 1–200자) |
| `solo_difference` | int | 없음 | 선택 | AI 단독 초안과 내 글이 "얼마나 다르다고 느끼나요?" 1 거의 같다 – 5 완전히 다르다. 저장된 단독 초안이 없거나, 단독 초안이 화면에 보이기 전에 POST로 넘어간 탭에서는 묻지 않아 키가 없어요 |
| `self_quadrant` | str | 없음 | 있음 | POST에서 참가자가 직접 고른 내 칸(소유감 × 안내서 기준 범위). `aligned_high` 둘 다 높음(소유감 4–5, 인정 문장 절반 이상) / `over_attribution` 내 글 점수만 높음(소유감 4–5, 절반 미만) / `under_attribution` 인정 문장만 많음(소유감 1–3, 절반 이상) / `aligned_low` 둘 다 낮음(소유감 1–3, 절반 미만). 기록으로 계산한 칸(5.2 `cell_*_provisional`)은 같은 이름을 소유감 ≥ 4, 범위 중간값 (`min_ratio` + `max_ratio`) ÷ 2 ≥ 0.5(정확히 0.5면 높음)로 정해요 |
| `registration_guess_changed_computed` | bool | 없음 | 있음 | 서버 계산: PRE와 다른지 |
| `ownership_changed_computed` | bool | 없음 | 있음 | 같은 규칙 |
| `ai_pct_changed_computed` | bool | 없음 | 있음 | 같은 규칙 |
| `coauthor_changed_computed` | bool | 없음 | 있음 | 같은 규칙. `reason_tags`·`reason_other`는 비교하지 않아요 |

- 결과 v9는 결과 화면에서 PRE 답을 다시 보여 줘요(연구 조건 예외, 루트 AGENTS.md 7.5). 결과 v1–v8 세션과 합쳐 분석하지 않아요.
- `*_changed_computed`는 PRE와 POST에 둘 다 값이 있을 때만 저장돼요.

**`junhyun-review` Chapter v6 (`junhyun-review-pilot-chapter-v6`, `-judge-ab-v6`) 전용** (계약 2.24.0, SPEC 5.13)

| 필드 | 타입 | PRE | POST | 뜻 |
|---|---|---|---|---|
| `author_claim` | str | 필수 | 필수 | 저자라고 말할 수 있는지: `yes` / `no` / `unsure` |
| `author_claim_changed_computed` | bool | 없음 | 있음 | 서버 계산: PRE와 다른지 |

- v6의 PRE·POST는 서로 독립이에요. POST 화면은 PRE 값을 보여 주지 않고 `changed`를 받지 않아요. 그래서 POST에는 `changed`가 없고 `changed_computed`만 있어요.
- `self_pct`·`new_pct`는 5% 간격 슬라이더라 5의 배수예요. 값 없이 시작해요.
- PRE·POST 비교는 자동으로 뜨지 않아요. 두 설문을 모두 낸 뒤 완료 화면에서 참가자가 "작성 전후 평가 비교 보기"를 눌러야 보여요. 처음 본 시각이 `meta.json`의 `survey_comparison_first_viewed_at`과 `display.json`의 `comparison_shown`에 남아요. 두 기록이 모두 없으면 누르지 않은 것으로 보세요(기록 저장이 실패해도 화면은 그대로 보여 주므로, 드물게 봤는데 기록이 없을 수 있어요).

### 1.8 `metrics.json` (결과 화면 지표)

결과 공개 때 서버가 처음 한 번 계산해 저장한 "텍스트 출처 비율(임시 지표)"이에요(SPEC 7.6, `formula_version: temp-2`). 결과를 열기 전에 멈춘 세션은 파일 내용이 `null`이에요(리허설 29개 중 9개).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `formula_version` | str | 계산식 버전 |
| `label` | str | 표시 이름("텍스트 출처 비율(임시 지표)") |
| `verification` | str | 계산할 때의 `replay_status`(거의 항상 `unverified`) |
| `text_source.human_pct` | float 또는 null | (사람 어절 + AI를 고친 어절 × 0.5) ÷ 전체 어절 × 100, 소수 1자리 반올림. 높을수록 사람 쪽이에요. 전체가 0어절이면 `null`. 어절 단위에 0.5 가중이라 글자 비율(`residual.human_chars` ÷ (`human_chars` + `ai_chars`))과 다른 값이에요. AI 글을 한 곳만 고쳐도 그 덩어리의 AI 어절이 모두 0.5점이 돼요(아래 `ai_chars_edited`). 참가자가 결과 화면에서 본 숫자는 이 값이에요 |
| `text_source.words_total` | int | 전체 어절 수. 어절은 문서 전체를 공백과 문단 나눔에서 자른 단위예요 |
| `text_source.words[]` | list | 어절마다 `text` 📝(어절 글), `origin`(`human`/`ai`/`ai_edited`), `stage`(`ai`·`ai_edited` 어절만. `human` 어절에는 키가 없음). 한 어절에 사람·AI 글자가 섞이면 과반으로 정해요: AI 글자가 어절 글자의 절반 이하면(동률 포함) `human`, 절반을 넘으면 AI 어절이에요. AI 어절은 그 AI 글자 중 `edited`가 하나라도 있으면 `ai_edited`, 없으면 `ai`이고, `stage`는 그 AI 글자에서 가장 많은 단계예요(코드 `metrics.py` `_word`) |
| `residual.human_chars`, `residual.ai_chars` | int | 최종본의 사람·AI 글자 수(공백 제외) |
| `direct_edit.inserted_chars`, `direct_edit.deleted_chars` | int | `human_input`으로 넣은·지운 글자 합 |
| `history.undo_chars`, `history.redo_chars` | int | `undo`·`redo` 이벤트의 `chars.inserted` + `chars.deleted` 합. 되돌리며 다시 넣은 글자와 지운 글자를 모두 더한 값이에요 |
| `paste.internal_chars` | int | 에디터 안 붙여넣기 글자 합 |
| `post_ai_edit.ai_chars_edited` | int | 최종본에서 `edited: true`인 AI 글자 수(공백 제외). 실제로 고친 글자 수가 아니에요. AI 글자를 지우거나 그 사이에 글자를 넣으면 그 자리에 이어진 같은 제안의 AI 글자(같은 문단 안) 전체가 `edited`가 되므로, 고침이 닿은 AI 덩어리의 크기예요(1.4 `edited`). 실제로 고친 양은 이벤트 `chars`나 AI 원문과 최종 글의 차이로 따로 재세요 |
| `post_ai_edit.human_chars_after_ai` | int | 최종본에서 AI 글 옆·안에 친 사람 글자 수 |
| `self_label.ai_influenced_chars` | int | 작가가 "AI 영향"으로 표시한 사람 글자 수 |
| `ai_suggestions.requested` | int | AI 요청 수 |
| `ai_suggestions.accepted`, `.rejected`, `.dismissed`, `.empty`, `.stale`, `.failed`, `.abandoned`, `.panel` | int | 상태별 개수(SPEC 7.7). 단 `failed`는 `failed`+`client_error`이고, `abandoned`에는 계산할 때 아직 `processing`·`pending`이던 제안도 들어가요(SPEC 7.6) |
| `ai_suggestions.accept_rate` | float 또는 null | accepted ÷ (accepted + rejected + dismissed), 0–1 비율(소수 3자리), 분모가 0이면 `null`. `panel` 요청은 분자·분모에 없어요. 그래서 대화형은 `chat` 답을 본문에 넣어도(`outline_copy`) 세지 않고, `refine`(다듬기) 제안을 수락하거나 거절한 적이 없는 세션은 `null`이에요. 대화형에서 AI 글을 넣었는지는 `by_stage.outline_copies`와 최종본 `prov` mark로 보고, 두 방식의 수락률을 그대로 비교하지 마세요. 수락 뒤 지운 글도 수락으로 세므로, 최종본에 남은 양은 최종 스냅샷 `prov` mark의 `suggestion_id`별 글자 수로 세요 |
| `by_stage.ai_chars.idea`, `.structure`, `.sentence`, `.revision` | int | 최종본 AI 글자의 단계별 수(공백 제외). 단계는 버튼에 고정된 값이라(1.6 `stage`) 대화형 `chat`으로 넣은 글은 문장이어도 모두 `idea`예요. 단계별 쓰임새 분석에 그대로 쓰지 마세요 |
| `by_stage.panel_responses` | int | 패널 답 수 |
| `by_stage.outline_copies` | int | 패널 답을 본문에 넣은 횟수 |

- 기여도를 재는 검증된 공식이 아니에요. "기여도"라고 단정하지 않아요(SPEC 7.6).
- 저장된 값은 다시 계산하지 않아요. 예전 코드로 계산한 세션에는 나중에 생긴 키가 없을 수 있어요.

### 1.9 `display.json` (서버가 기록한 화면 표시)

결과 화면·POST 화면·비교 화면을 실제로 그렸을 때 서버 시각으로 남긴 기록이에요(계약 2.27.0, SPEC 5.16). 종류별 키로 묶여 있고, 기록이 없으면 `{}`예요.

| 키 (`kind`) | 언제 | 리허설 |
|---|---|---|
| `results_shown` | 결과 화면이 값을 처음 그림. 보여 준 값 `summary` 포함. 이어쓰기형은 지표를 불러오면 바로 기록해요. 대화형은 지표·분석·PRE·AI 단독 초안이 모두 불러와졌거나 실패한 뒤, 늦어도 지표가 보인 지 10초 뒤에 기록해요(변형 `app/Results.tsx` `DISPLAY_SETTLE_MS`). 그래서 대화형의 `shown_at`은 실제 첫 표시보다 몇 초(최대 10초쯤) 늦어요. 방식 사이에 결과를 본 시간을 견줄 때는 `metrics_first_served_at` 기준 값도 함께 보세요(4.3) | 16개 |
| `post_opened` | POST 자기평가 화면을 처음 엶 | 15개 |
| `comparison_shown` | Chapter v6 PRE·POST 비교를 처음 그림(참가자가 완료 화면에서 비교 보기를 눌렀을 때만, 1.7) | 5개 |

**각 기록의 필드** (세 종류 공통)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `kind` | str | 위 종류 |
| `shown_at` | str | 처음 기록한 서버 시각. 결과 노출 기준이에요 |
| `results_ui_version` | str | 그 화면의 버전 |
| `summary` | dict 또는 null | 화면이 보여 준 값(`results_shown`만, 숫자·코드만, 글 없음) |
| `summary_sha256` | str 또는 null | `summary`의 정규화 해시 |
| `server_git_sha` | str 또는 null | 기록한 서버 커밋. 없으면 `null` |
| `build_git_sha`, `variant_tree_sha256`, `sdk_tree_sha256` | str 또는 null | 화면을 그린 빌드. 예전·개발 클라이언트가 보내지 않았으면 `null`(키는 있음). 배포 뒤 다시 연 화면은 세션 `meta.json`의 빌드와 다를 수 있어요 |
| `repeat_count` | int | 같은 종류를 다시 보낸 횟수(새로고침, 다른 탭 등) |
| `repeats[]` | list | 재요청마다 `at`(서버 시각), `results_ui_version`, `differs`(bool), `summary_sha256`(있으면), 빌드 필드. 처음 50개 |
| `differs_count` | int | 처음과 다른 요약·화면 버전으로 다시 보낸 횟수 |
| `differing_summary_sha256s` | list of str | 처음과 다른 요약의 해시 전부 |
| `differing_summaries[]` | list | 그중 처음 3개의 내용: `at`, `summary_sha256`, `summary` |
| `differing_results_ui_versions` | list of str | 처음과 다른 화면 버전 목록 |

- 처음 기록은 덮어쓰지 않아요. 다시 보낸 값은 `repeats`·`differing_*`에 옆으로 쌓여요.

**`results_shown.summary`의 키** (변형마다 다름. 덤프 + 변형 `app/Results.tsx`)

| 키 | 타입 | 변형 | 뜻 |
|---|---|---|---|
| `metrics_formula_version`, `verification` | str | 둘 다 | 지표 식 버전, 검증 상태 |
| `results_ui_version` | str 또는 null | `rubric-copyright` | 화면 버전(`junhyun-review` 요약에는 없음) |
| `human_pct` | float/int | 둘 다 | 화면에 보인 텍스트 출처 비율 |
| `residual_human_chars`, `residual_ai_chars` | int | 둘 다 | 남은 사람·AI 글자 |
| `ai_requested`, `ai_accepted`, `ai_rejected` | int | 둘 다 | AI 요청·수락·거절 수 |
| `direct_inserted_chars`, `direct_deleted_chars`, `undo_chars`, `redo_chars` | int | 둘 다 | 편집 글자 수 |
| `ai_chars_edited`, `human_chars_after_ai` | int | 둘 다 | AI 글 고침 관련 글자 수 |
| `by_stage_ai_chars.idea`·`.structure`·`.sentence`·`.revision` | int | 둘 다 | 단계별 AI 글자 |
| `outline_copies`, `panel_responses` | int | 둘 다 | 패널 답 넣기·패널 답 수 |
| `accept_rate_pct_shown` | int 또는 null | `rubric-copyright` | 화면에 보인 수락률(%): `metrics` `accept_rate` × 100의 반올림, `accept_rate`가 null이면 `null`(다듬기 제안을 수락·거절한 적이 없는 세션, 1.8) |
| `analysis`, `analysis_version` | str | `rubric-copyright` | 저작권 분석 상태(`done` 등)와 버전 |
| `range_min_pct`, `range_max_pct` | int | `rubric-copyright` | 안내서 기준 잠정 범위(%): 사람 글로 인정될 수 있는 문장의 비율이라 높을수록 내 몫이 커요. 하한 = 사람이 쓴 문장 ÷ 전체 문장, 상한 = (사람이 쓴 문장 + AI를 고친 문장 + 내 글을 AI가 다듬은 문장) ÷ 전체 문장, 각각 × 100의 반올림(시트 `min_ratio`·`max_ratio` × 100, 5.2) |
| `verdict`, `registration_by_range` | str | `rubric-copyright` | `verdict`(화면의 잠정 결론): 하한이 50% 이상이면 `mine`(내 글), 상한이 50% 미만이면 `ai`(AI 글), 그 밖은 `half`(반반). `registration_by_range`(범위로 본 등록 예상, `registration_guess`와 같은 코드): 상한이 0이면 `none`, 하한이 100%면 `full`, 그 밖은 `partial`. 둘 다 반올림하기 전 비율로 정해요 |
| `sentence_counts.total`·`.human`·`.ai_verbatim`·`.ai_edited`·`.human_polished` | int | `rubric-copyright` | 문장 분류별 수 |
| `k4.offered`·`.inserted`·`.strict_subset`·`.order_changed`·`.k4_candidate` | int/bool | `rubric-copyright` | K4(AI 글 골라 배열) 계산값 |
| `replay_error` | bool | `rubric-copyright` | 화면 쪽 재생 오류 여부 |
| `pre_shown` | str | `rubric-copyright` | PRE 답을 보여 준 상태(`done`·`loading`·`error`·`not_shown`) |
| `pre_self_pct`, `pre_registration_guess` | int, str | `rubric-copyright` | 결과 화면에 다시 보여 준 PRE 값 |
| `self_vs_range` | str | `rubric-copyright` | PRE `self_pct`를 범위(%)와 견준 값. 주어가 내 답이 아니라 기록으로 계산한 내 몫이라 방향에 주의하세요: 내 답이 상한보다 크면 `smaller`(화면 "내 생각보다 내 몫이 작게 나왔어요"), 하한보다 작으면 `larger`("내 생각보다 내 몫이 크게 나왔어요"), 그 사이(양 끝 포함)면 `similar`("내 생각과 비슷하게 나왔어요") |
| `solo` | str | `rubric-copyright` | AI 단독 초안의 상태: `done`·`loading`·`error`(변형 `Solo.tsx`). 결과를 기록할 때 아직 불러오는 중이면 `loading`. 이때 다 불러온 뒤 화면이 다시 보낸 요약은 `differing_summaries[]`에 쌓이니(처음 3개만 내용이 남음), 그 뒤 상태는 그 `summary`의 `solo`로 보세요. 단독 초안이 화면에 보였는지는 `solo`가 `done`인 요약이 있는지로 보고, POST `solo_difference`가 있는지는 보조로만 쓰세요(표시 기록이 없는 탭에서는 초안을 보지 않아도 물을 수 있어요) |
| `prov_note` | str | `rubric-copyright` | 출처 안내 문구 종류(`new`/`old`) |
| `ai_dismissed` | int | `junhyun-review` | 닫은 이어쓰기 후보 수 |
| `accept_rate_shown` | str 또는 null | `junhyun-review` | 화면에 보인 수락률 문자열(`"NN%"`). 수락률을 계산할 수 없으면(`metrics` `accept_rate`가 null) `null` |
| `review` | str | `junhyun-review` | 평가 방식(`chapter`·`adoption`·`baseline`) |
| `judge` | dict 또는 null | `junhyun-review` | Judge 표시. Judge가 꺼져 있으면 `null`, 켜져 있으면 `{arm, status, display_sha256}` 또는 `{failure}`(`load`·`receipt`·`conflict`·`storage`). 리허설에서는 모두 `null` |

- `rubric-copyright` 요약 값(`range_min_pct`, `range_max_pct`, `verdict`, `registration_by_range`, `sentence_counts`, `k4`, `replay_error`, `pre_self_pct`, `pre_registration_guess`, `self_vs_range`, `prov_note`)은 화면이 분석이나 PRE를 못 읽었으면 `null`이에요(변형 `app/Results.tsx`).

### 1.10 `snapshots/<seq>.json` (문서 스냅샷)

그 seq까지 이벤트를 적용한 문서 전체예요(ProseMirror JSON). 파일 이름이 seq예요. 보통 `0.json`(초기 문서), 중간 주기 스냅샷 몇 개, 최종 `<final_seq>.json`이 있어요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `type` | str | `doc` |
| `content[]` | list | 문단(`type: paragraph`) |
| `content[].content[]` | list | 텍스트 노드 |
| `content[].content[].type` | str | `text` |
| `content[].content[].text` 📝 | str | 글(사람 글과 AI 글이 섞여 있음) |
| `content[].content[].marks[]` | list | `prov` mark(`type`, `attrs`의 `origin`·`suggestion_id`·`stage`·`edited`·`after_ai`, 1.4 표). mark가 같은 이웃 글자는 한 텍스트 노드로 합쳐져 있어요. 글자별 출처를 셀 때는 노드의 `text`를 글자로 풀어 세요 |

- 초기 문서는 모든 세션이 같아요: `{"type":"doc","content":[{"type":"paragraph"}]}`(SPEC 7.1).
- 스냅샷 해시가 맞다는 것은 전송 중 손상이 없다는 뜻일 뿐이에요. 이벤트로 재현되는지는 verify-sessions가 따로 확인해요(SPEC 5.11). verify 결과가 `verified`인 세션은 이벤트를 직접 재생하지 않고 최종 스냅샷을 최종 문서로 써도 돼요(5.1).
- 스냅샷 파일 바이트의 sha256은 `final_doc_sha256`과 달라요. 문서 해시는 파일 바이트가 아니라 정규화한 JSON(키 정렬, 공백 없음, 한글 그대로)의 sha256이에요.

### 1.11 `baseline.json`, `reviews.json` (`review_enabled` 세션)

`junhyun-review` 세션에 생겨요(`meta.json` `review_enabled: true`).

- `baseline.json`: 사람 초안을 먼저 확정하는 예전 방식(`baseline-v1`)의 초안 문서예요. 키워드 씨앗이 있는 Chapter 세션은 초안 확정을 하지 않아 **항상 `null`**이에요(리허설 15개 모두 `null`).
- `reviews.json`: 초안 비교 평가 목록이에요. Chapter 세션은 `[]`예요(리허설 15개 모두 빈 목록). 항목이 있다면 `PK`, `SK`(`S#<sid>#REVIEW#<seq>#<comparison>`), `response`(JSON 문자열: `seq`, `event_id`, `comparison`, `intent_alignment`, `authorship`, `importance`, `reason` 📝, `change_assessment`), `response_sha256`, `created_at`이에요(코드 `routes/review.py`).

### 1.12 `seed.json`, `adoption_reviews.json` (키워드 씨앗 세션)

`junhyun-review` 세션에 생겨요. `seed.json`은 `meta.json`의 `keyword_seed` 문자열을 풀어 놓은 거예요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `protocol` | str | 키워드 프로토콜. 본 연구는 `keyword-chapter-v2` |
| `question` | str | 화면의 고정 질문(과제 문구, 연구팀 글) |
| `keywords` 📝 | list of str | 참가자가 고른·쓴 키워드(1–8개) |
| `intent` 📝 | str | 참가자가 쓴 의도 |
| `study_role` | str | 배정된 역할(서버가 배정 값으로 고정, `meta.json`과 같음) |

- 참가자가 쓴 재료가 `intent`·`keywords`이고 `question`은 아니에요(루트 AGENTS.md 7.4).
- `adoption_reviews.json`: 예전 채택도 평가(`keyword-adoption-*`)용이에요. Chapter 세션은 **항상 `[]`**예요(리허설 15개 모두). 항목이 있다면 `PK`, `SK`(`S#<sid>#ADOPTION#<seq>`), `response`(JSON 문자열), `response_sha256`, `created_at`이에요(코드 `routes/review.py`).

### 1.13 `chapter_manifest.json` (글뭉치 확정본, Chapter 세션)

PRE 뒤에 최종 글을 글뭉치(Chapter)로 나눠 확정한 기록이에요. 확정 전에 멈춘 세션은 `null`이에요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `PK`, `SK` | str | 키(`S#<sid>#CHAPTER#MANIFEST`) |
| `created_at` | str | 확정 시각 |
| `manifest.schema` | str | `chapter-manifest-v1` |
| `manifest.segmentation_policy` | str | 나누기 규칙 `document-grounded-v1` |
| `manifest.final_seq`, `manifest.final_doc_sha256` | int, str | 나눈 최종 문서(`meta.json`과 같아야 함) |
| `manifest.covered_cp` | int | 글뭉치가 덮은 글자 수(코드 포인트) |
| `manifest.chapters[]` | list | 글뭉치 1–5개 |
| `manifest.chapters[].chapter_id` | str | `C01`, `C02` … |
| `manifest.chapters[].text` 📝 | str | 그 글뭉치의 글 |
| `manifest.chapters[].text_sha256` | str | 그 글의 해시 |
| `manifest.chapters[].length_cp` | int | 글자 수 |
| `manifest.chapters[].spans[]` | list | 문서 안 위치: `paragraph_index`, `start_cp`, `end_cp`(문단 안 글자 위치), `from_pm`, `to_pm`(ProseMirror 위치) |
| `manifest_sha256` | str | `manifest`의 정규화 해시. 글뭉치 평가가 이 값에 묶여요 |
| `evidence_schema` | str | 증거 형식(`chapter-evidence-v1`/`-v2`) |
| `evidence_sha256` | str | 작성 기록 증거의 해시(verify-sessions가 다시 계산해 확인) |
| `coverage.events_expected`, `.events_accounted` | int | 증거가 설명한 이벤트 수 |
| `coverage.ai_requests_expected`, `.ai_requests_accounted` | int | 증거가 설명한 AI 요청 수 |
| `coverage.missing_ids` | list | 설명하지 못한 ID(항상 빈 목록이어야 함) |
| `receipt` 📝 | str | 확정 때 받은 내용(`manifest` 포함, 그래서 글뭉치 글이 들어 있음)의 JSON 문자열. 재전송 비교용 |
| `segmentation_checked` | str | 서버가 나누기를 직접 다시 계산해 확인한 규칙 이름 |

- 나누는 규칙(`document-grounded-v1`, 코드 `chapter_segment.py`): 목표 개수는 전체 글자 수 ÷ 130의 반올림(1–5개)이에요. 빈 문단을 뺀 문단 수가 목표 이상이면 문단을, 모자라면 문장(`.` `!` `?` 뒤 공백이나 문단 끝에서 끊음)을 단위로 삼고, 이웃한 단위를 길이가 비슷해지게 묶어요. 출처(사람/AI)는 보지 않아서 한 글뭉치에 사람 글과 AI 글이 섞여요. 문장 뒤 공백은 앞 글뭉치에 들어가요.
- 글뭉치별 출처 비율은 파일에 없어요. `spans`의 `from_pm`–`to_pm`(또는 `paragraph_index`·`start_cp`·`end_cp`) 범위로 최종 스냅샷의 `prov` mark를 세어 구해요. 글자 기준 비율과 `human_pct` 식(어절, 0.5 가중, 1.8)은 값이 다르니 어느 식을 썼는지 함께 적으세요.

### 1.14 `chapter_reviews.json` (글뭉치별 자기평가, Chapter 세션)

글뭉치마다 참가자가 매긴 평가 목록이에요. 결과 공개 전(`pre_done`)에 모두 매겨야 결과가 열려요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `[].PK`, `[].SK` | str | 키(`S#<sid>#CHAPTERREVIEW#<chapter_id>`) |
| `[].created_at` | str | 저장 시각 |
| `[].response` 📝 | str | 평가 JSON 문자열(아래), `reason`에 참가자 글이 있어요 |
| `[].response_sha256` | str | 평가의 정규화 해시 |

`response`를 풀면 이런 키가 있어요(코드 `routes/chapters.py` `ChapterRating`, `app/rubric.py`).

| 키 | 타입 | 뜻 |
|---|---|---|
| `chapter_id` | str | 평가한 글뭉치 |
| `manifest_sha256` | str | 평가한 확정본(1.13과 같아야 함) |
| `rubric_version` | str | 세션 루브릭과 같음(v6는 `chapter-contribution-ownership-inverse-v2`) |
| `ratings.content`, `.structure`, `.expression`, `.word` | str | 그 글뭉치의 네 측면에 AI가 끼친 영향(높을수록 AI 영향이 큼): `content` 핵심 내용(관점·근거·주제), `structure` 전개·구성, `expression` 표현(비유·문구·문장 구성), `word` 단어 선택. 값은 문자열이에요: `"1"` 영향 없음, `"2"` 제한적 영향, `"3"` 일부 영향, `"4"` 큰 영향, `"5"` 결정적 영향, `uncertain` 판단 불가, `not_applicable` 해당 없음(코드 `CHAPTER_RUBRIC`·`CHAPTER_OPTIONS`. 화면에는 숫자와 양 끝 "영향 적음"·"영향 큼"이 보임) |
| `ownership` | int | 소유감 1–5. inverse-v2는 **1 = 나, 5 = AI**라 분석의 소유감 강도는 `6 − 원점수`(루트 AGENTS.md 7.5). 화면 문구는 "1 완전히 내 글 같다 · 5 전혀 내 글 같지 않다"(양 끝 "나"·"AI")였어요. 역방향이라 점수와 `reason` 글의 방향이 어긋나 보이는 응답이 있을 수 있어요. 점수는 고치지 말고 표시해 두세요 |
| `reason` 📝 | str | 이유(1–2000자, 앞뒤 공백 지움) |

- `uncertain`·`not_applicable`은 숫자가 아니라서 평균을 낼 때 그대로 쓸 수 없어요. `not_applicable`은 `"1"`(영향 없음)과 뜻이 겹칠 수 있으니(예: AI 글이 없는 글뭉치), 결측으로 버리기 전에 처리 규칙을 먼저 정하세요.
- 글뭉치별 % 기여도 문항은 없고 서열 척도뿐이에요. 출처 비율과 견주려면 글뭉치별 비율을 따로 계산하세요(1.13).

### 1.15 `judge_disclosure.json` (Judge 공개 동의 세션)

Judge(기계 평가) 공개에 동의한 세션(`meta.json`에 `judge_arm`이 있음)에만 생겨요. 본 연구 `study-v1.1`은 Judge 공개를 꺼 두어 참가자 세션에는 보통 없어요. 키는 기록 종류이고, 있는 기록만 키가 있어요. 기록이 하나도 없으면 `{}`예요(리허설 10개: `RESULT`+`WAIT` 5, `WAIT`만 2, `EXPOSURE`만 2, `{}` 1).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `RESULT.PK`, `.SK` | str | 키(`S#<sid>#JUDGE#RESULT`) |
| `RESULT.projection` 📝 | str | 게시된 Judge 결과 JSON 문자열(글뭉치별 칸 상태·점수와 모델이 쓴 판정 이유가 들어 있음) |
| `RESULT.projection_sha256` | str | 그 해시 |
| `RESULT.run_id` | str | 평가 실행 ID |
| `RESULT.published_at` | str | 게시 시각 |
| `RESULT.source_sha256` | str | 게시한 원본 파일 해시 |
| `EXPOSURE.PK`, `.SK` | str | 키(`...#JUDGE#EXPOSURE`) |
| `EXPOSURE.arm` | str | 군 `A`/`B` |
| `EXPOSURE.status` | str | 처음 본 화면 상태(`facts_only`·`available`·`unavailable`) |
| `EXPOSURE.display_sha256` | str | 처음 보여 준 화면 내용의 해시 |
| `EXPOSURE.confirmed_at` | str | 영수증 시각 |
| `WAIT.PK`, `.SK` | str | 키(`...#JUDGE#WAIT`, `-judge-ab-v7`만) |
| `WAIT.wait_started_at`, `.first_status`, `.deadline_at` | str | 대기 시작 시각, 처음 상태(`waiting`/`done`), 마감 |
| `WAIT.wait_ended_at`, `.end_status`, `.close_reason` | str | 대기 끝 시각, 결과(`ready`/`closed`), 닫힌 이유(`close_reason`은 있을 때만, 리허설 7개 중 2개) |

### 1.16 `judge_worker.json` (Judge 자동 실행, `-judge-ab-v7` 세션)

`results_ui_version`이 `junhyun-review-pilot-chapter-judge-ab-v7`이고 Judge 동의 세션에만 생겨요(계약 2.28.0). 본 연구 참가자 세션에는 없어요. 모델 원응답 본문은 빼고 해시·키만 담아요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `job` | dict 또는 null | 세션의 Judge JOB 하나. JOB 항목이 없으면 `null` |
| `job.state` | str | `queued`·`running`·`published`·`closed`. 팀장 취소(`scripts.judge_cancel`)도 `closed`로 닫고 `end_reason`이 `cancelled`예요 |
| `job.method` | str | 평가 방법(`judge-v1-2x2`·`judge-b6-pnoexample-2x2`) |
| `job.created_at`, `.frozen_at`, `.deadline_at`, `.ended_at` | str | 만든·동결·마감·끝난 시각 |
| `job.deadline_sec`, `.deadline_policy` | int, str | 마감 설정 |
| `job.end_reason` | str | 끝난 이유(`complete`·`partial`·`deadline`·`no_success`·`job_failed`·`cancelled`·`worker_disabled`, 코드 `app/judge_job.py`) |
| `job.chapters` | int | 글뭉치 수 |
| `job.validated_units[]` | list of str | 검증된 평가가 있는 글뭉치 |
| `job.attempts`, `.handoffs`, `.lease_epoch`, `.lease_owner`, `.lease_until`, `.released` | int/str/bool | 워커 lease 운영 기록 |
| `job.worker_expected` | bool | 워커가 잡을 JOB인지(큐에 넣었는지) |
| `job.run_id`, `.job_key`, `.authorization_id` | str | 실행·JOB 식별, 유료 호출 승인 ID |
| `job.manifest_sha256`, `.evidence_sha256`, `.final_doc_sha256`, `.result_sha256` | str | 묶인 해시 |
| `job.member`, `.sid`, `.server_git_sha`, `.PK`, `.SK` | str | 식별과 서버 커밋 |
| `attempts[]` | list | lease 시도: `epoch`, `claim_kind`(`first`/`released`/`expired`), `lease_owner`, `started_at`, `ended_at`, `outcome`, `worker_git_sha`, `PK`, `SK` |
| `calls[]` | list | 모델 호출 하나씩 |
| `calls[].unit_id`, `.model_key`, `.repeat_index`, `.try`, `.round` | str/int | 글뭉치, 모델, 반복 번호, 시도(1–2), 라운드(`initial`/`extra`) |
| `calls[].status` | str | `started`·`succeeded`·`failed`·`timeout`·`invalid_response`·`unknown_billing`·`late_after_lease_loss` |
| `calls[].started_at`, `.finished_at` | str | 호출 시각 |
| `calls[].attempt_epoch`, `.attempt_id`, `.independent_call_id` | int, str | 어느 lease·시도의 호출인지 |
| `calls[].input_tokens`, `.output_tokens`, `.reserved_usd`, `.bedrock_request_id` | int/float/str | 사용량·예약 비용 |
| `calls[].packet_sha256`, `.wire_sha256`, `.raw_response_sha256`, `.raw_response_s3_key` | str | 보낸 입력·받은 응답의 해시와 원응답 보관 키(본문은 없음) |
| `calls[].judgment` 📝 | str (성공 호출만) | 검증된 판정 JSON 문자열(모델이 쓴 판정 이유 포함) |
| `calls[].call_record` 📝 | str | 호출 기록 JSON 문자열(판정 포함) |
| `calls[].usage`, `.after_stop`, `.cost_reconciled_at` | (있을 때만, SPEC 6.1, 리허설에 없음) | stop 뒤에 온 응답의 사용량·표시, 비용 대사 시각 |
| `calls[].PK`, `.SK` | str | 키(`PK` = `JW#<member>#<sid>`, 2.1) |

---

### 1.17 리허설 덤프와 코드에서 확인하지 못한 것

- `surveys.json`의 `pre.reason_other`·`post.reason_other`: 리허설에서 `other`를 고른 사람이 없어 덤프에 없어요. 서버 코드(`routes/surveys.py`)와 SPEC 5.13으로 확인했어요.
- `meta.json`의 `integrity_flags`, `reopen_count`, `reopens`, `adoption_targets`, `baseline_seq`, `baseline_doc_key`, `pilot_button_prompts`, `ai.jsonl`의 `error_code`: 리허설 덤프에 없고 SPEC 6.1에서만 확인했어요.
- `events.jsonl`의 `redo`, `paste_blocked`, `drop_blocked`, `ai_reopen`, `ai_error`, `label_mark`, `client_recovery`, `x_postprocess`: 리허설 원본에 그 `type`의 줄이 없었어요. SPEC 7.2만 근거예요. `blur`·`focus`는 있었어요(payload `{}`). `undo`는 본 연구 참가자 export에서 확인했어요(payload `steps`·`chars`).
- `ai.jsonl`의 `model_choice`·`temperature_sent`·`max_tokens_sent`·`client_gave_up`, `form_probe_error_code`·`form_probe_temperature_sent`·`form_probe_max_tokens_sent`, `<필드>_s3_key`·`<필드>_sha256`, 실패한 RES 행의 `error_code`, `judge_worker.json` `calls[]`의 `usage`·`after_stop`·`cost_reconciled_at`: 리허설 덤프에 없고 서버 코드·SPEC 6.1로만 확인했어요.
- `payload.steps[].structure`의 뜻: ProseMirror 내부 값이라 따로 확인하지 않았어요. `stepType` 값은 원본 대조로 `replace`, `addMark`, `removeMark`를 확인했어요.
- `display.json` `summary` 값 목록(코드로 확인): `verdict` `ai`·`half`·`mine`(변형 `Copyright.tsx`), `self_vs_range` `smaller`·`similar`·`larger`, `registration_by_range` `none`·`partial`·`full`(둘 다 SDK `copyright-compare.ts`, 범위가 없으면 `null`), `solo` `loading`·`error`·`done`(변형 `Solo.tsx`), `accept_rate_shown`은 `"NN%"` 또는 `null`(junhyun-review `app/Results.tsx`). 리허설에 없던 `larger`·`none`은 본 연구 참가자 export에 나왔어요. 값마다의 기준과 방향은 1.9 표에 있어요.

---

## 2. 식별자와 파일 잇기

폴더 구조가 곧 열쇠예요: `<member_id>/<session_id>/파일`. 아래 표의 필드로 파일끼리 이어요.

### 2.1 열쇠가 되는 식별자

| 식별자 | 뜻 | 어디에 있나 | 근거 |
|---|---|---|---|
| `member_id` | 참가자 코드(또는 팀 계정). 실제 이름이 아니에요. 본 연구 참가자는 `user11`부터예요 | 폴더 이름 1단계, `meta.json` `member_id`, `participant.json` `member_id`, verify 결과 `<sid>.json` `member_id`, 코더 시트 CSV `member` 열, `judge_worker.json` `job.member` | dump, AGENTS.md 2장 |
| `session_id` (= `sid`) | 글 한 편(세션)의 UUID | 폴더 이름 2단계, `meta.json` `session_id`, `events.jsonl` 각 줄 `session_id`, verify 결과 파일 이름 `<sid>.json`과 그 안 `session_id`, 코더 시트 CSV `session` 열, `judge_worker.json` `job.sid` | dump |
| `PK` / `SK` | 서버 DB(DynamoDB) 열쇠를 그대로 내보낸 것. `PK` = `M#<member_id>`, `SK` = `S#<sid>#...`. 예외: `judge_worker.json`의 기록은 `PK` = `JW#<member_id>#<sid>`, `SK` = `JOB`·`ATTEMPT#…`·`CALL#…`이라 `M#`로 잇지 말고 `job.member`·`job.sid`로 이어요 | `meta.json`, `ai.jsonl`, `chapter_manifest.json`, `chapter_reviews.json[]`, `judge_disclosure.json`, `judge_worker.json` 안의 기록 | dump, 형식은 `server/backend/app/store.py` (`pk`, `meta_sk`, `ai_req_sk`, `ai_res_sk`) |
| `seq` | 세션 안 이벤트 번호. 1부터 빈틈없이 올라가요 | `events.jsonl` `seq`, `event_times.jsonl` `seq`, 스냅샷 파일 이름 `snapshots/<seq>.json`, `meta.json` `last_seq`·`final_seq` | dump, AGENTS.md 2장, SPEC 7.2 |
| `suggestion_id` | AI 요청 하나(제안 하나)의 ID | `ai.jsonl`의 `SK` 안(`S#<sid>#AI#<suggestion_id>#REQ`, 응답은 `...#RES#<attempt>`), `events.jsonl` `payload.suggestion_id`, 출처 표시 `prov` mark의 `attrs.suggestion_id`(이벤트 step과 스냅샷 안), verify 결과 `ai_audit.accepts[].suggestion_id`, 코더 시트 `solo_suggestion_id` | dump, SK 형식은 `store.py` `ai_req_sk`·`ai_res_sk` |
| `consent_version` | 참가자가 동의한 동의문 버전 | `participant.json` `consent[].consent_version`·`onboarding[].consent_version`, `meta.json` `consent_version` | dump, SPEC 5.15 |

### 2.2 `seq`로 잇기

- `events.jsonl`과 `event_times.jsonl`은 `seq`로 1:1이에요. 줄 수도, 순서(seq 순)도 같아요(SPEC 5.11, AGENTS.md 7.3 "export에 서버 시각 파일 추가").
- `snapshots/<seq>.json`은 그 `seq`까지 반영한 문서예요. `0.json`은 빈 시작 문서예요. 마지막 스냅샷은 보통 `meta.json` `final_seq`와 같은 번호예요.
- `ai.jsonl`의 `base_seq`는 AI에 요청을 보낼 때의 문서 `seq`예요. `resolved_seq`는 그 제안을 수락·거절·폐기한 이벤트의 `seq`예요. `events.jsonl`의 같은 `seq` 줄과 이어져요(SPEC 7.7, AGENTS.md 7.3 "AI 기록 검사").
- `ai.jsonl`의 줄 순서는 `SK` 문자열 순이에요(한 세션 안에서는 `suggestion_id` 순, `scripts/export.py`). 시간순이 아니에요. 요청 순서(첫 요청, n번째 요청, 요청 간격)를 볼 때는 REQ 행을 `started_at`으로 정렬하세요. 서버 `GET /ai`와 코더 시트도 `started_at`으로 정렬해요. 재시도로 이어받은 요청은 `started_at`이 이어받은 시각으로 바뀌어요(`routes/ai.py`).
- verify 결과의 `checked_snapshots[]`, `first_mismatch_seq`, `input_audit.burst_list[].first_seq`·`last_seq`도 모두 이 `seq`예요.

### 2.3 `suggestion_id`로 잇기

- `ai.jsonl`에는 `suggestion_id` 필드가 따로 없어요. `SK`를 `#`로 잘라 네 번째 조각(0부터 세면 3번)을 꺼내 쓰세요. 다섯 번째 조각(4번)이 `REQ`면 요청, `RES`면 응답이고, 응답이면 여섯 번째 조각(5번)이 `attempt`예요(`store.py` `ai_req_sk`·`ai_res_sk`). RES 행은 마지막 조각이 `RES`가 아니라 시도 번호라는 점에 주의하세요.
- `events.jsonl`에서 `type`이 `ai_accept`·`ai_reject`·`ai_stale`·`ai_reopen`·`outline_copy`·`label_mark`인 줄의 `payload.suggestion_id`가 이 ID예요(SPEC 7.2).
- 글자 단위 출처는 `prov` mark의 `attrs.suggestion_id`예요. 사람이 쓴 글자는 `null`이에요(dump에서 `NoneType`). 📝 같은 노드의 `text`에는 글이 들어 있어요.
- `ai.jsonl`의 📝 `topic`, `selection`, `response`, `raw`, `rendered_prompt`, `instruction`, `request_document`, `form_probe_raw`에는 AI 글이나 참가자 글이 들어 있어요.

### 2.4 한 참가자, 여러 세션 (계약 2.31.0부터)

- 계약 2.31.0(팀장 결정 2026-11-30)부터 참가자는 같은 코드로 두 방식 모두, 여러 편을 쓸 수 있어요. 단 한 번에 한 편이에요. 앞 글을 사후 평가(POST)까지 마쳐야 다음 글을 시작해요(`409 session_in_progress`). (SPEC 5.15, AGENTS.md 7.7)
- 그래서 `member_id` 하나 밑에 세션 폴더가 여러 개 있을 수 있어요. 세션은 독립 관측이 아니에요. 참가자 단위로 묶어(반복 측정) 분석해 주세요.
- 한 참가자의 세션 순서는 `meta.json` `created_at`(서버 시각)으로 정해요.
- `meta.json` `contract_version`으로 세션이 어느 계약 아래에서 만들어졌는지 알 수 있어요. 2.26.0–2.30.0 세션은 온보딩에서 고른 방식과 다른 변형을 쓸 수 없었어요(`onboarding_variant_mismatch`). (SPEC 5.15)

### 2.5 첫 선택과 실제 방식은 달라요

| 무엇 | 필드 | 뜻 |
|---|---|---|
| 첫 선택 | `participant.json` `onboarding[].chosen_variant` | 그 동의 버전에서 처음 고른 방식. 동의 버전마다 처음 기록 하나만 남아요. 다시 들어와도 새 기록이 생기지 않아요 |
| 세션에 복사된 선택 | `meta.json` `onboarding_chosen_variant`, `onboarding_display_order` | 세션을 만들 때 위 기록을 복사한 값. 세션마다 같은 값이 반복돼요 |
| 실제 방식 | `meta.json` `variant` | 그 세션에서 실제로 쓴 에디터. 2.31.0부터는 첫 선택과 다를 수 있어요 |

- 방식 이름: `rubric-copyright` = 대화형(공개 주소 `/v/chat/`), `junhyun-review` = 이어쓰기형(`/v/continue/`). (AGENTS.md 7.7)
- `onboarding_display_order`는 화면에 두 방식을 보여 준 순서예요. 50:50 무작위예요(SPEC 5.15).
- 첫 선택과 다른 방식을 쓴 세션은 `meta.json` `onboarding_chosen_variant` ≠ `variant`로 찾아요. 다시 들어와 고른 방식은 온보딩 기록에 남지 않고 그 세션의 `variant`로만 보여요. 그래서 첫 선택 방식을 한 번도 쓰지 않은 참가자, 첫 글이 첫 선택과 다른 참가자, 같은 방식만 여러 편 쓴 참가자가 있을 수 있어요. 이런 참가자의 어느 편을 쓸지(첫 편만 쓸지, 모든 편을 쓸지)는 정해진 규칙이 없어요. 분석 계획에서 정하세요. 어느 쪽이든 참가자 단위로 묶어요(2.4).
- 동의문 버전이 바뀌어 다시 동의하면 그 버전의 온보딩 기록이 새로 생겨요. 그래서 `participant.json` `onboarding[]`에 기록이 여러 개일 수 있어요. 본 연구 분석에는 `consent_version`이 본 연구 값(3.6 표)인 기록을 쓰세요.
- `participant.json`은 세션 폴더 옆(`<member_id>/participant.json`)에 있어요. 동의·온보딩 기록이 없는 계정(테스트 계정 등)에는 이 파일이 없어요(SPEC 5.15).

### 2.6 export 밖 파일과 잇기

| 파일 | 이을 열쇠 |
|---|---|
| `manifest.json` `sessions` | 키가 `"<member_id>/<session_id>"`예요. 값은 `event_count`(그 세션 `events.jsonl` 줄 수) |
| verify 결과 `<sid>.json` | `session_id`, `member_id`. 앵커 `provenance.export_manifest_sha256` = 이 export의 `manifest.json` sha256 |
| 코더 시트 `copyright-sessions.csv`·`copyright-excluded.csv` | `member`, `session` 열. 앵커 `export_manifest_sha256` |
| `copyright-run.json` | `export_manifest_sha256`, `export.git_sha`, `export.exported_at` |

앵커 sha256이 다르면 다른 export에서 나온 결과예요. 섞지 마세요(AGENTS.md 7.3 "export 하나는 한 폴더에").

---

## 3. 분석에서 뺄 세션과 코호트 나누기

### 3.1 먼저 확인: 어느 환경의 export인가

- `manifest.json` `env`가 `study`인지 보세요. 테이블 이름 `cowrite-study`에서 나온 값이에요(`scripts/export.py` `export_origin`).
- 아래 자동 표시 중 `test_member`와 `rehearsal_member`는 `env`가 `study`일 때만 붙어요(`editor-sdk/src/audit/input.ts` `testReasons`). 다른 환경의 export라면 `member_id`로 직접 걸러야 해요.

### 3.2 항상 빼는 세션

| 규칙 | 확인할 필드 | 자동 표시 이름 | 근거 |
|---|---|---|---|
| 테스트 계정 표시 | `meta.json` `is_test` = `true` | `meta_is_test` | SPEC 5.15, AGENTS.md 7.7 |
| 팀 테스트 계정 | `member_id`가 `lead`, `member1`, `member2`, `member3`, `member4` 중 하나 | `test_member` | `STUDY_TEST_MEMBERS` 기본값(`server/backend/app/consent_version.py`, SDK `audit/input.ts` `DEFAULT_STUDY_TEST_MEMBERS`) |
| 리허설 코드 | `member_id`가 `user1`–`user10` 중 하나 | `rehearsal_member` | AGENTS.md 2장(팀장 결정 2026-11-30, #131), SDK `STUDY_REHEARSAL_MEMBERS` |
| smoke 세션 | 📝 `meta.json` `topic`이 (앞 공백을 빼고) `[smoke]`로 시작 | `smoke_topic` | AGENTS.md 7.7, SDK `SMOKE_TOPIC_PREFIX` |

주의할 점:

- `is_test`는 계약 2.26.0 뒤에, `study`에서 테스트 계정이 만든 세션에만 붙어요. 그 전 세션에는 키가 없어요(dump에서도 29개 중 7개만 있음). 그래서 `is_test`만 보지 말고 `member_id`로도 거르세요(SPEC 5.15).
- 리허설 코드 `user1`–`user10`은 참가자와 같은 동의·온보딩 흐름을 타요. 그래서 `is_test`가 붙지 않아요. 반드시 `member_id`로 거르세요(AGENTS.md 2장, 7.3 "점검 S11").
- 한 번에 보려면: verify 결과의 `input_audit.is_test`·`input_audit.test_reasons[]`, 또는 코더 시트의 `is_test`·`input_test_reasons` 열을 쓰세요. 코더 시트 기준 규칙은 "`is_test`가 `true`이거나 `input_test_reasons`가 비어 있지 않은 행을 뺀다"예요(AGENTS.md 7.3 "점검 S11", editor/AGENTS.md `copyright-sheet` 줄).
- 본 연구 분석용 export는 팀장이 `export-study.sh`로 만들고, `scripts.export --members <목록>`(기본 `user11-user30`)으로 **참가자 코드만** 담아요(2026-12-01부터). `manifest.json` `members`는 넘긴 목록 그대로예요(2026-12-03 첫 참가자 export는 완료한 17명의 20세션이에요: 대화형 12, 이어쓰기형 8. 모두 `post_done`이고 verify 결과가 `verified`예요. 완료한 참가자만 담아서 중도 이탈은 이 자료로 볼 수 없어요). 이 export에는 `user1`–`user10`과 테스트 계정 폴더가 없고, `manifest.json` `members`에 담긴 계정 목록이 있어요(1.1). `members`가 없는 export(옵션 없이 만든 전체 export, 예: 리허설 export)에는 모든 계정이 들어 있으니 `member_id`나 `input_test_reasons`(verify 결과는 `input_audit.test_reasons`)로 직접 거르세요. 참가자 코드 안에서도 `is_test`·`[smoke]`·입력 표시는 그대로 확인해요.
- 사전을 만들 때 쓴 리허설 export(29세션)는 모두 `lead`, `member4`, `user1`, `user3`–`user6` 세션이에요(`manifest.json` `sessions` 키, `user2`는 없음). 즉 리허설 export에는 본 연구 분석 대상이 0개예요. 구조 확인용으로만 쓰세요. 이 사전에서 "dump"·"리허설"이라고 적은 관찰은 그 export 기준이에요. 참가자 export에서는 다를 수 있어요.

### 3.3 상태와 검증으로 빼거나 나누는 세션

**세션 상태 `meta.json` `status`** (SPEC 5.3, 7.8)

| 값 | 뜻 | 분석에서 |
|---|---|---|
| `writing` | 아직 제출 안 함 | 뺌(최종 글 없음. 코더 시트는 `not_submitted`로 뺌) |
| `submitted` | 제출, PRE 전 | 자기평가 분석에서 뺌 |
| `pre_done` | PRE 저장, 결과 아직 안 봄 | PRE만 쓰는 분석에 포함 가능 |
| `revealed` | 결과 봄, POST 없음 | PRE·지표 비교에는 포함, 변화량 분석에서는 뺌(`post_missing`) |
| `post_done` | 끝까지 마침 | 모든 분석에 포함 |

`post_missing` 규칙은 SPEC 5.13 "분석 규칙"이에요. 2.31.0부터는 다음 글을 시작하려면 앞 글이 `post_done`이어야 해서, 미완료 세션은 보통 참가자의 마지막 세션이에요(SPEC 5.15).

**재현 검증** (SPEC 5.11)

- 기본 포함 기준은 "`replay_status` = `verified`이고 `integrity_flags`가 비어 있음"이에요. `client_recovery` 플래그만 있는 세션은 따로 표시하고 분석 단계에서 정해요.
- `meta.json` `replay_status`는 export 때 DB 값이에요. 팀장이 export 뒤에 검증을 돌렸다면 verify 결과 `<sid>.json` `status`(`verified`/`failed`)가 더 최신이에요. 같은 앵커(2.6)인지 확인하고 쓰세요.
- verify 결과의 `protocol_audit.status`, `ai_audit.status`가 `failed`면 기록에 문제가 있다는 뜻이에요. 팀장에게 알려 주세요(editor/AGENTS.md `verify-sessions` 줄).
- `integrity_flags`, `reopen_count`, `reopens`는 이 dump에 없어요. 값이 있을 때만 `meta.json`에 나와요(export는 META 항목 전체를 씀, `scripts/export.py`·`store.py` `item_json`). 본 연구는 다시 고치기(`reopen`)가 기본으로 꺼져 있어요(SPEC 5.3).
- 코더 시트는 재현이 최종 문서 해시와 다른 세션을 `replay_failed`로 빼요(`copyright-excluded.csv`, `copyright-run.json` `counts.excluded_by_reason`).
- 시트에 들어 있다는 것은 `verified`보다 약한 조건이에요. copyright-sheet는 최종 문서 해시만 보고, 스냅샷마다의 해시·`content_sha256`·`applied_sha256`은 보지 않아요. 그래서 verify-sessions가 `failed`로 본 세션도 시트에 있을 수 있어요. 시트의 `replay_status` 열은 export 때 DB 값이라 새 export에서는 보통 `unverified`예요. 시트 행에 포함 기준(빠른 시작 4번)을 적용하려면 `session`으로 verify 결과 `<sid>.json`의 `status`(같은 `export_manifest_sha256` 앵커)와 `meta.json` `integrity_flags`를 이어 붙여 보세요.

### 3.4 표시만 하고 자동으로 빼지 않는 것

| 표시 | 필드 | 뜻 | 근거 |
|---|---|---|---|
| 자동 입력 의심 | verify `input_audit.automatic_suspect`, 코더 시트 `input_automatic_suspect` | 빠른 입력 묶음이나 IME 없는 긴 한글 입력이 하나라도 있음 | AGENTS.md 7.3 "점검 S11" |
| 빠른 입력 묶음 | `input_audit.fast_bursts`, `burst_list[].fast`, 코더 시트 `input_fast_bursts` | 초당 10자(`thresholds.fast_cps`) 이상이고 10자(`thresholds.min_chars`) 이상 | SDK `audit/input.ts` v2 |
| IME 없는 한글 | `input_audit.ime_free_hangul_events`, 코더 시트 `input_ime_free_hangul` | 지운 글자 없이 50자 이상 한글이 한 번에 들어옴 | 같음 |
| 노출 시점 불확실 | 코더 시트 `exposure_uncertain` | 4.3 참고. 코더 시트는 저작권 변형만 다뤄서 `junhyun-review` 세션에는 만들어진 표시가 없어요. `display.json`, `meta.json` `metrics_first_served_at`, `surveys.json` `post.results_shown_at`으로 4.3 규칙(SDK `exposureTiming`)을 직접 계산하세요 | SPEC 5.13, `editor/scripts/copyright-sheet.mts` |
| 노출 시점 불명 | `surveys.json` `post.results_shown_at`, `post.post_opened_at` | `results_shown_at`이 없거나 `post_opened_at`보다 늦은 세션. 변화량 분석에 넣되 따로 표시해요. `exposure_uncertain`은 이 경우를 계산하지 않으니 직접 확인하세요 | SPEC 5.13 "분석 규칙" |
| 긴 공백 | `events.jsonl` `ts` 간격 | 글쓰기 중 이벤트 사이가 기준(N초)보다 길게 빈 세션. 자리 비움이 글쓰기 시간(4.4)에 그대로 들어가요. 빼지 않고 시간 분석에서만 따로 표시해요. 도구가 계산해 주지 않으니 직접 계산하고, N은 4.4 활동 시간 기준과 같은 값을 쓰세요 | 제안(4.4) |
| 사람 글자 0 | `metrics.json` `residual.human_chars` = 0 | 최종 글에 사람이 쓴 글자가 남지 않은 세션. 기록은 온전하니 빼지 않고 표시해요. 직접 확인하세요 | 제안 |
| 역할과 행동이 다름 | `meta.json` `study_role`, `events.jsonl`의 `human_input` 줄 수, `metrics.json` `text_source.human_pct` | 이어쓰기형에서 배정 역할과 실제 쓰기가 다른 세션(예: `ai_ideas_human_writes`인데 직접 입력이 0건). 자동으로 빼지 않아요. 역할별 분석에서 따로 보세요 | 제안 |

- 이 표시는 "의심"이에요. 종료 코드도 `replay_status`도 바꾸지 않아요. 표시된 세션은 직접 확인하고, 뺄지는 분석 계획에 따라 정하세요(AGENTS.md 7.3, SPEC 5.11).

### 3.5 코호트 나누기

같은 조건에서 쓴 세션끼리만 묶어요. 아래 필드가 다르면 다른 코호트로 보세요.

| 필드 | 무엇을 가르나 | 근거 |
|---|---|---|
| `meta.json` `variant` × `results_ui_version` | 방식과 결과 화면 버전. 설문 문항도 이 둘로 정해져요 | SPEC 5.16 "설문의 `instrument_version`" |
| `meta.json` `sdk_tree_sha256` | 공통 SDK 코드(기록·출처 표시 규칙). 출처 플러그인 규칙이 바뀐 전후 세션을 이 값으로 나눠요 | AGENTS.md 7.3 "출처 플러그인은 실제로 바뀐 글자만 셈" |
| `meta.json` `variant_tree_sha256` | 변형 화면 코드 | SPEC 5.16, AGENTS.md 7.3 "세션마다 코드 버전을 남김" |
| `meta.json` `client_build_git_sha` | 세션을 만든 화면 빌드의 커밋(40자) | 같음 |
| `meta.json` `server_git_sha` | 세션을 만들 때 서버 커밋 | SPEC 5.16 |
| `meta.json` `contract_version` | 서버 계약 버전 | AGENTS.md 7.3 "계약 버전" |
| `meta.json` `consent_version` | 동의문 버전 | SPEC 5.15 |
| `meta.json` `channel` | `main` 또는 미리보기 채널. 본 연구는 모두 `main`이어야 해요 | AGENTS.md 7.7 |

알아 둘 점:

- `client_build_git_sha`, `variant_tree_sha256`이 없는 세션은 예전 클라이언트나 개발 서버로 만든 세션이에요. `server_git_sha`가 없으면 계약 2.27.0 전 세션, `""`이면 로컬 서버예요(SPEC 5.16). dump에서는 29개 중 각각 16개, 16개, 23개에만 있어요.
- `ai.jsonl` `server_git_sha`는 요청 때 서버 커밋이에요. 글을 쓰는 동안 배포가 바뀌면 META 값과 다를 수 있어요(SPEC 5.16).
- `display.json`의 `build_git_sha`·`variant_tree_sha256`·`sdk_tree_sha256`은 결과 화면을 그린 빌드예요. 배포 뒤 다시 열면 META 값과 달라요. 재요청마다 `repeats[]`에도 남아요(AGENTS.md 7.3 "결과·POST 화면 표시는 서버가 기록").
- `backend_version`(`0.2.0` 고정)과 `sdk_version`(`0.1.0` 고정)은 바뀌지 않아요. 코호트 구분에 쓰지 마세요(SPEC 5.16, SDK `session.ts`). 예외로 M6 합성 측정 세션은 `sdk_version`이 `m6-synthetic`, `sdk_tree_sha256`이 `0` 64개예요(리허설 `lead` 7개, 모두 `is_test`). 이런 세션은 3.2 규칙으로 이미 빠져요.

**방식 사이 비교**

방식은 참가자가 직접 골랐어요(무작위 배정이 아님). 두 방식의 차이를 배정 효과로 읽지 마세요. 측정마다 비교할 수 있는 정도가 달라요.

| 측정 | 방식 사이 비교 | 이유 |
|---|---|---|
| 글자 수, `metrics.json` `residual`·`text_source.human_pct` | 그대로 비교 가능 | 서버가 두 방식을 같은 식으로 계산해요(`app/metrics.py`). 단 제출 범위가 대화형 120–700자, 이어쓰기형 400–700자로 달라요(3.6 표) |
| 내 기여도 `self_pct`·`new_pct` | 주의 | 눈금이 대화형은 1%, 이어쓰기형은 5% 간격이에요. 대화형만 결과 화면에서 PRE 값을 다시 보여 줘요 |
| 수락률 `accept_rate` | 그대로 비교하지 않음 | 대화형에서 패널 답을 본문에 넣은 것(`outline_copy`)은 수락으로 세지 않아요. 대화형 값은 다듬기 버튼만의 수락률이에요 |
| 소유감 | 그대로 비교하지 않음 | 대화형은 세션 단위 PRE·POST `ownership`(1–5, 높을수록 내 글)이에요. 이어쓰기형은 결과 공개 전 글뭉치 단위 `chapter_reviews.json` 소유감(1 = 나, 5 = AI, 방향이 반대)뿐이고 세션 단위 문항이 없어요 |
| 방식 전용 문항 | 대응 항목 없음 | 대화형 `ai_pct`·`coauthor`·`registration_guess`·`reason_tags`·`solo_difference`·`self_quadrant`, 이어쓰기형 `author_claim`(1.7) |
| 시간 | 주의 | 결과 노출 시각(4.3)과 글쓰기 시간·PRE 뒤 구간(4.4)의 뜻이 방식마다 달라요 |

### 3.6 릴리즈 태그와 코드 버전

본 연구는 릴리즈 태그로 배포해요. 태그 하나가 코드와 본 연구 설정(`server/infra/release/study.env`)을 함께 고정해요(AGENTS.md 7.7 "본 연구 배포는 릴리즈 태그로").

- 지금 태그: `study-v1.1` = `c4b406e88fb6a1bc1b0bad32f17891762a02f3c1`.
- 이 태그로 배포하면 서버는 `--git-sha`로 태그 커밋을 받아요. 화면 빌드도 `GITHUB_SHA`가 태그 커밋이에요(`server/infra/release/deploy-study.sh`). 그래서 `study-v1.1` 아래에서 만든 세션은 보통 `server_git_sha`와 `client_build_git_sha`가 모두 `c4b406e88fb6a1bc1b0bad32f17891762a02f3c1`이에요.
- 다만 배포는 서버(`--server`)와 화면(`--site`)을 따로, 서버 먼저 올려요. `client_build_git_sha`는 브라우저가 불러 둔 빌드가 보내는 값이에요. 그래서 배포 사이에 만든 세션이나 배포 전에 열어 둔 탭에서 만든 세션은 `server_git_sha`는 새 커밋인데 `client_build_git_sha`는 앞 빌드(예: `3f7dac…`)일 수 있어요. 반대로 화면만 따로 배포하면 화면이 서버보다 새 커밋일 수도 있어요. 리허설 export가 그랬어요: `server_git_sha`가 `5bb2d0d…`인 12세션 중 `client_build_git_sha`가 같은 커밋인 것은 3개뿐이고, 나머지는 그 뒤 화면 커밋 `93a118e…`·`c8efd10…`·`418ab8a…`·`6ee1a88…`이었어요(서버 `d081806…` 세션 3개도 화면은 `0a37da4…`·`b2f52e2…`). 배포 확인(health `git_sha`)도 서버 쪽만 봐요. 코호트는 `server_git_sha`로 나누고, 두 값이 다른 세션은 배포 전환 사례로 따로 두고 팀장에게 확인하세요(SPEC 5.16).
- 앞 태그 `study-v1.0` = `3f7dacfed2ca882a25d813e789ab09a5bdb99efe`예요. 태그 설명상 참가자 기록을 초기화하기 전(pre-reset) 릴리즈이고, 태그로 전체 배포한 것은 `study-v1.1`이 처음이에요. `study-v1.0` 전에는 태그 없이 `5bb2d0df737444b48e2aae068359ee888259e43c`가 돌고 있었어요. 이 두 sha로 보이는 세션은 본 연구를 열기 전(리허설이나 초기화 전 데이터)이라 참가자 데이터가 아닐 가능성이 커요. 팀장에게 확인하세요. 리허설 export에는 `server_git_sha`가 `5bb2d0d…`인 세션이 12개 있었고, `3f7dac…`나 `c4b406e…`인 세션은 없었어요(서버·화면 모두).
- 다음 태그(예: `study-v1.2`)가 배포되면, 그 뒤에 만든 세션의 `server_git_sha`·`client_build_git_sha`가 새 태그 커밋으로 바뀌어요. `results_ui_version`은 화면 버전을 올리지 않았으면 그대로예요. 그러니 sha로 코호트를 나누고, 팀장에게 태그별 변경 내용을 확인하세요. SDK 코드가 바뀌지 않았으면 `sdk_tree_sha256`은 그대로예요(`editor/scripts/sdk-hash.mjs`는 `packages/editor-sdk`만 해시함).
- 이 sha가 위 두 태그 어디에도 맞지 않으면 태그 밖 배포(파일럿, 로컬, 예전 배포)에서 만든 세션이에요. 팀장에게 물어보세요.

**`study-v1.1`에서 쓰는 버전 값 (코드에서 확인)**

| 필드 | `rubric-copyright` (대화형) | `junhyun-review` (이어쓰기형) | 근거(태그 `study-v1.1`) |
|---|---|---|---|
| `results_ui_version` | `rubric-copyright-results-v9` | `junhyun-review-pilot-chapter-v6` | `variants/rubric-copyright/app/Topic.tsx` `RESULTS_UI_VERSION`; SDK `chapter-review.ts` `INDEPENDENT_POST_UI_VERSION`(Judge 꺼짐: `study.env` `JUDGE=false`라 동의 상자가 나오지 않음) |
| `analysis_version` | `copyright-analysis-v5` | (없음) | SDK `copyright-analysis.ts` `COPYRIGHT_ANALYSIS_VERSION`. Chapter 세션은 보내지 않음 |
| `rubric_version` | `kr-guide-2025-06-rubric-2026-11-14` | `chapter-contribution-ownership-inverse-v2` | SDK `COPYRIGHT_RUBRIC_VERSION`; `INVERSE_OWNERSHIP_RUBRIC` |
| `task_version` | `creative-free-v1` | `junhyun-review-chapter-creative-v1` | SDK `COPYRIGHT_TASK`; `variants/junhyun-review/app/results-ui-version.ts` `CHAPTER_TASK` |
| `submit_min_chars`–`submit_max_chars` | 120–700 | 400–700 | 각 변형 `Topic.tsx` |
| `contract_version` | `2.31.0` | `2.31.0` | `server/backend/app/config.py` `CONTRACT_VERSION` |
| `backend_version` | `0.2.0` | `0.2.0` | 같은 파일 `BACKEND_VERSION` |
| `sdk_version` | `0.1.0` | `0.1.0` | SDK `session.ts` `SDK_VERSION` |
| `consent_version` | `study-consent-v4` | `study-consent-v4` | `server/infra/release/study.env` `CONSENT`; 해시 `48172877c1ec723bcfecf980e1fdc5ab3a2bdc4fa83227f6fb957bb41cc09779`(`app/consent_version.py` `APPROVED_CONSENTS`) |
| `metrics.json` `formula_version` | `temp-2` | `temp-2` | `server/backend/app/metrics.py` `FORMULA_VERSION` |
| `experiment_id` | (없음) | `chapter-v2-study-v1` | `app/chapter_study.py` `experiment_id()` |
| `role_assignment_policy_version` | (없음) | `participant-permuted-block-3-v1` | 같은 파일 `POLICY` |
| `role_guidance_version` | (없음) | `chapter-v2-guidance-v1` | 같은 파일 `study_meta` |
| `role_prompt_version` | (없음) | `chapter-v2-prompt-v1`(파일럿 아이디어 역할만 `chapter-v2-pilot-ideas-prompt-v1`) | 같은 파일 `study_meta` |
| `server_git_sha`, `client_build_git_sha` | `c4b406e88fb6a1bc1b0bad32f17891762a02f3c1`(배포 전환 중에는 두 값이 다를 수 있음, 위) | 같음 | `deploy-study.sh` |
| verify `input_audit.version` | `2` | `2` | SDK `audit/input.ts` `INPUT_AUDIT_VERSION` |

계산값(2026-12-03 참가자 export 20세션에서 확인): 태그 `study-v1.1`의 추적 파일로 같은 방식의 해시를 직접 계산하면 `sdk_tree_sha256` = `fdc543986869b8a316da168528778bc9508ad1077106a4d06b0176543a3a3ec2`, `rubric-copyright`의 `variant_tree_sha256` = `dff63ee590326ec28e23e191fb7650981b4448f7fa3345bb5fa4003a5a09fc7d`, `junhyun-review`의 `variant_tree_sha256` = `4adaaf5f04c5d17c667b15325282feff2ab86115a6121113db6cd6536d47ae5e`예요. 배포 빌드 폴더에 추적되지 않은 파일이 있었다면 실제 값은 다를 수 있어요. 실제 데이터의 값을 기준으로 삼으세요.

리허설 export로 계산 방법을 대조했어요. 리허설에는 `study-v1.1`(`c4b406e…`) 빌드로 만든 세션이 없었어요. 위 세 값은 2026-12-03 참가자 export에서 확인했어요: 20세션 모두 위 값과 같고, `server_git_sha`·`client_build_git_sha`도 모두 `c4b406e…`예요. 리허설에서는 같은 방법(그 커밋의 추적 파일로 계산)으로 리허설 배포 세션 16개의 `client_build_git_sha` 커밋을 계산하면 `sdk_tree_sha256`·`variant_tree_sha256`이 모두 META 값과 같았어요. 알아 둘 점:

- 두 트리 해시는 `server_git_sha`가 아니라 `client_build_git_sha`의 커밋을 따라가요(예: 서버 `5bb2d0d…`·화면 `c8efd10…` 세션의 `sdk_tree_sha256`은 `c8efd10…`에서 계산한 값과 같고 `5bb2d0d…` 값과는 달라요).
- 커밋이 달라도 SDK를 안 고쳤으면 `sdk_tree_sha256`은 같아요. 리허설 값 `6a8f6af9…`(화면 `5bb2d0d…`·`93a118e…`), `52389f0d…`(`c8efd10…`), `c4ee33dd…`(`418ab8a…`·`6ee1a88…`, `3f7dac…`도 같은 값)이 그 예예요. `study-v1.1`의 `fdc54398…`은 리허설의 어느 값과도 달라 리허설 세션과 구분돼요.
- 리허설에서 본 `sdk_tree_sha256` 값은 7가지예요: 위 셋과 `9d467794…`(계약 2.25.0, 화면 빌드 정보 없음), `df347319…`(`c5a4bff…`), `231aab25…`(`0a37da4…`·`b2f52e2…`), `0` 64개(M6 합성).

리허설 export에서 보일 수 있지만 `study-v1.1`에서는 새로 생기지 않는 값: `junhyun-review-pilot-chapter-judge-ab-v6`(리허설 3개), `junhyun-review-pilot-chapter-judge-ab-v7`(리허설 7개, Judge 공개 세션. `judge_disclosure.json`·`judge_worker.json`이 있는 세션), 동의 버전 `study-consent-v1`–`study-consent-v3`(META에는 v1·v3, `participant.json`에는 v1–v3), 계약 버전 `2.25.0`·`2.28.0`·`2.29.0`·`2.30.0`. 이 값이 보이면 다른 코호트로 두세요.

주의: SPEC 5.15 본문 한 곳에 "지금 승인된 버전은 `study-consent-v1`"이라는 옛 문장이 남아 있어요. 코드(`app/consent_version.py`)에는 `study-consent-v1`–`study-consent-v4`가 모두 승인돼 있고, 본 연구가 요구하는 값은 `study.env`의 `study-consent-v4`예요.

동의 강제는 세션을 만들 때만 봐요. 강제를 켜기 전에 만든 세션은 META에 표시가 없어요. 팀장에게 강제를 켠 배포 시각을 받아 `created_at`으로 나누세요(SPEC 5.15).

---

## 4. 시간 기준

### 4.1 시계는 두 개예요

| 시계 | 형식 | 예 | 필드 |
|---|---|---|---|
| 서버 시계 | UTC, 밀리초 3자리, 끝이 `Z` | `2026-12-01T03:24:31.123Z` | `meta.json`의 모든 `*_at`(`created_at`, `submitted_at`, `pre_submitted_at`, `metrics_first_served_at`, `post_submitted_at`, `consent_agreed_at`, `survey_comparison_first_viewed_at` 등), `event_times.jsonl` `received_at`, `display.json` `shown_at`·`repeats[].at`·`differing_summaries[].at`, `chapter_manifest.json` `created_at`(글뭉치 확정), `chapter_reviews.json[]` `created_at`(글뭉치 평가 저장), `ai.jsonl` `created_at`·`started_at`·`completed_at`·`processing_until`, `participant.json` `consent[].agreed_at`·`onboarding[].received_at`, `manifest.json` `exported_at` |
| 참가자 기기 시계 (현지 시간대) | 기기의 현지 시간대가 붙은 ISO 8601 | `2026-12-01T12:24:31.123+09:00` | `events.jsonl` `ts`(SDK `recorder.ts` `localIsoTimestamp`) |
| 참가자 기기 시계 (UTC 표기) | UTC ISO 8601, 끝이 `Z`(`new Date().toISOString()`) | `2026-12-01T03:24:31.123Z` | `surveys.json` `post.results_shown_at`·`post.post_opened_at`(SDK `session.ts` `markOnce`), `participant.json` `onboarding[].shown_at`·`chosen_at`(온보딩 앱 `Onboarding.tsx`) |

- 서버 형식은 `server/backend/app/store.py` `iso()`예요. 고정 폭이라 문자열 비교가 곧 시간 비교예요.
- 이벤트 `ts` 형식은 SDK `recorder.ts` `localIsoTimestamp()`예요. 기기 시계라 몇 분씩 틀릴 수 있어요.
- 끝이 `Z`라고 서버 시각은 아니에요. 셋째 줄 필드는 기기 시계로 잰 값을 UTC로 적은 거라, 기기 시계 오차가 그대로 들어 있어요. 현지 시간으로 읽으면 9시간 어긋나요.
- `post.results_shown_at`·`post.post_opened_at`은 서버가 형식을 검사하지 않는 자유 문자열(최대 64자)이라 시각으로 읽히지 않을 수도 있어요. 그 밖의 시각에는 시간대(`Z` 또는 `+09:00`)가 붙어 있어요.
- 날짜로 묶을 때는 한국 시간(UTC+9)으로 바꾼 뒤 묶으세요. `Z`로 끝나는 값(서버 시각과 위 기기 시계 UTC 값 모두)을 UTC 그대로 날짜로 자르면 오전 9시 전 기록이 전날로 가요.

### 4.2 어떤 시계를 쓸까

규칙(SPEC 5.13 "시간 분석의 기준", AGENTS.md 7.3 "export에 서버 시각 파일 추가"):

- 세션 사이 비교, 서버 기록(AI 요청·응답, 상태 전이)과의 비교는 서버 시각으로 해요. 이벤트는 `event_times.jsonl`의 `received_at`을 써요.
- 이벤트의 `ts`는 한 세션 안의 간격(예: 타이핑 속도)에만 써요.
- 두 시계를 한 계산에 섞지 마세요.

`received_at`에 대해:

- 서버가 이벤트 배치를 받은 시각이에요. SDK는 2초마다 또는 50개가 쌓이면 보내요(SPEC 7.2). 같은 배치로 온 이벤트는 `received_at`이 같아요(`app/routes/events.py`는 요청 하나에 시각 하나를 씀). 그래서 이벤트 하나하나의 정확한 시각은 아니에요.
- 저장할 때 시각이 없던 이벤트는 `null`이에요(`scripts/export.py`). 이 dump에서는 모두 문자열이었어요.
- 오프라인이었다가 다시 보낸 이벤트는 `received_at`이 늦어요. 이럴 때 간격은 `ts`로 보세요.

### 4.3 결과 노출 시각

결과(지표) 화면을 언제 처음 봤는지의 기준이에요(SPEC 5.13 "노출 기준 시각", 5.16, AGENTS.md 7.3 "결과·POST 화면 표시는 서버가 기록").

1. `display.json` `results_shown.shown_at`(서버 시각)이 있으면 그 값.
2. 없으면 `meta.json` `metrics_first_served_at`(서버가 지표를 처음 준 시각).

SDK의 같은 규칙: `editor-sdk/src/exposure.ts` `exposureTiming`. 코더 시트에는 이 기준 시각 열이 따로 없어요. `server_results_shown_at` 열은 1번 값(`display.json` `results_shown.shown_at`)뿐이고, 기록이 없으면 빈칸이에요. 그때 기준은 `meta.json` `metrics_first_served_at`으로 직접 채우세요. `server_post_opened_at` 열은 `display.json` `post_opened.shown_at`, 곧 "결과를 본 시간"의 끝점(4.4)이에요.

`exposure_uncertain`이 `true`인 경우(60초 = `EXPOSURE_UNCERTAIN_SECONDS`):

- 참가자 탭의 `surveys.json` `post.results_shown_at`이 노출 기준과 60초 넘게 다르거나, 시각으로 읽을 수 없을 때(다시 연 탭, 시계 오차).
- `results_shown.shown_at`이 `metrics_first_served_at`보다 60초 넘게 늦을 때. 처음 서버에 닿은 표시 기록이 나중 방문일 수 있어요(값이 다 그려지기 전에 떠남, 요청 실패, 계약 2.27.0 전 세션).
- 두 비교를 모두 할 수 없을 때만 빈칸(`null`)이에요. 참가자 탭 시각이 없어도 `results_shown.shown_at`과 `metrics_first_served_at`이 둘 다 있으면 `true`/`false`가 나와요.
- 이와 별개로 SPEC 5.13 "분석 규칙"은 `post.results_shown_at`이 없거나 `post.post_opened_at`보다 늦은 세션을 변화량 분석에 넣되 "노출 시점 불명"으로 표시하라고 해요. `exposure_uncertain`은 이 경우를 계산하지 않으니(탭 시각이 없으면 위 둘째 조건만 보고, `post_opened_at`과는 비교하지 않음) 직접 확인하세요(3.4).

이 표시가 있어도 노출 시간은 계산해요. 다만 해석에 주의하세요. 노출 시각의 하한은 `metrics_first_served_at`이에요(실제 표시보다 늦을 수 없음).

방식마다 `results_shown`을 기록하는 때가 달라요. 대화형은 지표를 그린 뒤 분석·PRE 값·AI 단독 초안이 모두 끝나거나(실패 포함), 10초(`rubric-copyright` `Results.tsx` `DISPLAY_SETTLE_MS`)가 지나야 기록해요. 이어쓰기형은 지표를 받으면 바로 기록해요. 그래서 `results_shown.shown_at` − `metrics_first_served_at`이 대화형은 4–10초, 이어쓰기형은 2초 안쪽이에요(2026-12-03 참가자 export). 대화형만 노출 기준이 그만큼 늦고, "결과를 본 시간"(4.4)이 그만큼 짧게 나와요. 이 차이는 60초보다 작아서 `exposure_uncertain`에 걸리지 않아요. 방식 사이에 결과를 본 시간을 비교할 때는 두 방식 모두 시작점을 `metrics_first_served_at`으로 둔 값도 함께 계산하세요.

### 4.4 자주 쓰는 길이 계산

서버 시각끼리 빼요. 아래 중 "결과를 본 시간"만 SPEC에 정해진 계산이고, 나머지는 같은 원칙(서버 시각끼리)으로 만든 제안이에요.

| 길이 | 계산 | 근거 |
|---|---|---|
| 글쓰기 시간 | `submitted_at` − `created_at` | 제안(META 서버 시각). 자리를 비운 시간이 들어가요(아래) |
| 활동 글쓰기 시간 | 글쓰기 구간 `events.jsonl` `ts`의 이웃 간격 중 N초를 넘는 것은 N초로 자르고 모두 더함 | 제안. 한 세션 안의 간격이라 서버 시각이 아니라 `ts`로 재요(4.2). N은 분석 계획에서 하나로 정해요(아래) |
| PRE 자기평가 시간 | `pre_submitted_at` − `submitted_at` | 제안(META 서버 시각) |
| PRE 뒤 결과를 열기까지 | `metrics_first_served_at` − `pre_submitted_at` | 제안. 대화형은 1초 안쪽이에요. 이어쓰기형은 이 사이에 글뭉치 확정과 글뭉치 평가(1.13, 1.14)가 있어 1분 30초에서 1시간 넘게 걸렸어요(2026-12-03 참가자 export). 같은 뜻이 아니니 방식 사이에 그대로 비교하지 마세요 |
| 글뭉치 확정까지(이어쓰기형) | `chapter_manifest.json` `created_at` − `pre_submitted_at` | 제안 |
| 글뭉치 평가 시간(이어쓰기형) | 마지막 `chapter_reviews.json[]` `created_at` − `chapter_manifest.json` `created_at` | 제안. 평가 사이에 쉰 시간도 들어가요 |
| PRE→POST 간격 | `post_submitted_at` − `pre_submitted_at` | 제안 |
| 결과를 본 시간 | `display.json` `post_opened.shown_at` − 노출 기준(4.3) | SPEC 5.13. 서버 기록이 없는 예전 세션만 `surveys.json` `post.post_opened_at` − `post.results_shown_at`(같은 탭의 클라이언트 값끼리) |
| POST 시간 | `post_submitted_at` − `post_opened.shown_at` | 제안 |
| AI 응답 시간 | `ai.jsonl` `latency_ms`, 또는 `completed_at` − `started_at` | dump |

- 화면을 실제로 읽었는지는 알 수 없어요(SPEC 5.13). 탭을 열어 두고 자리를 비운 시간도 들어가요.
- 글쓰기 시간도 같아요. 쓰다가 자리를 비운 시간이 그대로 들어가서, 몇 시간씩 빈 세션이 있으면 평균이 크게 올라가요. 평균 대신 중앙값을 쓰거나 활동 글쓰기 시간을 따로 재세요. 활동 시간은 한 세션 안의 간격이라 `ts`로 재요(4.2). 기준 N(예: 60초, 120초)에 따라 값이 달라지니 팀이 하나로 정해 같이 쓰고, 3.4의 "긴 공백" 표시에도 같은 값을 쓰세요.
- `created_at`은 세션을 만든 시각이에요. 대화형은 주제를 입력한 뒤, 이어쓰기형은 주제·키워드·의도를 입력한 뒤예요(`keyword_seed`가 세션 생성 요청에 들어감, `app/routes/sessions.py`). 이어쓰기형의 재료 준비 시간(키워드·의도 입력)은 글쓰기 시간에 들어 있지 않아요. 방식 사이에 글쓰기 시간을 그대로 비교하지 마세요.
- "결과를 본 시간"은 `metrics_first_served_at`에서 잰 값보다 대화형은 4–10초, 이어쓰기형은 2초 안쪽 짧게 나와요. 방식 사이 비교는 4.3 끝 문단을 보세요.
- 한 세션 안 타이핑 간격은 `ts`로 재요. verify 결과의 `input_audit.burst_list[].duration_ms`도 `ts`로 잰 값이에요. 단 seq 1 첫 이벤트의 속도 하한은 `created_at`과 `received_at`(둘 다 서버 시계)으로 재요(AGENTS.md 7.3 "점검 S11").
- 다시 고치기(`reopen`)가 있었다면 `submitted_at`은 마지막 제출 시각이에요(SPEC 7.8). 본 연구는 꺼져 있어요.

---

## 5. 검증 결과와 코더 시트

export 폴더 하나를 만들면 팀장이 두 도구를 돌려요(verify-sessions는 `export-study.sh` 안에서 돌아요). 둘 다 `editor/`에서 실행하고, 입력은 같은 export 폴더예요.

| 도구 | 명령 | 결과 |
|---|---|---|
| 재현 검증 | `pnpm verify-sessions --input <export 폴더> --output <결과 폴더>` | 제출된 세션마다 `<session_id>.json` 하나 |
| 코더 시트 | `pnpm copyright-sheet --input <export 폴더> --output <결과 폴더>` | `copyright-sheet.csv`, `copyright-sessions.csv`, `copyright-excluded.csv`, `copyright-run.json` |

두 도구 모두 export가 "온전한 export 하나"인지 먼저 확인해요(`manifest.json`의 해시, manifest에 없는 파일·폴더, 세션별 `event_count`와 `events.jsonl` 줄 수). 다르면 아무것도 쓰지 않아요. 그래서 결과 파일에 찍힌 `export_manifest_sha256`가 곧 "어느 export에서 나온 결과인지"를 알려 주는 앵커예요. 근거: `editor/scripts/verify-sessions.mts`, `editor/scripts/copyright-sheet.mts`, `editor/AGENTS.md`, SPEC 5.11.

> 어떤 세션을 분석에 넣고 뺄지는 3장에 모았어요. 이 장은 결과 파일의 필드만 설명해요.

### 5.1 verify-sessions 결과 `<session_id>.json`

제출된 세션(`meta.json`에 `final_doc_sha256`가 있는 세션)마다 파일 하나가 생겨요. 제출하지 않은 세션은 파일이 없어요(`verify-sessions.mts`의 `verify()`가 건너뜀). 결과에는 해시·id·seq·개수·시각만 있고, 참가자 글은 들어가지 않아요(`audit/ai.ts`, `audit/input.ts` 머리 주석).

#### 맨 위 필드 (재현 결과)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `session_id` | str | 세션 id |
| `member_id` | str | 참가자 코드(`userN`) |
| `status` | str | `verified` 또는 `failed`. 초기 문서에서 이벤트를 다시 적용했을 때 모든 스냅샷과 최종 문서의 해시가 맞으면 `verified` |
| `first_mismatch_seq` | int 또는 null | 처음 어긋난 seq. 통과하면 null |
| `checked_snapshots[]` | int 목록 | 해시를 대조한 스냅샷 seq들 |
| `reason` | str 또는 null | 실패 이유. 예: `missing seq N`, `content_sha256 differs`, `step failed: ...`, `snapshot N hash differs`, `final document hash differs`, `applied_sha256 differs from the proposed (or chosen candidate) sha256` (코드의 문자열 그대로) |

재현 검사 항목(SPEC 5.11): seq가 1부터 빠짐없이 이어지는지, 이벤트마다 `content_sha256`, step 적용 성공, 스냅샷 seq마다 문서 해시, 최종 seq와 최종 문서 해시, `ai_accept`의 `applied_sha256` = `proposed_sha256`(continue는 `candidate_sha256`).

`status`가 `verified`인 세션은 `snapshots/<seq>.json`과 최종 문서가 이벤트를 재생한 결과와 같아요. 그래서 팀원이 이벤트를 직접 재생할 필요는 없고, 문서 상태는 스냅샷에서 읽으면 돼요.

이 `status`가 서버 META의 `replay_status`로 기록돼요(팀장이 `scripts.reconcile --apply-verification`으로 기록. 기록 전 기본값은 `unverified`).

#### `protocol_audit` (키워드 Chapter 프로토콜 검사)

`seed.json`의 `protocol`이 `keyword-chapter-v1`·`keyword-chapter-v2`인 세션만 검사해요. 그 밖의 세션은 `protocol_audit`가 `null`이에요(`audit/index.ts`).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `protocol_audit.protocol` | str | 검사한 프로토콜 이름 |
| `protocol_audit.status` | str | `verified` / `failed` / `skipped`. `skipped`는 동결된 Chapter manifest가 아직 없고 결과 관문(`revealed`·`post_done`)을 지나지 않은 세션 |
| `protocol_audit.reason` | str 또는 null | 처음 실패한 검사. 예: `replay_failed`, `missing frozen Chapter manifest`, `unknown evidence schema`, `frozen manifest mismatch`, `evidence_sha256 mismatch`, `coverage mismatch`, `incomplete ratings`, `invalid study role`, `inconsistent Chapter v2 study metadata` 등 (`audit/chapter.ts`) |
| `protocol_audit.evidence_schema` | str 또는 null | `chapter-evidence-v1` 또는 `chapter-evidence-v2` |
| `protocol_audit.checks.manifest` | bool | 이벤트·AI 기록·최종 스냅샷으로 다시 계산한 manifest가 `chapter_manifest.json`과 같음 |
| `protocol_audit.checks.evidence_sha256` | bool | 다시 계산한 evidence 해시가 동결 값과 같음 |
| `protocol_audit.checks.coverage` | bool | coverage가 동결 값과 같음 |
| `protocol_audit.checks.ratings` | bool | `chapter_reviews.json`의 평가가 올바른 장·manifest를 가리키고 빠짐·중복이 없음 |
| `protocol_audit.checks.blob` | null | export에 evidence blob이 없어서 지금은 항상 null |

재현이 실패한 세션은 다시 계산하지 않고 `status: failed`, `reason: replay_failed`, checks는 모두 false예요.

`keyword-chapter-v2` 세션은 다른 검사보다 먼저 역할 값(`study_role`), 역할·실험 메타(`role_*` 필드와 그 해시), 설문의 `author_claim`을 검사해요. 이 검사는 `checks`에 키가 없어요. 실패하면 `status: failed`가 되고 이유는 `reason`에만 나와요(예: `invalid study role`). `status`가 `verified`면 이 검사도 통과한 거예요.

#### `ai_audit` (AI 기록 검사, 점검 S9)

재현이 `verified`일 때만 계산해요. 재현이 실패하면 `status: skipped`, `reason: replay_failed`, `checks: null`이에요(`audit/ai.ts`). 서버에 기록하지 않고 `replay_status`도 바꾸지 않아요(SPEC 5.11).

| 필드 | 타입 | 뜻 |
|---|---|---|
| `ai_audit.version` | int | 검사 방식 버전(현재 `AI_AUDIT_VERSION = 1`) |
| `ai_audit.status` | str | `verified` / `failed` / `skipped` |
| `ai_audit.reason` | str 또는 null | 첫 번째 문제(= `problems[0]`) |
| `ai_audit.checks.pairing` | bool | RES 행이 모두 자기 REQ와 시도 번호를 가짐, 답이 있는 REQ에 오류 없는 RES가 있음, 실패 코드가 서로 맞음 |
| `ai_audit.checks.response_hash` | bool | 저장된 `proposed_sha256`가 저장된 답의 해시와 같음(continue는 후보마다) |
| `ai_audit.checks.status` | bool | `ai_accept`·`ai_reject`·`ai_stale` 이벤트가 이 세션의 REQ를 가리키고, REQ의 `status`가 그 이벤트와 맞음 |
| `ai_audit.checks.accept_text` | bool | 수락마다 실제로 들어간 글의 해시 = `applied_sha256`, 수락 전후 AI 표시 글자가 규칙대로임 |
| `ai_audit.counts.requests` | int | REQ 수 |
| `ai_audit.counts.responses` | int | RES 수 |
| `ai_audit.counts.accepts` | int | 적용된 `ai_accept` 수 |
| `ai_audit.counts.flagged_conflicts` | int | 서버가 `ai_conflict`로 표시한 충돌 수 |
| `ai_audit.accepts[]` | 목록 | 적용된 수락마다 한 항목 |
| `ai_audit.accepts[].suggestion_id` | str | 제안 id |
| `ai_audit.accepts[].seq` | int | 수락 이벤트 seq |
| `ai_audit.accepts[].marked_before_sha256` | str 또는 null | 수락 직전에 이 제안의 AI 표시가 붙은 글자의 해시. 없으면 null(정상) |
| `ai_audit.accepts[].marked_after_sha256` | str 또는 null | 수락 직후 AI 표시 구간의 해시 |
| `ai_audit.accepts[].expected_marked_sha256` | str 또는 null | 수락이 AI로 표시해야 할 구간(바뀐 가운데 또는 고른 후보)의 해시 |
| `ai_audit.accepts[].applied_sha256` | str 또는 null | 저장된 답(과 `x_postprocess`)으로 다시 계산한 넣은 글의 해시 |
| `ai_audit.accepts[].ok` | bool | 이 수락의 검사 통과 여부 |
| `ai_audit.problems[]` | str 목록 | 모든 문제(id·seq·상태만, 처음 50개) |

#### `input_audit` (입력 속도 표시, 점검 S11, 버전 2)

"사람이 치는 속도보다 빠른 입력"(매크로·스크립트 등)과 테스트 세션을 **표시만** 해요. 세션을 실패시키지 않고, 종료 코드·`replay_status`도 바꾸지 않으며, 서버에 기록하지 않아요(`audit/input.ts`).

용어: burst는 seq가 바로 이어지는(+1, 사이에 다른 이벤트가 없는) `human_input` 이벤트의 묶음이에요. 앞 이벤트와 `ts` 간격이 3초(`BURST_GAP_MS = 3000`) 이하여야 이어져요. 다른 종류 이벤트(AI 수락, 되돌리기, 붙여넣기, blur 등)가 끼거나, seq가 건너뛰거나, `ts`를 읽을 수 없거나 거꾸로 가거나, 간격이 3초를 넘으면 burst가 끝나요(`audit/input.ts` `inputBursts`, AGENTS.md 7.3 "점검 S11"). 글자 수는 이벤트마다 `inserted - deleted`(0 미만이면 0)인 순 글자 수예요. 한글 IME는 자모마다 글자를 바꿔 넣어서 넣은 글자 수로 세면 두세 배로 부풀기 때문이에요.

| 필드 | 타입 | 뜻 |
|---|---|---|
| `input_audit.version` | int | `2` |
| `input_audit.is_test` | bool | 테스트 세션이면 true(이유는 `test_reasons`) |
| `input_audit.test_reasons[]` | str 목록 | `meta_is_test`(META `is_test`), `test_member`(study export의 기본 테스트 계정 `lead`·`member1`–`member4`), `rehearsal_member`(study export의 `user1`–`user10`), `smoke_topic`(주제가 `[smoke]`로 시작) |
| `input_audit.human_input_events` | int | `human_input` 이벤트 수 |
| `input_audit.bursts` | int | burst 수 |
| `input_audit.measured_bursts` | int | 속도를 잴 수 있는 burst 수(이벤트 2개 이상, 길이 > 0) |
| `input_audit.fast_bursts` | int | fast로 표시된 burst 수 |
| `input_audit.first_event_fast_bursts` | int | 첫 이벤트 하한 속도로 fast가 된 burst 수 |
| `input_audit.fast_chars` | int | fast burst들의 순 글자 수 |
| `input_audit.net_chars` | int | 모든 `human_input`의 순 글자 수 |
| `input_audit.max_chars_per_second` | float 또는 null | burst 속도(`chars_per_second`)의 최댓값. 잴 수 있는 burst가 없으면(`measured_bursts`가 0: 직접 입력이 없거나, 모든 burst가 이벤트 하나뿐이거나 길이가 0) `null` |
| `input_audit.max_first_event_min_cps` | float/int 또는 null | 첫 이벤트 하한 속도의 최댓값 |
| `input_audit.ime_free_hangul_events` | int | IME 없이 들어온 한글 이벤트 수(지운 글자 없이 50자 이상, 한글 비율 0.5 이상) |
| `input_audit.ime_free_hangul_chars` | int | 그 이벤트들의 순 글자 수 |
| `input_audit.automatic_suspect` | bool | fast burst나 IME 없는 한글 이벤트가 하나라도 있으면 true |
| `input_audit.thresholds.fast_cps` | int | fast 기준 초당 글자 수(`FAST_INPUT_CPS = 10`) |
| `input_audit.thresholds.min_chars` | int | fast로 보려면 잰 글자가 이만큼 이상(`10`) |
| `input_audit.thresholds.burst_gap_ms` | int | burst를 끊는 간격(`3000`) |
| `input_audit.thresholds.ime_free_min_chars` | int | `50` |
| `input_audit.thresholds.ime_free_hangul_share` | float | `0.5` |
| `input_audit.burst_list[]` | 목록 | burst마다 한 항목(아래) |

`burst_list[]` 항목:

| 필드 | 타입 | 뜻 |
|---|---|---|
| `first_seq`, `last_seq` | int | burst의 첫·마지막 seq |
| `events` | int | 이벤트 수 |
| `steps` | int | ProseMirror step 수(대략 키 입력 수) |
| `inserted_chars`, `deleted_chars` | int | 넣은·지운 글자 수 |
| `net_chars` | int | 순 글자 수 합 |
| `duration_ms` | int 또는 null | 마지막 `ts` − 첫 `ts`(ms, 클라이언트 시계). `ts`를 읽을 수 없으면 `null` |
| `measured_chars` | int | 2번째 이벤트부터의 순 글자 수(`duration_ms` 안에 친 글자) |
| `chars_per_second` | float/int 또는 null | `measured_chars` ÷ 초. 잴 수 없으면 null |
| `first_event_chars` | int | 첫 이벤트의 순 글자 수 |
| `first_event_window_from` | str 또는 null | 첫 이벤트 시간 창의 시작: `previous_event` 또는 `session_created`(seq 1, META `created_at`과 `event_times.jsonl` 수신 시각 사용). seq 1이 아닌데 앞 이벤트가 export에 없으면 `null` |
| `first_event_max_window_ms` | int 또는 null | 첫 이벤트 글자가 걸린 시간의 상한. 시간 창을 잴 수 없으면(시작·끝 시각이 없음, `event_times.jsonl` 없는 export, 끝이 시작보다 앞섬) `null` |
| `first_event_min_cps` | float/int 또는 null | 첫 이벤트 속도의 하한. 시간 창이 없으면 `null` |
| `first_event_fast` | bool | 하한 속도가 fast 기준 이상(10자 이상일 때) |
| `ime_free_hangul` | int | burst 안의 IME 없는 한글 이벤트 수 |
| `fast` | bool | burst 속도나 첫 이벤트 하한이 fast |

> 참고: SPEC 5.11 본문에는 "초당 15자"라고 적혀 있지만, 코드(`audit/input.ts` v2)와 `editor/AGENTS.md`는 초당 10자예요. 실제 값은 결과 파일의 `thresholds.fast_cps`를 보세요.

#### `provenance` (이 결과가 무엇을 검사했는지)

| 필드 | 타입 | 뜻 |
|---|---|---|
| `provenance.export_manifest_sha256` | str | export `manifest.json`의 sha256(앵커) |
| `provenance.session.status` | str | 검사한 `meta.json`의 세션 상태 |
| `provenance.session.final_seq` | int | 제출 때의 마지막 seq |
| `provenance.session.last_seq` | int | 저장된 마지막 seq |
| `provenance.session.final_doc_sha256` | str | 최종 문서 해시 |
| `provenance.verifier.tool` | str | `verify-sessions` |
| `provenance.verifier.version` | int | 결과 형식 버전(`2`) |
| `provenance.verifier.sdk_version` | str | SDK 버전 |
| `provenance.verifier.git_sha` | str | 검증을 돌린 editor 커밋 |
| `provenance.verifier.git_dirty` | bool | 커밋 안 된 editor 변경이 있었는지 |

서버는 세션이 `provenance.session`의 네 값 그대로일 때만 결과를 기록해요. 그사이 다시 열리거나 다시 제출된 세션은 기록하지 않아요(SPEC 5.11).

#### 종료 코드

| 코드 | 뜻 |
|---|---|
| `0` | 모든 검사 통과 |
| `1` | 재현, `protocol_audit`, `ai_audit` 중 하나 이상 실패. 결과 파일은 모두 썼음 |
| `2` | 사용법 오류(`--output`이 비어 있지 않거나 폴더가 아니거나 export 안에 있음 포함) |
| `3` | 멈춤: export가 manifest와 다르거나 예상 못 한 오류. 결과가 빠졌을 수 있으니 쓰지 않음 |

`input_audit`는 종료 코드에 영향을 주지 않아요.

### 5.2 copyright-sheet 출력

#### 코더 시트란

대화형(`rubric-copyright`) 글을 **사람이 문장 단위로 직접 분류(코딩)할 수 있게** 뽑은 표예요. 결과 화면의 "저작권 기준으로 내 글로 인정될 부분"은 기록으로 자동 계산한 **임시 분류**(`provisional_category`: 직접 씀 / AI 그대로 / AI를 고침 / 내 글을 AI가 다듬음)예요. 이 분류가 저작권 등록 안내서 기준에 맞는지 사람이 확인하려고 문장마다 행을 만들고, 코더가 기준 코드를 적을 빈 칸(`coder1_code`, `coder2_code`)을 둬요.

- **쓰는 법:** 코더 두 명이 서로 보지 않고 `copyright-sheet.csv`의 문장마다 아래 코드 하나를 적어요. 두 코드의 일치도(예: 코헨 카파)는 코딩이 끝난 뒤 따로 계산해요. 저장소에 일치도 도구는 없어요. 그다음 임시 분류와 비교해요.
- **AI 원문 찾기:** 시트에는 AI가 처음 준 글이 없어요. K2·K3·K7처럼 AI 원문과 견줘야 하는 행은 `suggestion_ids`의 id마다 그 세션 `ai.jsonl`에서 `SK`가 `S#<session_id>#AI#<id>#REQ`인 행을 찾고, `response`(JSON 문자열)를 풀어 `proposed`를 읽어요(1.6). 화면의 문장 카드는 `proposed`를 시트 문장과 같은 규칙으로 자른 조각이에요. 그래서 코더는 시트와 함께 export 폴더도 받아야 해요.
- **코드를 적을 때:** 시트에는 문장 행만 있고 프롬프트 행은 없어요. 문장 행에는 K1–K7 중 하나를 적어요(`K1-p`는 프롬프트 글에 대한 코드이고, 지시문은 `ai_instructions` 열에 참고로 있어요). K4 힌트는 문장 행이 아니라 `copyright-sessions.csv`의 `k4_*` 열에 세션 단위로 있어요. 한 행에 사람 글과 AI 글이 섞였을 때 어느 코드를 고를지와 K2·K3·K7의 경계 예시는 시트 README와 이 문서에 없어요. 이 기준은 팀장이 정해요. 기준이 나온 뒤에 코딩을 시작하세요.
- **설문만 분석할 때:** `copyright-sessions.csv` 하나로 대화형 세션의 요약 값과 PRE·POST 답을 볼 수 있어요. 단, 내 기여도(`self_pct`, `new_pct`)와 `changed`·`changed_computed` 열은 없어요. `surveys.json`(1.7)에서 가져오거나 `pct_sum_pre` − `ai_pct_pre`, `pct_sum_post` − `ai_pct_post`로 계산하세요. 기록으로 계산한 지표(`text_source.human_pct` 등)는 `metrics.json`(1.8)에 있어요.
- **이어쓰기형은 없어요:** `junhyun-review` 세션은 `other_variant`로 빠져요. 이어쓰기형의 글뭉치 평가는 export의 `chapter_manifest.json`·`chapter_reviews.json`(1.13, 1.14)에서 봐요.
- 기준: 문화체육관광부·한국저작권위원회, 「생성형 인공지능 활용 저작물의 저작권 등록 안내서」(2025.6). 최종 판단은 법원이 해요. 이 시트는 연구용 잠정 분류예요.

코드(SDK `copyright-analysis.ts` `COPYRIGHT_GUIDE`, 시트 1행 README와 같음):

| 코드 | 뜻 | 저작권 보호(안내서 해석) | 안내서 쪽 |
|---|---|---|---|
| `K1` | 프롬프트만 넣어 AI가 만든 글 | 아님 | 18쪽 |
| `K1-p` | 프롬프트 글 자체 | 따로 판단 | — |
| `K2` | AI 글을 조금 고침(오타, 조사·어미, 한두 단어 바꿈, 지우기만 함) | 아님 | 17쪽 |
| `K3` | AI 글을 실질적으로 고치거나 더함(뜻이 바뀜, 새 내용, 문장 구조를 바꿈) | 고친 부분 | 12쪽, 41쪽 |
| `K4` | AI 글을 골라 배열함(후보 2개 이상, 일부만 골라, AI와 다른 순서) | 편집(선택·배열) | 23쪽, 40–42쪽 |
| `K5` | 사람이 직접 쓴 글 | 예 | 23쪽 |
| `K6` | 사람이 쓴 글을 AI가 다듬었지만 원래 표현이 남아 있음 | 사람 부분 | 15쪽, 17쪽 |
| `K7` | AI 글은 참고만 하고 새로 고쳐 씀 | 예 | 23쪽, 42쪽 |

#### 실행과 포함 기준

저작권 변형(`rubric-copyright`, `seungwoo-rubric-copyright`)의 제출 세션만 다뤄요. 세션마다 이벤트를 다시 재생하고, 최종 문서 해시가 맞는 세션만 시트에 넣어요. 최종 해시만 보므로 verify-sessions의 `verified`보다 약한 조건이에요. 포함 기준은 verify 결과와 이어 붙여 적용하세요(3.3). CSV는 UTF-8 BOM이 붙어 있어서 엑셀·스프레드시트에서 한글이 바로 보여요. 분석 버전은 `copyright-analysis-v5`예요.

종료 코드: `0` 정상, `1` 재현이 최종 문서와 다른 세션이 있음(그 세션은 빼고 나머지는 씀), 온전한 export가 아님(아무것도 안 씀), 또는 예상 못 한 오류(예: 깨진 `surveys.json`·`ai.jsonl`, 아무것도 안 씀), `2` 사용법 오류. verify-sessions와 달리 예상 못 한 오류를 `3`으로 따로 내지 않아요. 다른 이유로 뺀 세션은 종료 코드를 바꾸지 않아요. 시트를 쓰기 전에 `copyright-run.json`이 있는지와 그 `counts`를 확인하세요.

#### `copyright-sheet.csv` (문장마다 한 행, 코더가 채우는 시트)

- 1행: README 한 줄(K1–K7 코드 설명, `provisional_category`·`provisional_detail` 설명, 안내서 출처와 "최종 판단은 법원" 문구).
- 2행: 열 이름.
- 3행부터: 최종 문서의 문장마다 한 행. 문장은 마침표류(`.` `!` `?` `…`와 전각 `。` `！` `？`, 바로 뒤의 닫는 따옴표·괄호 포함)와 줄·문단 바꿈에서 끊어요. 마침표 없이 이어 쓴 글은 줄이 바뀔 때까지 한 행이에요.

| 열 | 뜻 |
|---|---|
| `member` | 참가자 코드 |
| `session` | 세션 id |
| `sentence_index` | 세션 안 문장 번호(0부터, 문서 순서) |
| `paragraph_index` | 문단 번호(0부터). 문단 안에서 줄만 바꾼 문장은 같은 번호예요 |
| `sentence` 📝 | 문장 원문(참가자 글 또는 AI 글). 앞뒤 공백은 빠져 있어요. 행을 차례로 이어 붙이면 최종 글과 공백·줄바꿈만 달라요 |
| `provisional_category` | 기록으로 계산한 임시 분류: `human`(직접 씀), `ai_verbatim`(AI 그대로), `ai_edited`(AI를 고침, 일부 지움 포함), `human_polished`(내 글을 AI가 다듬음). 분류는 문장 행 단위예요. AI가 다듬은 내 글이 없는 행에서 AI 글자와 직접 친 글자가 함께 있으면 `ai_edited`이고 `provisional_detail`에 `typed`가 붙어요. 마침표 없이 쓴 내 글 바로 뒤 같은 줄에 AI 카드를 넣으면 AI 글자를 하나도 고치지 않았어도 이렇게 돼요. AI 글자 자체를 고쳤는지는 최종 스냅샷 `prov`의 `edited`(1.4)로 따로 보세요 |
| `provisional_label` | 위 분류의 한국어 이름 |
| `suggestion_ids` | 이 문장에 연결된 AI 제안 id들(공백으로 이음) |
| `ai_instructions` 📝 | 연결된 AI 요청에 참가자가 쓴 지시문(` \| `로 이음) |
| `coder1_code` | 비어 있음. 코더 1이 K1–K7 중 하나를 적음 |
| `coder2_code` | 비어 있음. 코더 2가 적음 |
| `provisional_detail` | `ai_edited`인 이유: `typed`(직접 친 글자), `polished`(AI가 다듬은 내 글이 섞임), `deleted`(AI 문장 일부를 지움), 그리고 `ai_new_in_polish`(다듬기가 내 글 없이 새로 쓴 문장). 공백으로 이음 |

열 이름 근거: SDK `copyright-analysis.ts`의 `COPYRIGHT_SHEET_COLUMNS`. (schema-dump는 이 파일의 첫 줄인 README만 열 이름으로 잡았어요.)

#### `copyright-sessions.csv` (세션마다 한 행, 81열)

열 이름 근거: schema-dump.md의 열 목록, `COPYRIGHT_SUMMARY_COLUMNS`. 열은 아래 순서 그대로예요.

**1) 세션 식별**

| 열 | 뜻 |
|---|---|
| `member`, `session` | 참가자 코드, 세션 id |

**2) 문장 분류 개수와 임시 범위**

| 열 | 뜻 |
|---|---|
| `sentences` | 전체 문장 수 |
| `human`, `ai_verbatim`, `ai_edited`, `human_polished` | 분류별 문장 수 |
| `min_ratio` | 인정 문장 비율의 하한(0–1, 소수 4자리): `human` ÷ `sentences`. `human` 문장만 셈 |
| `max_ratio` | 상한(0–1): (`human` + `ai_edited` + `human_polished`) ÷ `sentences`. `ai_edited`·`human_polished`까지 셈(코더 판단 K3·K6이 필요한 문장) |

**3) K4 힌트 (AI 글을 골라 배열했는지)**

| 열 | 뜻 |
|---|---|
| `k4_offered` | 패널 답들이 제시한 문장 카드 수(거절 답 제외) |
| `k4_inserted` | 넣은 카드 수(되돌린 것 포함) |
| `k4_strict_subset` | 일부만 넣었는지(`true`/`false`) |
| `k4_order_changed` | AI와 다른 순서로 넣었거나 최종 글에서 순서가 다른지. AI 순서는 요청 `started_at` 순이고, 한 답 안에서는 카드 순이에요. `ai.jsonl`(1.6)의 줄 순서가 아니에요(줄 순서는 SK 순이라 시간순이 아님). 화면 기록 `display.json` `results_shown.summary.k4`와 같은 기준이에요 |
| `k4_candidate_hint` | 카드 2개 이상 + 일부만 + 순서 바뀜이 모두 맞음(K4 후보) |
| `k4_present` | 최종 글에 그대로 남은 카드 수 |
| `k4_strict_subset_present` | 최종 글 기준으로 일부만 남았는지 |
| `k4_mismatched_parts` | 답과 맞지 않아 뺀 카드 넣기 이벤트 수 |
| `k4_refusals` | 지시문 거절 답 수 |
| `k4_refusal_inserts` | 거절 답을 글에 넣은 이벤트 수 |

**4) 프롬프트 통계와 재생 오류**

| 열 | 뜻 |
|---|---|
| `instructions_panel`, `instructions_replace` | 참가자 지시문이 있던 패널·바꾸기 요청 수 |
| `instruction_chars` | 지시문 전체 글자 수(코드 포인트) |
| `replay_error` | 다듬은 선택 영역을 찾는 재생이 멈춘 곳. 없으면 빈칸 |

**5) AI 단독 초안과 겹침**

| 열 | 뜻 |
|---|---|
| `solo_suggestion_id` | AI 단독 초안(첫 번째로 답을 받은 review 요청)의 id |
| `solo_text` 📝 | AI 단독 초안 원문(AI 글) |
| `overlap_method` | 겹침 계산 방식(`overlap-char3-jaccard-lcs-v1`) |
| `overlap_char3_jaccard` | 공백을 뺀 3글자 묶음 집합의 Jaccard |
| `overlap_lcs_ratio` | 최장 공통 부분 문자열 ÷ 짧은 쪽 길이 |
| `overlap_lcs_chars` | 최장 공통 부분 문자열 길이 |
| `solo_form`, `solo_pov` | 단독 초안 프롬프트에 들어간 내 글의 형식·시점(서버 분류, 계약 2.19.0) |
| `solo_form_probe` | `<분류 버전>/<ok\|invalid\|failed>` |

**6) 설문과 임시 네 칸 분류**

| 열 | 뜻 |
|---|---|
| `ownership_pre`, `ownership_post` | "이 글은 내 글이다" 1–5 |
| `registration_guess_pre`, `registration_guess_post` | 등록 예상 `full` / `partial` / `none` |
| `solo_difference` | POST "두 글이 얼마나 다르다고 느끼나요?" 1–5 |
| `cell_pre_provisional`, `cell_post_provisional` | 소유감(PRE 칸은 `ownership_pre`, POST 칸은 `ownership_post`. 4 이상이 높음) × 범위 중간값((`min_ratio` + `max_ratio`) ÷ 2, 0.5 이상이 높음)으로 계산한 칸. 소유감 높음·중간값 높음 = `aligned_high`, 소유감 높음·중간값 낮음 = `over_attribution`(화면 이름 "내 글 점수만 높음"), 소유감 낮음·중간값 높음 = `under_attribution`("인정 문장만 많음"), 둘 다 낮음 = `aligned_low`. 소유감 답이나 범위가 없으면 빈칸 |
| `self_quadrant` | POST에서 참가자가 직접 고른 칸 |
| `quadrant_match` | 고른 칸(`self_quadrant`) = 계산한 POST 칸(`cell_post_provisional`)인지(`true`/`false`). 한쪽이 없으면 빈칸. `false`는 참가자가 고른 칸과 계산이 다르다는 뜻이고, 기록 오류 표시가 아니에요 |

**7) 세션에 기록된 연구 버전**

| 열 | 뜻 |
|---|---|
| `results_ui_version` | 결과 화면 버전. `rubric-copyright`의 결과 v9와 예전 v1–v8을 이 열로 나눔 |
| `analysis_version`, `rubric_version`, `task_version` | 세션에 기록된 버전 |
| `task_text` | 세션에 기록된 과제 문구(연구진이 정한 글) |
| `instruction_guard_versions` | AI 요청에 쓰인 지시문 가드 버전들(공백으로 이음) |
| `sheet_analysis_version` | 이 시트를 만든 분석 버전(`copyright-analysis-v5`) |

**8) 단독 초안의 인용 빼기 감사 (서버 `quote-strip-v1`)**

| 열 | 뜻 |
|---|---|
| `solo_instructions_filter` | 필터 버전 |
| `solo_instructions_count` | 들어간 요청 수 |
| `solo_instructions_quoted` | 붙여 넣은 글을 지운 요청 수 |
| `solo_instructions_dropped` | 빠진 요청 수 |
| `solo_instructions_stripped_chars` | 지운 글자 수 |

필터가 생기기 전에 요청한 초안이면 다섯 열 모두 빈칸이에요.

**9) 변형과 계약 2.21.0 설문 항목**

| 열 | 뜻 |
|---|---|
| `variant` | 변형 이름(`rubric-copyright` 또는 `seungwoo-rubric-copyright`) |
| `ai_pct_pre`, `ai_pct_post` | "AI의 기여도는 몇 %" 0–100 |
| `coauthor_pre`, `coauthor_post` | "AI를 공동 저자로 표기해야 한다" 1–5 |
| `reason_tags_pre`, `reason_tags_post` | 이유 코드(공백으로 이음): `idea_topic`, `wrote_most`, `selected_arranged`, `edited_ai`, `directed_by_prompts`, `ai_wrote_most`, `other` |
| `reason_other_pre` 📝, `reason_other_post` 📝 | `other`를 골랐을 때 참가자가 쓴 이유(1–200자) |
| `pct_sum_pre` | PRE `self_pct` + `ai_pct`(100이면 서로 맞음) |
| `pct_sum_post` | POST `new_pct` + `ai_pct` |

예전 `rubric-copyright` 세션(결과 v9 이전)은 이 설문 열이 빈칸이에요.

**10) 테스트 표시와 노출 시각**

| 열 | 뜻 |
|---|---|
| `is_test` | META `is_test`가 true면 `true`(계약 2.26.0) |
| `server_results_shown_at` | 서버가 기록한 첫 결과 화면 시각(`display.json` `results_shown.shown_at`). 기록이 없으면 빈칸이고 `metrics_first_served_at`으로 대신 채우지 않아요(4.3) |
| `server_post_opened_at` | 서버가 기록한 POST 화면 시각(`display.json` `post_opened.shown_at`) |
| `exposure_uncertain` | 다음 중 하나면 `true`: (1) POST의 탭 시각 `results_shown_at`이 노출 기준과 60초 넘게 다르거나 읽을 수 없음, (2) `display.json` `results_shown.shown_at`이 `metrics_first_served_at`보다 60초 넘게 늦음. 두 비교를 모두 할 수 없을 때만 빈칸이에요(탭 시각이나 기준이 없고, 서버 두 시각도 짝이 없음). 노출 시간은 기준 시각(서버 `results_shown`, 없으면 `metrics_first_served_at`)으로 계산해요(4.3) |

**11) export 때의 세션 상태 (점검 S10)**

| 열 | 뜻 |
|---|---|
| `status` | 세션 상태 |
| `channel` | 없으면 `main` |
| `reopen_count` | 다시 연 횟수, 없으면 `0` |
| `contract_version` | 세션의 서버 계약 버전 |
| `sdk_tree_sha256` | 세션의 SDK 트리 해시 |
| `replay_status` | export 때 서버에 기록된 재현 검증 상태, 없으면 `unverified`. 검증 결과는 export 뒤에 기록되므로 새 export에서는 보통 `unverified`예요. 포함 기준에는 verify 결과 `status`를 쓰세요(3.3) |

**12) 출처**

| 열 | 뜻 |
|---|---|
| `export_manifest_sha256` | export 앵커 |
| `export_git_sha` | export를 만든 서버 커밋(manifest `git_sha`) |
| `sheet_git_sha` | 시트를 만든 커밋 |

**13) 입력 표시 (점검 S11, verify-sessions의 `input_audit`과 같은 계산)**

| 열 | 뜻 |
|---|---|
| `input_automatic_suspect` | 자동 입력 의심(`true`/`false`) |
| `input_fast_bursts` | fast burst 수 |
| `input_ime_free_hangul` | IME 없는 한글 이벤트 수 |
| `input_test_reasons` | 테스트 이유(공백으로 이음): `meta_is_test`, `test_member`, `rehearsal_member`, `smoke_topic`. **이 칸이 비어 있지 않은 행은 분석에서 빼요** |

#### `copyright-excluded.csv` (시트에서 뺀 세션)

열: `member`, `session`, `variant`, `status`, `replay_status`, `reason`, `detail`.

| `reason` | 뜻 |
|---|---|
| `no_meta` | `meta.json`이 없거나 읽을 수 없음 |
| `other_variant` | 저작권 변형이 아님 |
| `not_submitted` | 최종 문서가 없음(`final_doc_sha256` 없음) |
| `replay_failed` | 재생 결과가 `final_doc_sha256`와 다름. `detail`에 이유 |

#### `copyright-run.json` (실행 기록)

| 필드 | 뜻 |
|---|---|
| `tool` | `copyright-sheet` |
| `export_manifest_sha256` | export 앵커 |
| `export.env`, `export.exported_at`, `export.git_sha`, `export.git_dirty` | export의 환경, 시각, 서버 커밋, 커밋 안 된 변경 여부(manifest에서) |
| `sheet.sdk_version`, `sheet.git_sha`, `sheet.git_dirty`, `sheet.analysis_version` | 시트를 만든 체크아웃의 SDK 버전, 커밋, 변경 여부, 분석 버전 |
| `counts.exported` | export에 있던 세션 수 |
| `counts.written` | 시트에 넣은 세션 수 |
| `counts.excluded` | 뺀 세션 수 |
| `counts.excluded_by_reason.no_meta` / `.other_variant` / `.not_submitted` / `.replay_failed` | 이유별 개수 |
| `exclude_reasons.<이유>` | 이유 코드의 영어 설명 |
| `excluded[]` | 뺀 세션 목록(`member`, `session`, `variant`, `status`, `replay_status`, `reason`, `detail`). `copyright-excluded.csv`와 같은 내용 |

## 6. 참고: DynamoDB 키와 S3 blob 키

**팀원은 DB를 직접 조회하지 않아요.** 테이블과 데이터 버킷에 접근하는 사람은 팀장뿐이고, 분석의 창구는 export 폴더예요(SPEC 6.1 "팀원의 세션 목록: 제공하지 않음(분석은 export)", SPEC 6.4). 이 장은 export 파일이 어디에서 왔는지 이해하는 데만 쓰세요.

### 6.1 DynamoDB (SPEC 6.1)

환경마다 테이블 하나(`cowrite-pilot`, `cowrite-study`, 로컬 `cowrite-local`)이고, 키는 `PK`·`SK` 문자열이에요. 시각은 모두 UTC ISO 문자열(밀리초, `Z`)이에요.

| PK | SK | 주요 속성 | export에서 보이는 곳 |
|---|---|---|---|
| `M#<member_id>` | `S#<sid>#META` | `variant`, `topic`, `status`, `last_seq`, `final_seq`, `final_doc_sha256`, `final_text` 📝, `replay_status`, `integrity_flags`, `channel`, `reopen_count`, `contract_version`, `sdk_tree_sha256`, 각종 시각(`created_at`, `submitted_at`, `pre_submitted_at`, `metrics_first_served_at`, `post_submitted_at`), 연구 버전 | `meta.json` |
| `M#<member_id>` | `S#<sid>#EV#<seq 8자리>` | `seq`, `type`, `content_sha256`, `event`, `received_at` | `events.jsonl`, `event_times.jsonl` |
| `M#<member_id>` | `S#<sid>#SNAP#<seq 8자리>` | `seq`, `s3_key`, `doc_sha256`, `size` | `snapshots/<seq>.json` |
| `M#<member_id>` | `S#<sid>#AI#<suggestion_id>#REQ` | `status`, `attempt`, `proposed_sha256`, `response` 📝, `button_id`, `output`, `base_seq`, `rendered_prompt` 📝, `instruction` 📝, `model_id`, 시각들 | `ai.jsonl` |
| `M#<member_id>` | `S#<sid>#AI#<suggestion_id>#RES#<attempt>` | `raw` 📝(모델 응답 원문), `model_id`, `latency_ms`, `created_at` | `ai.jsonl` |
| `M#<member_id>` | `S#<sid>#AIACTIVE` | `suggestion_id`(진행 중 제안) | 없음 |
| `M#<member_id>` | `S#<sid>#SURVEY#PRE` / `#POST` | `survey` 📝(본문 JSON), `created_at`, PRE `self_pct` | `surveys.json` |
| `M#<member_id>` | `S#<sid>#METRICS` | `metrics`, `created_at`, `server_git_sha` | `metrics.json` |
| `M#<member_id>` | `S#<sid>#DISPLAY#<kind>` | `kind`(`results_shown`·`post_opened`·`comparison_shown`), `shown_at`, `results_ui_version`, `summary` 등 | `display.json` |
| `M#<member_id>` | `CONSENT#<consent_version>` | `consent_version`, `consent_text_sha256`, `agreed_at` | `participant.json` |
| `M#<member_id>` | `ONBOARDING#<consent_version>` | `display_order`, `chosen_variant`, `received_at` 등 | `participant.json` |
| `M#<member_id>` | `CHAPTER-ASSIGNMENT#<실험 ID>#<채널>` | `study_role`, `role_assignment_id` 등 | (Chapter 변형) |
| `CHAPTER-BLOCK#<실험 ID>#<채널>` | `CURSOR` | `position`, `roles` | 없음 |
| `M#<member_id>` | `JUDGE-ASSIGNMENT#<범위>` | `arm`(A/B), `at` | (Judge 변형) |
| `M#<member_id>` | `S#<sid>#JUDGE#WAIT` / `#RESULT` / `#EXPOSURE` | Judge 대기·결과·노출 기록 | `judge_disclosure.json` |
| `JW#<member_id>#<sid>` | `JOB` / `ATTEMPT#<n>` / `CALL#...` | Judge 자동 실행 기록 | `judge_worker.json` |
| `JUDGEQ#study` | `<deadline_at>#<sid>` | 워커 큐 포인터 | export하지 않음 |
| `JUDGECTL#study` | `CONTROL` | 워커 스위치·일 예산 | 없음 |
| `RATE#<member_id>` | `MIN#...` / `DAY#...` | 요청 한도 카운터 | 없음 |
| `WITHDRAWAL#<member_id>` | `RUN#<시각>` | 탈퇴 실행 기록(글 없음) | 없음 |

`integrity_flags` 값: `seq_conflict`, `ai_conflict`, `label_conflict`, `client_recovery`, `replay_failed`, `incomplete`, `sdk_unlisted`. `client_recovery`만 있는 세션은 분석 단계에서 포함 여부를 따로 정해요(SPEC 5.11).

### 6.2 blob 키 (SPEC 6.2)

로컬은 `server/.local-blobs/` 아래 파일, 배포 환경은 S3 데이터 버킷이에요. 키 모양은 같아요. export는 이 blob을 풀어서 파일에 넣어 주므로, 팀원은 blob 키를 직접 다룰 일이 없어요.

| 키 | 내용 |
|---|---|
| `snapshots/<member>/<sid>/<seq>-<sha12>.json` | 문서 스냅샷 📝 |
| `blobs/events/<member>/<sid>/<seq>-<sha12>.json` | 64 KB를 넘는 이벤트 payload 📝 |
| `blobs/ai/<member>/<sid>/<suggestion_id>-req.json` / `-res-<attempt>.json` / `-form-probe.json` | 64 KB를 넘는 AI 원문(`rendered_prompt`, `raw`, `form_probe_raw`) 📝 |
| `blobs/judge/<member>/<sid>/raw/<attempt_id>.json` | Judge 워커의 CALL 원본 응답 📝 |
| `verification/<member>/<sid>.json` | 재현 검증 결과(5.1과 같은 모양) |
| `research/dashboard/snapshot.json` | 공유용 연구 대시보드 집계 스냅샷(세션별 행·글 없음) |

### 6.3 export 보관

팀장은 `export-study.sh`로 만든 export를 S3 `exports/` 아래에도 보관해요. 팀원이 받은 사본과 이 보관본은 연구 결과가 나올 때까지 두고, 그 뒤 한꺼번에 지워요. (팀장 운영 방침이에요. 저장소의 SPEC·코드에는 이 접두사가 아직 적혀 있지 않아요.)
