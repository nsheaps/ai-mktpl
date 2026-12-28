#!/usr/bin/env bash
# safe-settings-write.sh — Simple jq-based settings writer
#
# Shared library for plugins that need to modify Claude Code settings.
# IMPORTANT: Plugins should write to settings.local.json (not settings.json)
# to avoid truncating user configuration. Claude Code merges settings.local.json
# on top of settings.json at runtime.
#
# Usage:
#   SETTINGS_FILE="$HOME/.claude/settings.local.json"
#   source "path/to/safe-settings-write.sh"
#   safe_write_settings '.some.key = "value"'
#
# Requires: jq, SETTINGS_FILE must be set before sourcing.
# Note: Plugins symlink this file into their own lib/ directory.
# Symlinked content is resolved and copied on plugin install.

safe_write_settings() {
  local jq_filter="$1"

  # Ensure settings file exists
  if [ ! -f "$SETTINGS_FILE" ]; then
    mkdir -p "$(dirname "$SETTINGS_FILE")"
    echo "{}" > "$SETTINGS_FILE"
  fi

  # Run jq and write result back in place via sponge pattern (variable capture)
  local result
  if ! result=$(jq "$jq_filter" "$SETTINGS_FILE" 2>/dev/null); then
    echo "WARNING: jq transformation failed, skipping update" >&2
    return 0
  fi

  if [ -z "$result" ]; then
    echo "WARNING: jq produced empty output, skipping update" >&2
    return 0
  fi

  echo "$result" > "$SETTINGS_FILE"
}
