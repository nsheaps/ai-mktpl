# automode-utils

A session that hits an auto mode block can propose a change to the auto mode rules; the user reviews
it and applies it at a real terminal. Nothing changes without the user typing `yes`.

| Command                                                                                                                     | Who                     | What                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------ |
| `automode-utils propose --list <allow\|soft_deny\|environment> --add\|--remove "<rule>" --why "<why>" [--blocked "<what>"]` | a session               | saves a proposal; changes no settings                                                |
| `automode-utils list`                                                                                                       | anyone                  | prints the autoMode lists and the waiting proposals (nothing else from the settings) |
| `automode-utils apply [<id>]`                                                                                               | the user, in a terminal | shows one proposal in plain words and as a diff, writes after `yes`                  |
| `automode-utils undo`                                                                                                       | the user, in a terminal | puts autoMode back as it was before the last write; run again to redo                |
| `automode-utils discard <id>`                                                                                               | anyone                  | drops a proposal                                                                     |

The script is `bin/automode-utils` in this plugin.

## Why a terminal of your own

`apply` and `undo` read the answer from the process's terminal (`/dev/tty`), not from standard input.
Commands that a Claude session runs have no terminal (checked on Claude Code 2.1.358), so they refuse.
`!` commands in a session go through the same tool, so expect them to refuse too. Run `apply` in a
separate terminal window or tmux pane.

This stops a session from applying a rule by accident or by piping `yes`. It cannot stop a program that
sets out to fake a terminal; together with auto mode itself (which reviews what a session runs) and
the skill's instruction never to run `apply`, it keeps the person in the step that loosens the rules.

## What a write does

1. Takes a lock (a folder `lock` in the state folder).
2. Saves the current `autoMode` (only that key, never the rest of the file, which can hold secrets) to
   `backups/` (mode 600) in the state folder, which must not be inside a git repository.
3. Builds the new file with only `autoMode` changed, keeps `"$defaults"`, and checks that every other key
   and `autoMode.hard_deny` are unchanged in value, and that `autoMode` still equals what you were shown
   (if anything changed it in the meantime, nothing is written). `jq` keeps the key order but writes the
   file with 2-space indentation, as Claude Code does; a file indented differently is reformatted.
4. Replaces the file in one move, with its old mode, through any symlink.

It never removes or adds `hard_deny` entries, never changes `permissions` (deny lists, modes) and never
prints the settings file.

State folder: `${XDG_STATE_HOME:-~/.local/state}/auto-mode-rules` (`proposals/`, `applied/`, `backups/`).
It keeps the plugin's earlier name, so that `undo` and waiting proposals from before the renaming still work.
For tests, `AUTO_MODE_RULES_SETTINGS` and `AUTO_MODE_RULES_STATE` point at other paths.

## What it needs

- Claude Code with auto mode, and a user settings file with an `autoMode` key, or one it can add: `~/.claude/settings.json`,
  or `settings.json` in `CLAUDE_CONFIG_DIR` if that is set.
- `bash`, `jq` and `realpath` on the `PATH`. The tests also need `bun` and `python3`.
- A terminal window of your own for `apply` and `undo` (see above).

## Install and remove

```text
/plugin marketplace add nsheaps/ai-mktpl
/plugin install automode-utils@ai-mktpl
```

If you have it under its earlier name, auto-mode-rules, remove that one (`/plugin uninstall auto-mode-rules@ai-mktpl`) and install this one.

To remove it: `/plugin uninstall automode-utils@ai-mktpl`. Removing the plugin leaves your settings as they are.
Backups and proposals stay in the state folder above until you delete it.

## Limits

- **On a computer your company manages,** your rules are added to the company's. This tool can't remove or change a
  company rule, but an `allow` rule of yours can make an exception to a company's `soft_deny` rule. Ask there before
  you add one. The company can also switch auto mode off (`permissions.disableAutoMode`). The tool writes only your
  user settings.
- **Tried on one macOS machine only.** It hasn't been tried on Linux, Windows or WSL, or with a settings file that
  other tools rewrite while it runs.
- Rules are plain sentences. The tool checks their length, control characters and the list's name, not what they
  mean: read each one before you type `yes`.

## Licence

PolyForm Internal Use 1.0.0, with the grant above it: see [LICENSE](LICENSE).
