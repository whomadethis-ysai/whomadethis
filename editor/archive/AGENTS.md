# 보관한 변형

더 이상 쓰지 않는 에디터 변형을 기록으로 남겨 둔 곳입니다. 평소 작업에서는 이 폴더를 읽거나 고치지 않습니다.

- `variants/<변형>/`: `seung-coauthor`, `seung-hallmark`, `seung-meta-template`, `seung-wmt`, `rubric-copyright`(결과 v1–v8. 지금의 `editor/variants/rubric-copyright/`는 결과 v9부터).
- pnpm 워크스페이스(`pnpm-workspace.yaml`의 `variants/*`), `pnpm check`, CI(`.github/scripts/ci-scope.sh`는 보관 폴더 자체를 검사하지 않고, 그 아래 문서 아닌 파일이 바뀌면(보관으로 옮기는 `git mv` 포함) 워크스페이스·잠금 파일이 맞는지 보려고 모든 변형을 검사), 파일럿 배포(팀장 로컬 배포 스크립트와 예전 `deploy-variants.yml` 모두 `editor/variants/*/`만)에서 빠졌습니다. 그래서 의존성(`node_modules`)도 없고 빌드되지 않습니다.
- 이미 파일럿에 배포된 화면(`/v/<변형>/`)과 설정(`buttons.yaml`)은 그대로 남습니다. 단, `rubric-copyright`는 다음 배포 때 결과 v9 화면으로 바뀝니다.
- 세션 기록의 변형 이름은 그대로 남으므로, 같은 이름으로 새 변형을 만들 수 없습니다(`pnpm new-variant`가 거절. 폴더가 없는 예전 미리보기 이름 `seungwoo-rubric-copyright`도 스크립트의 `RETIRED_NAMES`로 거절). 분석 때 따로 보는 조건(예: 쓰는 동안 출처를 보여 준 `seung-hallmark`)과, 기록을 읽는 데 쓰는 서버·SDK의 이름 목록(예: 저작권 변형 `COPYRIGHT_VARIANTS`)은 그대로입니다.
- 다시 쓰려면 팀장 승인 뒤 `git mv editor/archive/variants/<변형> editor/variants/<변형>`으로 되돌리고 `pnpm install`, `pnpm check <변형>`을 돌립니다(그동안 바뀐 SDK에 맞춰 고칠 것이 있을 수 있음).
