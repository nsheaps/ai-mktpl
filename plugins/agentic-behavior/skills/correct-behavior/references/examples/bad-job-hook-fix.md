# Example: bad job, fixed with a hook

Owner: "Bad job. You pushed straight to main."

- Root cause: no mechanism stops `git push` to the default branch; the rule existed but was not enforced.
- Fix: PreToolUse hook on Bash that denies `git push` targeting `main`/`master`, no output for other commands.
- Eval: ran the hook with `git push origin main` (denied) and `git push origin feature` (silent). Both as expected.
- Log row: `2026-12-11 | pushed to main | rule existed, unenforced | hook: hooks/scripts/block-main-push.sh | pass (2/2 cases)`
