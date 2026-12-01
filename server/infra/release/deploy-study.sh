#!/usr/bin/env bash
# Deploys one study release tag (study-vX.Y or study-vX.Y.Z) to study.whomadethis.dev.
# Run from the repository root of a checkout of that tag (GitHub Actions deploy-study.yml, or the
# lead's local fallback deploy-study.sh, which makes a worktree at the tag). Rolling back is
# deploying an earlier tag: its own code, its own study.env, its own copy of this script.
#
#   server/infra/release/deploy-study.sh --tag study-v1.0 --outputs <STUDY_ENV_OUTPUTS file> [--server | --site]
#
# --server: API image (built once per commit; ECR tags are immutable) -> new task definition from
#   study.env -> service update -> rollout COMPLETED on the new revision -> health git_sha = tag commit.
# --site: SDK tests, each study editor (check --build-only, upload, route smoke), the onboarding app,
#   the old-address redirects and the site root page. Needs the server to speak the SDK's contract.
# Neither prints participant data. AWS credentials come from the environment (Actions: the OIDC
# deploy roles; local: the lead's). The Judge worker is not deployed here (lead's local script).
set -euo pipefail

TAG=""; OUTPUTS=""; DO_SERVER=1; DO_SITE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG=$2; shift 2 ;;
    --outputs) OUTPUTS=$2; shift 2 ;;
    --server) DO_SITE=0; shift ;;
    --site) DO_SERVER=0; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
die() { printf '\n\033[31mFAILED: %s\033[0m\n' "$*" >&2; [ -n "${GITHUB_ACTIONS:-}" ] && echo "::error::$*"; exit 1; }
summary() { [ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "$*" >> "$GITHUB_STEP_SUMMARY"; return 0; }

ROOT=$(git rev-parse --show-toplevel); cd "$ROOT"
[ -f "$OUTPUTS" ] || die "--outputs file missing (STUDY_ENV_OUTPUTS)"

say "release $TAG"
echo "$TAG" | grep -Eq '^study-v[0-9]+\.[0-9]+(\.[0-9]+)?$' || die "tag must look like study-v1.0 or study-v1.0.1: '$TAG'"
[ "$(git cat-file -t "refs/tags/$TAG" 2>/dev/null)" = tag ] || die "$TAG is not an annotated tag (git tag -a)"
SHA=$(git rev-parse "refs/tags/$TAG^{commit}")
[ "$(git rev-parse HEAD)" = "$SHA" ] || die "checkout is $(git rev-parse HEAD), $TAG is $SHA"
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "the checkout has changes"
# Released code is reviewed code: the commit is on main or on a release/study-* branch.
on=""
for b in $(git for-each-ref --format='%(refname)' refs/remotes/origin/main 'refs/remotes/origin/release/study-*'); do
  git merge-base --is-ancestor "$SHA" "$b" && { on=${b#refs/remotes/origin/}; break; }
done
[ -n "$on" ] || die "$SHA is not on origin/main or origin/release/study-* (git fetch?)"
echo "commit $SHA (on $on)"

# shellcheck source=study.env
. server/infra/release/study.env
o() { jq -r "$1" "$OUTPUTS"; }
ECR=$(o .task_settings.ecr_repository_url); CLUSTER=$(o .github_actions_backend.ECS_CLUSTER)
SERVICE=$(o .github_actions_backend.ECS_SERVICE); SITE=$(o .site_url)
SITE_BUCKET=$(o .github_actions_editor.SITE_BUCKET); CONFIG_BUCKET=$(o .github_actions_editor.CONFIG_BUCKET)
DIST=$(o '.cloudfront_distribution_id // empty')
for v in "$ECR" "$CLUSTER" "$SERVICE" "$SITE" "$SITE_BUCKET" "$CONFIG_BUCKET"; do
  [ -n "$v" ] && [ "$v" != null ] || die "STUDY_ENV_OUTPUTS is missing a value"
done
case "$SITE" in *study*) ;; *) die "not the study site: $SITE" ;; esac
summary "### study 배포 \`$TAG\`"
summary "커밋 \`$SHA\` ($on), 사이트 $SITE"

if [ $DO_SERVER = 1 ]; then
  say "server: image"
  if aws ecr describe-images --repository-name "${ECR##*/}" --image-ids imageTag="$SHA" >/dev/null 2>&1; then
    echo "image $SHA already in ECR (rollback or redeploy): not built again"
  else
    aws ecr get-login-password | docker login --username AWS --password-stdin "${ECR%%/*}" >/dev/null
    docker build --platform linux/amd64 -f server/backend/Dockerfile --target api -t "$ECR:$SHA" .
    docker push "$ECR:$SHA" >/dev/null
  fi
  say "server: task definition -> service"
  TMPD=$(mktemp -d); trap 'rm -rf "$TMPD"' EXIT
  python3 server/backend/scripts/render_taskdef.py --env study --outputs "$OUTPUTS" \
    --image "$ECR:$SHA" --git-sha "$SHA" --bedrock-model-id "$MODEL" \
    --study-variants "$STUDY_VARIANTS" --judge-disclosure-enabled "$JUDGE" \
    --research-viewers "$VIEWERS" ${CONSENT:+--required-consent-version "$CONSENT"} \
    ${JUDGE_ENQUEUE:+--judge-enqueue-enabled "$JUDGE_ENQUEUE"} \
    ${JUDGE_ENQUEUE_TEST_ONLY:+--judge-enqueue-test-only "$JUDGE_ENQUEUE_TEST_ONLY"} \
    ${JUDGE_DEADLINE:+--judge-deadline-sec "$JUDGE_DEADLINE"} \
    ${JUDGE_METHOD:+--judge-method "$JUDGE_METHOD"} > "$TMPD/taskdef.json"
  PREVIOUS=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" --query 'services[0].taskDefinition' --output text)
  TASKDEF=$(aws ecs register-task-definition --cli-input-json "file://$TMPD/taskdef.json" \
    --query taskDefinition.taskDefinitionArn --output text)
  echo "previous ${PREVIOUS##*/} -> new ${TASKDEF##*/}"
  aws ecs update-service --cluster "$CLUSTER" --service "$SERVICE" --task-definition "$TASKDEF" >/dev/null
  echo "waiting until the service is stable (a few minutes)"
  aws ecs wait services-stable --cluster "$CLUSTER" --services "$SERVICE"
  rollout=""
  for _ in $(seq 60); do
    rollout=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
      --query 'services[0].deployments[0].[taskDefinition,rolloutState]' --output text)
    case "$rollout" in *IN_PROGRESS) sleep 10 ;; *) break ;; esac
  done
  case "$rollout" in "$TASKDEF"*COMPLETED) ;; *) die "rollout did not complete on ${TASKDEF##*/} (circuit breaker rollback?): $rollout" ;; esac
  now=""
  for _ in $(seq 20); do
    now=$(curl -sf --max-time 10 "$SITE/api/v1/health" | jq -r .git_sha || true); [ "$now" = "$SHA" ] && break; sleep 6
  done
  [ "$now" = "$SHA" ] || die "health git_sha is '$now', expected $SHA"
  echo "server ok (${TASKDEF##*/})"
  summary "- 서버: \`${PREVIOUS##*/}\` → \`${TASKDEF##*/}\`, health git_sha 확인"
fi

if [ $DO_SITE = 1 ]; then
  cd editor
  vpath() { node --input-type=module -e 'const m = await import("./packages/editor-sdk/build/buttons-env.mjs"); console.log(m.variantMainPath(process.argv[1]))' "$1"; }
  say "site: prepare"
  pnpm install --frozen-lockfile >/dev/null
  need=$(sed -n 's/^export const CONTRACT_VERSION = "\([0-9.]*\)";$/\1/p' packages/editor-sdk/src/api.ts)
  have=$(curl -sf --max-time 10 "$SITE/api/v1/health" | jq -r '.contract_version // empty' || true)
  if [ -z "$have" ] || [ "${have%%.*}" != "${need%%.*}" ] || [ "$(printf '%s\n%s\n' "$need" "$have" | sort -V | head -n1)" != "$need" ]; then
    die "server contract '${have:-?}', SDK $need: deploy the server first"
  fi
  echo "server contract $have >= SDK $need"
  pnpm --filter @whomade/editor-sdk typecheck
  pnpm --filter @whomade/editor-sdk test
  for v in $(echo "$STUDY_VARIANTS" | jq -r '.[]') onboarding; do
    say "site: $v"
    GITHUB_SHA="$SHA" NEXT_PUBLIC_API_BASE=/api/v1 NEXT_PUBLIC_JUDGE_DISCLOSURE=1 pnpm check "$v" --build-only || die "$v: check/build failed"
    GITHUB_SHA="$SHA" node scripts/upload-variant.mjs "$v" --site-bucket "$SITE_BUCKET" --config-bucket "$CONFIG_BUCKET" || die "$v: upload failed"
    node scripts/smoke-routes.mjs "$v" --base "$SITE" --sha "$SHA" || die "$v: route smoke failed"
    if [ "$v" = onboarding ]; then p=/onboarding; else p=$(vpath "$v"); fi
    echo "ok $SITE$p/"
    summary "- \`$v\`: $SITE$p/"
  done

  say "site: old addresses -> new"
  node scripts/upload-legacy-redirects.mjs --site-bucket "$SITE_BUCKET"
  [ -n "$DIST" ] && aws cloudfront create-invalidation --distribution-id "$DIST" \
    --paths "/v/junhyun-review/*" "/v/rubric-copyright/*" --query Invalidation.Id --output text >/dev/null
  for old in junhyun-review rubric-copyright rubric-copyright/onboarding; do
    for _ in $(seq 20); do curl -s "$SITE/v/$old/" | grep -q '주소가 바뀌었어요' && break; sleep 6; done
    curl -s "$SITE/v/$old/" | grep -q '주소가 바뀌었어요' || die "/v/$old/ does not forward"
  done
  cd "$ROOT"

  say "site: root -> /onboarding/"
  aws s3 cp server/infra/release/study-root/index.html "s3://$SITE_BUCKET/index.html" \
    --content-type "text/html; charset=utf-8" --cache-control no-cache --only-show-errors
  [ -n "$DIST" ] && aws cloudfront create-invalidation --distribution-id "$DIST" --paths / /index.html \
    --query Invalidation.Id --output text >/dev/null
  code=""
  for _ in $(seq 20); do code=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/"); [ "$code" = 200 ] && break; sleep 6; done
  [ "$code" = 200 ] && curl -s "$SITE/" | grep -q '"/onboarding/"' || die "the root does not forward to /onboarding/ ($code)"
  summary "- 옛 주소 넘김, 루트 → /onboarding/ 확인"
fi

say "done"
echo "$TAG ($SHA): $(curl -sf "$SITE/api/v1/health" | jq -c '{git_sha,contract_version}')"
