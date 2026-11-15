---
id: DEMO-2
status: done
owner: demo
dependsOn: [DEMO-1]
created: 2026-12-01T08:02:00.000Z
---
Add the check script

`sh check.sh` must fail when `greet.sh` does not print `hello`.

## Acceptance criteria

- The file `check.sh` is in the root of the repository.
- `sh check.sh` prints `check: ok` and ends with the status 0 when `sh greet.sh` prints `hello`.
- `sh check.sh` ends with the status 1 for each other output.

## Updates

### 2026-12-01T08:21:17.000Z u-3fa9d6c1

Plan:

1. Read `greet.sh`.
2. Create `check.sh`. It runs `greet.sh` and compares the output with `hello`.
3. Run `sh check.sh`.
4. Commit `check.sh` on the branch of the task.

### 2026-12-01T08:21:58.000Z u-b61e09d4

Report: one commit, "Add the check script". `sh check.sh` prints `check: ok`.
