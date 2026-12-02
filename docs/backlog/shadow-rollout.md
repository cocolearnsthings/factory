# Shadow rollout

## Need

Factory runs on its own repository and changes its own code. Today the human
lead stops the process, installs the new executable, starts it, and watches
it. The human lead wants a new version to start beside the running one, take
a small number of tasks, and take over in steps while a health check passes.
The old version takes no new tasks and exits when its tasks finish.

## Facts today

- A claim is one write with no precondition, and the owner of a task is the
  project name. Two processes on one tracker start the same task.
- The state directory and the daemon lock belong to the project name. A
  second `factory run` on the same project fails.
- Pause stops new claims. It also stops due retries, and a restart forgets it.
- `slots` is read once at start and must be 1 or more.
- `factory --version` prints the package version. The executable does not
  know its commit.
- The health signals are `events.jsonl`, `factory.log`, and the HTTP API. No
  command computes a pass or a fail from them.

## Plan

### Changes to factory

1. **Instance name.** `factory run --instance <name>` sets the owner of each
   task that the process claims, the state directory, and the worktree root.
2. **Exclusive claim.** A claim succeeds only if the task is still `ready`.
   The tracker checks the status and writes the claim under the lock of the
   task file.
3. **Drain.** A drained process makes no new claims. It continues its retries
   and finishes its own tasks, then exits with status 0. The drain state is in
   a file, so a restart keeps it.
4. **Slots at run time.** An API call changes `slots` on a running process.
5. **Commit in the version.** `factory --version`, the HTTP API, and each
   line of `events.jsonl` carry the commit of the build.
6. **Health verdict.** One command reads the events of one instance and
   prints pass or fail with the reason.

### The rollout

A supervisor script outside the factory executable runs the rollout. The
thing that is replaced does not do the replacing. One rollout runs at a time.

| Stage | Old instance | Shadow instance | Gate to continue |
| --- | --- | --- | --- |
| Trigger | Active, 5 slots | Not started | `main` is green at a commit that is not the active version |
| Build | Active, 5 slots | The supervisor clones the commit into a release directory and builds the executable | The build passes |
| Canary | Active, 5 slots | Claims, 1 slot | 3 tasks reach `done`, the process did not exit, and no task went to `needsInput` because its retries ran out |
| Promote | Drains | The supervisor raises the slots in steps to the configured number | The verdict is pass before each step |
| Retire | Exits when it owns no tasks | Active | None |

Both instances read the same `ready` list. The exclusive claim gives each
task to one instance. In the canary stage the shadow has 1 slot of 6, so it
takes about one task in six.

**Roll back.** If a gate fails before the old instance exits, the supervisor
drains the shadow, lets the old instance claim again, and creates a tracker
task with the events that failed the gate.

### Rule for `ARCHITECTURE.md`

Two versions share the tracker during a rollout. A change to the format of a
task file must stay readable by the version before it.

## Order of work

1. Instance name, exclusive claim, commit in the version.
2. Drain, slots at run time.
3. Health verdict, the supervisor script, and a deployment design doc.

## Open questions

- Can the tracker directory be outside the project directory? The shadow
  needs its own checkout of the new commit and the same `.factory/tasks`.
- Does a process read the blueprints from the project directory or from the
  worktree of the task? This decides if the shadow tests the new prompts.
- A task of the old instance is in `needsInput` when the old instance exits.
  How does the new instance take it after the human answers, with a worktree
  in the root of the old instance?
- What starts and restarts each instance? The choice is a `systemd --user`
  template unit for each instance, or tmux.
- Does the rollout start by itself when `main` is green, or does the human
  lead start it? The plan is both: the same script, with a trigger on a green
  `main`.
- Which instance do `factory ui` and the plugin tools talk to during a
  rollout?

## Done when

- A commit on `main` that passes the gates becomes the active version with no
  human action, and no task runs on two instances.
- A commit that fails a gate leaves the old version active and a tracker task
  that says why.
- The CI merge gate is in place first, see [CI merge gate](ci-merge-gate.md).
