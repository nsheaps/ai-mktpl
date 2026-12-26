# Correction log formats

Default path: `docs/orchestration/correction-log.md` in the consuming repo (override with
`$CORRECT_BEHAVIOR_LOG` or `agentic-behavior.correctionLogPath` in `.claude/plugins.settings.yaml`).
Append rows; never rewrite old ones. Create the file with these headers if missing.

## Correction log (bad job)

```markdown
| date | what went wrong | root cause | fix | eval |
| ---- | --------------- | ---------- | --- | ---- |
```

- `date`: `YYYY-MM-DD`.
- `what went wrong`: one sentence, owner's words quoted if short.
- `root cause`: the missing or ignored mechanism.
- `fix`: mechanism and file, e.g. `hook: plugins/x/hooks/scripts/y.sh`.
- `eval`: the check that proves the fix and its result, or `pending: <what it waits for>`.

## Good job log

```markdown
| date | what the owner praised | reinforcement | check |
| ---- | ---------------------- | ------------- | ----- |
```

- `reinforcement`: the hook/rule/skill change, or `already enforced by <file>`.
- `check`: how it was verified, or `pending: <what it waits for>`.
