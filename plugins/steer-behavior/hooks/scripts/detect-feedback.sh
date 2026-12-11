#!/usr/bin/env bash
# detect-feedback.sh — UserPromptSubmit hook for steer-behavior.
#
# Programmatic trigger: when the prompt STARTS with "bad job" or "good job"
# (optionally "that was a ..."), inject additionalContext telling Claude to
# run the steer-behavior skill. Any other prompt: no output, exit 0, so the
# normal flow is untouched (see .claude/rules/hook-output-patterns.md).
set -euo pipefail

input="$(cat)"
prompt="$(printf '%s' "$input" | jq -r '.prompt // .user_prompt // ""' 2>/dev/null || true)"

# Lower-case without relying on bash 4 ${var,,} (macOS ships bash 3.2).
lower="$(printf '%s' "$prompt" | tr '[:upper:]' '[:lower:]')"

# "bad job" / "good job" at the start, then end, punctuation, an on/with/at/... tail,
# or an "-ing" word ("good job fixing the PR body"). "good job market" and
# "good jobs" must not match. The kind is BASH_REMATCH[5] (the (bad|good) group);
# the tests fail if the group numbering shifts.
re='^[[:space:]]*((that|this|it) (was|is) (a )?)?(bad|good) job([[:space:]]*([.!,:;-]|$)|[[:space:]]+((on|with|at|there|here|for)|[a-z]+ing)([[:space:]]|$))'
if ! [[ "$lower" =~ $re ]]; then
  exit 0
fi

if [ "${BASH_REMATCH[5]}" = "bad" ]; then
  branch="bad job (negative feedback)"
else
  branch="good job (positive feedback)"
fi

msg="The owner's message is steering feedback: ${branch}. Run the steer-behavior skill now (Skill tool, skill \"steer-behavior:steer-behavior\") before any other work, and pass the owner's message as the argument."
jq -n --arg ctx "$msg" '{hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:$ctx}}'
