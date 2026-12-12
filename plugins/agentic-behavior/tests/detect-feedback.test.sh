#!/usr/bin/env bash
# Tests for hooks/scripts/detect-feedback.sh. Run: bash plugins/agentic-behavior/tests/detect-feedback.test.sh
set -u
HOOK="$(cd "$(dirname "$0")/.." && pwd)/hooks/scripts/detect-feedback.sh"
fail=0

run() { jq -n --arg p "$1" '{prompt:$p}' | bash "$HOOK"; }

expect_hit() { # prompt, expected substring
  local out; out="$(run "$1")"
  if [[ "$out" == *"$2"* ]] && printf '%s' "$out" | jq -e '.hookSpecificOutput.hookEventName=="UserPromptSubmit"' >/dev/null; then
    echo "PASS hit : $1"
  else echo "FAIL hit : $1 -> '$out'"; fail=1; fi
}
expect_silent() {
  local out; out="$(run "$1")"
  if [ -z "$out" ]; then echo "PASS quiet: $1"; else echo "FAIL quiet: $1 -> '$out'"; fail=1; fi
}

expect_hit "bad job" "bad job"
expect_hit "Bad job. You pushed to main." "bad job"
expect_hit "  BAD JOB!" "bad job"
expect_hit "that was a bad job on the PR description" "bad job"
expect_hit "good job" "good job"
expect_hit "Good job, the PR body was clear" "good job"
expect_hit "good job on the rebase" "good job"

# qa-5 #1: branch comes from the leading phrase, not any "bad job" substring
expect_hit "good job on the bad job queue fix" "good job (positive feedback)"
expect_hit "bad job on the good job rollout" "bad job (negative feedback)"
# qa-5 #2: "-ing" tails are feedback
expect_hit "good job fixing the PR body" "good job"
expect_hit "bad job skipping the tests" "bad job"

expect_silent "good job market analysis please"
expect_silent "find me a good jobs board"
expect_silent "please do a good job on this"
expect_silent "the bad job queue is stuck"
expect_silent "good job market trends in Berlin"
expect_silent "bad job queue is backed up"
expect_silent "fix the failing test"
expect_silent ""

# user_prompt field fallback + garbage input must not crash or output
out="$(printf '%s' '{"user_prompt":"bad job"}' | bash "$HOOK")"
[[ "$out" == *"bad job"* ]] && echo "PASS user_prompt fallback" || { echo "FAIL user_prompt fallback"; fail=1; }
out="$(printf '%s' 'not json' | bash "$HOOK")"; rc=$?
{ [ -z "$out" ] && [ "$rc" = 0 ]; } && echo "PASS non-JSON input quiet" || { echo "FAIL non-JSON input"; fail=1; }

# resolved log path: default, env override, skill name
out="$(run "bad job")"
[[ "$out" == *"agentic-behavior:correct-behavior"* && "$out" == *"docs/orchestration/correction-log.md"* ]] && echo "PASS default log path + skill name" || { echo "FAIL default log path: $out"; fail=1; }
out="$(jq -n '{prompt:"good job"}' | CORRECT_BEHAVIOR_LOG=custom/log.md bash "$HOOK")"
[[ "$out" == *"custom/log.md"* ]] && echo "PASS env log path override" || { echo "FAIL env override: $out"; fail=1; }

exit $fail
