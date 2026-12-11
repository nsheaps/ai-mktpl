# steer-behavior

Owner steering loop for Claude Code. One skill, one hook.

| Owner says                 | What happens                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "bad job"                  | Capture what went wrong, find the root cause, change AI config (hook first, then script, skill, rule), run a brief eval, append a row to the steering log |
| "good job"                 | Note what was praised (ask if unclear), reinforce it in config (hook or rule over a note), append a row to the Good job log                               |
| "good job market analysis" | Not feedback. Nothing happens                                                                                                                             |

## Components

- `skills/steer-behavior/` — the `/steer-behavior` skill (`SKILL.md`, `references/` with one example per file and the log formats, `evals/`).
- `hooks/scripts/detect-feedback.sh` — `UserPromptSubmit` hook. When the prompt starts with "bad job" or "good job" it injects context telling Claude to run the skill. Matches a leading "bad job"/"good job" followed by end, punctuation, "on/with/at/there/here/for" or an "-ing" word ("good job fixing the PR"); "good job market ..." and "good jobs" stay silent. The hint is advisory: the skill itself stops if the phrase is not feedback. Silent for every other prompt. Tested by `tests/detect-feedback.test.sh`.

## Steering log location

The log lives in the consuming repo, never in this plugin. Resolution order:

1. `$STEER_BEHAVIOR_LOG`
2. `steer-behavior.logPath` in `.claude/plugins.settings.yaml`
3. `docs/orchestration/steering-log.md`

Formats: `skills/steer-behavior/references/log-formats.md`.

## Tests and evals

```bash
bash plugins/steer-behavior/tests/detect-feedback.test.sh     # hook, deterministic
claude plugin eval plugins/steer-behavior/skills/steer-behavior --max-cost-usd 3   # skill evals (billed)
```

Eval cases are in `skills/steer-behavior/evals/` (two positive, one negative). Related skills: `agentic-behavior:correct-behavior`, `agentic-behavior:incident-tracker`.
