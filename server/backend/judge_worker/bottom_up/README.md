# vendoring한 B0/B6 (Judge 방법 `judge-b6-pnoexample-2x2`)

계약 2.30.0. 팀원이 #106(11/29)에서 동결한 Evidence Packet B6와 P-noexample 지시문을 워커가 그대로 쓰기 위한 폴더입니다. TypeScript로 옮기지 않고, 팀원의 Python을 바이트 그대로 두고 얇은 어댑터로 감쌉니다. 동작 설명은 server SPEC 5.13 "자동 실행의 방법"을 봅니다.

| 경로 | 내용 |
|---|---|
| `handoff/` | 팀원 handoff `cowrite-judge-handoff v2 2026-11-29`의 복사본. `code/`(B0 `bottom_up.py`·`packet_replay.py`, B6 `optimization/representations.py`, 검증기 `phase1_validation.py`의 `dual()`과 그것이 import하는 `handoff_cli.py`·`b8/`·`context-audit/`, 팀원 테스트), `contracts/`, `prompts/`(P-noexample 지시문은 저장소에 이 한 벌뿐), `phase1/`(golden 6개), `candidate-manifest.json`, `package-files.json`, `requirements.txt` |
| `VENDOR.json` | 출처, `package-files.json`·`candidate-manifest.json`·지시문의 SHA-256, 빼 둔 파일 목록(`reports/`와 최상위 `*.txt` 문서 6개: 코드가 읽지 않음) |
| `vendor_check.py` | `verify_vendor()`: 모든 파일이 `package-files.json`과 같고, 목록 밖 파일(`__pycache__` 제외)도 빠진 파일도 없고, 두 manifest와 지시문이 `VENDOR.json`의 고정값과 같고, candidate-manifest의 `source_sha256`이 코드 6개와 같은지. 다르면 `ValueError` |
| `adapter.py` | `python -I -B adapter.py build\|validate\|selftest`. stdin JSON 하나, stdout ASCII JSON 한 줄. Node Runner(`editor-sdk/tools/bottom-up-adapter.ts`)가 짧게 띄우는 자식 프로세스 |

## 고치지 않는다

- `handoff/` 아래 파일은 한 글자도 고치지 않습니다(포맷터·린터도 돌리지 않음: ruff `extend-exclude`, pytest `testpaths`는 `tests`만). 바꿀 것이 있으면 어댑터에서 감쌉니다.
- 어댑터는 팀원 코드의 내부 이름(`bottom_up.Archive`, `bottom_up.write_output`, `bottom_up.run`, `handoff_cli.generate`·`verify`, `phase1_validation.dual`)에 기대므로, `tests/test_judge_b6_adapter.py`가 vendoring한 CLI `bottom_up.py generate`와 바이트까지 같은지로 고정합니다.
- 어댑터는 참가자 글이 든 파일을 쓰지 않고(`write_output`을 메모리로 바꿈), 실패 때는 stdout에 `{"error":"b0_build"}` 또는 `{"error":"b6_integrity"}`만 내고 종료 코드 3으로 끝납니다. 예외 이름은 stderr로만 가고 Node가 버립니다. 이 줄 없이 끝난 자식(시간 초과, 신호·OOM, 출력 없는 0 아닌 종료)은 Node가 결정적이 아닌 `adapter_timeout`·`adapter_unavailable`로 바꾸고, `validate`는 Python이 읽지 못하는 응답(`RecursionError`·`MemoryError`)을 실패가 아니라 무효 응답(`invalid_json` + `reply_parse_limit`)으로 돌려줍니다. 영수증(별칭 → V1 근거 ID)은 메모리에만 있습니다.

## 같은지 확인 (server/backend/에서)

```bash
uv run python -m judge_worker.bottom_up.vendor_check                  # 고정값 출력, 다르면 실패
.venv/bin/python -I -B judge_worker/bottom_up/adapter.py selftest </dev/null   # phase1 1번 B6 sha256 36fc87dd…
uv run pytest -q tests/test_judge_b6_vendor.py tests/test_judge_b6_adapter.py # golden 6개 바이트 비교(hash seed 2개), 팀원 스위트, 어댑터 oracle
JUDGE_DISCLOSURE_ENABLED=true uv run python -m judge_worker --check   # 두 방법의 system 해시, vendoring 해시, selftest (로컬 fake)
```

Python은 3.14 이상, PyYAML이 필요합니다(워커 이미지는 `.venv`의 Python을 쓰고 빌드 때 `selftest`를 돌림). 팀원 스위트 중 비공개 archive(`judge-compare-raw-20261128.tgz`)나 `BASELINE bottom-up-20261128`이 있어야 하는 4개는 저장소에 그 자료가 없어 `tests/test_judge_b6_vendor.py`가 뺍니다. `test_phase1`에는 `jsonschema<5`가 필요합니다(dev 의존성).

## 다시 vendoring하는 순서

팀원이 handoff를 새로 동결했을 때만 합니다. 동결한 방법의 결과를 바꾸는 것이므로 팀원 결정과 팀장 승인이 먼저 있어야 합니다.

1. 새 handoff를 저장소 밖 빈 폴더에 두고, 그 `package-files.json`의 모든 해시가 맞는지 먼저 확인합니다.
2. `handoff/`를 지우고 새 handoff를 `cp -p`로 복사합니다. `VENDOR.json`의 `excluded`에 있는 파일만 뺍니다(새로 생긴 문서·보고서가 코드에서 읽히지 않는지 grep으로 확인하고 목록에 더함). `package-files.json`은 자기 자신을 적지 않으므로 따로 복사합니다.
3. `VENDOR.json`의 `source`·세 해시를 새 값으로 바꿉니다.
4. 지시문이나 B6 형식이 바뀌었으면 같은 방법 이름을 재사용하지 않고 새 방법을 더합니다(이미 쌓인 기록이 이어 받기에서 `wire_drift`·`prompt_mismatch`가 되지 않게). 고정값이 여러 곳에 있으니 `grep -rn 'f07f7bdc\|762f18bc\|8bbf6098\|36fc87dd'`로 모두 찾습니다(`scripts/publish_judge.py`, `judge_worker/calls.py`, `adapter.py`, `editor-sdk/src/offline/judge-contract.ts`·`judge-b6.ts`, Dockerfile, 테스트, 문서).
5. 위 "같은지 확인"을 모두 돌리고, 계약 버전과 SPEC·문서를 같이 고칩니다. CI(`.github/scripts/ci-scope.sh`)는 아직 `handoff/` 변경에 서버 검사만 돌리므로(`*.md`는 아무것도 안 돎, editor SPEC 8장 CI 범위 표) 아래도 로컬에서 돌립니다.

   ```bash
   cd editor && pnpm --filter @whomade/editor-sdk exec vitest run test/judge-b6.test.ts test/chapter-report-b6.test.ts
   cd editor && pnpm --filter @whomade/editor-sdk build:judge-worker     # 번들이 새 지시문을 넣는지
   cd editor && pnpm --filter @whomade/editor-sdk exec tsc -p ../../../research-dashboard/tsconfig.json \
     && node --import tsx --test-isolation=none --test ../../../research-dashboard/test/report.test.mts   # 대시보드(f07f7bdc 픽스처)
   ```
