# Judge 모델 비교 (#106)

승인된 `JUDGE_PROMPT_V1`과 SDK 검증기(`validateJudgment`)를 그대로 써서, 같은 Evidence Packet을 여러 Bedrock 모델에 한 번씩 보내 형식·인용 통과와 판단을 비교하는 도구입니다. 운영 워커·study DB·참가자 세션은 쓰지 않습니다. 연구용 브랜치이며 main에 합치지 않습니다.

## 2026-11-28 사전 테스트 (`data/`)
- 입력: M6 합성 세션 2개(테스트 계정 lead)의 Packet 10개입니다. M6 CALL의 `packet_sha256`과 같은 바이트입니다. 합성 글은 사람 입력 1건이고 AI 요청은 0건이라, 정답은 네 차원 모두 "1"(structure는 `not_applicable`도 맞음)입니다.
- 모델: Nova 2 Lite(global), DeepSeek V3.2, GPT-OSS 120B·20B, Qwen3 32B(us-east-1). Claude Haiku는 계정에서 쓸 수 없음(이용 약관 `NOT_AVAILABLE`).
- 방식: `plain`(지금 워커와 같은 요청), `structured`(Converse `outputConfig` JSON 스키마). Nova는 `outputConfig`를 거절했습니다(`data/nova-structured-rejected.jsonl`, 과금 없음).
- 설정: temperature 0, maxTokens 2048, 재시도 없음, 호출 1회씩, 90회 약 0.18달러.
- 결과 요약과 해석: #106 코멘트.

| 파일 | 내용 |
|---|---|
| `data/packets.json` | system 프롬프트(승인 바이트에서 추출, `prompt_sha256`), Packet 10개(`packet_json` = 워커가 보내는 바이트) |
| `data/calls.jsonl` | 호출 90회의 원응답 `text`, `reasoning` 블록 여부, `stop`, `usage`, `latency_ms`, `wall_s` |
| `data/results.json` | 검증 결과: 원형·코드 블록 한 겹 벗김(`valid_raw`·`valid_norm`), 오류 코드, 등급 |

모든 글은 합성 글이고 참가자 자료는 없습니다.

## 다시 돌리기
```bash
# 1) server/backend/: 세션 하나씩 export (팀장 자격 증명. 합성·테스트 세션만)
DDB_TABLE=cowrite-study DDB_ENDPOINT_URL= DATA_BUCKET=<study 데이터 버킷> \
  uv run python -m scripts.export --out <export-dir> --session <member>/<sid>
# 2) editor/: Packet 뽑기
node --import tsx scripts/experiments/judge-model-compare/extract-packets.mts <dir>/packets.json <export-dir>...
# 3) server/backend/: 호출 (유료. 모델·방식 거르기: nova-2-lite:plain 등)
eval "$(aws configure export-credentials --format env)"
uv run python -I ../../editor/scripts/experiments/judge-model-compare/call-models.py <dir> [model:mode ...]
# 4) editor/: 검증
node --import tsx scripts/experiments/judge-model-compare/validate.mts <dir>
```
- `call-models.py`의 `MODELS`가 후보 목록입니다. 호출마다 `calls.jsonl`에 한 줄씩 붙습니다.
- 구조화 출력의 첫 스키마 컴파일은 최대 약 90초 걸립니다(24시간 캐시). 처음 몇 호출의 `wall_s`는 따로 봅니다.
- 이번 `data/`는 이 순서로 다시 만들어지는 것을 확인했습니다. Packet 바이트와 검증 결과가 같습니다.

## 2026-11-28 Packet 축소·실험 프롬프트 (`reduce/`)
#106 scope+compact 실험의 원 코드와 입력입니다. 참가자 원문은 없습니다.

| 파일 | 내용 |
|---|---|
| `reduce/reduce.py` | scope·compact·scope+compact 변환(결정적, LLM 없음). 남기는 문자열은 모두 원래 증거 텍스트의 부분 문자열. `python3 reduce.py <dir>`는 `<dir>/kimi3/packets.json`을 읽어 `<dir>/reduce/<variant>/packets.json`을 씀 |
| `reduce/prompt-v1-exp-noexample.json` | 실험 프롬프트 `V1-exp-noexample`: `JUDGE_PROMPT_V1`의 출력 예시(등급 값·코드 블록)만 필드·타입 명세로 바꿈. `system`은 보낸 바이트, `prompt_sha256` 포함 |
| `reduce/study-export-manifest.json` | 11/28 study 전체 export의 `manifest.json`(파일별 sha256, 세션 ID). 비교 묶음의 study Packet 20개와 검증 영수증 8개가 가리키는 `export_manifest_sha256`(`8159db92…`)의 원본 |
