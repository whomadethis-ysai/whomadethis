#!/usr/bin/env bash
# Archive tags for preview builds (editor SPEC 8.7): every preview deploy of the branch
# preview/<variant>/<version> at commit <sha> leaves the tag
#
#   archive/preview/<variant>/<version>/<sha>        (annotated, <sha> = full 40-hex commit)
#
# so the code a preview session was written with (META client_build_git_sha, channel
# preview:<variant>/<version>) stays in the repository after the branch is gone. A preview
# branch may be deleted only when the tag for its current head is on origin.
#
#   preview-archive.sh tag-name <variant>/<version> <sha>    # print the tag name (checks the format)
#   preview-archive.sh tag <variant>/<version> <sha> [--push] [--message <text>]
#                                                             # create the tag here; --push also on origin
#   preview-archive.sh status                                 # every origin preview branch: head archived?
#   preview-archive.sh can-delete <variant>/<version>         # exit 0 only if the head's tag is on origin
#
# Reads origin with `git ls-remote` only; pushes nothing without --push. Run from any directory
# inside the repository. Options: --remote <name> (default origin) before the command.
set -euo pipefail

REMOTE=origin
if [ "${1:-}" = --remote ]; then REMOTE="$2"; shift 2; fi
cmd="${1:-}"; shift || true

die() { echo "preview-archive: $*" >&2; exit 2; }
usage() { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

VARIANT_RE='^(_template|[a-z][a-z0-9]*(-[a-z0-9]+)+)$'
VERSION_RE='^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'
SHA_RE='^[0-9a-f]{40}$'

# "<variant>/<version>" (or "preview/<variant>/<version>") → sets VARIANT, VERSION.
parse_preview() {
  local p="${1#preview/}" extra
  IFS=/ read -r VARIANT VERSION extra <<< "$p"
  [ -z "${extra:-}" ] && [[ "${VARIANT:-}" =~ $VARIANT_RE ]] && [[ "${VERSION:-}" =~ $VERSION_RE ]] ||
    die "미리보기 이름은 <변형>/<버전>이어야 해요(버전: 소문자·숫자·하이픈, 1–32자): $1"
}
check_sha() { [[ "$1" =~ $SHA_RE ]] || die "커밋은 소문자 hex 40자여야 해요: $1"; }
tag_name() { echo "archive/preview/$VARIANT/$VERSION/$1"; }

# Commit a remote ref points at ("" if absent); an annotated tag is peeled (^{}).
remote_commit() {
  local out
  out=$(git ls-remote "${REMOTE}" "$1" "$1^{}") || die "${REMOTE}을(를) 읽지 못했어요"
  { echo "$out" | awk -v r="$1^{}" '$2 == r { print $1; f = 1 } END { exit !f }' ||
    echo "$out" | awk -v r="$1" '$2 == r { print $1 }'; } | head -n1
}

case "$cmd" in
  tag-name)
    [ $# -eq 2 ] || usage
    parse_preview "$1"; check_sha "$2"; tag_name "$2" ;;

  tag)
    [ $# -ge 2 ] || usage
    parse_preview "$1"; check_sha "$2"; sha="$2"; shift 2
    push=0; msg=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --push) push=1 ;;
        --message) msg="$2"; shift ;;
        *) usage ;;
      esac
      shift
    done
    git cat-file -e "$sha^{commit}" 2>/dev/null || die "커밋 $sha 이(가) 이 저장소에 없어요 (git fetch ${REMOTE})"
    name=$(tag_name "$sha")
    if git rev-parse -q --verify "refs/tags/$name" >/dev/null; then
      [ "$(git rev-parse "refs/tags/$name^{commit}")" = "$sha" ] || die "태그 $name 이(가) 다른 커밋을 가리켜요"
      echo "이미 있음: $name"
    else
      git tag -a "$name" "$sha" -m "${msg:-preview $VARIANT/$VERSION at $sha}"
      echo "만듦: $name"
    fi
    if [ "$push" = 1 ]; then
      have=$(remote_commit "refs/tags/$name")
      if [ -z "$have" ]; then
        git push -q "${REMOTE}" "refs/tags/$name:refs/tags/$name"
        echo "${REMOTE}에 올림: $name"
      elif [ "$have" = "$sha" ]; then
        echo "${REMOTE}에 이미 있음: $name"
      else
        die "${REMOTE}의 $name 이(가) 다른 커밋($have)을 가리켜요"
      fi
    fi ;;

  status)
    [ $# -eq 0 ] || usage
    refs=$(git ls-remote --heads --tags "${REMOTE}") || die "${REMOTE}을(를) 읽지 못했어요"
    missing=0; n=0
    while read -r sha ref; do
      branch="${ref#refs/heads/}"
      if ! ( parse_preview "$branch" ) 2>/dev/null; then
        echo "건너뜀(이름 형식 아님): $branch"; continue
      fi
      parse_preview "$branch"; n=$((n + 1))
      name=$(tag_name "$sha")
      if echo "$refs" | awk -v r="refs/tags/$name" '$2 == r || $2 == r "^{}" { f = 1 } END { exit !f }'; then
        echo "보관됨  $branch  ${sha:0:12}"
      else
        echo "미보관  $branch  ${sha:0:12}  (태그 $name 없음)"; missing=$((missing + 1))
      fi
    done < <(echo "$refs" | awk '$2 ~ /^refs\/heads\/preview\// { print $1, $2 }')
    echo "미리보기 브랜치 ${n}개, 머리 커밋이 보관되지 않은 것 ${missing}개"
    [ "$missing" = 0 ] ;;

  can-delete)
    [ $# -eq 1 ] || usage
    parse_preview "$1"
    head=$(remote_commit "refs/heads/preview/$VARIANT/$VERSION")
    [ -n "$head" ] || { echo "${REMOTE}에 preview/$VARIANT/$VERSION 브랜치가 없어요"; exit 1; }
    name=$(tag_name "$head")
    tagged=$(remote_commit "refs/tags/$name")
    if [ "$tagged" = "$head" ]; then
      echo "지워도 됨: preview/$VARIANT/$VERSION (${head:0:12}, $name)"
    else
      echo "지우면 안 됨: 머리 커밋 ${head:0:12}의 태그 $name 이(가) ${REMOTE}에 없어요" >&2
      exit 1
    fi ;;

  *) usage ;;
esac
