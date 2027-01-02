---
name: model-matrix
description: This skill should be used when spawning subagents or assigning work to teammates and choosing which model (opus, sonnet, haiku) each should run, when the user says "which model", "model matrix", "cost vs quality", or "who should review this". Covers a per-role model matrix with the VoxAgent matrix as the example, and the rule to review with a different model than the one that authored.
---

# Model Matrix

Match model capability to the cost of being wrong. Spend the strongest model where mistakes are expensive and hard to detect; use cheaper ones where work is routine or easily verified.

## Example: the VoxAgent matrix

| Model      | Roles                                                          | Why                                                                 |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------------------- |
| **opus**   | Architecture, specs, tech lead                                 | Wrong decisions here propagate to everything built on top.          |
| **sonnet** | Implementation, tests, docs, research, code review             | Strong default for well-specified work that tests and review check. |
| **haiku**  | Bookkeeping and chores (index tables, labels, status, renames) | Mechanical, low-risk, quickly verified.                             |

Treat this as a starting point. Adapt the roles to the repo, write the matrix down (for example in the team docs), and set the `model` explicitly when spawning each subagent rather than inheriting.

## How to choose for a new role

Ask, in order:

1. **Is the output a decision others will build on?** (design, spec, plan, decomposition) -> opus.
2. **Is the task well-specified and verifiable by tests, a linter or a reviewer?** -> sonnet.
3. **Is it mechanical, formulaic, or purely clerical?** -> haiku.
4. **Is it ambiguous, novel, or high blast radius** (security, data migration, release)? -> move up one tier.
5. **Did the cheaper model fail twice on it?** -> move up one tier for that task, not for the whole role.

## Review with a different model than the author

A model tends to miss its own blind spots and to approve its own style. For every authored change:

- Review with a **different model** than the one that wrote it (sonnet-authored code reviewed by opus, opus-authored specs reviewed by sonnet, or a different model family where available).
- Prefer a fresh context for the reviewer: it gets the diff and the spec, not the author's reasoning.
- Where the standard matrix has sonnet both implementing and reviewing, use two separate sessions and, for risky changes, escalate the reviewer to opus.
- Tell the reviewer what to check against (the spec, the issue's acceptance criteria), not just "look it over."

## Anti-patterns

- Running everything on the biggest model "to be safe"; it costs more and removes the signal for where care is needed.
- Using haiku for decisions that only look small (naming public APIs, schema changes).
- Letting the author model also be the only reviewer.
- Leaving `model` unset so subagents silently inherit the lead's model.
