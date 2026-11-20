#!/usr/bin/env bash
# Decides what a PR needs to check, from the list of changed files (one path per line on stdin).
# Prints three lines for $GITHUB_OUTPUT:
#   editor=none|some|all   some = only the variants in `variants`
#   variants=<space-separated variant names>
#   server=true|false
#   infra=true|false      server/infra: terraform fmt/validate and the function unit test (plan/apply run on the lead PC)
# Unknown paths fall back to checking everything, so a new kind of file is never skipped by mistake.
set -euo pipefail

editor=none
server=false
infra=false
variants=""

add_variant() {
  case " $variants " in *" $1 "*) ;; *) variants="${variants:+$variants }$1" ;; esac
}

while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in
    *.md | docs/*) ;; # documents only: nothing to build or test
    .gitignore | */.gitignore) ;; # CI checks out committed files only, so ignore rules change nothing it builds
    editor/variants/*/*)
      v=${f#editor/variants/}
      v=${v%%/*}
      # A deleted variant cannot be checked on its own; check everything instead.
      if [ -d "editor/variants/$v" ]; then add_variant "$v"; else editor=all; fi
      ;;
    editor/*) editor=all ;; # SDK, scripts, lockfile, workspace files: every variant depends on them
    server/infra/*) infra=true ;; # fmt/validate + function test; plan/apply run on the lead PC
    server/*) server=true ;;
    contract/*) editor=all; server=true ;; # shared mock<->server contract table, run by vitest and pytest
    *) editor=all; server=true; infra=true ;; # .github/, root files, anything new
  esac
done

if [ "$editor" = none ] && [ -n "$variants" ]; then editor=some; fi
[ "$editor" = all ] && variants=""

echo "editor=$editor"
echo "variants=$variants"
echo "server=$server"
echo "infra=$infra"
