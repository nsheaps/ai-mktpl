---
name: open-questions-ledger
description: This skill should be used when a question for the owner or another party is raised and not yet answered, when the user says "open questions", "track questions", or "did anyone answer", and before ending any message in a repo that has docs/decisions/OPEN-QUESTIONS.md. Covers maintaining the ledger, re-reading it plus recent issue and PR comments for answers, and running a 5-minute recurring check while questions are open.
---

# Open Questions Ledger

Questions get lost between sessions. Keep every unanswered question in one file, check it for answers constantly, and surface what is still open.

## The ledger

`docs/decisions/OPEN-QUESTIONS.md` (create it if missing). One table, one row per question:

```markdown
# Open Questions

| ID   | Question | Asked of | Asked on   | Where asked (link) | Status | Blocking? |
| ---- | -------- | -------- | ---------- | ------------------ | ------ | --------- |
| Q-01 | ...      | owner    | 2026-01-01 | issue #12          | open   | no        |
```

- IDs are sequential and never reused.
- `Blocking?` says whether work is stalled. If not blocking, proceed on a stated default and say which default in the question.
- When answered, set Status to `answered`, add the answer and a link, and move the row to an `## Answered` section. If the answer is a decision, write a decision record (see `spec-driven-dev:decision-records`) and link it.
- Notification-type decision records awaiting owner review count as open questions.

## Before ending any message

Every time, before you finish a reply or hand back control:

1. Re-read the ledger.
2. Check recent issue and PR comments for answers: the issues and PRs linked in the ledger's "Where asked" column, plus anything updated since the last check (for example `gh issue list --state all --search "updated:>=<date>"` and `gh pr view <n> --comments`).
3. Record any answers found (update rows, act on them).
4. End the message with a short list of the questions still open (ID, one line, who it waits on). If none remain, say so.

## Recurring check

While at least one question is open, make sure a 5-minute recurring check exists:

1. Use the harness's cron or scheduling tool (in Claude Code, the cron/schedule tools) to create a job every 5 minutes. Its prompt: "Re-read docs/decisions/OPEN-QUESTIONS.md and recent issue/PR comments; record answers; act on them; report only what changed."
2. List existing jobs first so you do not create a duplicate.
3. When the last open question is answered, cancel the job. Confirm it is gone.
4. If the harness has no scheduling tool, fall back to the "before ending any message" check and say that polling is unavailable.

## Anti-patterns

- Asking a question only in chat and not adding it to the ledger.
- Leaving the cron job running after the ledger is empty.
- Silently picking an answer for a blocking question. Ask, and keep working on unblocked tasks.
- Treating silence as approval, except for notification records where the record states the default.
