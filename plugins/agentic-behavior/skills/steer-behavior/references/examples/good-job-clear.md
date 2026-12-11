# Example: good job, clear praise

Owner: "Good job running the validator before pushing."

- Praised: running the validator before pushing.
- Reinforcement: check for an existing pre-push hook. If one exists, log `already enforced by <file>` and change nothing; otherwise add one.
- Check: run the hook once. Log row in the Good job log.
