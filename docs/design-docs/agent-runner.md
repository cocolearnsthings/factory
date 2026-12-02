# AgentRunner

## What it does

The AgentRunner starts an agent on a task and reports what the agent does.
The task driver calls it through `Runtime`. See [server.md](server.md).

It has three parts. The environment of an agent is all three together. Its
type is `Spec`.

| Part | Meaning | Key in `factory.yaml` | Types |
| --- | --- | --- | --- |
| Workspace | Where the agent works: a git worktree on this machine, or a Coder devbox | `workspace` | `Workspace`, `WorkspaceEnvironment`, `Command`, `Connection` |
| Harness | The agent program: Claude Code or Codex | `harness` | `HarnessAdapter`, `AgentSession`, `AgentEvent`, `Launcher` |
| Agent spec | Which agent runs: the model, the prompt file, and the tool servers | `agent` | `AgentSpec`, `McpHttpServer` |

A harness is a program. The factory process starts it with a `Command` and
talks to it over the byte streams of a `Connection`. The factory process
holds no agent SDK.

## Interface

The types are in `factory/src/agent-runner/types.ts`. `Spec`,
`WorkspaceSpec`, `WorkspaceFiles`, and `McpHttpServer` are in
[project-config.md](project-config.md).

```typescript
import type { AbsolutePath, McpHttpServer, Spec, WorkspaceFiles, WorkspaceSpec } from '../config/types.ts';

export type WorkspaceType = 'worktree' | 'devbox';
export type WorktreeNameOrDevboxName = string;

export interface Workspace {
  type: WorkspaceType;
  key: WorktreeNameOrDevboxName;
  branch: string;
  workingDir: AbsolutePath;
  startHarnessCommand: (spec: Spec) => Command;
  /** A command that exits with 0 when the workspace is usable. */
  getWorkspaceHealthCommand: () => Command;
  /** `argv` in the working directory, with the environment of the harness command. */
  setupCommand: (argv: readonly string[]) => Command;
}

export interface Command {
  argv: readonly string[];
  cwd: AbsolutePath;
  entireEnv: Readonly<Record<string, string>>;
  timeoutMs: number | null;
  /**
   * Ports on `127.0.0.1` of the factory machine. The command connects to each
   * one at `127.0.0.1` with the same port number, on each machine that it
   * runs on.
   */
  loopbackPortsOfFactoryMachine: readonly number[];
}

export interface ConnectionEnd { exitCode: number | null; signal: string | null }

export interface Connection {
  writable: WritableStream<Uint8Array>;
  readable: ReadableStream<Uint8Array>;
  log: ReadableStream<Uint8Array>;
  ended(): Promise<ConnectionEnd>;
  terminate(graceMs: number): Promise<void>;
}

export interface WorkspaceEnvironment {
  /** Makes what `prepare` needs. A second call changes nothing. */
  setup(spec: Spec): Promise<void>;
  /** Creates the workspace of the key, or gives the one that exists. */
  prepare(key: string, spec: WorkspaceSpec): Promise<Workspace>;
  exec(workspace: Workspace, launcher: Command): Promise<Connection>;
  /** Removes the workspace of the key. A key with no workspace is not an error. */
  teardown(key: string, spec: WorkspaceSpec): Promise<void>;
}

export interface Prompt { text: string }

export const LEAD_AGENT = 'lead';

export type AgentEvent = LifecycleEvent | StepEvent;

/** The start and the end of an agent, and the start and the end of a turn. */
export type LifecycleEvent =
  | { type: 'agentStarted'; agent: string; model: string }
  | { type: 'agentErrored'; agent: string; error: string }
  /** `result` is the final answer of the agent. It is `null` when the harness gives no final answer of that agent. */
  | { type: 'agentFinished'; agent: string; result: string | null }
  | { type: 'turnStarted' }
  | { type: 'turnCompleted'; stopReason: StopReason; tokensIn: number; tokensOut: number; costUsd: number | null };

/** One whole step of an agent. `agent` is `LEAD_AGENT` or the name of a subagent. */
export type StepEvent =
  | { type: 'message'; agent: string; text: string }
  | { type: 'thought'; agent: string; text: string }
  | { type: 'toolCallStarted'; agent: string; toolCallId: string; tool: string; input: JsonValue }
  /** `toolCallId` is the `toolCallId` of the `toolCallStarted` of the same call. `output` is the text of the tool result. */
  | { type: 'toolCallFinished'; agent: string; toolCallId: string; failed: boolean; output: string }
  /** `entries` is the whole plan of the agent. */
  | { type: 'planUpdated'; agent: string; entries: PlanEntry[] };

export type StopReason = 'completed' | 'interrupted' | 'failed' | 'budgetExhausted' | 'maxTurns';

export interface PlanEntry { content: string; status: 'pending' | 'inProgress' | 'completed' }

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface AgentSession {
  readonly sessionId: string;
  /**
   * The stream does not throw. Its last event is `agentFinished` or
   * `agentErrored` of `LEAD_AGENT`. The token counts of a `turnCompleted`
   * are for that turn only.
   */
  start(input: Prompt): AsyncIterable<AgentEvent[]>;
  /** The stream then ends with `agentErrored`. */
  cancel(reason: string): Promise<void>;
  /** A second call does nothing. */
  close(): Promise<void>;
}

export type LaunchFailure = 'workspaceCapacity' | 'harnessMissing' | 'failed';
export class LaunchException extends Error {
  constructor(readonly reason: LaunchFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LaunchException';
  }
}

export type Launcher = (spec: Spec, workspace: Workspace) => Promise<AgentSession>;

export interface HarnessAdapter {
  launch(start: HarnessStart): Promise<AgentSession>;
}
export interface HarnessStart {
  spec: Spec;
  workspace: Workspace;
  instructions: string;
  workspaceFiles: WorkspaceFiles;
  exec: (command: Command) => Promise<Connection>;
}

export interface TrackerToolAccess {
  /** Permits the tool calls of the session. The same session gives the same entry. */
  open(session: TrackerToolSession): McpHttpServer;
  /** The last status that the agent of the task asked for its own task since `open`. */
  requestedStatus(taskId: string): RequestedStatus | null;
  /** Refuses each later tool call of the session, and forgets the status that its agent asked for. */
  closeAndForgetRequestedStatus(session: TrackerToolSession): void;
}

/** The session of a task has that task as its own task. The session of a scheduled job has no own task. */
export type TrackerToolSession = { task: string } | { scheduledJob: string };

export type RequestedStatus = 'needsInput' | 'done';
```

| Function | File |
| --- | --- |
| `createLauncher(environment: WorkspaceEnvironment, adapters: Record<HarnessType, HarnessAdapter>, workspaceFiles: WorkspaceFiles): Launcher` | `factory/src/agent-runner/launcher.ts` |
| `createWorktreeEnvironment(options: { env: Readonly<Record<string, string>> }): WorkspaceEnvironment` | `factory/src/agent-runner/workspace/worktree.ts` |
| `createDevboxEnvironment(options: { project: string; env: Readonly<Record<string, string>>; coderEnv: CoderEnv }): WorkspaceEnvironment` | `factory/src/agent-runner/workspace/devbox/index.ts` |
| `claudeAdapter: HarnessAdapter` | `factory/src/agent-runner/harness/claude/index.ts` |
| `codexAdapter: HarnessAdapter` | `factory/src/agent-runner/harness/codex/index.ts` |
| `startLocalProcess(command: Command): Connection` | `factory/src/agent-runner/workspace/local-process.ts` |
| `workspaceKey(text: string): string` | `factory/src/agent-runner/workspace/key.ts` |
| `PATH_PART_PATTERN` | `factory/src/config/types.ts` |
| `envWithoutCoderCredential(processEnv: Readonly<Record<string, string \| undefined>>): Record<string, string>` | `factory/src/agent-runner/workspace/devbox/coder-env.ts` |
| `coderEnvOf(coderUrl: string, processEnv: Readonly<Record<string, string \| undefined>>): CoderEnv` | `factory/src/agent-runner/workspace/devbox/coder-env.ts` |
| `lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string>` | `factory/src/agent-runner/harness/lines.ts` |
| `startTrackerToolServer(tracker: TrackerClient): Promise<TrackerToolAccess & { stop(): Promise<void> }>`. `stop` ends the listener. | `factory/src/agent-tools/index.ts` |

[tracker.md](tracker.md) has the tools that `TrackerToolAccess` opens.

## Behaviour

### The launch of one task

```mermaid
sequenceDiagram
    participant D as Task driver
    participant E as WorkspaceEnvironment
    participant L as Launcher
    participant A as HarnessAdapter
    participant S as AgentSession
    D->>E: prepare(key, spec.workspace)
    E-->>D: Workspace
    D->>E: exec(workspace, health command)
    D->>E: exec(workspace, setup command), when the project has one
    D->>L: launch(spec, workspace)
    L->>A: launch({ spec, workspace, instructions, workspaceFiles, exec })
    A->>E: exec(workspace, copy of the workspace files), for the claude harness
    A->>E: exec(workspace, harness command)
    E-->>A: Connection
    A-->>D: AgentSession
    D->>S: start(prompt)
    S-->>D: batches of AgentEvent
    D->>S: close()
    D->>E: teardown(key, spec), when the task is done or cancelled
```

`WorkspaceEnvironment.setup(spec)` runs one time, when the factory process
starts.

**The setup command.** `workspace.setupCommand` of `factory.yaml` makes a
workspace ready for the agent. A new workspace holds only the files that
git tracks, so a project uses the command to copy a `.env` file or to
install dependencies. The task driver runs
`workspace.setupCommand(argv)` through `exec` after the health command
and before each session, also when the workspace is not new. Thus the
command must be safe to run again. It has the working directory and the
environment of the harness command, and a time limit of 10 minutes. A
status other than 0, or the end of the time limit, throws
`LaunchException` with `failed` and the text
`the setup command of the workspace '<key>' ended with the status <n>: <output>`.
The task then gets a retry, as for each `failed` launch.

### The workspace key

The key of a workspace comes from the task id, through `workspaceKey`. A key
is a directory name, a part of a branch name, and a program argument at the
same time.

- An id that matches `PATH_PART_PATTERN` is its own key. The pattern permits
  letters, digits, `.`, `_`, and `-`. It refuses `..`, a `.` at the end, and
  `.lock` at the end, because git refuses them in a branch name.
- Each other id gets the key `task-` plus 16 hexadecimal characters of its
  SHA-256 hash. The id `../a b` then gives a workspace below the workspace
  root.

The key of a scheduled session is `schedule-<name>`.

### The worktree workspace

One task has one git worktree on one branch, on the machine of the factory
process. The worktree of a key is `<real path of root>/<workspaceKey(key)>`.
The branch is `factory/<workspaceKey(key)>`.

| Method | Does |
| --- | --- |
| `setup(spec)` | Checks that `workspace.repo` is a git repository (`git rev-parse --git-dir`), that it has a remote `origin` (`git remote get-url origin`), and that `origin` has the branch `baseBranch` (the fetch of case 4). A repository with no `origin` fails with the `git remote add` command that adds one. Creates `workspace.root` with its parents. A second call changes nothing. It must run before `prepare` and `teardown`. |
| `prepare(key, spec)` | Gives the worktree of the key. See the four cases below. |
| `exec(workspace, command)` | Starts the command with `startLocalProcess`. A `cwd` that does not exist, or whose real path is not `workingDir` or below it, throws `LaunchException` with `failed`. A program that cannot start throws `LaunchException` with `harnessMissing` and the program name. |
| `teardown(key, spec)` | Runs `git worktree remove --force --force <path>` when the repository of `setup` records the path of the key as a worktree. The path is the path that `prepare` gives for the key. It keeps the branch. Work that is not committed is lost. A key with no worktree is not an error, and a `workspace.root` that does not exist is not an error. A call before `setup` throws `LaunchException` with `failed`. |

`prepare` reads `git worktree list --porcelain -z`. It gives the same result
when it runs again.

1. The repository records the worktree and the directory exists: `prepare`
   uses it and runs no command.
2. The repository records the worktree and the directory is gone:
   `git worktree remove --force --force <path>`, then case 3 or case 4.
3. The branch exists with no worktree: `git worktree add -- <path> <branch>`.
4. Neither exists:
   `git fetch origin +refs/heads/<baseBranch>:refs/remotes/origin/<baseBranch>`,
   then
   `git worktree add --no-track -b <branch> -- <path> refs/remotes/origin/<baseBranch>`.

The branch of a new key starts from the base branch as `origin` has it at
that moment. It does not start from the local branch `baseBranch` of
`workspace.repo`, which can be behind `origin` or can hold commits that
`origin` does not have. A base branch other than `main` works the same
way: each task starts from it, and the merge of each task goes into it on
`origin`. The start point is the full ref name, so a local branch with the
name `origin/<baseBranch>` cannot take its place.

Factory does not move the local branch `baseBranch`. The human can have it
checked out with changes that are not committed, and no part of factory
reads it. After a merge, the fetch of the next new key brings
`refs/remotes/origin/<baseBranch>` up to date. The local branch follows
when a human runs `git pull`.

The branch is the result of a task, so `teardown` keeps it. A `prepare`
after a `teardown` gives a new worktree on the kept branch, with the commits
of the first session.

One environment runs its `prepare` and `teardown` calls one after the other.
Two `prepare` calls at the same time do not run `git` at the same time.

A `git` failure throws `LaunchException` with `failed` and the text
`cannot <purpose>: 'git -C <repo> <arguments>' ended with the status <n>: <output of git>`.

The `Workspace` of a worktree has these values.

| Field | Value |
| --- | --- |
| `type` | `worktree` |
| `key` | The key from `workspaceKey` |
| `branch` | `factory/<key>`. It is the branch that the agent works on. |
| `workingDir` | The worktree path |
| `startHarnessCommand(spec)` | `{ argv: spec.harness.command, cwd: workingDir, entireEnv: env, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }`, with `env` from `createWorktreeEnvironment` |
| `getWorkspaceHealthCommand()` | `git -C <workingDir> rev-parse --is-inside-work-tree`, with the `cwd` `workingDir` and a time limit of 10000 ms |
| `setupCommand(argv)` | `{ argv, cwd: workingDir, entireEnv: env, timeoutMs: 600000, loopbackPortsOfFactoryMachine: [] }` |

Facts about `git` that the worktree workspace uses:

- `git worktree remove --force --force` also removes the record of a
  worktree that has no directory. `git worktree prune` is not used, because
  it also removes the records of worktrees that the factory did not make.
- `git` can add fields to a worktree record. The reader of
  `git worktree list --porcelain -z` looks only for the field
  `worktree <path>`.

UNVERIFIED for the worktree workspace:

- Only `git` 2.56.1 on Linux ran. The refusal of `git worktree remove` for
  a symbolic link in the place of a worktree is not proven for an older
  `git`.
- Each test has a bare repository on the same machine as `origin`. No test
  has an `origin` that needs a network or a credential.
- No test runs a `git worktree add` of a different process at the same time
  as `prepare`.
- The health command gives status 0 for each directory inside a work tree of
  any repository. No test has a `root` below a work tree.
- A factory process with `GIT_DIR` in its environment did not run.

### The devbox workspace

UNVERIFIED: on a real Coder deployment, `factory run` only read the list of
devboxes in `setup`. The devbox workspace never created a devbox and never
ran a command on one.
`./dev test:devbox` is the test that proves it. `README.md` gives what the
test needs. Each statement of this section about the `coder` program and
about a devbox is from the help text and the code of `coder` 2.38.5, and
from tests that run a fake `coder` program.

One task has one Coder devbox. `WorkspaceEnvironment` keeps a pool of
devboxes. The `coder` program runs on the machine of the factory process.

The workspace of a key is the git repository at `workspace.repo` of the
devbox, on the branch `factory/<key>`. `workspace.repo` is an absolute path
on the devbox, for example `/home/coder/<repo>`. Each devbox of the
template must have that repository, with a remote `origin` that has
`workspace.baseBranch`. Factory does not clone a repository. Each agent
starts in that directory.

| Method | Does |
| --- | --- |
| `setup(spec)` | Reads the devboxes of the Coder user with `coder list --output json`. Takes each devbox whose name is the name prefix plus a number as a free devbox of the pool. Starts the creation of the free devboxes and does not wait for them. A second call changes nothing. |
| `prepare(key, spec)` | Takes the devbox of the key, a free devbox, or a new name. Makes the devbox run and makes the workspace of the key on it. The same key gives the same devbox. When no devbox is free at `maxWorkspaces`, it throws `LaunchException` with `workspaceCapacity`. |
| `exec(workspace, command)` | Runs the command on the devbox through `coder ssh`. A workspace that no key uses, and a `cwd` outside `workingDir`, throw `LaunchException` with `failed`. |
| `teardown(key, spec)` | Finds the devbox that the pool records as in use for the key. A key with no such devbox is not an error. Resets a devbox that runs, stops it with `coder stop --yes <name>`, and gives it back to the pool. A devbox that does not run keeps its files until the `prepare` of the next key. A devbox that Coder does not have leaves the pool. |

No function deletes a devbox. Each failure other than `workspaceCapacity`
is a `LaunchException` with `failed`.

**The pool.** A devbox in the pool is free, in use, or in reset. The pool
creates devboxes so that `poolSize` are free and the total stays at or below
`maxWorkspaces`. `prepare` does not give out a devbox in reset. The pool
state is in memory. A creation of a free devbox that fails writes a warning,
and the `prepare` call that takes the name creates the devbox.

**The name of a devbox.** A name is `factory-<6 hexadecimal characters>-<number>`.
The 6 characters are from the SHA-256 hash of the host name of the factory
machine, the project name, the template, and the preset. A name has 32
characters at most. Coder cannot change the name of a devbox, so the name
does not hold the workspace key. Two factory processes with a different
host, project, template, or preset do not take the devboxes of each other.

**`prepare`.** The steps for one devbox run one after the other.

1. `coder list --output json` gives the status of the devbox. With no
   devbox of the name:
   `coder create --template=<template> --preset=<preset> --use-parameter-defaults --yes <name>`.
   With the status `stopped`: `coder start --yes <name>`. A status other
   than `running` or `stopped` fails, with the instruction to examine the
   devbox in Coder.
2. `coder ssh --wait=yes --disable-autostart <name> -- true` waits until
   the devbox is ready.
3. One script looks for the branch `factory/<key>` in the repository. A
   path that is not the top directory of a git repository fails with
   `the path '<repo>' on the devbox is not the top directory of a git repository`
   and the instruction to set `workspace.repo`. The branch is the mark of a
   `prepare` of the key that came to its end.
4. When the repository has the branch, `prepare` stops each process of an
   earlier command and changes nothing in the repository. The work of the
   key stays.
5. When the repository does not have the branch, `prepare` resets the
   devbox. Then one script runs
   `git fetch origin +refs/heads/<baseBranch>:refs/remotes/origin/<baseBranch>`
   and makes the branch with
   `git checkout --no-track -b factory/<key> refs/remotes/origin/<baseBranch>`
   as its last step. The branch starts from the base branch as the remote
   has it at that time. A `baseBranch` that is a tag or a commit fails with
   the message of `git fetch`, which names `refs/heads/<baseBranch>`.

A `prepare` that failed leaves the key in use. The next `prepare` of the
key does the steps again.

**`exec`.** The command line is
`coder ssh --wait=no --disable-autostart <name> -- bash -c '<script>'`. The
script reads one line from stdin, sets the variables of the command from
it, changes to `cwd`, and starts the program with `exec`. The variables are
one base64 line on the stdin of `coder ssh`. They are not in an argument
list, where a different user of the machine can read them. The rest of
stdin goes to the program. Each command has the marker variable
`FACTORY_EXEC` with a new id. After `coder ssh` ends, the environment kills
each process on the devbox that has the marker of the command.

**The reset.** The reset kills each process with the marker `FACTORY_EXEC`.
Then it runs these commands in the repository:

| Command | Effect |
| --- | --- |
| `git rebase --quit` | Stops a rebase that an agent did not finish. `git checkout` does not stop one. |
| `git checkout --force --detach` | Discards each change of a tracked file that has no commit, and each staged change. Stops a merge that an agent did not finish. `HEAD` stays at the last commit of the key until step 5 of `prepare`. |
| `git clean -ffd` | Deletes each untracked file and each untracked directory, also one that holds a git repository. A file that `.gitignore` names stays. |
| `git update-ref` for each branch below `refs/heads/factory/` | Deletes the branch of each key. A commit that no remote has is lost. A branch with a different prefix stays. |

Then it deletes `~/.claude/projects`, `~/.claude/history.jsonl`,
`~/.codex/sessions`, `~/.codex/history.jsonl`, `~/.bash_history`,
`~/.zsh_history`, `~/.git-credentials`, `~/.netrc`, and `~/.aws`.

The reset does not undo these changes of an agent: a file that
`.gitignore` names, a change inside `.git` such as a hook, a setting, a
stash, or a branch with a different prefix, and a file outside the
repository other than the files of the list above.

An agent keeps its work only when it pushes the branch before its session
ends. `blueprints/lead.md` tells the lead agent to push.

The `Workspace` of a devbox has these values.

| Field | Value |
| --- | --- |
| `type` | `devbox` |
| `key` | The devbox name |
| `branch` | `factory/<workspaceKey(key)>` |
| `workingDir` | `workspace.repo` |
| `startHarnessCommand(spec)` | `{ argv: spec.harness.command, cwd: workingDir, entireEnv: env, timeoutMs: null, loopbackPortsOfFactoryMachine }`, with `env` from `createDevboxEnvironment`. `loopbackPortsOfFactoryMachine` holds the port of each tool server of the agent spec that has the host `127.0.0.1`. It throws `LaunchException` with `failed` when a tool server has a different loopback host (`localhost`, a name that ends with `.localhost`, a different `127.*` address, or `[::1]`), because `exec` forwards the host `127.0.0.1` only. The message tells the human to write the address with `127.0.0.1`. |
| `getWorkspaceHealthCommand()` | `git -C <workingDir> rev-parse --is-inside-work-tree`, with a time limit of 60 s |
| `setupCommand(argv)` | `{ argv, cwd: workingDir, entireEnv: env, timeoutMs: 600000, loopbackPortsOfFactoryMachine: [] }`. The command runs on the devbox. |

**Tool servers on the machine of the factory process.** The task driver
adds the `tracker` tool server to each session, and that server listens on
`127.0.0.1` of the machine of the factory process. For each port of
`Command.loopbackPortsOfFactoryMachine`, `exec` adds
`--remote-forward=<port>:127.0.0.1:<port>` to `coder ssh`. A program on the
devbox that connects to `127.0.0.1:<port>` then reaches the same port of
the machine of the factory process.

- The port number is the same on the two machines. The address in the tool
  server entry is thus valid on the devbox, and a harness adapter does not
  change it.
- The listener of the tool server stays on `127.0.0.1`. The token of the
  tool server goes through the connection of `coder ssh`.
- Only the harness command has ports. Each other command of a launch, and
  the health command, call no tool server and have no port.
- Each process on the devbox can connect to the port while the harness
  runs. The tool server refuses a request with no token.

| Limit | Value |
| --- | --- |
| A build: `coder create`, `coder start`, `coder stop`, and the wait until the devbox is ready | 60 minutes |
| The script that fetches the base branch and makes the branch of the key | 30 minutes |
| `coder list`, and each other script on the devbox | 2 minutes |

`workspace.coderUrl` of `factory.yaml` is the address of the Coder
deployment. A devbox project also needs two variables in the environment of
the factory process:

| Variable | Meaning |
| --- | --- |
| `PATH` | A list of directories that holds the directory of the `coder` program |
| `CODER_API_TOKEN` | An API token of the Coder user who owns the devboxes. `coder tokens create` makes one. |

`coderEnvOf` throws with the name and the meaning of each variable that is
absent or empty. `factory run` then ends with the exit status 1 before it
makes the environment. A `CODER_SESSION_TOKEN` of the factory process does
not replace `CODER_API_TOKEN`. A `CODER_URL` of the factory process does not
replace `workspace.coderUrl`.

The `coder` program gets only `PATH`, `CODER_URL`, which holds
`workspace.coderUrl`, and `CODER_SESSION_TOKEN`, which holds the value of
`CODER_API_TOKEN`. `setup`
reads the devboxes with that token, so a token that Coder refuses fails
`setup` with the answer of `coder`. An error text and a warning hold
`<CODER_API_TOKEN>` in place of the value of the token.

The program of `harness.command` must be installed on each devbox. Factory
installs no agent program.

UNVERIFIED facts about Coder that the code depends on:

- The default search of `coder list` is `user:me`.
- The JSON of `coder list` has the fields `name` and `latest_build.status`,
  and is `[]` for no devbox. The source is the code of `coder` 2.38.5, not
  an answer of a deployment. The list answer in
  `factory/src/agent-runner/workspace/devbox/coder-cli.test.ts` is not an
  answer of a deployment.
- `coder create`, `coder start`, `coder stop`, and `coder delete` return
  after the build ends. `coder create` asks no question with these options.
- `--wait=yes` of `coder ssh` waits for the start script of the devbox.
- `coder ssh` gives the exit status of the remote command, and 255 for a
  lost connection.
- `coder ssh --remote-forward=<port>:127.0.0.1:<port>` with a remote
  command listens on `127.0.0.1:<port>` of the devbox until the command
  ends. The help text of `coder` 2.38.5 gives the option and the format of
  its value.
- When the port is in use on the devbox, `coder ssh` ends before the remote
  command starts. The harness process then ends with an error, and the
  retry rule of the task driver applies.
- `coder` does not use the exit status 17 for a failure of its own. The
  script that looks for the branch of a key gives 17 for a branch that is
  absent.
- A new devbox of the template has a git repository at `workspace.repo`.
- `git fetch origin` in that repository works with the git credentials of
  the devbox, with no terminal.
- `/home/coder` is on a volume that stays when the devbox stops.
- No script of `factory/src/agent-runner/workspace/devbox/remote.ts` ran on
  a real devbox. The scripts need `bash`, `grep -z`, `base64`, and `/proc`.

More facts about Coder are in
[coder-workspaces.md](../references/coder-workspaces.md).

### Processes

- `Command.argv` is a list. No code joins it into one shell string for a
  process on the machine of the factory process.
- `Command.entireEnv` holds each variable that the process gets. The process
  gets no other variable of the factory process.
  `envWithoutCoderCredential` makes the set one time, at the start. It is
  the variables of the factory process without `CODER_API_TOKEN`. An
  API key in the environment of the factory process reaches the agent.
- `startLocalProcess` makes the process a group leader.
  `Connection.terminate(graceMs)` sends SIGTERM to the group, then SIGKILL
  after the grace time.
- A command with `timeoutMs` gets SIGTERM at that limit, and SIGKILL 1 s
  later.
- `lines(stream)` gives the text lines of a byte stream. Each harness
  adapter reads the output of its program with it.

### The launcher

`createLauncher` gives the `Launcher`. It takes `Config.workspaceFiles`
one time, and each launch gets the same value. One call does these steps.

1. Read `spec.agent.promptFile` as UTF-8 text. A file that cannot be
   read throws `LaunchException` with `failed` and the text
   `cannot read the prompt file '<file>' of the agent: <reason>`.
2. Call `adapters[spec.harness.type].launch({ spec, workspace, instructions, workspaceFiles, exec })`.
   `exec` is `WorkspaceEnvironment.exec` for this workspace. The launcher
   reads no file of `workspaceFiles`.
3. Give the session. A `LaunchException` of the adapter passes unchanged.
   A different error becomes a `LaunchException` with `failed`, the text
   `cannot start the harness '<type>' in the workspace '<key>': <reason>`,
   and the error as its cause.

| `LaunchFailure` | Thrown when | The task driver then |
| --- | --- | --- |
| `workspaceCapacity` | No devbox is free and the pool is at `maxWorkspaces` | Keeps the task `claimed` and counts no retry |
| `harnessMissing` | The harness program does not exist in the workspace | Moves the task to `failed` at once, and then to `needsInput` with the name of the program. A retry cannot install the program. |
| `failed` | Each other failure of `prepare` or the launch | Applies the retry rule |

### The session

An `AgentSession` holds the `Connection` of one harness process and converts
its output to `AgentEvent`s.

| Step | State of the session |
| --- | --- |
| `Launcher` returns | The harness program runs. `sessionId` is valid. |
| `start(input)` | The harness works on the prompt. The stream gives batches of events. One session takes one prompt. A second `start` throws. |
| `cancel(reason)` | The turn in progress stops. The stream ends with `agentErrored` of `LEAD_AGENT` and the error text `cancelled: <reason>`. |
| `close()` | The harness program stops. No process of the session stays. A second call does nothing. A `close()` during a turn ends the stream with the error text `the session closed before the agent finished`. |

The stream of `start` does not throw. Its last event is `agentFinished` or
`agentErrored` of `LEAD_AGENT`.

An `AgentEvent` is a `LifecycleEvent` or a `StepEvent`. A consumer reads
the fields of an event. No field holds a text that a consumer must parse.

| `LifecycleEvent` | Fields | Meaning |
| --- | --- | --- |
| `agentStarted` | `agent`, `model` | An agent started. The first event of a session is `agentStarted` of `LEAD_AGENT`. Each other agent name is a subagent. |
| `agentFinished` | `agent`, `result` | The agent ended with no error. `result` is the final answer of the agent. It is `null` when the harness gives no final answer of that agent. It is not an empty text. |
| `agentErrored` | `agent`, `error` | The agent failed, or `cancel` stopped it. |
| `turnStarted` | none | A turn started. |
| `turnCompleted` | `stopReason`, `tokensIn`, `tokensOut`, `costUsd` | A turn ended. The counts are for that turn only. |

A `StepEvent` is one whole step of an agent. `agent` is `LEAD_AGENT` or the
name of the subagent that made the step. The stream has one event for each
whole message and each whole thought. It has no event for a part of a text.

| `StepEvent` | Fields | Meaning |
| --- | --- | --- |
| `message` | `agent`, `text` | One whole message of the agent. |
| `thought` | `agent`, `text` | One whole reasoning text of the agent. |
| `toolCallStarted` | `agent`, `toolCallId`, `tool`, `input` | The agent called a tool. `input` is the JSON value that the harness gives as the input of the call. |
| `toolCallFinished` | `agent`, `toolCallId`, `failed`, `output` | The call with that `toolCallId` ended. `output` is the whole text of the tool result. It has no size limit. |
| `planUpdated` | `agent`, `entries` | The agent wrote its plan. `entries` is the whole plan. Each `PlanEntry` has a `content` and the status `pending`, `inProgress`, or `completed`. |

| `StopReason` | Meaning | Harness value |
| --- | --- | --- |
| `completed` | The turn ended with no error. | `claude`: a `result` line with `is_error: false`. `codex`: `turn.status: completed`. |
| `interrupted` | A `turn/interrupt` request stopped the turn. | `codex`: `turn.status: interrupted`. |
| `failed` | The turn ended with an error. | `claude`: a `result` line with an error and a subtype that is not one of the two below, for example `error_during_execution`. `codex`: `turn.status: failed`. |
| `budgetExhausted` | The cost of the session reached its limit. | `claude`: the `result` subtype `error_max_budget_usd`. |
| `maxTurns` | The agent loop reached its limit of model requests. | `claude`: the `result` subtype `error_max_turns`. |

A turn that does not end with `completed` also gives `agentErrored` of
`LEAD_AGENT`. The `claude` adapter gives no `interrupted`, because `cancel`
stops the process and the stream then has no `result` line.

The task driver stores each `LifecycleEvent`. It stores no `StepEvent`.
[storage.md](storage.md) has the stored fields.

Each adapter writes each line of the error output of its program to the
stderr of the factory process, as `claude: session <id>: <line>` or
`codex: session <id>: <line>`. An end of the program before the end of the
prompt gives `agentErrored` with the exit status or the signal, and the last
1000 characters of the error output.

### The `claude` harness

`claudeAdapter` starts Claude Code. It takes the base command from
`workspace.startHarnessCommand(spec)` and appends these arguments in this
sequence.

```text
-p --input-format stream-json --output-format stream-json --verbose
--forward-subagent-text --strict-mcp-config
--permission-mode bypassPermissions
--agents <JSON> --agent lead --model <agent.model> --session-id <uuid>
--mcp-config <directory>/mcp.json
```

| Argument | Purpose |
| --- | --- |
| `-p --input-format stream-json --output-format stream-json --verbose` | JSON lines on stdin and stdout, with no terminal |
| `--forward-subagent-text` | The output of a subagent is in the stream |
| `--strict-mcp-config` | The session gets the tool servers of `agent.tools` and no other MCP server |
| `--permission-mode bypassPermissions` | The agent runs with each tool permission approved. No human answers a prompt. |
| `--agents <JSON>` and `--agent lead` | The content of `agent.promptFile` as the instructions of the lead agent. The JSON is `{"lead":{"description":"The agent of one factory session.","prompt":<instructions>}}`. |
| `--model <model>` | `agent.model` |
| `--session-id <uuid>` | The adapter makes the session id before the process starts |
| `--mcp-config <directory>/mcp.json` | `agent.tools`, in a private file. The argument is the last one. It is absent when `agent.tools` is empty. |

- The adapter adds the variable `CLAUDE_CODE_AUTO_COMPACT_WINDOW` with the
  value of `agent.autoCompactTokens` to `entireEnv` of the harness command.
  Claude Code then uses that number as the context size of the lead agent
  and of each subagent. It compacts the context into a summary before
  the context has that size. Claude Code 2.1.332 does it 33000 tokens
  before, at 247000 tokens for the default. Claude Code uses the
  context size of the model when the number is larger, and 100000 when the
  number is smaller than 100000.
- The `--agents` value has 131071 bytes at most, because that is the limit
  of one argument of a process on Linux. A longer prompt file fails the
  launch with the size.
- The private file has the form
  `{"mcpServers":{"<name>":{"type":"http","url":...,"headers":...}}}`. The
  adapter makes it through `exec`, in the workspace environment, with
  `umask 077` and `mktemp -d`. The directory is not in the workspace,
  because the agent can commit a file of the workspace. `TMPDIR` of the
  harness command selects its place. `close()` removes the directory. A
  removal that fails writes an error line with the path, because the file
  can hold the token of a tool server.
- Two tool servers with one name fail the launch.
- Before the adapter writes the private file and starts the program, it
  copies the files of `workspaceFiles`: each blueprint to
  `.claude/blueprints/factory/`, each agent to `.claude/agents/factory/`,
  and each skill to `.claude/skills/<directory name>/` of the working
  directory. It makes one tar archive on the machine of the factory process
  and sends it on stdin of one `sh` command through `exec`. Each copied
  directory holds a `.gitignore` with the one line `*`. Each launch removes
  the target directories and writes them new. With three empty lists, the
  adapter runs no command.
- A file that the repository tracks at a target path fails the launch with
  `failed` and the tracked paths. The launch then changes no file and does
  not start the program. A copy command that ends with an error fails the
  launch with `failed` and the error text.
  [blueprints.md](blueprints.md) has the layout and the reasons.
- `cancel` and `close` send SIGTERM to the process group of the program,
  then SIGKILL after 5 s.

A session has no MCP server of the user account, of a plugin, or of the
project settings. Without `--strict-mcp-config`, Claude Code connects each
of those servers before the first line of its stream, and one server that
does not answer delays the first event of the session by 30 s. A project
gives an agent one more MCP server as an entry of `agent.tools`.

With `harness.command: [claude]`, the user settings, the hooks, and the
plugins of the machine are in each session. A project that wants a session
without them sets
`harness.command: [claude, --setting-sources, project]`.

One turn is one run of the agent loop of Claude Code, from an `init` line
to a `result` line. A prompt gives one turn, and one more turn for each
background task that Claude Code answers in a turn of its own.

| Line of the stream | `AgentEvent` |
| --- | --- |
| The first `init` line | `agentStarted` of `LEAD_AGENT` with the model, then `turnStarted` |
| Each later `init` line | `turnStarted` |
| A `text` block of an `assistant` line, with a text that is not empty | `message` with the text |
| A `thinking` block of an `assistant` line, with a text that is not empty | `thought` with the text |
| A `tool_use` block of an `assistant` line | `toolCallStarted` with `id` as `toolCallId`, `name` as `tool`, and `input` as `input` |
| A `tool_result` block of a `user` line | `toolCallFinished` with `tool_use_id` as `toolCallId`, and `failed` is `true` only for `is_error: true`. `output` is `content` when it is a text. For a list, `output` is the text of each `text` block, joined with a line break. `agent` is the agent of the `toolCallStarted` with that ID. |
| The first assistant message of a subagent | `agentStarted` with the `subagent_type` as the agent name, before the steps of that message |
| A task line of a subagent with the status `completed` | `agentFinished` with the agent name. `result` is the last `message` text of that subagent, or `null` when it gave none. |
| A task line of a subagent with the status `failed`, `killed`, or `stopped` | `agentErrored` with the agent name |
| A `result` line | `turnCompleted` with the stop reason, the tokens, and the cost of that turn. `tokensIn` includes the cached tokens. |
| A `result` line with no error that ends the prompt | `agentFinished` of `LEAD_AGENT`. `result` is the `result` field of that line, or `null` when the field is an empty text. |
| A `result` line that does not say `is_error: false` | `agentErrored` of `LEAD_AGENT` with the result subtype, the API status, the errors, and a usage limit that the provider reported |
| A line that is not JSON, a field with a wrong type, an `assistant` line of a subagent that has no `task_started` line with a `subagent_type`, or a `tool_result` block with no `tool_use` block before it | `agentErrored` of `LEAD_AGENT` with the cause |
| The end of the process before the `result` line of the prompt | `agentErrored` of `LEAD_AGENT` with the exit status and the last error output |

An `assistant` line with an `agent_id` is a line of the subagent whose
`task_started` line has that ID as `task_id`. Each step of that line has
the name of the subagent as `agent`. A `toolCallFinished` has the `agent`
of the `toolCallStarted` with the same `toolCallId`.

The `claude` adapter gives no `planUpdated`. Claude Code 2.1.332 with the
arguments of the adapter has no todo tool: the `tools` list of the `init`
line of each recorded stream names none. A todo tool of a different version
of Claude Code gives `toolCallStarted` and `toolCallFinished`, as each
other tool does.

A `result` line ends the prompt when it is the `result` line of the prompt
itself and no background task of the lead is open. Claude Code gives one
more `result` line, with `origin.kind: "task-notification"`, for a
background task whose notification no model request of the turn of the
prompt got. UNVERIFIED as a rule of Claude Code: it is the rule that 10 real
runs with a background subagent show.

UNVERIFIED for the `claude` harness:

- A session in a devbox workspace. Each real session ran as a process on
  the machine of the factory process. In a devbox, a missing `claude`
  program can give an exit status in the stream and not `LaunchException`
  with `harnessMissing`.
- Claude Code expands `${VAR}` in a header of the JSON text of
  `--mcp-config`. Its documentation states the expansion for `.mcp.json`
  only.
- The control message of Claude Code that interrupts a turn. `cancel` stops
  the process with a signal.
- These cases of the stream, because no real stream has them: a task status
  that is not `completed`, a `rate_limit_event` with a status that is not
  `allowed`, a line with `parent_task_id`, a line with `ambient`, a
  `task_updated` line with `patch.is_backgrounded`, two background tasks at
  one time, a background task that fails or is stopped, a background shell
  command, a thinking block with a text, an `assistant` line of a subagent
  with no `task_started` line before it, a message of a subagent after its
  task line with the status `completed`, and a `tool_result` block with a
  content block that is not `text` or `tool_reference`.
- A todo tool that gives the whole plan in one call. No recorded stream has
  a todo tool.
- Claude Code runs a task with `ambient: true` for its own operation, and
  the lead gets no `result` line for it. The source is the reference of the
  Claude Agent SDK.
- Claude Code gives the notification of a task with a `parent_task_id` to
  the subagent that started it. The source is the Claude Code documentation
  only.
- No real run shows that a `result` line never has the `origin.runId` of a
  background command that a subagent started.
- A background task of the lead that does not end keeps the session open
  until `cancel` or `close`. No run showed it.

The facts about the Claude Code stream are in
[agent-runner-acp.md](../references/agent-runner-acp.md).

### The `codex` harness

Real turns ran through this adapter, with Codex 0.156.1 and the model
`gpt-6-luna`, in a worktree workspace. The project sets
`harness: { type: codex, command: [codex, app-server] }`. `codexAdapter`
adds no argument and writes no file. It copies no file of
`workspaceFiles`. It speaks JSON-RPC on stdin and stdout.

| Call | Message |
| --- | --- |
| `launch` | `initialize`, `initialized`, then `thread/start`. `sessionId` is the thread id. Each answer has a limit of 60 s. |
| `start(input)` | `turn/start` with the prompt text |
| `cancel(reason)` | `turn/interrupt`. The adapter waits up to 10 s for the end of the stream, then stops the program. |
| `close()` | SIGTERM to the process group of the program, then SIGKILL after 5 s |

`thread/start` has these values.

| Field | Value |
| --- | --- |
| `cwd` | `workspace.workingDir` |
| `model` | `agent.model` |
| `developerInstructions` | The content of `agent.promptFile` |
| `approvalPolicy` | `never` |
| `sandbox` | `danger-full-access` |
| `config` | One entry `mcp_servers.<name>` with `{ url, http_headers }` for each tool server of `agent.tools`, `model_auto_compact_token_limit` with the value of `agent.autoCompactTokens`, and `projects.<cwd>.trust_level: trusted` |

- `approvalPolicy: never` with `sandbox: danger-full-access` matches
  `bypassPermissions` of Claude Code. The agent runs each command with no
  approval and no sandbox.
- Codex reads the name of a tool server as one part of a dotted config
  path. Thus the name must match `[A-Za-z0-9_-]+`. A different name, and two
  tool servers with one name, fail the launch.
- Codex compacts the context of the thread into a summary when the thread
  has `model_auto_compact_token_limit` tokens.
- Without a trust level for the directory, `thread/start` records the
  repository as trusted in `config.toml` of the Codex home of the user, and
  nothing removes that record.
- `cancel` stops the program after the interrupt, because `turn/interrupt`
  ends the turn and a shell command that the agent started runs on until
  the program ends.
- The user settings of Codex on the machine are in each session. Codex
  writes its session files below `~/.codex/sessions/`.

| Notification of Codex | `AgentEvent` |
| --- | --- |
| `turn/started` of the thread of the session | `agentStarted` of `LEAD_AGENT` with the model, then `turnStarted` |
| `item/started` of a command, a file change, a subagent tool call, or an MCP tool call | `toolCallStarted` with the `id` of the item as `toolCallId`. The table below gives `tool` and `input`. |
| `item/completed` of a command, a file change, a subagent tool call, or an MCP tool call | `toolCallFinished` with the `id` of the item as `toolCallId`. `failed` is `true` for each `status` that is not `completed`. The table below gives `output`. |
| `item/completed` of an `agentMessage` item with a text that is not empty | `message` with its text |
| `item/completed` of a `reasoning` item | `thought` with each text of `summary` and of `content`, joined with a line break. No event when the two lists have no text. |
| `item/completed` of a `subAgentActivity` item | `agentStarted` (kind `started`), `agentFinished` (kind `completed`), or `agentErrored` (kind `interrupted`) with the last part of the agent path as the agent name. `result` of `agentFinished` is the last `message` text of the thread of the subagent, or `null` when it gave none. |
| `turn/plan/updated` | `planUpdated` with one `PlanEntry` for each element of `plan`: `step` as `content`, and `status` as `status` |
| `thread/tokenUsage/updated` | No event. The adapter keeps the totals of each thread. |
| `turn/completed` of the thread of the session | `turnCompleted` with `turn.status` as `stopReason`, then `agentFinished` of `LEAD_AGENT` for the status `completed`, or `agentErrored` with the status and the error of Codex. `result` of `agentFinished` is the last `message` text of the lead in that turn, or `null` when it gave none. |
| A notification or a line that the adapter cannot read | `agentErrored` of `LEAD_AGENT` with the cause |

| Item of Codex | `tool` | `input` | `output` |
| --- | --- | --- | --- |
| `commandExecution` | `commandExecution` | `{ command, cwd }` | `aggregatedOutput`, or an empty text for `null` |
| `fileChange` | `fileChange` | `{ changes }` | An empty text. The item has no result text. |
| `mcpToolCall` | `mcp__<server>__<tool>` | `arguments` | `error.message` when the item has an `error`. If not, the text of each `text` block of `result.content`, joined with a line break. |
| `collabAgentToolCall` | The `tool` of the item | `{ prompt, model, receiverThreadIds }` | An empty text. The item has no result text. |

The `threadId` of a notification gives `agent`. The thread of the session
is `LEAD_AGENT`. The thread of a subagent is the agent name of its
`subAgentActivity` item of the kind `started`. A thread with no such item
has its thread ID as `agent`.

`costUsd` is always `null`, because Codex gives no cost. `tokensIn` includes
the cached tokens, and `tokensOut` includes the reasoning tokens. The counts
are the sum over the thread of the lead and the thread of each subagent.

The adapter accepts each approval request of Codex, gives no answer to a
request for user input, and declines an elicitation of an MCP server.

UNVERIFIED for the `codex` harness:

- A session in a devbox workspace. In a devbox, a missing `codex` program
  can give an exit status and not `LaunchException` with `harnessMissing`.
- The answer to a server request. No real session sent one. With the
  approval policy `never`, the app-server asks for no approval.
- A `subAgentActivity` item of the kind `interacted` or `interrupted`, a
  subagent that still runs when the turn of the lead ends, and two
  subagents in one session. No real session has them.
- These fields, because no recorded stream has them. The adapter reads them
  as the JSON schema of Codex 0.156.1 defines them: a `turn/plan/updated`
  notification with its `plan`, a `reasoning` item with a text in `summary`
  or in `content`, a `commandExecution` item or a `fileChange` item with
  the status `failed` or `declined`, an `mcpToolCall` item with the status
  `failed` and an `error`, a `collabAgentToolCall` item with the status
  `failed` or `interrupted`, and a step of a thread that has no
  `subAgentActivity` item of the kind `started`.
- A `cancel` when the turn does not end in 10 s.
- A model other than `gpt-6-luna`.

### The agent spec

An agent spec is `{ model, promptFile, tools }`, the key `agent` of
`factory.yaml`. One project has one agent spec.

- `promptFile` holds the instructions of the agent. The launcher reads the
  file at each launch. The project writes it. The blueprint files in
  `blueprints/` come with factory, and no code of `factory/src/` loads them
  by a name. A project lists the files that the Claude adapter copies into
  each workspace in the key `workspaceFiles`.
  [blueprints.md](blueprints.md) describes them.
- `Prompt` is `{ text }`. It is the task text that the task driver makes for
  one session.
- `tools` lists extra MCP servers over HTTP. Each entry is a
  `McpHttpServer`. The task driver adds the `tracker` server for each task
  of the tracker, so the name `tracker` is reserved.
- The lead agent can call subagents. The stream shows each one by its agent
  name.

## Alternatives

| Option | Why not |
| --- | --- |
| An agent SDK inside the factory process | `Command` and `Connection` describe a program and its byte streams. The same two types run a harness on this machine and on a devbox. |
| An adapter for the Agent Client Protocol | Claude Code and Codex each have their own stream, and the two adapters read those. A third adapter is one more `HarnessAdapter`. |
| A session that takes more than one prompt | `start(input)` starts the harness on one prompt and gives the stream. A second `start` throws. |
| A branch with the name of the key, deleted at `teardown` | The branch is the result of a task. The prefix `factory/` marks the branches that the factory made. |
| A blueprint that a label of the task selects | `Task` has no label. |
| A new devbox for each task, with no pool | `WorkspaceEnvironment` manages a devbox pool, a decision of the human lead. A free devbox of the pool takes the next task with no create build. |
| A clone of an address into a new directory of the devbox for each key | The repository directory of the devbox is a key of the spec, a decision of the human lead. A devbox of the template has the checkout, and a new clone of a large repository for each key costs time and disk. |
| A git worktree of the repository of the devbox for each key | One devbox holds one key at a time, so the repository is the workspace. A second directory has none of the ignored files of the checkout. |
| `git clean -ffdx` in the reset, which also deletes each ignored file | With `-x`, the next task installs each dependency and builds each cache again. UNVERIFIED: the ignored files of a devbox checkout are installed dependencies and build caches. |
| A setup command inside `prepare` of each environment, which runs only for a new workspace | A factory process that stops in the middle of the command leaves a workspace that exists and is not ready. One command before each session needs no record of what ran, and the worktree and the devbox share it. |
| Hook scripts after a session, or before the removal of a workspace | No stated need uses one. The one command of the project is `workspace.setupCommand`. |
| A branch that starts from the local branch `baseBranch` of `workspace.repo` | The local branch moves with the checkout of the human. `origin` is the one place that each task and each merge agree on. |
| A gate that the factory process checks, such as a required review | The factory process has no gate. The lead manages its subagents, and the prompt file tells the lead which subagent to call. |

## Open questions

- **The variables of an agent on a devbox.** The factory process gives the
  agent on a devbox its own variables without `CODER_API_TOKEN`. They
  include `PATH` and `HOME` of the machine of the factory process, which
  are not valid on the devbox.
- **How a task selects a blueprint.** One project has one agent spec. A
  task can name a blueprint file in its text, and each session still has the one model and the one set of tool
  servers. [blueprints.md](blueprints.md) describes it.
- **The settings of the user account.** A `claude` process loads the hooks
  and the plugins of the user who runs the factory process, and a `codex`
  process loads the user settings of Codex. `--setting-sources` limits that
  for `claude`, and the adapter does not add it. A project can add it in
  `harness.command`.
- **Tools that start a turn with no prompt.** A Claude Code lead can call
  `ScheduleWakeup` and `CronCreate`, and the harness then starts a turn that
  no prompt asked for. UNVERIFIED: that `--disallowedTools` removes the two
  tools in a `-p` session.
- **A process that the harness leaves.** A hook of Claude Code can start a
  process outside the process group of the harness. `terminate` does not
  stop it.
- **Session files of the harness.** `claude` writes files below
  `~/.claude/projects/` for each session, and `codex` writes files below
  `~/.codex/sessions/`. Nothing removes them for a worktree workspace.
- **Private files of sessions that did not close.** A factory process that
  ends with no `close()` of a session leaves the directory of `mktemp -d`
  with `mcp.json`. The file holds the token of a tool server that ended.
  Nothing removes it.
- **A devbox of a task that waits.** A task in `needsInput` keeps its
  devbox, and the devbox keeps running. `WorkspaceEnvironment` has no method
  that stops a devbox and keeps its files.
- **A devbox after a restart.** The pool is in memory only. `setup` of a
  new factory process takes each devbox as free, so `teardown(key, spec)`
  finds no devbox in use for a key of the earlier process. The devbox of a
  task that ended keeps running, with its files, until a `prepare` takes
  it.
- **Who owns a devbox.** The name prefix holds a hash of the host name, the
  project name, the template, and the preset. Two factory processes on one
  host with one project name, one template, one preset, and one Coder user
  each take the devboxes of the other.
