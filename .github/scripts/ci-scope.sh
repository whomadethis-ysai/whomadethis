#!/usr/bin/env bash
# Decides what a PR needs to check, from the list of changed files (one path per line on stdin).
# Prints the scope for $GITHUB_OUTPUT:
#   editor=none|some|all   some = only the variants in `variants`
#   variants=<space-separated variant names>
#   server=true|false
#   infra=true|false      server/infra: terraform fmt/validate and the function unit test (plan/apply run on the lead PC)
#   dashboard=true|false # local research dashboard type and unit tests, and its Astryx version's typecheck and build
# Unknown paths fall back to checking everything, so a new kind of file is never skipped by mistake.
set -euo pipefail

editor=none
server=false
infra=false
dashboard=false
variants=""

add_variant() {
  case " $variants " in *" $1 "*) ;; *) variants="${variants:+$variants }$1" ;; esac
}

while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in
    editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md) # read as data by the SDK judge tests, the server publish script and the dashboard
      editor=all; server=true; dashboard=true ;;
    *.md | docs/*) ;; # documents only: nothing to build or test
    .gitignore | */.gitignore) ;; # CI checks out committed files only, so ignore rules change nothing it builds
    research-dashboard/*) dashboard=true ;;
    editor/scripts/verify-export-session.mts) dashboard=true ;;
    # The dashboard's Astryx version: a workspace package but not a variant, so it never
    # reaches editor=all/variants (deploy-variants.yml must not upload it; the lead uploads it by hand).
    editor/apps/research-dashboard/*) dashboard=true ;;
    # Archived variants: outside the pnpm workspace, never built, checked or deployed (their pilot
    # pages stay as they were). `git diff --name-only` detects renames, so a variant moved here
    # (git mv) is listed only by its archive paths, never as editor/variants/<v>/* deletions.
    # Check every variant then, so the workspace and lockfile still match after the move.
    editor/archive/*) editor=all ;;
    editor/packages/editor-sdk/* | editor/package.json | editor/pnpm-*.yaml)
      editor=all; dashboard=true ;;
    editor/variants/_template/package.json) add_variant _template; dashboard=true ;;
    editor/variants/*/*)
      v=${f#editor/variants/}
      v=${v%%/*}
      # A deleted variant cannot be checked on its own; check everything instead.
      if [ -d "editor/variants/$v" ]; then add_variant "$v"; else editor=all; fi
      ;;
    editor/*) editor=all ;; # SDK, scripts, lockfile, workspace files: every variant depends on them
    server/infra/*) infra=true ;; # fmt/validate + function test; plan/apply run on the lead PC
    server/*) server=true ;;
    contract/*) editor=all; server=true; dashboard=true ;; # shared mock<->server contract table, run by vitest and pytest
    *) editor=all; server=true; infra=true; dashboard=true ;; # .github/, root files, anything new
  esac
done

if [ "$editor" = none ] && [ -n "$variants" ]; then editor=some; fi
[ "$editor" = all ] && variants=""

echo "editor=$editor"
echo "variants=$variants"
echo "server=$server"
echo "infra=$infra"
echo "dashboard=$dashboard"
