---
name: auto-mode-rules
description: Use when auto mode blocked something you think it should allow, or allows something it should block, and the auto mode rules (autoMode allow, soft_deny or environment in the user's settings) should change. You propose; the user applies.
---

# Changing the auto mode rules

You never edit `~/.claude/settings.json` yourself, and you never print it: it holds secrets. You write a
proposal with the script below. Only the user can apply it, by typing `yes` in a terminal of their own.

The script is `${CLAUDE_PLUGIN_ROOT}/bin/auto-mode-rules`.

## 1. See what is in place

```bash
"${CLAUDE_PLUGIN_ROOT}/bin/auto-mode-rules" list
```

This prints only the autoMode lists and the proposals waiting, nothing else from the settings.

## 2. Propose one change

```bash
"${CLAUDE_PLUGIN_ROOT}/bin/auto-mode-rules" propose \
  --list allow \
  --add "Running the repository's own test task with mise run test" \
  --why "The tests only read the repository and write to a temporary folder" \
  --blocked "mise run test in ~/src/example/repo"
```

- `--list` is `allow`, `soft_deny` or `environment`. `hard_deny` cannot be changed with this tool.
- `--add` or `--remove`, then the exact sentence, on one line. One rule per proposal.
- `--why` is required; say what is safe about it. `--blocked` says what auto mode stopped, if anything.
- Make an allow rule as narrow as the case that was blocked. Do not propose rules that loosen
  `permissions.deny`, permission modes or secrets handling: the tool refuses those, and asking
  is the user's call.

## 3. Tell the user

Give them the line the script printed. It runs only in a real terminal, so they open one outside
Claude and run, for example:

```
~/.claude/plugins/.../auto-mode-rules/bin/auto-mode-rules apply <id>
```

It shows the rule in plain words and as a difference, and writes only after they type `yes`.
Do not run `apply` or `undo` yourself, and never fake a terminal for them: the confirmation is the user's.

## The rest

- `undo`: puts autoMode back as it was before the last write (the user runs it, with the same confirmation).
- `discard <id>`: drops a proposal.
- Every write saves the previous autoMode rules (only those) as a backup (mode 600) under `~/.local/state/auto-mode-rules/backups/`, outside any repository.
