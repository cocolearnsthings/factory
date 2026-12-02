# CI merge gate

## Need

Factory runs on its own repository and merges its own pull requests. Nothing
on GitHub stops a pull request that breaks the checks. The human lead wants
GitHub to refuse a merge into `main` until the checks pass on the branch.

## Facts today

- The repository has no `.github/` directory and no workflow.
- The ruleset "Do not directly merge into main" requires a squash pull request.
  It requires no status check.
- `./dev test` runs tests that use the fake agent runtime and tests that call
  the real `claude` and `codex` programs. A test with a missing program fails.
  It does not skip. So a runner with no `claude` cannot run `./dev test`.
- The merge role runs the check commands in its workspace, pushes, opens a
  pull request, runs `gh pr checks --watch`, then runs `gh pr merge --squash`.

## Plan

1. Split the test script into two.
   - `test` runs the tests that need only Bun, `git`, and temporary
     directories.
   - `test:agent` runs the tests that call a real agent: the two
     `session.test.ts` files of the `claude` and `codex` harnesses, the tests
     in `factory/tests/agent-runner/`, and the one test of
     `factory/src/mcp/plugin-files.test.ts` that starts `claude`.
   - `./dev check` runs both, then the demo.
2. Add one GitHub Actions workflow with one job, `check`. It runs on each pull
   request with no path filter. It runs `typecheck`, `check:imports`,
   `check:leftovers`, `check:docs`, `build`, and `test` through `./dev`, so
   the job uses the pinned Bun. The job needs no secret.
3. Add `check` as a required status check on the ruleset, with the rule that
   the branch must be up to date with `main`. A merge queue is not available
   on a repository that a user account owns. The merge role repeats its steps
   when `main` moves, and that does the work of a queue.
4. Change the merge role to wait until the required check appears before it
   watches the checks. `gh pr checks --watch` can run before GitHub registers
   the check, and then the merge fails with no clear status.
5. Make the merge role post the result of its `test:agent` run and its demo
   run as one comment on the pull request: pass or fail, tokens, cost. The
   agent reports this result itself, so the comment is a record and not a
   gate.
6. Make the review role flag a change under `.github/` for the human lead. A
   pull request can edit the workflow, and GitHub runs the edited workflow.

## Not in this item

The real-agent tests and the demo do not run on GitHub. They need `claude`
and `codex` credentials as repository secrets, and the human lead does not
want those in GitHub yet. Standard GitHub runners are free for a public
repository, so the only cost of that later job is the model use. One demo run
costs $0.02 to $0.035. When the credentials exist, add a second required job,
`agent`, that runs `test:agent` and `demo`, uploads the test report, and
writes the comment of step 5.

## Open questions

- Does the GitHub runner have the `git` version that the tests need?
- One test needs a `PATH` with no Bun on it. Does the place where `./dev`
  installs Bun on the runner break that test?
- The token that the agents use could not read the Actions settings. Can it
  edit the ruleset, or does the human lead make that change in the GitHub
  settings page?

## Done when

- A pull request with a failing `check` job cannot merge.
- A pull request from the merge role merges with no human action when `check`
  passes.
- `README.md` and the testing design doc describe the two test scripts and the
  workflow.
