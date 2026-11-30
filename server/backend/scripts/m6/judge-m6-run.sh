#!/usr/bin/env bash
# M6: Judge 워커 유료 실측(합성 세션 2개). 팀장이 자기 터미널에서만 실행합니다.
#
#   server/backend/scripts/m6/judge-m6-run.sh --dry-run   # 계획만 출력(네트워크·AWS 호출 없음)
#   server/backend/scripts/m6/judge-m6-run.sh             # 실제 실행(기본 프로필 세션 2개: 유료 호출 약 40번)
#   server/backend/scripts/m6/judge-m6-run.sh --profile real-size --sessions 5   # B6 실제 크기(최초 76번)
#
# 선행: PR #99 머지, study API에 JUDGE_ENQUEUE_ENABLED=true + JUDGE_ENQUEUE_TEST_ONLY=true(기본)
# 배포, 워커는 --worker-paused false 리비전 + CONTROL paused(judge_control --pause) 상태로
# desired 1. 자세한 것은 같은 폴더의 README.md.
#
# 환경 변수(팀장이 직접 설정, 스크립트는 값을 출력하지 않음):
#   M6_STUDY_TOKEN   study 팀 계정(lead) 토큰. `read -rs M6_STUDY_TOKEN; export M6_STUDY_TOKEN`
#   AWS_PROFILE 등   cowrite-study DynamoDB를 읽고 쓰는 팀장 자격 증명(judge_control과 같음)
#   M6_API_BASE      기본 https://study.whomadethis.dev/api/v1
#   M6_DDB_TABLE     기본 cowrite-study
#   M6_DDB_ENDPOINT  기본 비어 있음(실제 DynamoDB). 로컬 리허설만 http://localhost:8001
#   M6_DATA_BUCKET   정리 명령에 넣을 study 데이터 버킷(없으면 자리표시로 출력)
#   M6_TEST_MEMBERS  배포의 STUDY_TEST_MEMBERS가 기본(lead,member1–member4)과 다를 때 같은 목록
set -euo pipefail
set +x  # never trace: the token is in the environment

M6_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"  # <repo>/server/backend/scripts/m6
DRY_RUN=0
REPO="${M6_REPO:-}"
COUNT=2
PROFILE=default
TIMEOUT_SEC=420
OUT=""
API_BASE="${M6_API_BASE:-https://study.whomadethis.dev/api/v1}"
DDB_TABLE_NAME="${M6_DDB_TABLE:-cowrite-study}"
DDB_ENDPOINT="${M6_DDB_ENDPOINT:-}"
DATA_BUCKET_NAME="${M6_DATA_BUCKET:-<study 데이터 버킷: terraform output의 task_settings.data_bucket>}"

usage() {
  sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

옵션:
  --dry-run          계획만 출력. 네트워크·AWS·uv·node를 부르지 않음
  --repo PATH        PR #99가 머지된 저장소(기본 M6_REPO 또는 이 스크립트가 있는 저장소)
  --profile P        합성 세션 프로필: default(고정 글 5문단, 기본) 또는 real-size(real-size-plan.json의
                     R1–R5, B6 실제 크기 wire. README "실제 크기 프로필")
  --sessions N       합성 세션 수(기본 2. default는 1–2, real-size는 1–5이고 계획 순서대로 R1부터)
  --timeout SEC      resume 뒤 judge-preparation을 기다리는 최대 시간(기본 420)
  --out DIR          결과 폴더(기본 ~/m6-runs/<UTC 시각>, 권한 700)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --repo) REPO="$2"; shift ;;
    --sessions) COUNT="$2"; shift ;;
    --profile) PROFILE="$2"; shift ;;
    --timeout) TIMEOUT_SEC="$2"; shift ;;
    --out) OUT="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "멈춤: 모르는 인자 $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

case "$PROFILE" in
  default) case "$COUNT" in 1|2) ;; *) echo "멈춤: default 프로필의 --sessions는 1 또는 2" >&2; exit 2 ;; esac ;;
  real-size) case "$COUNT" in 1|2|3|4|5) ;; *) echo "멈춤: real-size 프로필의 --sessions는 1–5" >&2; exit 2 ;; esac ;;
  *) echo "멈춤: --profile은 default 또는 real-size" >&2; exit 2 ;;
esac
# Chapters per session: default always 5; real-size R1–R5 as the offline check built them
# (tests/test_judge_b6_real_size.py, 2026-11-29: 3·4·3·4·5 = 19). The study AI can change a split.
REAL_SIZE_CHAPTERS=(3 4 3 4 5)
CHAPTERS=0
for i in $(seq 1 "$COUNT"); do
  if [ "$PROFILE" = real-size ]; then CHAPTERS=$((CHAPTERS + REAL_SIZE_CHAPTERS[i - 1])); else CHAPTERS=$((CHAPTERS + 5)); fi
done
INITIAL_CALLS=$((CHAPTERS * 4))  # 2 models x 2 repeats
MAX_CALLS=$((INITIAL_CALLS * 2))  # each slot at most 2 tries (technical retry or the extra round)
if [ "$PROFILE" = real-size ]; then
  SESSION_LINE="${COUNT}개(real-size R1–R${COUNT}, 글뭉치 합 ${CHAPTERS}개: 오프라인 측정값 3·4·3·4·5 기준, study AI 답에 따라 달라질 수 있음)"
  BUDGET_NOTE="B6 real-size 최악 예약은 세션당 최대 약 1.11달러(R5, 글뭉치 5개 × 약 38.7 KB)라 기본 JUDGE_SESSION_BUDGET_USD 1.00보다 큼: 워커를 --judge-session-budget-usd 1.50으로 배포했는지 확인"
else
  SESSION_LINE="${COUNT}개(글뭉치 5개씩)"
  BUDGET_NOTE="기본 프로필은 작은 글이라 세션 예산 기본 1.00달러 안"
fi
case "$TIMEOUT_SEC" in ''|*[!0-9]*) echo "멈춤: --timeout은 초(정수)" >&2; exit 2 ;; esac
if [ -z "$REPO" ]; then REPO="$(cd "$M6_DIR/../../../.." && pwd)"; fi
REPO="$(cd "$REPO" && pwd)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT:-$HOME/m6-runs/$STAMP}"
BACKEND="$REPO/server/backend"
EDITOR_DIR="$REPO/editor"
PRICES="$BACKEND/judge_worker/prices.verified.json"
CLIENT="$EDITOR_DIR/scripts/m6-client.mts"
STATS="$BACKEND/scripts/m6/m6_stats.py"

# Real DynamoDB only for cowrite-study over https; a local rehearsal needs both an endpoint and a
# table that is not a deployed one.
if [ -z "$DDB_ENDPOINT" ]; then
  if [ "$DDB_TABLE_NAME" != "cowrite-study" ]; then
    echo "멈춤: 실제 DynamoDB는 cowrite-study만 씁니다(M6_DDB_TABLE=$DDB_TABLE_NAME)." >&2; exit 2
  fi
  case "$API_BASE" in https://*) ;; *) echo "멈춤: study API는 https만" >&2; exit 2 ;; esac
else
  case "$DDB_TABLE_NAME" in cowrite-pilot|cowrite-study)
    echo "멈춤: 로컬 엔드포인트에 배포 테이블 이름을 쓰지 않습니다." >&2; exit 2 ;;
  esac
  DATA_BUCKET_NAME=""  # a local rehearsal keeps blobs in DATA_LOCAL_DIR, never in S3
fi

# Backend commands get the table settings and never the participant token.
backend() {
  (cd "$BACKEND" && env -u M6_STUDY_TOKEN DDB_TABLE="$DDB_TABLE_NAME" DDB_ENDPOINT_URL="$DDB_ENDPOINT" \
    uv run "$@")
}
judge_control() { backend python -m scripts.judge_control "$@"; }
client() {
  (cd "$EDITOR_DIR" && M6_API_BASE="$API_BASE" M6_REPO="$REPO" node --import tsx "$CLIENT" "$@")
}
# Only with `&`: the background subshell execs node, so $! is the poller and the EXIT trap's
# kill reaches it.
client_bg() {
  cd "$EDITOR_DIR" || exit 2
  M6_API_BASE="$API_BASE" M6_REPO="$REPO" exec node --import tsx "$CLIENT" "$@"
}
# m6_stats.py (read-only DynamoDB) with the table settings and without the token.
stats() {
  (cd "$BACKEND" && env -u M6_STUDY_TOKEN PYTHONPATH=. DDB_TABLE="$DDB_TABLE_NAME" DDB_ENDPOINT_URL="$DDB_ENDPOINT" \
    uv run python "$STATS" "$@")
}
# The queue check before any paid call: every JUDGEQ#study pointer must be a test session (META
# is_test; a local rehearsal, which has no is_test, only this run's sessions). Refuses, never asks.
check_queue() {
  if [ -z "$DDB_ENDPOINT" ]; then stats --check-queue "$@"; else stats --check-queue --local "$@"; fi
}
# Printed on every failed or interrupted real run (from the EXIT trap) and in --dry-run.
rollback_text() {
  cat <<EOF
# M6 실패·중단 뒤 원복(참가자 영향 없이 되돌리기)
# 1) CONTROL은 paused로 둡니다. 확인: 아래 출력의 첫 줄이 'CONTROL   paused=yes'
cd "$BACKEND" && DDB_TABLE=$DDB_TABLE_NAME DDB_ENDPOINT_URL=$DDB_ENDPOINT uv run python -m scripts.judge_control --show
# 2) API의 enqueue를 끕니다: study API를 --judge-enqueue-enabled false로 다시 배포
#    (팀장 배포 스크립트, server/infra/README.md "켜는 순서"). --judge-enqueue-test-only는 true 그대로.
#    끈 뒤 새 v7 세션은 400 judge_disabled이고, 이미 큐에 있는 합성 세션의 JOB은 deadline에 닫힘.
# 3) 남은 합성 세션은 cleanup.txt의 명령으로 지웁니다(유료 호출 전이면 바로, 뒤면 청구 대사 뒤).
EOF
}

# cleanup_text "<every created sid>" <member> "<half-made sids>"
cleanup_text() {
  local sids="$1" member="$2" half="${3:-}" flags="" revoked=""
  for sid in $sids; do flags="$flags --session $sid"; done
  [ -z "$half" ] || revoked=" --token-revoked"
  cat <<EOF
# 정리(다음 날 청구 대사가 끝난 뒤. CALL의 토큰 기록이 대사 근거라 그 전에는 지우지 않음.
# 유료 호출 전에 멈춘 실행이면 대사할 것이 없으니 바로 지워도 됩니다)
# 1) 보고만(지울 항목 수 확인)
cd "$BACKEND" && DDB_TABLE=$DDB_TABLE_NAME DDB_ENDPOINT_URL=$DDB_ENDPOINT DATA_BUCKET=$DATA_BUCKET_NAME \\
  uv run python -m scripts.withdraw_member --member $member --allow-team$flags
# 2) 지우기(워커는 CONTROL paused. 동결된 세션의 JOB이 아직 열려 있어도 paused면 --judge-stopped)
cd "$BACKEND" && DDB_TABLE=$DDB_TABLE_NAME DDB_ENDPOINT_URL=$DDB_ENDPOINT DATA_BUCKET=$DATA_BUCKET_NAME \\
  uv run python -m scripts.withdraw_member --member $member --allow-team$flags --judge-stopped$revoked --apply
EOF
  if [ -n "$half" ]; then
    cat <<EOF
# 만들다 멈춘 세션: $half
# 제출 전에 멈췄으면 status=writing이라 withdraw_member가 --token-revoked를 요구합니다. 팀 계정
# 토큰은 빼지 않습니다: 이 세션에 쓰는 것은 멈춘 M6 클라이언트뿐이라, 다른 M6 실행이 돌고 있지
# 않음을 확인한 뒤 위 2)처럼 --token-revoked를 붙여 지웁니다.
EOF
  fi
}

# cleanup.txt from state.json (also when create stopped halfway): every created sid, and those
# that never finished (no entry in sessions).
write_cleanup() {
  [ -f "$OUT/state.json" ] || return 0
  local lines all half
  # shellcheck disable=SC2016  # JavaScript, not shell expansion
  lines="$(cd "$EDITOR_DIR" && node -e '
const s = require(process.argv[1]); const done = new Set((s.sessions || []).map(x => x.sid));
const all = s.created_sids || [];
console.log(all.join(" ")); console.log(all.filter(x => !done.has(x)).join(" "));' "$OUT/state.json")" || return 1
  all="$(printf '%s\n' "$lines" | sed -n 1p)"
  half="$(printf '%s\n' "$lines" | sed -n 2p)"
  [ -n "$all" ] || return 0
  cleanup_text "$all" "$MEMBER" "$half" > "$OUT/cleanup.txt"
}

checklist() {
  cat <<'EOF'
기록할 것(M6 실측표):
  [ ] 대기 시간: 세션별 resume→done, 동결→done(이 출력·stats.json의 wait.sec). 2개뿐이라 P95는
      호출 단위(call_sec p95, n≈최초 호출 수)로 보고, 세션 P95는 본 연구 초기 세션으로 다시 잼
  [ ] 호출 시간 p50/p95/max(모델별), deadline까지 남은 시간(end_before_deadline_sec)
  [ ] CALL 상태 분포(succeeded 외 failed·timeout·invalid_response·unknown_billing 수), round=extra 수
  [ ] 토큰(모델별 입력·출력)과 토큰×검증 요금 USD, CONTROL 예약 합과의 차이
  [ ] ECS 메모리·CPU: CloudWatch AWS/ECS MemoryUtilization·CPUUtilization
      (ClusterName=cowrite-study, ServiceName=cowrite-study-judge-worker, 1분 Maximum, 실행 구간)
      태스크 1024 MB 기준 최대 사용률 → MB로 적기
  [ ] 충돌 비율: 로그 그룹 /ecs/cowrite-study-judge-worker Logs Insights
      fields event, kind | filter kind like /Conflict/ or event in ["start_retry_later","publish_condition"]
      | stats count() by event, kind
      분모는 call_started + call_finished 수(같은 구간). 충돌 수 / 분모
  [ ] 경보: judge-worker-* 4개가 울렸는지(heartbeat·job_closed·budget_daily·alarm)
  [ ] 다음 날: Cost Explorer(서비스 Bedrock, 사용 유형별 Nova 2 Lite 서울 global·DeepSeek V3.2
      us-east-1 입력·출력 토큰)와 위 토큰·USD 대사. 차이가 나면 이유(재시도·늦은 응답·추가 청구)
  [ ] 대사 뒤 정리 명령(cleanup.txt) 실행, 정리 결과(지운 항목 수) 기록
EOF
}

if [ "$DRY_RUN" = 1 ]; then
  cat <<EOF
[dry-run] 네트워크·AWS 호출 없이 계획만 출력합니다.

대상
  API        $API_BASE
  DynamoDB   table=$DDB_TABLE_NAME endpoint=${DDB_ENDPOINT:-'(실제 AWS)'}
  저장소     $REPO
  결과 폴더  $OUT (권한 700)
  프로필     $PROFILE
  세션       $SESSION_LINE
  호출       최초 ${INITIAL_CALLS}번(글뭉치 ${CHAPTERS}개 × 모델 2 × 반복 2), 재시도·추가 라운드 포함 최대 ${MAX_CALLS}번
  예산       $BUDGET_NOTE
  토큰       M6_STUDY_TOKEN $( [ -n "${M6_STUDY_TOKEN:-}" ] && echo '설정됨' || echo '아직 없음(실행 전 read -rs로 설정)')

순서
  0. 로컬 확인: judge_control.py·prices.verified.json·editor node_modules 존재
  1. GET /health(계약 2.30.0 이상, 같은 2.x) · GET /me(테스트 계정만: M6_TEST_MEMBERS, 기본 lead·member1–member4) · GET /sessions/judge-consent
  2. judge_control --show: CONTROL paused=yes 확인(아니면 멈춤). m6_stats.py --check-queue: 큐에
     is_test가 아닌 세션의 포인터가 하나라도 있으면 멈춤(묻지 않음). 다른 테스트 세션 포인터만
     있으면 yes를 물음(resume하면 그 JOB도 처리됨)
  3. 세션 ${COUNT}개(--profile $PROFILE): POST /sessions(v7, 동의 true) → lease → events(default는 합성 글 1건, real-size는 계획의 타이핑·AI 요청) → submit →
     survey/pre → GET doc·ai로 증거 계산까지 모든 세션을 먼저 준비한 뒤, 세션마다 POST /chapters(동결, JOB·큐 포인터) →
     chapter-reviews(글뭉치마다) → judge-preparation(첫 대기)을 연달아 함(deadline이 몇 초 안에 함께 시작). 만든 세션 ID는 바로 state.json에 남고,
     중간에 멈춰도 종료 처리가 cleanup.txt를 씀
  3b. 실제 DynamoDB면 m6_stats.py --check-is-test: 만든 세션이 모두 META is_test=true가 아니면 멈춤
  3c. resume 바로 전에 --check-queue 다시(테스트 아닌 포인터가 생겼으면 멈춤)
  4. judge_control --resume   ← 여기서부터 유료 호출. 끝나면(오류·Ctrl+C 포함) 자동으로 --pause
     (종료 처리 중에는 Ctrl+C를 무시하고, pause가 실패하면 한 번 더 시도)
  5. judge-preparation을 2초마다 폴링, 모두 done이거나 ${TIMEOUT_SEC}초까지
  6. judge_control --pause
  7. judge_control --show --member <m> --session <sid> (세션마다), m6_stats.py(토큰·USD·시간)
  8. 요약·체크리스트·정리 명령 출력, \$OUT에 저장
  실패·중단: CONTROL --pause(실패하면 한 번 더)와 paused 확인, 원복 안내(rollback.txt) 출력

정리 명령(실행하지 않음, 예시):
$(cleanup_text "<sid1> <sid2>" lead)

$(rollback_text)

$(checklist)
EOF
  exit 0
fi

# --- real run -----------------------------------------------------------------------------------
if [ -z "${M6_STUDY_TOKEN:-}" ]; then
  echo "멈춤: M6_STUDY_TOKEN이 없습니다. read -rs M6_STUDY_TOKEN; export M6_STUDY_TOKEN" >&2; exit 2
fi
for path in "$BACKEND/scripts/judge_control.py" "$PRICES" "$EDITOR_DIR/node_modules" \
  "$EDITOR_DIR/packages/editor-sdk/src/chapter-analysis.ts" "$CLIENT" "$STATS"; do
  [ -e "$path" ] || { echo "멈춤: $path 없음(PR #99 머지·pnpm install 확인)" >&2; exit 2; }
done
# 2.30.0 or a later minor (2.30.0 adds the per-JOB Judge method on top of PR #99's 2.29.0 shell).
grep -Eq '^CONTRACT_VERSION = "2\.(3[0-9]|[4-9][0-9])\.[0-9]+"' "$BACKEND/app/config.py" ||
  { echo "멈춤: 저장소 계약이 2.30.0 이상이 아닙니다(Judge 방법 선택 머지 확인)." >&2; exit 2; }

umask 077
mkdir -p "$OUT"
chmod 700 "$OUT"
LOG="$OUT/run.log"
exec > >(tee -a "$LOG") 2>&1
echo "M6 실측 시작 $(date -u +%FT%TZ)  결과 $OUT"

echo "== 1. API 확인"
client preflight "$OUT"
MEMBER="$(cat "$OUT/member.txt")"

echo "== 2. CONTROL 확인"
SHOW="$(judge_control --show)"
echo "$SHOW"
echo "$SHOW" | grep -q '^CONTROL   paused=yes' ||
  { echo "멈춤: CONTROL이 paused가 아닙니다. judge_control --pause 뒤 다시 실행하세요." >&2; exit 2; }
if ! check_queue; then
  echo "멈춤: 큐에 테스트 세션이 아닌 포인터가 있습니다. resume하면 참가자 JOB이 처리되므로 M6를 하지 않습니다(API의 JUDGE_ENQUEUE_TEST_ONLY 확인)." >&2
  rollback_text | tee "$OUT/rollback.txt"
  exit 2
fi
if ! echo "$SHOW" | grep -q '^큐        포인터 0개'; then
  echo "주의: 큐에 다른 테스트 세션 포인터가 있습니다. resume하면 그 JOB도 처리됩니다."
  read -r -p "계속하려면 yes: " answer
  [ "$answer" = yes ] || { echo "멈춤: 사용자가 멈춤." >&2; exit 2; }
fi

RESUMED=0
POLL_PID=""
# shellcheck disable=SC2317  # called through the EXIT trap
on_exit() {
  local code=$?
  # A second Ctrl+C must not kill the safety pause: ignored signals stay ignored in the children
  # (uv, python), so the pause runs to the end.
  trap '' INT TERM
  set +e
  if [ -n "$POLL_PID" ]; then kill "$POLL_PID" 2>/dev/null; fi
  if [ "$RESUMED" = 1 ]; then
    echo "== 종료 처리: judge_control --pause"
    judge_control --pause || { echo "다시 시도: judge_control --pause"; judge_control --pause; } ||
      echo "경고: --pause 실패. 바로 직접 실행하세요: judge_control --pause"
    if judge_control --show | grep -q '^CONTROL   paused=yes'; then
      echo "확인: CONTROL paused=yes"
    else
      echo "경고: CONTROL이 paused로 보이지 않습니다. 바로 judge_control --pause를 실행하세요."
    fi
  fi
  if [ "$code" != 0 ]; then
    rollback_text > "$OUT/rollback.txt"
    echo "실패·중단(종료 코드 $code). 원복 안내($OUT/rollback.txt):"
    cat "$OUT/rollback.txt"
  fi
  if [ ! -s "$OUT/cleanup.txt" ] && write_cleanup && [ -s "$OUT/cleanup.txt" ]; then
    echo "만든 세션이 남았습니다. 정리 명령($OUT/cleanup.txt):"
    cat "$OUT/cleanup.txt"
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT TERM

echo "== 3. 합성 세션 ${COUNT}개 만들기(--profile $PROFILE, 유료 호출 없음)"
echo "   최초 호출 ${INITIAL_CALLS}번, 최대 ${MAX_CALLS}번. $BUDGET_NOTE"
client create "$OUT" "$COUNT" --profile "$PROFILE"
SIDS="$(cd "$EDITOR_DIR" && node -e 'const s=require(process.argv[1]);console.log(s.created_sids.join(" "))' "$OUT/state.json")"
write_cleanup

if [ -z "$DDB_ENDPOINT" ]; then
  echo "== 3b. META is_test 확인(유료 호출 전)"
  stats --check-is-test "$OUT/state.json" ||
    { echo "멈춤: is_test가 아닌 세션은 참가자 코호트에 섞입니다. resume하지 않았습니다. 정리 명령: $OUT/cleanup.txt" >&2; exit 2; }
fi

echo "== 3c. 큐 다시 확인(resume 바로 전)"
check_queue "$OUT/state.json" ||
  { echo "멈춤: 큐에 테스트 세션이 아닌 포인터가 생겼습니다. resume하지 않았습니다." >&2; exit 2; }

echo "== 4. judge_control --resume (유료 호출 시작)"
RESUMED=1
now_ms() { node -e 'console.log(new Date().toISOString())'; }
judge_control --resume
T_RESUME="$(now_ms)"  # after the CONTROL write (CONTROL updated_at above is the exact time)
echo "resume $T_RESUME"

echo "== 5. judge-preparation 폴링(최대 ${TIMEOUT_SEC}초)"
# In the background + wait so a signal to this script runs the pause at once.
POLL_CODE=0
client_bg poll "$OUT" "$TIMEOUT_SEC" &
POLL_PID=$!
wait "$POLL_PID" || POLL_CODE=$?
POLL_PID=""

echo "== 6. judge_control --pause"
judge_control --pause
RESUMED=0
T_PAUSE="$(now_ms)"

echo "== 7. 상태·비용"
for sid in $SIDS; do
  judge_control --show --member "$MEMBER" --session "$sid" | tee -a "$OUT/show.txt" || true
done
stats "$OUT/state.json" "$PRICES" || echo "경고: m6_stats 실패"

echo "== 8. 요약"
# shellcheck disable=SC2016  # JavaScript template literals, not shell expansion
(cd "$EDITOR_DIR" && node -e '
const s = require(process.argv[1]); const resume = Date.parse(process.argv[2]);
for (const one of s.sessions) {
  const p = (s.poll || {})[one.sid] || {};
  const done = p.done_at ? Date.parse(p.done_at) : null;
  const sec = t => done ? ((done - Date.parse(t)) / 1000).toFixed(1) + "초" : "done 아님";
  console.log(`${one.sid}  동결→done ${sec(one.frozen_at)}  resume→done ${done ? ((done - resume) / 1000).toFixed(1) + "초" : "done 아님"}  진행 변화 ${(p.timeline || []).map(x => x.progress).join("→")}  폴링 오류 ${p.errors ?? 0}`);
}' "$OUT/state.json" "$T_RESUME")
echo "resume $T_RESUME → pause $T_PAUSE  (ECS·로그 조회 구간)"
echo
checklist | tee "$OUT/checklist.txt"
echo
echo "정리 명령($OUT/cleanup.txt):"
cat "$OUT/cleanup.txt"
echo
echo "결과 폴더: $OUT (state.json·stats.json·show.txt·run.log, 글·토큰 없음)"
exit "$POLL_CODE"
