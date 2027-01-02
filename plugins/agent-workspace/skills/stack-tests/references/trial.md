# Prove it with three small pull requests

They're never merged. Tell the owner before you start: the trial takes the runner for a few runs.

## Build the stack

The branches need the new workflow, so begin at the branch that brings it in, or at the main branch once it's merged. Below it's called `<start>`.

1. **`ci-trial-1`** from `<start>`, **`ci-trial-2`** from `ci-trial-1` and **`ci-trial-3`** from `ci-trial-2`: one harmless line each, such as in a README. No fault yet.
2. Push all three, then open them **from the top down**, as drafts with "never merged" in the title: 3 with base `ci-trial-2`, 2 with base `ci-trial-1`, 1 with the main branch as its base. This way each lower one already has another on top when it's opened, and isn't tested. 3 has to be green.
3. **The fault comes last,** once all three are open. Otherwise the search doesn't find 2 and blames 3. Change one line on `ci-trial-2` so that exactly one quick test fails, merge `ci-trial-2` into `ci-trial-3`, and push both.

## What has to be seen

- [ ] On 1 and 2, only `tip` and `checks` ran, and the jobs you left on every pull request. `checks` is red and says "Not tested here".
- [ ] On 3, the tests ran: green before the fault, red after it.
- [ ] In the same run, `search` tried 2 (red) and then 1 (passed). Its log shows both commits.
- [ ] 2, and only 2, has the comment "This pull request broke these tests".
- [ ] `run-tests` set on 1: its tests run and are green, and the label is gone afterwards.
- [ ] `run-tests` set on 2: its tests run and are red, and the label is gone here too.

If your tests go by name, check that the comment names the right one.

Then take the fault out: revert it on 2, merge 2 into 3 and push both. 3 has to be green, with no search. That's the state in which a stack would be merged.

## Clean up

Close the three without merging, and delete their branches if the owner agrees. The comments stay on the closed pull requests. Write down the links to the runs, and what you didn't try.
