# Details

## Where the files come from

The repository this plugin is developed in runs its own CI this way; it is another one than this marketplace. `stack-ci.yaml` is that workflow without its own test jobs, and a test there compares the two. There, a real stack of three with a fault in the middle was tested once, at the tip, and the search named the right pull request. That search was a program for single test files; `find-broken.sh` does the same for any command. A test compares their results, but `find-broken.sh` itself hasn't run on GitHub yet. Your trial is its first real run, so look closely.

## Why the search runs inside the tip's run

The obvious way would be to move the label `run-tests` from the tip to the next pull request, and so on. But a label set with the token that GitHub gives a workflow starts no new run. That would need `actions: write` or a key of its own, in a repository where branches run their code. Inside the same run it needs neither, tries only what is red, and ends when somebody pushes to the tip. The result is the same: a comment on the pull request that broke it.

## Into a workflow you have

- **`on`:** add `types: [opened, synchronize, reopened, labeled]` to `pull_request`. Without `labeled`, the label does nothing. Take away a filter on base branches, because inside a stack the base isn't the main branch. Path filters can stay, but where one skips the workflow, there's no `checks` either.
- **`concurrency`:** keep the group for the main branch, above all if another workflow shares it. For pull requests, use one group per pull request and the condition from the template. Otherwise any other label ends a running test. With the template's group, a run on the main branch is never ended once it has started, but GitHub keeps only one waiting: a newer one takes its place. If every commit on the main branch has to be tested, give each its own group, such as `ci-${{ github.sha }}`.
- **Other workflows that listen to `labeled`:** `grep -rn labeled .github/workflows`. `run-tests` starts them too. Read the whole condition: one that asks for the label's name only on drafts still starts for every label on the others. Add a check of the name for those too, such as `github.event.action != 'labeled' || github.event.label.name == '<its label>'`, joined with `&&`.
- **Tests in a workflow of their own:** `needs` doesn't reach into another workflow. Move the job into this one, or give that workflow its own `tip` and its own last job under another name, such as `checks-e2e`.

## Jobs that don't fit the example

- **Another name than `test`:** change it in `needs`, `if` and `RED` of `search`, and in `needs` of `checks`.
- **Several test jobs,** such as `build` and `test`: all get `needs: tip` with its `if`, and all go into the `needs` of `checks`. To search for all of them, give each one `outputs` and the step "Which are red" with `["everything"]`. Then in `search`:
  - `needs: [build, test]`
  - in `if`, `(needs.build.outputs.red || needs.test.outputs.red)` in place of `needs.test.outputs.red`
  - `RED: ${{ needs.build.outputs.red || needs.test.outputs.red }}`
  - `passes` in `red-at-commit.sh` runs both commands, one per line.
- **A job that pushes to the pull request's branch,** such as lint fixes: leave it as it is, on every pull request, and out of the `needs` of `checks`.
- **A job that can't be green now,** such as one whose runner doesn't start: leave it out of the `needs` of `checks` and tell the owner that nothing waits for it. Put it in once it runs.

## The two kinds of search

`find-broken.sh` keeps a list of names that are red. At each commit it asks `red-at-commit.sh` which of them are red there too.

**One command for everything.** The list is `["everything"]`. Leave the step "Which are red" and `exists` as they are, and put your install and test commands into `setup` and `passes`. If two pull requests of a stack each break something, you only learn about the one nearest to the main branch. Repair it and run again.

**By file or project.** Each name is followed by itself, so two faults are found in one go.

- **Which are red** prints the names, for example `names=["api","web"]`. Take them from the report your test tool writes. A file that couldn't be loaded is often missing from the report and is red as well. If there's no report, find another way to learn the names, or use `["everything"]`.
- **`exists`** says whether a name is there at an older commit. For files, `[ -e "$1" ]`. For projects, ask the tool that knows them.
- **`passes`** runs only that one.
- **The pattern in `checks`:** make it as narrow as your names allow, such as only files that end in `.test.ts`. The names come from a job that runs the branch's code, and they end up in a comment.

**What is installed** may differ from commit to commit, so everything that isn't in git is deleted and `setup` runs at each one. Programs that earlier steps of the job put outside the repository stay. If it fails, the search stops and nobody is named; the tip stays red.

**Tests that fail now and then** can name the wrong pull request: the search takes one pass for a pass.

## What people see

| Where                              | `checks`                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------- |
| Tip, everything passed             | green                                                                     |
| Tip, something failed              | red, and a comment on the pull request that broke it                      |
| Tip, the main branch is broken too | red, and a comment on the tip: whether the stack broke more can't be said |
| Below the tip                      | red: "Not tested here", with the number of the pull request above it      |
| Below the tip, `run-tests` on      | green or red, as tested                                                   |

GitHub counts a skipped required check as passed. That's why `checks` always runs, and why it's red where nothing was tested.

## Odd cases

- **The tip is closed or merged elsewhere.** The next one down is now the tip, but nothing starts by itself. Push to it or set `run-tests`.
- **A new pull request goes on top.** The old tip keeps the result it has. Its next push says "Not tested here".
- **Any other label** set on a tip starts one more run after the current one. GitHub can't start a workflow for only one label, and leaving that run out would show a skipped check. If a repository uses many labels, expect this.
- **A run cancelled by hand** leaves `run-tests` on until the next run.
- **Two pull requests on the same one** make a tree with two tips. Both are tested, and each searches its own way down.
- **Pull requests from forks** get a token that can only read, so `checks` can't comment or take the label off there.
- **A branch in the middle without an open pull request** ends the stack there. The search goes on with the commit of the main branch that the stack began with.
- **A red job other than the searched one,** such as lint, makes `checks` red, but nobody is named.

## Merging a green stack

Not proven yet with a single run. The way it's meant:

1. The tip's test job is `success` on its newest commit. Skipped doesn't count.
2. Every pull request below is reviewed, and its newest commit is contained in the tip: `git merge-base --is-ancestor <commit> <tip>`.
3. Set the main branch as the base of every pull request in the stack. That starts no run, because `edited` isn't in the workflow's `types`.
4. Merge only the tip, with a merge commit. GitHub then shows the others as merged too, because their commits are in the main branch. With squash or rebase it can't see that. If the repository doesn't allow merge commits, the owner has to switch them on first; until then, merge the stack one by one from the bottom.
5. Look at the run on the main branch.

If the main branch has moved on since the tip was tested, its run is the first to test both together.
