#!/bin/sh
# At the start of a session: everything else in this plugin runs with Bun, so only a shell can say that it
# is missing or too old. Silent if all is well, and never more than one sentence. Installs nothing.
#
# With --session, as at a start, it also looks at Claude Code first, and at the end reminds of the setup while
# something is missing that nobody has declined.
#
# 1.4.0 is the first version that reads the lock files of the packages (their "lockfileVersion" is 2).
need="1.4.0"
bun="${AGENT_COMMS_BUN:-bun}"

say() {
  # Shown to the user, and told to the session, so that it doesn't look for the fault elsewhere.
  printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$1" "$1"
  exit 0
}

is_older() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" != "$2" ]; } # <there> <needed>
version_in() { sed -nE "$1" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$'; }

# Before 2.1.296 Claude Code cuts off the end of the instructions that the call's tools give to the session.
# It tells no hook its version officially. With 2.1.358 AI_AGENT ends in "_harness" for a hook and in "_agent" for
# a session's shell. If neither place has a version in the known form, nothing is said.
if [ "$1" = "--session" ]; then
  claude=$(printf '%s\n' "$AI_AGENT" | version_in 's/^claude-code_([0-9]+)-([0-9]+)-([0-9]+)_[a-z]+$/\1.\2.\3/p')
  if [ -z "$claude" ] && [ -x "$CLAUDE_CODE_EXECPATH" ]; then
    claude=$("$CLAUDE_CODE_EXECPATH" --version 2>/dev/null | version_in 's/^([0-9.]+) \(Claude Code\)$/\1/p')
  fi
  if [ -n "$claude" ] && is_older "$claude" 2.1.296; then
    say "The voice call can't work properly yet: this session runs Claude Code $claude, and 2.1.296 or later is needed. Update it, then start a new session. If you have done that already, there may be more than one on this computer: which -a claude shows them."
  fi
fi

if [ -n "$AGENT_COMMS_BUN" ]; then
  # Not printed: a path has the name of the account in it, and characters that JSON would need escaped.
  case "$AGENT_COMMS_BUN" in
    /*) ;;
    *) say "The voice call can't work yet: AGENT_COMMS_BUN has to be the whole path of Bun, beginning with /. Correct it, then start a new session." ;;
  esac
  if [ ! -f "$bun" ] || [ ! -x "$bun" ]; then
    say "The voice call can't work yet: AGENT_COMMS_BUN names a file that isn't there or can't be run. Correct the path, then start a new session."
  fi
elif ! command -v bun >/dev/null 2>&1; then
  say "The voice call can't work yet: Bun is missing. Install it from https://bun.com/docs/installation (version $need or later), then start a new session."
fi
have=$("$bun" --version 2>/dev/null)
have=${have%%[!0-9.]*}
if is_older "${have:-0}" "$need" && [ -n "$AGENT_COMMS_BUN" ]; then
  say "The voice call can't work yet: the Bun in AGENT_COMMS_BUN is ${have:-unknown}, and $need or later is needed. Name another one there, then start a new session."
elif is_older "${have:-0}" "$need"; then
  say "The voice call can't work yet: Bun is ${have:-unknown}, and $need or later is needed. Update it with the tool it was installed with (its own way is: bun upgrade), or name a newer one in AGENT_COMMS_BUN, then start a new session."
fi
# Whatever goes wrong here is no reason for a line, and none to hold up the session.
if [ "$1" = "--session" ] && [ "$("$bun" --no-install "${0%/*}/../skills/setup/facts.ts" --ready 2>/dev/null)" = no ]; then
  say "The voice call isn't set up yet. Type /agent-voice-next:setup in Claude Code."
fi
exit 0
