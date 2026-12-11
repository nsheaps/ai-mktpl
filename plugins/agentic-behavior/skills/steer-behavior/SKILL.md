---
name: steer-behavior
description: >-
  This skill should be used when the owner says "bad job" or "good job" (also
  "that was a bad job", "good job on X", "bad job, you did Y"), or invokes
  /steer-behavior. Bad job: capture what went wrong, find the root cause, change
  AI config (hooks first, then skills, then rules) so it does not recur, run a
  brief eval, and log it. Good job: note what was praised, ask if unclear,
  reinforce it in config, and log it. Do not use for "good job market" style
  phrases that are not feedback on Claude's work. Triggered programmatically by
  the agentic-behavior detect-feedback UserPromptSubmit hook.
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
- Log path: the detect-feedback hook already resolved it and put it in context
  (`$STEER_BEHAVIOR_LOG`, then `agentic-behavior.steerLogPath`, then
  `docs/orchestration/steering-log.md`). If invoked manually with no hint, resolve it the same way. Never hardcode another repo. Row formats are in
  `references/log-formats.md`; create the file with the headers if missing.

## Bad branch

1. **Capture.** Write down in one sentence each: what the owner asked for, what
   was done, what the owner said was wrong. Quote their words. If any is unclear, use AskUserQuestion; a wrong
   diagnosis teaches the wrong lesson.
2. **Fix via `correct-behavior`.** Do not re-derive the procedure here. Recall the
   `agentic-behavior:correct-behavior` skill and follow its Steps 1-4 (reflect,
   scope, review existing rules, plan and execute) with the captured sentences as
   its input. Its priority order (plugins, hooks, agents, skills, rules) applies;
   state why no hook can work before settling on a rule. Skip its Step 5-6 commit
   and "work on main" guidance: this skill reports the diff instead (see Boundaries).
3. **Root cause.** Name the missing or ignored mechanism, not "I was careless", and
   put it in the log row.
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
   note. Same mechanism order as `correct-behavior` Step 4; if it is already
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
  - `bad-job-hook-fix.md`, `bad-job-rule-fallback.md`, `bad-job-ambiguous-ask.md`
  - `good-job-clear.md`, `good-job-unclear-ask.md`
  - `not-feedback.md`
