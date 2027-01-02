---
name: stack-tests
description: Set up a repository's GitHub Actions so that CI runs only on the tip of a stack of pull requests and, if the tip is red, goes down the stack until it's green and names the pull request that broke it. Use when stacked pull requests each run the whole CI, when CI minutes or a runner's queue are the bottleneck, or when somebody asks for "tests only at the top of the stack" or which pull request of a stack broke the tests.
---

# Test only the tip of a stack

In a stack, each pull request is based on the one below it. The one at the top, the **tip**, contains all the others, so testing it tests them all.

- **The tip** runs everything. A pull request that isn't in a stack is a tip too.
- **Below the tip** nothing runs. The check is red there and says "Not tested here", so nobody takes it for a pass.
- **If the tip is red,** the same run goes down the stack and tries what failed at each pull request, until it passes. The one just above that point broke it and gets a comment.
- **The label `run-tests`** tests any other pull request once. It comes off afterwards, passed or failed.
- **The main branch** runs everything, as before.

It isn't worth it if the repository rarely has stacks: it adds two short jobs to every run.

## First find out

1. **Which workflows run on pull requests,** and which of their jobs are tests. Previews, version checks and review bots show something about each single pull request: leave them as they are.
2. **The test command,** and whether it can say what failed, by file or by project. If not, everything counts as one test. Both work.
3. **How long it takes.** The search repeats the setup and the red tests once per pull request.
4. **The runner:** GitHub's or an own one. It needs `bash`, `git`, `curl` and `jq`.
5. **Open stacks:** `gh pr list --limit 200 --json number,baseRefName,headRefName`. A base that isn't the main branch means a stack.
6. **Jobs that push to the main branch or to a pull request's branch,** such as version bumps or lint fixes. See [what needs the owner's yes](#what-needs-the-owners-yes).
7. **Jobs that can't be green at the moment.** If `checks` waits for one of them, it's always red.
8. **Whether merge commits are allowed:** `gh api repos/{owner}/{repo} --jq .allow_merge_commit`. Only for merging a stack at once.

## Steps

Work on a branch of its own. The files to copy are in [references/](references/); each place that differs between repositories is marked `CHANGE`.

1. **Workflow:** from [stack-ci.yaml](references/stack-ci.yaml), take the jobs `tip`, `search` and `checks`. If you have a workflow, put them into it and **merge** `on` and `concurrency` with what's there: triggers, path filters and the group for the main branch stay, and nothing on the main branch is cancelled. [How](references/details.md#into-a-workflow-you-have).
2. **Runner:** set every `runs-on` to what the repository uses today.
3. **Every test job** gets `needs: tip` and `if: needs.tip.outputs.run == 'true'`, and its name goes into the `needs` of `checks`. The job that is searched for also gets `outputs`, the id `tests` and the last step of the example. Another job name, several test jobs, or one that pushes or can't be green: [see here](references/details.md#jobs-that-dont-fit-the-example).
4. **Search:** copy [find-broken.sh](references/find-broken.sh) and [red-at-commit.sh](references/red-at-commit.sh) to `.github/scripts/`. Change only the three functions in the second one. [Both cases](references/details.md#the-two-kinds-of-search) are explained there.
5. **Main branch:** if it isn't called `main`, change that in the workflow and in `find-broken.sh`.
6. **Pin every action** to a full commit, at least in jobs that run on an own runner.
7. **Create the label:** `gh label create run-tests --description "Test this pull request once"`.
8. **Prove it** with [three small trial pull requests](references/trial.md) before you say it works.

Each branch follows the workflow file it contains itself. Stacks that are already open behave as before until the main branch is merged into them.

## What needs the owner's yes

Ask before you do any of these:

- **Set a repository variable or change the runner.**
- **Make `checks` a required check.** Then a job that pushes straight to the main branch is refused, and so is a pull request below the tip, because it's red.
- **Run jobs with secrets or write access on an own runner** that also runs code from branches. Such code can read what lies around there. Leave those jobs where they are. `checks` may write to pull requests but runs no code of the branch: on a runner that's thrown away after each job that's fine once the owner agrees, on one that stays, keep it on GitHub's. To find out which it is, see how the runner is started: `--ephemeral` or a just-in-time configuration means one job each, and its container or machine has to be new each time too. If you can't tell, ask, and until then take it for one that stays.
- **Use an own runner in a public repository.** Anyone could run code on it with a pull request from a fork.
- **Allow merge commits,** if the repository only squashes or rebases. Merging a whole stack at once needs them; testing only the tip doesn't.
- **Give more rights than the template.** It needs no secrets and no `actions: write`. Only `checks` may write to pull requests, and it runs no code of the branch.

## Way back

Revert the pull request that brought it in, and delete the label. If `checks` is a required check, the owner has to take that off first, or every pull request waits for it forever.

## Not proven

**Merging a whole green stack after a single run** hasn't been done with this yet. [How it should work](references/details.md#merging-a-green-stack), and what to look at.

More on why it's built this way, and on odd cases such as a closed tip: [details.md](references/details.md).
