#!/usr/bin/env bash
# Run a selection of the Node.js corpora: any set of modules, files and shards.
#
# Usage:
#   tools/select_tests.sh [selection] --zun <path> --ext <lib> [runner options]
#   tools/select_tests.sh [selection] --list
#
# Selection:
#   MODULE...          module names (`fs net http`), or `all` (the default)
#   --changed [REF]    only the modules whose src/ or test/ directory differs
#                      from REF (default origin/main)
#   --filter REGEX     only the test files whose name matches
#   --failed           only the files the committed RESULTS.md records as failing
#   --shard I/N        one of N slices, so N machines split the same selection
#
# `--tsv FILE` is emptied once and then collects every module's results. After a
# sharded run, concatenate the shards' files and render the reports with
# `tools/select_tests.sh all --from-tsv merged.tsv`. `compare OLD NEW` prints
# the tests whose result differs between two such files and exits 1 if any test
# that passed in OLD does not pass in NEW. Everything else is handed to
# tools/run_node_tests.sh, which documents it.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "${1:-}" = compare ]; then
  [ $# -eq 3 ] || { echo "usage: select_tests.sh compare OLD.tsv NEW.tsv" >&2; exit 2; }
  awk -F'\t' '
    { key = $1 "\t" $2 }
    NR == FNR { old[key] = $3; next }
    { new[key] = $3; if ($3 == "pass") now++; if (old[key] == "pass") was++; row[key] = $4
      if (old[key] == "pass" && $3 != "pass") { lost++; print "LOST\t" $4 }
      else if (old[key] != "pass" && $3 == "pass") { won++; print "WON\t" key } }
    END {
      for (k in old) if (old[k] == "pass" && !(k in new)) { lost++; was++; print "LOST\t" k "\tnot run" }
      printf "before %d, after %d: %d won, %d lost\n", was, now, won, lost
      exit lost > 0
    }' "$2" "$3"
  exit $?
fi

modules=(); pass=(); changed=0; ref=origin/main; tsv=""
while [ $# -gt 0 ]; do
  case "$1" in
    --changed) changed=1; shift
      case "${1:-}" in ''|--*) ;; *) ref="$1"; shift;; esac;;
    --tsv) tsv="$2"; pass+=("$1" "$2"); shift 2;;
    --failed|--list) pass+=("$1"); shift;;
    --*) [ $# -ge 2 ] || { echo "$1 needs a value" >&2; exit 2; }
      pass+=("$1" "$2"); shift 2;;
    *) modules+=("$1"); shift;;
  esac
done
known=(); for list in "$ROOT"/test/*/NODE_TESTS.txt; do known+=("$(basename "$(dirname "$list")")"); done
if [ ${#modules[@]} -eq 0 ] || [ "${modules[0]}" = all ]; then modules=("${known[@]}"); fi
for module in "${modules[@]}"; do
  [ -f "$ROOT/test/$module/NODE_TESTS.txt" ] || { echo "unknown module '$module'; one of: ${known[*]}" >&2; exit 2; }
done
if [ "$changed" = 1 ]; then
  files="$(git -C "$ROOT" diff --name-only "$ref" --)" || exit 2
  kept=()
  for module in "${modules[@]}"; do
    dir="$module"; [ "$module" != test_runner ] || dir=test
    if grep -Eq "^(src/$dir|test/$module)/" <<< "$files"; then kept+=("$module"); fi
  done
  [ ${#kept[@]} -gt 0 ] || { echo "no module differs from $ref"; exit 0; }
  modules=("${kept[@]}")
fi
[ -z "$tsv" ] || : > "$tsv"
status=0
for module in "${modules[@]}"; do
  bash "$ROOT/tools/run_node_tests.sh" --module "$module" ${pass[@]+"${pass[@]}"} || status=1
done
exit $status
