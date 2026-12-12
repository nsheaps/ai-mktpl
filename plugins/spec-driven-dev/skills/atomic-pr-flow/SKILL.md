---
name: atomic-pr-flow
description: This skill should be used when planning, opening, updating or merging pull requests, when the user says "atomic PRs", "small PRs", "one issue per PR", "squash merge when green", or "map tasks to issues". Covers small single-purpose PRs, rebasing on main, the draft to ready to squash-merge flow, and the task-to-issue mapping.
---

# Atomic PR Flow

Ship small, single-purpose changes continuously. Each PR is easy to review, safe to revert, and merged as soon as it is green.

## Principles

- **One issue per PR, one PR per issue.** The PR body says `Closes #N`. If a change needs two issues, it is two PRs.
- **Small.** One logical change a reviewer can hold in their head. Split refactors from behaviour changes and docs-only cleanups from code. Prefer a stack of small PRs to one large one.
- **Always rebased on `main`.** Before every push, `git fetch origin main` and `git rebase origin/main`; push with `--force-with-lease` after a rebase. Resolve conflicts locally.
- **Docs and tests travel with the code** in the same PR.
- **Conventional commits and PR titles** (`feat:`, `fix:`, `docs:`, `chore:`), under 70 characters.

## Task to issue mapping

Every unit of work has a tracked issue before code starts.

1. Break the work into tasks. Each task becomes one GitHub issue with acceptance criteria.
2. Mirror the task in the agent's task list with the issue number in the title (`#12 add parser`), so the two stay linked.
3. Link dependencies in the issue (`Depends on #11`); open dependent PRs only after the base merges, or stack them explicitly.
4. When the PR merges, the issue closes via `Closes #N` and the task is marked complete. A task without an issue, or an issue without a task, is a gap to fix.

## Flow

1. Branch from latest `main`: `git switch -c <type>/<short-name>`.
2. Commit in small steps; push; open the PR as a **draft** immediately, with `Closes #N`, a summary, and a test plan.
3. Keep the draft updated: after every push, refresh the PR body so it describes the whole PR.
4. When the work is complete and checks pass locally, mark it **ready for review**.
5. When CI is green and any required review is approved, **squash merge** right away; do not let green PRs sit. Delete the branch.
6. Pull `main` and start the next PR from there.

If CI fails, fix forward on the branch (never skip or weaken checks). If `main` moved, rebase and re-run.

## Authority check

The merge step applies only where the repo or owner allows the agent to merge. Read the repo's own rules first (CLAUDE.md, `.claude/rules/`). Where they say the owner merges, or require a human to take the PR out of draft, stop at the last step you are allowed to do and report the PR URL and CI status instead.

## Checklist before marking ready

- [ ] One issue, `Closes #N` in the body
- [ ] Rebased on current `origin/main`
- [ ] Tests, docs and any decision record included
- [ ] PR title is a conventional commit; body describes the whole PR
- [ ] CI green
