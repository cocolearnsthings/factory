# Testing

## Principles

The human lead wrote these five principles.

1. A test checks behaviour that the system or a UI promises. Its title names
   the decision or the invariant. A test does not check an implementation
   detail. The exceptions are a tricky algorithm and a correctness check.
2. An end-to-end test uses only what a user or a caller can use: task files,
   the project config, workspaces, and agent tools. The setup of that
   environment is part of the test work.
3. Use as few fakes and substitutes as possible.
4. A test waits for a condition with a time limit. It does not sleep for a
   fixed time. It is not run again to pass.
5. A test uses the real APIs regardless of the cost, unless the human lead
   says otherwise.

These rules follow for each test.

- A test of the AgentRunner and the end-to-end test call the real harness
  and the real model.
- A test that needs a real program or a credential fails with the name of
  what is missing. It does not skip.
- The test runner has no retry setting.
- No test uses a fake clock. A test sets a short `pollIntervalMs`,
  `retryDelayMs`, or `everyMs` in its `factory.yaml` and waits for the
  condition.
- A UI test asserts on the text of the screen that the promise names. It
  stores no snapshot of a whole screen.

## Test kinds

| Kind | Proves | Real parts | Lives in |
| --- | --- | --- | --- |
| Tracker client | The file tracker reads, creates, and updates task files, also when a human edits a file at the same time. | The file tracker on a temporary directory | `factory/src/tracker/obsidian/` |
| Tracker UI | A human can see the board, open a task, create a task, and update a task. | The UI, drawn by the OpenTUI test renderer, on the file tracker. The same UI in a terminal, in the demo run. | `factory/src/ui/tracker/`, `demo/run.ts` |
| Server and task driver | The API behaves as [server.md](server.md) says. The task driver decides which tasks run and which get a retry when the AgentRunner fails in `prepare`, in the launch, or as the agent runs. The scheduled jobs run each period. | `ProjectServer`, `Orchestrator`, `TaskDriver`, the file store, the file tracker. The fake agent runtime in place of the AgentRunner. | `factory/src/orchestrator/`, `factory/src/server/` |
| AgentRunner | It creates a workspace and starts the harness with the prompt file, the model, and the tool servers. It runs a task fixture, and the test gets each agent event and the token cost. A session can stop before it finishes. | The worktree workspace, `claude`, the real model, the tracker tools | `factory/src/agent-runner/harness/`, `factory/tests/agent-runner/` |
| Factory UI | The page shows the running, retrying, and blocked tasks, the token totals, and the feed of one task. | The UI on a real `ProjectServer` that runs with the fake agent runtime. The same UI in a terminal on the real factory process, in the demo run. | `factory/src/ui/factory/`, `demo/run.ts` |
| The executable with no agent | `factory run` starts, stops, and holds the lock. Two projects stay apart. `factory ui` and `factory mcp` work with and with no factory process. Each UI ends at `q`, at Ctrl+C, at SIGINT, and at SIGTERM, and leaves the terminal in its normal mode. The token of the API is on no screen and in no line of `factory.log`. A copy of the executable runs with no Bun on `PATH`. | The built executable as a process, and a pseudo-terminal for a UI | `factory/src/main.test.ts` |
| The plugin | The command of `plugin/.mcp.json` serves the four tools. A Claude Code session with the plugin connects the server and creates a task with `factory_create_task`. The shell command of each skill calls its tool with no MCP client. | The built executable, `claude`, the real model | `factory/src/mcp/plugin-files.test.ts` |
| The pane of the plugin | Claude Code accepts the hooks module. The pane shows the groups on each surface, and the status line names the counts. A press on a button sends the pause or the resume with the token. Each failure shows the cause and `factory run`, and the next poll that succeeds shows the data. The token is in no drawn text, no status text, and no kept value. | `claude plugin validate` and `claude plugin test`, with test hooks in place of the engine, the files, the process, and HTTP | `plugin/hooks/register.test.tsx`, through `./dev check:plugin` |
| End to end | A task that needs a plan and a code change goes through the whole system, and a human can see it and act on it in the two UIs. | The demo run: the built executable, the two UIs in a terminal, the real harness, the real model | `demo/run.ts` |
| Algorithm check | The retry delay, the parse of a task file, the workspace key, and the conversion of a harness stream are correct. | Nothing else is needed | Beside the code |

A component test is a `*.test.ts` file beside the code. `factory/tests/`
holds the shared test support, the fixtures, and each test that needs the
whole AgentRunner. `demo/`, at the repository root, holds the demo and the
one end-to-end test.

| Directory | Holds |
| --- | --- |
| `factory/tests/support/` | Helpers. `project.ts` makes a temporary project with a git repository, a `factory.yaml`, a tracker directory, a prompt file, and its own state directory. `wait.ts` waits for a condition with a time limit. `terminal.ts` runs a command in a pseudo-terminal. `factory-process.ts` starts the built executable. `screen.tsx` draws a React component of a UI on a test screen and gives its keys and its frames. |
| `factory/tests/fixtures/` | The fake agent runtime, a small repository, task files, prompt files, and lines of real harness streams |
| `factory/tests/agent-runner/` | The AgentRunner tests with the real workspace, harness, and model |
| `factory/tests/blueprints/` | The test that `blueprints/example/factory.yaml` loads with `loadConfig`. |
| `factory/tests/devbox/` | The test of the devbox workspace against a real Coder deployment. It is not part of `./dev check`. |
| `demo/` | The demo: `setup.ts`, the seed data, `run.ts`, which is the end-to-end test, and `processes.ts`, which reads the processes of the machine for `run.ts` |

The suite has one end-to-end test, the demo run. The section "The demo run"
lists its conditions. Four promises that need an agent have no test with
the built executable. A component test proves each one with the real part
that the promise is about.

| Promise | Proven in |
| --- | --- |
| A human moves a running task to `cancelled`. The session ends, and the worktree is gone. | `factory/src/orchestrator/task-driver.test.ts` for the rule, and `factory/tests/agent-runner/stop.test.ts` for the harness process and the worktree |
| A human moves a `needsInput` task to `done`. The workspace is gone after the next beat, also after a restart of the task driver. | The tests of `the workspace of a task that a human moves to done or cancelled` in `factory/src/orchestrator/task-driver.test.ts`, and `teardown for a key with no worktree gives no error` in `factory/src/agent-runner/workspace/worktree.test.ts` |
| After the factory process dies during a session, the next start takes the task again in the same workspace. | The `recover` tests in `factory/src/orchestrator/task-driver.test.ts`. The demo run proves a start after a stop with SIGTERM. |
| The main path with the `codex` harness | `factory/src/agent-runner/harness/codex/session.test.ts`, with the real `codex` program and the real model |

The commands that run each kind are in the section "Contributing" of
[README.md](../../README.md).

## The one fake

The suite has one fake, the fake agent runtime in
`factory/tests/fixtures/fake-agent-runtime.ts`. It gives a `Runtime`. A
script says what the next session of a workspace key does.

| Plan value | The session |
| --- | --- |
| `finish` | Runs and ends with no error. This is the default. |
| `failPrepare` | Fails in `prepare` |
| `fullCapacity` | Fails in `prepare` with `workspaceCapacity` |
| `hangPrepare` | Does not return from `prepare` |
| `unhealthy` | Gets a workspace whose health command fails |
| `failLaunch` | Fails in the launch |
| `missingHarness` | Fails in the launch with `harnessMissing` |
| `failRun` | Fails as the agent runs |
| `hang` | Runs until the test ends it |

The tests in `factory/src/orchestrator/`, `factory/src/server/`,
`factory/src/ui/factory/`, and `factory/src/mcp/` use the fake agent
runtime. No other test does. The workspace of the fake agent runtime is a
real temporary directory, and its health command is a real process.

A task fixture in `factory/tests/fixtures/tasks/` is not a fake. It is a
real task file with a small job.

Three more test inputs or substitutes exist.

| Input or substitute | Used by | Why |
| --- | --- | --- |
| Lines of real Claude Code and Codex sessions, in `factory/tests/fixtures/claude-streams/` and `factory/tests/fixtures/codex-streams/` | The two stream conversion tests | A conversion is an algorithm check, and its input must be real lines. No program plays the lines in place of the harness. `bun tests/fixtures/codex-streams/record.ts <name> '<options as JSON>'`, run in `factory/`, records the lines of one real Codex session as `<name>.jsonl`. |
| An answer of `coder list --output json` that a person wrote from the source of Coder | The parse test in `factory/src/agent-runner/workspace/devbox/coder-cli.test.ts` | `coder` on the build machine is not logged in. The input is UNVERIFIED. |
| The in-memory transport of the MCP SDK | The component test of the MCP server in `factory/src/mcp/` | An in-process `ProjectServer` cannot serve a second process on stdio. The test of `factory mcp` in `factory/src/main.test.ts` proves stdio. |

Each other need of a test has a real part.

| A test that needs | Uses |
| --- | --- |
| A tracker | The file tracker on a temporary directory |
| A store | The file store on a temporary directory |
| A workspace | The worktree workspace on a temporary git repository |
| An agent, in a test that does not use the fake agent runtime | The real harness and the real model |
| Time to pass | A short interval in `factory.yaml`, and a wait with a time limit |

## Facts of the test support

- **A test directory that stays.** `makeProject` of
  `factory/tests/support/project.ts` removes the directory of a test that
  passed. It keeps the directory of a test that did not pass in
  `factory/tests/.kept/<name>/` and prints the path. With
  `FACTORY_TEST_KEEP=1` it keeps each directory.
- **The remote of a test project.** `makeProject` makes the bare
  repository `origin.git` next to the project directory and adds it as the
  remote `origin`. It holds the first commit on `main`.
- **Git variables.** A test project gives `git` an environment with none of
  the variables that point `git` at a repository. The list in `project.ts`
  is the list that `git rev-parse --local-env-vars` of git 2.56 prints,
  plus each `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`.
- **The pseudo-terminal.** `factory/tests/support/terminal.ts` runs a
  command with `@microsoft/tui-test` 0.1.1. That package gives no exit
  status of the command, so a shell around the command writes the status to
  a file. It has no way to remove a variable from the environment of the
  command, so `env -i` starts a command that needs an exact environment.
  UNVERIFIED: if `@microsoft/tui-test` fails on a later Bun version,
  `Bun.spawn` with the option `terminal` and `@xterm/headless` can take its
  place in `terminal.ts`. No test ran that combination.
- **The test screen.** `factory/tests/support/screen.tsx` draws a UI with
  the OpenTUI test renderer and sets `IS_REACT_ACT_ENVIRONMENT` to `false`.
  A UI reads on a timer, and no `act()` call of a test can hold those
  reads. UNVERIFIED: with the value `true`, React prints a warning for each
  such read.

## The demo run

The human lead asked for the demo: tasks that exist before the start, with
different statuses, a local workspace, and a `claude` session. The demo run is the
same demo with a program in place of the human. It is the one end-to-end
test and the last gate. A change is not done until it passes on the built
executable. `./dev demo` runs it.

| Path | Holds |
| --- | --- |
| `demo/setup.ts` | Makes the working directory. It removes the working directory and the workspaces of the run before. It fails with the name of the missing item when `git` or `claude` is absent, and when a factory process of the demo lives. |
| `demo/run.ts` | The demo run |
| `demo/processes.ts` | Reads the processes of the machine, so that the demo run can tell which harness process stays after a stop |
| `demo/screenshots.ts` | Copies four screens of the last demo run to `docs/images/`, for `README.md`. It fails when the last demo run did not pass. `./dev screenshots` runs it. It does not change `docs/images/factory-in-progress.webp`, which a human made. |
| `demo/seed/` | The application, the spec `factory.yaml`, 9 task files, and the prompt file |
| `demo/working/` | The working directory. It is the project directory and the git repository of the application. Git ignores it. |
| `demo/origin.git/` | A bare repository, the remote `origin` of `demo/working/`. `demo/setup.ts` makes it new. Git ignores it. |
| `demo/working/.factory/` | The tasks in `tasks/`, the prompt file, and the state directory `history/`, which holds the stored events and `factory.log` |
| `/tmp/factory-demo/` | One worktree for each task |
| `demo/last-run/` | The screens of the last demo run as text and as images, and `result.txt`. Git ignores it. |

The demo is at the repository root, outside the package. It starts factory
as a project in a different repository does: the built executable with
`--project`. `setup.ts` and `run.ts` import package source only for the
seed data and the judge: the config loader, the file store, the file
tracker, the client of the API Server, the types of these, and
`factory/tests/support/terminal.ts`. `./dev check:imports` refuses each
other import of a file of `demo/`.

The spec sets `stateDir: .factory/history`, 2 slots, the worktree
workspace, the `claude` harness, and the model `haiku`. The paths are
fixed, so one demo runs at one time on one machine.

The demo has no start program. At the repository root,
`factory/dist/factory run --project demo/working` in a terminal starts the
orchestrator and shows the factory UI. One start gives both.

| Task | Status before the start | In the demo run |
| --- | --- | --- |
| `DEMO-1`, `DEMO-2` | `done`, with stored history | Stay. The factory UI shows them in `Recent tasks`. |
| `DEMO-3` | `cancelled` | Stays |
| `DEMO-4` | `needsInput`, with a question of the agent and an answer of a human | The program sets `ready` in the tracker UI. A session runs, and the task ends `done`. |
| `DEMO-5` | `inProgress`, with a human as the owner | Stays. The factory does not take a task of a different owner. |
| `DEMO-6` | `ready`. It needs a plan and a code change. | A session runs, and the task ends `done`. |
| `DEMO-7` | `ready`, with `dependsOn: [DEMO-6]` | Waits for `DEMO-6`. The program stops the factory process during its session and starts a second one. The task ends `done`. |
| `DEMO-8`, `DEMO-9` | `backlog` | Stay |

The history of `DEMO-1`, `DEMO-2`, and `DEMO-4` is seed data. `setup.ts`
writes it through the file store. No session produced it.

The program waits for each condition with a time limit. It judges 22
conditions.

| # | Condition | What the program checks |
| --- | --- | --- |
| 1 | The setup makes the spec, 9 task files, and the history | The tracker gives 9 tasks. The store holds the seed events of `DEMO-1`, `DEMO-2`, and `DEMO-4`, and one start and one stop of the polling loop. |
| 2 | The tracker UI shows the six columns with the tasks of the setup | Each task has a card in the column of its status. |
| 3 | One command starts the orchestrator and the UI | `factory run` in a terminal shows the factory UI with the project, `loop running`, and `Streaming live`. |
| 4 | The factory UI shows the stored history | `Recent tasks` holds `DEMO-1` and `DEMO-2`. The task view of `DEMO-1` shows the session, the events, and the token count of the seed data. |
| 5 | A `ready` task gets a session | `DEMO-6` is in `Running sessions`. |
| 6 | A task with a dependency that is not `done` waits | `DEMO-7` is in `Blocked tasks` with the reason `dependsOn`. |
| 7 | `p` pauses the polling loop and `p` resumes it | The screen shows `loop paused`, then `loop running`. The store holds the events `started`, `paused`, and `resumed` of the polling loop. |
| 8 | The factory UI shows the events of a session that runs | The task view of `DEMO-6` shows the session id and an event row while the session runs. |
| 9 | A human answers a `needsInput` task in the tracker UI, and the factory runs it | The program sets `DEMO-4` to `ready` with keys in the tracker UI. `DEMO-4` is then in `Running sessions`. |
| 10 | The workspace of a session holds the blueprints, the agents, and the skills of the spec | The worktree of `DEMO-6` holds `.claude/blueprints/factory/implement.md`, `.claude/agents/factory/planner.md`, and `.claude/skills/write-good-software/SKILL.md`. `git status --porcelain` shows no `.claude` path. |
| 11 | The factory UI counts the tokens | The tile `Total tokens` shows more than zero. |
| 12 | The agent writes a plan before the change | An update of `DEMO-6` holds a numbered list. |
| 13 | The branch of the task holds the change | The branch `factory/DEMO-6` has a commit that `main` does not have. On the branch, `sh greet.sh --farewell` prints `goodbye`, and the check script of the application passes. |
| 14 | The task ends `done` | The task file of `DEMO-6` has the status `done`. |
| 15 | The task that waited starts after its dependency is `done` | The store holds the `claimed` event of `DEMO-7` after the `finished` event of the agent of `DEMO-6`, and `DEMO-7` runs. |
| 16 | SIGTERM during a session stops the factory process and each harness process | The exit status is 0. `factory.log` holds the line of the stop. No `endpoint.json`, no `daemon.lock`, and no process of a process group of a harness stay. `DEMO-7` stays `inProgress`. |
| 17 | The factory UI of a second terminal shows a lost connection | `factory ui` shows `Connection lost`. |
| 18 | The next start takes the task again | A second `factory run` shows `DEMO-7` in `Running sessions`, the worktree of `DEMO-7` is the same directory, and `factory ui` shows `Streaming live` again. |
| 19 | Each task that the factory took ends `done` | The task files of `DEMO-4`, `DEMO-6`, and `DEMO-7` have the status `done`. |
| 20 | The store holds the events of each session | For each of the three tasks: a `TaskEventDto` for `claimed` and for `running`, an `AgentEventDto` for `started` and for `finished`, and a `turnCompleted` event with token counts above zero. |
| 21 | The factory takes no task that is not its own | `DEMO-3`, `DEMO-5`, `DEMO-8`, and `DEMO-9` keep their status and owner. The store holds no event of them, and no workspace of them exists. |
| 22 | `q` ends each UI, `q` in `factory run` stops the factory process, and the stop leaves nothing | Each exit status is 0. The factory process still answers after the two other UIs end. After its stop, no `endpoint.json`, no `daemon.lock`, and no process of a process group of a harness stay. |

The column "Condition" holds the title that the program prints.

| Wait | Limit |
| --- | --- |
| A session, from the claim to its end | 5 minutes |
| The reaction of a UI to a key or to an event | 10 seconds |
| The start of a UI, or a new connection | 15 seconds |
| A poll, to the start of a session | 30 seconds |
| The stop of the factory process | 30 seconds |
| The end of the harness processes after the stop | 2 seconds |

The program prints one line for each condition, with pass or fail and the
time. After condition 16 and condition 22 it prints a note when a process
outside the process groups of the harness has a working directory below
`/tmp/factory-demo/`. Then it prints the tokens and the cost of each
session. Its exit
status is 0 only when the 22 conditions pass. It keeps the working
directory and the workspaces, so that a reader can open the task files, the
history, the log, and the branches after a run.

The screens in `last-run/` are a record of the run. No test compares a
screen with a stored one.

A human can also run the demo by hand at the repository root, in two
terminals with 150 columns or more. `q` ends each UI. `q` in `factory run`
also stops the factory process.

```sh
./dev demo:setup
factory/dist/factory run --project demo/working          # the factory process and the factory UI
factory/dist/factory tracker --project demo/working      # second terminal: the tracker UI
```

An agent with no terminal of its own runs the two commands in `tmux`:

```sh
./dev demo:setup
tmux new-session -d -s factory-demo -n ui -x 160 -y 45 'factory/dist/factory run --project demo/working; echo "exit status: $?"'
tmux set-option -w -t factory-demo:ui remain-on-exit on
tmux new-window -d -t factory-demo: -n tracker 'factory/dist/factory tracker --project demo/working; echo "exit status: $?"'
tmux set-option -w -t factory-demo:tracker remain-on-exit on
tmux capture-pane -p -t factory-demo:ui              # reads the screen of the factory UI
tmux capture-pane -p -t factory-demo:tracker         # reads the screen of the tracker UI
tmux send-keys -t factory-demo:ui p                  # pause. p again resumes.
tmux send-keys -t factory-demo:tracker l             # three times: the cursor goes to DEMO-4
tmux send-keys -t factory-demo:tracker Enter         # the task view of DEMO-4
tmux send-keys -t factory-demo:tracker s             # the status list
tmux send-keys -t factory-demo:tracker j             # the cursor goes to Ready
tmux send-keys -t factory-demo:tracker Enter         # sets the status
tmux send-keys -t factory-demo:tracker Escape        # back to the board
tmux send-keys -t factory-demo:ui Enter              # the task view of the cursor task. Escape goes back.
grep -H '^status:' demo/working/.factory/tasks/*.md  # finished when DEMO-4, DEMO-6, and DEMO-7 are done
tmux send-keys -t factory-demo:tracker q
tmux send-keys -t factory-demo:ui q
tmux capture-pane -p -t factory-demo:ui | grep 'exit status'       # the exit status of factory run
tmux capture-pane -p -t factory-demo:tracker | grep 'exit status'  # the exit status of factory tracker
tmux kill-session -t factory-demo
```

`remain-on-exit` is an option of one window. It keeps the window after its
command ends, so that the line with the exit status stays on the screen.
The command of each window prints that line itself. `#{pane_dead_status}`
of `tmux` 3.5a stayed empty after the two windows ended.

## What is not proven

| Part | State | What proves it |
| --- | --- | --- |
| The devbox workspace | UNVERIFIED. On a real Coder deployment, `factory run` only read the list of devboxes in `setup`, in a run by hand. No run created a devbox or ran a command on one. | `./dev test:devbox` with `coder` on the path and the six variables that the section "Contributing" of [README.md](../../README.md) lists |
| The `codex` harness in a whole project | The session test proves the harness with real turns of the real `codex` program and the real model. UNVERIFIED: no factory process ran a project with `harness.type: codex`, and the cases that [agent-runner.md](agent-runner.md) lists for the harness. | A demo run with `harness.type: codex` in the spec |
| Tracker tools on a devbox | UNVERIFIED. The `coder ssh` call of the harness forwards the port of the tracker tool server to the devbox. `factory/src/agent-runner/workspace/devbox/` has tests of the arguments of `coder ssh` and of the ports of a harness command. No command ran on a real devbox. | `./dev test:devbox`, which reads a port of this machine from a devbox. Then a session on a devbox that calls `update_task`. |
| The Obsidian view | UNVERIFIED. No Obsidian program ran. | Open the task directory in Obsidian and look at `Tasks.base` |
| The pane of the plugin on a real surface | A real session with no terminal, `claude -p`, ran the poll with and with no factory process, the status text, and `/factory`, in a run by hand. UNVERIFIED: no real session drew the pane or pressed a button, in a terminal or in the side panel of the Claude desktop app. | Start `claude --plugin-dir <clone>/plugin` in a terminal, and then the desktop app, in a project with a factory process. Look at the pane "Factory" and press the pause button. |
| The plugin in Codex | UNVERIFIED. No Codex session loaded `plugin/`. | Load the plugin in Codex and call `factory_status` |
| `factory run` with the UI when its terminal closes | UNVERIFIED. No test and no run sent SIGHUP. | Close the terminal of a `factory run`, then look for its process and for `daemon.lock` |

The tests of the `claude` harness run with the real model. These fields and
cases of the Claude Code stream are UNVERIFIED, because no captured stream
holds them. A captured line as input of the stream conversion test proves
each one.

| Field or case of the stream | What is known |
| --- | --- |
| A background task that a subagent starts, with `parent_task_id` | The Claude Code documentation says that the lead gets no result line for it. No real run showed it. |
| A subagent task with a status other than `completed` | The names `pending`, `running`, `failed`, `killed`, and `stopped` come from the Claude Agent SDK reference. |
| Two background tasks at one time | No real run had them. |
| A background task that fails or that a user stops | No real run had one. |
| A background shell command | No real run had one. |
| The `origin` of a result line for a turn that the harness starts itself | 10 real runs with a background subagent show one rule. The SDK reference states it for a narrower case. |
| The stream at a usage limit of the provider | The real runs had only the rate limit status `allowed`. |
| The control message that interrupts a turn | The adapter does not send it. `cancel` stops the process with a signal. |
| `${VAR}` in a header of the `--mcp-config` file | The documentation states the expansion for `.mcp.json` only. The adapter writes the header value into the private file. |

## Alternatives

| Option | Why not |
| --- | --- |
| A recording of a harness stream that a program plays in place of the agent | Principle 3 asks for as few substitutes as possible, and principle 5 asks for the real APIs. |
| Tests with the real model that run only on request | Principle 5 asks for the real APIs regardless of the cost. |
| Stand-in programs for `coder` and for Jira | Principle 3 asks for as few substitutes as possible. The devbox has a real test, and no Jira client exists. |
| A tracker and a store in memory for the component tests | The file tracker and the file store on a temporary directory are the real parts. |
| A fake clock | A short interval in the config and a wait with a time limit test the real timer. |
| Numbered test levels and numbered scenarios | A test title names the promise, and a test kind names its component. |
| Stored snapshots of whole screens | A test asserts on the text that the promise names. A layout change that keeps the promise then keeps the test. |

## Open questions

- **The cost of the suite.** Each run of `./dev check` calls the real
  model. Five judged demo runs that passed took 61 to 97 seconds and cost
  0.019 to 0.035 USD in the sessions that completed a turn. A session that
  the stop ends has no token count. UNVERIFIED: the money that the other
  tests with a real model cost. No rule sets a limit.
- **The model of the demo.** The plan task of the demo runs with `haiku`.
  No run showed that a larger model is needed.
- **Who runs the devbox test.** `./dev test:devbox` needs the Coder
  credentials of a person. No rule says when it must pass.
- **A failure that the model causes.** A real model can fail a test for a
  reason outside the code. The principles do not permit a second run to
  pass. No rule says how to tell such a failure from a defect.
