#!/usr/bin/env bash
# The tip of a stack is red: which pull request brought that in? Goes from the tip towards main and
# tries at each one only what is still red. What passes there was broken by the one above.
#
#   find-broken.sh <red-at-commit.sh>
#
# Prints JSON such as [{"number": 12, "files": ["everything"]}]; number 0 means it's red on main too.
# In GitHub Actions only: it checks out other commits here and deletes what isn't in git. Needs git with the whole history, curl and jq.
set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = true ] || { echo "In GitHub Actions only: this deletes what isn't in git." >&2; exit 1; }
: "${RED:?}" "${BASE:?}" "${NUMBER:?}" "${GH_TOKEN:?}"
main=main

# The commits further down may have an older one, or none.
at_commit="$RUNNER_TEMP/red-at-commit.sh"
cp "$1" "$at_commit"

# The open pull requests under this one, and at the end the commit of main that the stack began with.
below=()
while [ "$BASE" != "$main" ] && [ "${#below[@]}" -lt 50 ]; do
  pull="$(curl -fsS --retry 3 -G -H "Authorization: Bearer $GH_TOKEN" -d state=open \
    --data-urlencode "head=${GITHUB_REPOSITORY%%/*}:$BASE" \
    "$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/pulls" | jq -c '.[0] // empty')"
  [ -n "$pull" ] || break
  below+=("$(jq -r '"\(.number) \(.head.sha)"' <<<"$pull")")
  BASE="$(jq -r .base.ref <<<"$pull")"
done
below+=("0 $(git merge-base "origin/$main" HEAD)")

found='[]'
broke() { # <number> <names as JSON>
  found="$(jq -c --argjson number "$1" --argjson files "$2" \
    'if $files == [] then . else . + [{$number, $files}] end' <<<"$found")"
}

above="$NUMBER"
for one in "${below[@]}"; do
  read -r number commit <<<"$one"
  printf '\n== %s, pull request %s: %s\n' "$commit" "$number" "$RED" >&2
  git checkout --quiet --force --detach "$commit"
  git clean -ffdxq # What a newer commit installed or built must not help or harm an older one.
  # The token is for this program, not for the tests of a branch.
  answer="$(env -u GH_TOKEN NAMES="$(jq -r '.[]' <<<"$RED")" bash "$at_commit")"
  still="$(jq -cs --argjson red "$RED" 'if length == 1 and (.[0] | type) == "array"
    then .[0] as $still | $red | map(select(IN($still[])))
    else error("red-at-commit.sh has to print one JSON list") end' <<<"$answer")"
  broke "$above" "$(jq -c --argjson still "$still" '. - $still' <<<"$RED")"
  RED="$still"
  [ "$RED" != '[]' ] || break
  above="$number"
done
broke 0 "$RED"
echo "$found"
