#!/usr/bin/env bash
# find-broken.sh starts this at every commit it tries. NAMES has what was red so far, one name per
# line. Prints those that are red at this commit too, as a JSON list; [] if all pass.
# If it fails itself, the search ends and nobody is named.
set -euo pipefail
exec 3>&1 1>&2 # Only the answer at the end goes out; everything else goes to the log.

# CHANGE these three. `setup` and `passes` may have several lines: the first that fails ends them.
# What the tests need at this commit. Not part of the tests: if it fails, nothing is known about them.
setup() { npm ci; }
# Does it exist at this commit? What doesn't exist yet can't be red.
exists() { [ "$1" = everything ] || [ -e "$1" ]; }
# One command for everything: leave out "$1". By name: only that one, such as `npx jest "$1"`.
passes() { npm test; }

setup
red=()
while IFS= read -r name; do
  exists "$name" </dev/null || continue
  # Not `passes || …`: there bash would go on after a command that fails, and only the last would count.
  set +e
  (set -e; passes "$name") </dev/null
  code=$?
  set -e
  [ "$code" = 0 ] || red+=("$name")
done <<<"$NAMES"
jq -nc '$ARGS.positional' --args ${red[@]+"${red[@]}"} >&3
