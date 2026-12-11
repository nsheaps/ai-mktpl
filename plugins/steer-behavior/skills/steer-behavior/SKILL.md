---
name: steer-behavior
description: >-
  This skill should be used when the owner says "bad job" or "good job" (also
  "that was a bad job", "good job on X", "bad job, you did Y"), or invokes
  /steer-behavior. Bad job: capture what went wrong, find the root cause, change
  AI config (hooks first, then skills, then rules) so it does not recur, run a
  brief eval, and log it. Good job: note what was praised, ask if unclear,
  reinforce it in config, and log it. Do not use for "good job market" style
  phrases that are not feedback on Claude's work.
argument-hint: "[bad|good] <what the owner said>"
user-invocable: true
allowed-tools: Read, Glob, Grep, Edit, Write, Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(git rev-parse:*), Bash(date:*), Bash(ls:*), Agent, AskUserQuestion
---

# steer-behavior

Turn the owner's "bad job" / "good job" into a durable config change plus one
row in a steering log. Programmatic beats agentic: a hook always runs, a rule
only gets read. Fix the system, not the symptom.

**Owner's message:** $ARGUMENTS

## 0. Decide the branch and find the log

- Message says bad job (or negative feedback) → **Bad branch**. Says good job → **Good branch**.
- If the phrase is not feedback on Claude's own work (for example "good job market
  analysis"), stop: do nothing, write no row, answer the actual request.
- Log path, first match wins: `$STEER_BEHAVIOR_LOG`, then key `steer-behavior.logPath`
  in `.claude/plugins.settings.yaml`, then `docs/orchestration/steering-log.md`
  in the current repo. Never hardcode another repo. Row formats are in
  `references/log-formats.md`; create the file with the headers if missing.

## Bad branch

1. **Capture.** Write down in one sentence each: what the owner asked for, what
   was done, what the owner said was wrong. Quote their words. If any is unclear, use AskUserQuestion; a wrong
   diagnosis teaches the wrong lesson.
2. **Root cause.** Ask why until the cause is a missing or ignored mechanism, not
   "I was careless". Check whether a rule or skill already covered it and why it
   was not followed (not loaded, ambiguous, not enforceable).
3. **Fix, strongest mechanism first.** Pick the first that can work:
   1. **Hook** (PreToolUse deny/ask, PostToolUse check, UserPromptSubmit/Stop gate) — deterministic. Prefer a hook inside the owning skill or agent when it should only run in that context.
   2. Script or settings change a hook can call.
   3. Skill update (the "how").
   4. Rule (the "when/what"). Last resort, state why a hook cannot work.

   Put the change in the narrowest reusable place: a plugin in this marketplace
   over project config, project config over user config. Never edit `*.local.md`.
   Follow the plugin-dev skill for the component touched, and the repo rules
   (versioning, hook output patterns). Resolve conflicts with existing rules by
   asking the owner.

4. **Brief eval.** (Running a hook script for the check goes through the normal Bash permission prompt; the skill pre-approves no shell.) Prove the fix with the cheapest real check: run the hook with
   a failing input and a passing input, or spawn an Agent with `model: haiku` to
   replay the scenario and compare against the matching file in
   `references/examples/`. If the check cannot run yet, log `pending: <what it waits for>`; never
   write a check you did not run as passed.
5. **Log** one row (see `references/log-formats.md`), then tell the owner: the row, the files changed, the eval result.

## Good branch

1. **Identify what was praised.** If the message does not say which behaviour,
   ask the owner with AskUserQuestion (offer the last 2-3 actions as options).
   Do not guess.
2. **Reinforce.** Prefer a hook or rule that preserves the behaviour over a
   note. Same mechanism order and placement as the bad branch; if it is already
   enforced, record that and change nothing.
3. **Check** the reinforcement the same way as step 4 above.
4. **Log** one row in the "Good job log" table.

## Boundaries

- Do not commit, push or open a PR unless the task or repo rules say so; report the diff.
- Keep one change per steer. Several unrelated failures are several rows.
- This skill is small on purpose; detail lives in `references/`.

## References

- `references/log-formats.md` — both log table formats and column rules
- `references/examples/` — one atomic example per file; read the one that matches:
  - `bad-job-hook-fix.md`, `bad-job-rule-fallback.md`
  - `good-job-clear.md`, `good-job-unclear-ask.md`
  - `not-feedback.md`
