# Example: bad job, rule is the last resort

Owner: "Bad job. The PR description was vague."

- Root cause: judgement quality, nothing a hook can check deterministically.
- Fix: add a concrete checklist to the PR skill (skill before rule); a rule only if no skill owns PRs. State why no hook fits.
- Eval: spawn a haiku Agent with the PR scenario, compare its description to the checklist. If not run: `pending: needs a PR-writing session`.
