---
name: decision-records
description: This skill should be used when making or recording a non-trivial technical or product decision, when the user says "write a decision record", "ADR", "log this decision", or "notify the owner of a decision", or when choosing between options that future contributors will question. Covers the record template, numbering, the index table, and notification-type records that ask the owner for non-blocking review.
---

# Decision Records

Write down decisions so later contributors (and agents with no memory of this session) can see what was chosen, what was rejected, and why.

## When to write one

Write a record when a choice is costly to reverse, affects more than one component, picks between real alternatives, or contradicts a spec or earlier record. Skip it for choices that are obvious, local and trivially reversible; a commit message is enough.

## Location and numbering

- Files live in `docs/decisions/`, named `NNNN-short-kebab-title.md` with a zero-padded, strictly increasing number (`0001-`, `0002-`).
- Take the next number from the index table, not from a directory listing alone, so that numbers on open PRs are not reused. On collision after a rebase, renumber the later record and fix its links.
- Never edit a decided record's decision to change history. Write a new record with `Supersedes: NNNN` and mark the old one `superseded by NNNN`.

## Types

- `decision`: the choice is made and recorded; the owner may object later.
- `notification`: the choice is made and the owner is asked for a **non-blocking** review. Work continues on the chosen option. The owner may reply to confirm or overturn; if overturned, write a superseding record.

Use `notification` when the owner would want to know but waiting would stall work. If work truly cannot proceed without an answer, it is a question, not a notification: add it to the open-questions ledger (see `spec-driven-dev:open-questions-ledger`).

## Template

```markdown
# NNNN: Title

- **Status**: proposed | accepted | superseded by NNNN | rejected
- **Type**: decision | notification
- **Date**: YYYY-MM-DD
- **Deciders**: who decided (agent role or person)
- **Review requested from**: owner handle (notification only)

## Context

The forces at play: what problem, what constraints, links to specs, issues and prior records.

## Options

1. Option A: one-line summary. Pros / cons.
2. Option B: one-line summary. Pros / cons.

## Decision

The chosen option, stated plainly, and the main reason it won.

## Consequences

What becomes easier, what becomes harder, what follow-up work or risk this creates. Include how to reverse it.
```

Keep a record to about one page. Link instead of copying.

## Index table

Keep `docs/decisions/README.md` with one row per record, newest last:

```markdown
| #    | Title                  | Type     | Status   | Date       |
| ---- | ---------------------- | -------- | -------- | ---------- |
| 0001 | [Title](0001-title.md) | decision | accepted | 2026-01-01 |
```

Add the row in the same commit as the record.

## Notification records

1. Write the record with `Type: notification`, `Status: accepted` and the owner under "Review requested from".
2. Open a PR (or comment on the related issue/PR) that links the record and says what is being asked: confirm, or object by a stated point.
3. Do not block on it. Add an entry to the open-questions ledger so the review is tracked until the owner answers.
4. When the owner confirms, note it in the record (`Reviewed by owner, date`). When the owner objects, write the superseding record.

## Checklist

- [ ] Next number taken from the index; filename matches title
- [ ] Options include at least one real alternative and why it lost
- [ ] Consequences include how to reverse
- [ ] Index row added; related spec or docs updated in the same PR
- [ ] Notification records are tracked in the open-questions ledger
