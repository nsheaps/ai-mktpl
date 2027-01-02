# spec-driven-dev

A repo-agnostic, spec-driven development workflow extracted from VoxAgent. It is four markdown skills; adopt any or all.

| Skill                   | Use it to                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `decision-records`      | Record decisions as numbered files with an index; send non-blocking notifications to the owner.             |
| `open-questions-ledger` | Track unanswered questions in `docs/decisions/OPEN-QUESTIONS.md` and poll for answers every 5 minutes.      |
| `atomic-pr-flow`        | Ship small, single-issue PRs: rebase, draft, ready, squash merge as soon as CI is green.                    |
| `model-matrix`          | Pick opus, sonnet or haiku per subagent role, and review with a different model than the one that authored. |

## Installation

```bash
claude plugin install spec-driven-dev@nsheaps-ai-mktpl
```

## Notes

- The skills are conventions, not enforcement. Where a repo's own rules differ (for example, who may merge), the repo's rules win. `atomic-pr-flow` describes self-merging only for repos that authorise it.
- `open-questions-ledger` uses whatever recurring-schedule tool the harness provides (for example Claude Code's cron tools); if none exists, check at each turn instead.
- Paths such as `docs/decisions/` are defaults; adapt them to the repo and keep them consistent.
