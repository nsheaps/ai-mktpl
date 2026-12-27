#!/bin/sh
# Runs a program of this plugin with Bun: the one in AGENT_COMMS_BUN, else the first in the PATH. Without one it
# ends silently, since hooks and watchers mustn't disturb the session. What is wrong is said by hooks/check.sh of
# agent-voice. The same file is in both plugins.
#
# Bun would fetch a missing package by itself: https://bun.com/docs/runtime/auto-install
bun="${AGENT_COMMS_BUN:-bun}"
command -v "$bun" >/dev/null 2>&1 || exit 0
exec "$bun" --no-install "$@"
