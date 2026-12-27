#!/bin/sh
# At the start of a session: everything else in this plugin runs with Bun, so only a shell can say that it
# is missing or too old. Then reminds of the setup while something is missing that nobody has declined.
# Silent if all is well. Installs nothing.
#
# 1.4.0 is the first version that reads the lock files of the packages (their "lockfileVersion" is 2).
need="1.4.0"

say() {
  # Shown to the user, and told to the session, so that it doesn't look for the fault elsewhere.
  printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$1" "$1"
  exit 0
}

if ! command -v bun >/dev/null 2>&1; then
  say "The voice call can't work yet: Bun is missing. Install it from https://bun.com/docs/installation (version $need or later), then start a new session."
fi
have=$(bun --version 2>/dev/null)
have=${have%%[!0-9.]*}
older=$(printf '%s\n%s\n' "$need" "${have:-0}" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)
if [ "$older" != "$need" ]; then
  say "The voice call can't work yet: Bun is ${have:-unknown}, and $need or later is needed. Update it with the tool it was installed with (its own way is: bun upgrade), then start a new session."
fi
# Whatever goes wrong here is no reason for a line, and none to hold up the session.
if [ "$1" = "--reminder" ] && [ "$(bun --no-install "${0%/*}/../skills/setup/facts.ts" --ready 2>/dev/null)" = no ]; then
  say "The voice call isn't set up yet. Type /agent-voice-next:setup in Claude Code."
fi
exit 0
