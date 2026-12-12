# Plugin: spec-driven-dev

**Purpose**: A repo-agnostic spec-driven development workflow, extracted from VoxAgent, that any repository can adopt. Pure markdown skills; no code, hooks, or MCP servers.

## Skills

- `decision-records` — How and when to write numbered decision records (decision or notification type), keep an index table, and ask the owner for non-blocking review.
- `open-questions-ledger` — Maintain `docs/decisions/OPEN-QUESTIONS.md`, re-check it for answers before ending any message, and run a 5-minute recurring check while questions are open.
- `atomic-pr-flow` — Small PRs, rebase on main, draft to ready to squash merge once CI is green, one issue per PR, task-to-issue mapping.
- `model-matrix` — Choose opus, sonnet or haiku per subagent role; review with a different model than the author.
