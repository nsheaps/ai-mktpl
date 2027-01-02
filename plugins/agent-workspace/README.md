# agent-workspace

Workspace utilities for Claude Code sessions. Enable this plugin per-project to
get automatic background sync of the default branch.

It needs no particular repository: it works in any git checkout that has an
`origin`, and the North Star skill works in any folder.

## Features

### Workspace Sync (monitor)

A background [monitor](https://code.claude.com/docs/en/plugins-reference#monitors)
that watches `origin` for new commits on the default branch and fast-forwards the
local checkout when safe. Each new range is summarised once as a session
notification so the agent knows what changed without polling manually.

**Safety rules -- the monitor will never:**

- Rebase, reset, stash, force-push, or touch another checkout
- Merge when there are uncommitted or untracked changes
- Merge when the checkout is not on the default branch
- Merge when local commits diverge from origin
- Remove any git lock file (`.git/index.lock`, etc.)
- Block the session on failure -- all errors are silent

When a merge is blocked, the monitor prints one line per new state so the agent
is aware (e.g. `[agent-workspace] main has 3 new commits; not pulled: uncommitted changes`).
The same state is never repeated.

**Multi-session safety:** Multiple monitors on the same checkout serialise
fetch+merge with an OS-level `flock(2)` lock that the kernel releases if the
process is killed. Each session still sees the summary once.

**Default branch** is detected from `origin/HEAD` (fallback: `main`).

### North Star (skill)

Helps a session write, review and keep up a North Star: the short text in
`.agents/north-star.md` that says where a repository, plugin, module or agent is
going. Ask for one, or type `/agent-workspace:north-star`. If you
only want the skill, turn the monitor off with `AGENT_WORKSPACE_SYNC=0`.

### Stack tests (skill)

Sets up a repository's GitHub Actions so that CI runs only on the tip of a stack of pull
requests, and finds the one that broke the tests if the tip is red. Ask for it, or type
`/agent-workspace:stack-tests`. It brings the workflow and the scripts to copy.

### Coding model research (skill)

Looks up current model prices and context sizes on OpenRouter's public list, checks coding
benchmarks and updates the model report. Ask for it, or type
`/agent-workspace:coding-model-research`. Its script needs `python3` and no key. The skill
asks before it edits `~/.claude/settings.json`.

### Requirements

- **`bun` must be on PATH** for the monitor. Its command runs `exec bun ...`. If `bun`
  is not found, the monitor will not start (Claude Code silently skips it).

### Configuration (environment variables)

| Variable                            | Default          | Description                                |
| ----------------------------------- | ---------------- | ------------------------------------------ |
| `AGENT_WORKSPACE_SYNC`              | `1` (enabled)    | Set to `0` to disable the monitor entirely |
| `AGENT_WORKSPACE_SYNC_INTERVAL_MS`  | `300000` (5 min) | Poll interval                              |
| `AGENT_WORKSPACE_SYNC_TIMEOUT_MS`   | `30000` (30 s)   | Git command timeout                        |
| `AGENT_WORKSPACE_SYNC_MAX_SUBJECTS` | `5`              | Max commit subjects shown in summary       |

The monitor is active in any project where the plugin is enabled. Enable it
per-project via Claude Code plugin settings; disable with `AGENT_WORKSPACE_SYNC=0`.

## Install and remove

```text
/plugin marketplace add nsheaps/ai-mktpl
```

Then, in the project where you want it:

```text
claude plugin install agent-workspace@ai-mktpl --scope local
```

Without `--scope local` it is installed for every project, and the monitor runs in every
project where the plugin is on. To remove it, in that project: `claude plugin uninstall agent-workspace@ai-mktpl --scope local`.
Removing it changes nothing in your checkouts, apart from leaving its lock file
`.git/agent-workspace-sync.lock` behind, which you may delete.

## Limits

- **Tried on macOS only.** The lock uses `flock(2)`; it hasn't been tried on Linux,
  Windows or WSL.
- The monitor fast-forwards the checkout you work in. If you keep work on the default
  branch that isn't committed, it waits; it never stashes or resets, but turn it off
  with `AGENT_WORKSPACE_SYNC=0` if you don't want the default branch to move under you.
- The monitor puts the titles of new commits into the session, so whoever can push to
  the default branch can put text in front of the agent. Use it only where you trust
  everyone who can push there.

## References

- [Plugin monitors (Claude Code docs)](https://code.claude.com/docs/en/plugins-reference#monitors)
- [monitors.json schema](https://code.claude.com/docs/en/plugins-reference#monitors) -- `name`, `command`, `description`, `when`

## Licence

PolyForm Internal Use 1.0.0, with the grant above it: see [LICENSE](LICENSE).
