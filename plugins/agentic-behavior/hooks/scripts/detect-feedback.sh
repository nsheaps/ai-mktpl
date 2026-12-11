#!/usr/bin/env bash
# detect-feedback.sh — UserPromptSubmit hook for the correct-behavior skill (agentic-behavior plugin).
#
# Programmatic trigger: when the prompt STARTS with "bad job" or "good job"
# (optionally "that was a ..."), inject additionalContext telling Claude to
# run the correct-behavior skill. Any other prompt: no output, exit 0, so the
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

# Resolve the correction log path programmatically so the skill does not have to:
# $CORRECT_BEHAVIOR_LOG > correctionLogPath setting (3-tier config, if shared-lib is
# available) > docs/orchestration/correction-log.md. Never fails the hook.
log_path="${CORRECT_BEHAVIOR_LOG:-}"
if [ -z "$log_path" ]; then
  if [ -n "${CLAUDE_PLUGIN_DATA:-}" ]; then
    lib_dir="${CLAUDE_PLUGIN_DATA%/*}/shared-lib-ai-mktpl/lib"
  else
    lib_dir="${HOME}/.claude/plugins/data/shared-lib-ai-mktpl/lib"
  fi
  if [ -f "$lib_dir/plugin-config-read.sh" ]; then
    PLUGIN_NAME="agentic-behavior"
    # shellcheck source=/dev/null
    source "$lib_dir/plugin-config-read.sh" 2>/dev/null || true
    if declare -F plugin_get_config >/dev/null 2>&1; then
      log_path="$(plugin_get_config "correctionLogPath" "" 2>/dev/null || true)"
    fi
  fi
fi
log_path="${log_path:-docs/orchestration/correction-log.md}"

msg="The owner's message is owner feedback: ${branch}. Run the correct-behavior skill now (Skill tool, skill \"agentic-behavior:correct-behavior\") before any other work, and pass the owner's message as the argument. Correction log path (already resolved): ${log_path}"
jq -n --arg ctx "$msg" '{hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:$ctx}}'
