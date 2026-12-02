# Project Config

## What it does

Project Config gives the settings of one project to the factory process and
to each client. The settings are in one file, `factory.yaml`, in the project
directory. `loadConfig` reads the file one time, at the start of a command.
It gives a valid `Config`, or an error that names the key and the value.

`--project <dir>` of each `factory` command names the project directory. The
default is the current directory.

## Interface

The types are in `factory/src/config/types.ts`. The block below holds the
file without the function that makes `PATH_PART_PATTERN`.

```typescript
import { isAbsolute } from "node:path";
import type { LoggerSpec } from "../logger/types.ts";

export interface Config {
  project: string;
  projectDir: AbsolutePath;
  stateDir: AbsolutePath;
  slots: number;
  pollIntervalMs: number;
  maxRetries: number;
  retryDelayMs: number;
  tracker: TrackerConfig;
  workspace: WorkspaceSpec;
  harness: HarnessSpec;
  agent: AgentSpec;
  workspaceFiles: WorkspaceFiles;
  schedule: ScheduleEntry[];
  logger: LoggerSpec;
}

export interface TrackerConfig { dir: string; idPrefix: string }

/**
 * `repo` of a `worktree` is the absolute path of a repository on this machine.
 * `repo` of a `devbox` is the absolute path of a repository on each devbox.
 * Each agent on a devbox starts in it.
 * `coderUrl` is the address of the Coder deployment that owns the devboxes.
 * `baseBranch` is a branch of the remote `origin` of `repo`. The branch of
 * each workspace starts from it. `setupCommand` runs in each workspace before
 * each session. `null` runs no command.
 */
export type WorkspaceSpec =
  | { type: 'worktree'; repo: string; baseBranch: string; setupCommand: string[] | null; root: string }
  | { type: 'devbox'; coderUrl: string; repo: string; baseBranch: string; setupCommand: string[] | null; template: string; preset: string; maxWorkspaces: number; poolSize: number };

export type HarnessType = 'claude' | 'codex';
export interface HarnessSpec { type: HarnessType; command: string[] }

export interface AgentSpec { model: string; promptFile: string; tools: McpHttpServer[] }
export interface McpHttpServer { name: string; url: string; headers: Record<string, string> }

/**
 * The files that Factory copies into `.claude/` of each workspace of the
 * `claude` harness. A blueprint and an agent are one Markdown file each. A
 * skill is a directory that holds `SKILL.md`.
 */
export interface WorkspaceFiles { blueprints: string[]; agents: string[]; skills: string[] }

export interface ScheduleEntry { name: string; everyMs: number; promptFile: string }

export const PATH_PART_PATTERN = directoryNameAndGitBranchPartAndCommandArgument();

export type AbsolutePath = string & { readonly __brand: 'AbsolutePath' };
export function absolutePath(path: string): AbsolutePath {
  if (!isAbsolute(path)) throw new Error(`absolutePath: '${path}' is not an absolute path. Give a path that starts with '/'.`);
  return path as AbsolutePath;
}

export interface Spec { workspace: WorkspaceSpec; harness: HarnessSpec; agent: AgentSpec }
```

| Field or type | Meaning |
| --- | --- |
| `Config.project` | The name of the project. Also the `factoryId` of each event and the `ownerName` of each claim. |
| `Config.projectDir` | The directory that holds `factory.yaml` |
| `AbsolutePath` | A string that `absolutePath` checked. `absolutePath` throws for a path that is not absolute. |
| `McpHttpServer` | One MCP server over HTTP that the agent can call |
| `WorkspaceFiles` | The absolute paths of the files that the Claude adapter copies into each workspace |
| `Spec` | The environment of one agent: workspace, harness, and agent spec |
| `PATH_PART_PATTERN` | A name that is safe as a directory name, as a part of a git branch, and as an argument of a command. It has only the characters `[A-Za-z0-9._-]`, starts with a letter or a digit, has no `..`, and does not end with `.` or `.lock`. |

```typescript
// factory/src/config/load.ts
export function loadConfig(projectDir: string, env?: Readonly<Record<string, string | undefined>>): Promise<Config>;
export class ConfigError extends Error {}
// factory/src/config/state-dir.ts
export function defaultStateDir(project: string, env?: Readonly<Record<string, string | undefined>>): string;
export function claimStateDir(stateDir: string, projectDir: string): void;
```

`loadConfig` is in `factory/src/config/load.ts`. `defaultStateDir` and
`claimStateDir` are in `factory/src/config/state-dir.ts`. `env` gives
`XDG_STATE_HOME` and `HOME`.
Its default is `process.env`. A test passes the `env` of its temporary
project, so no test writes below the state directory of the user.

### The file

```yaml
project: demo
slots: 3
pollIntervalMs: 30000
maxRetries: 3
retryDelayMs: 10000
tracker: { dir: tasks, idPrefix: FAC }
workspace: { type: worktree, repo: ., baseBranch: main }
harness: { type: claude, command: [claude] }
agent: { model: sonnet, promptFile: .factory/implementer.md, tools: [] }
workspaceFiles:
  blueprints: [.factory/blueprints/implement.md]
  agents: [.factory/roles/planner.md, .factory/roles/reviewer.md]
  skills: [.factory/skills/write-good-software]
schedule:
  - { name: documentation-clean-up, everyMs: 86400000, promptFile: .factory/documentation-clean-up.md }
  - { name: skills-clean-up, everyMs: 86400000, promptFile: .factory/skills-clean-up.md }
logger: { type: file }
```

A key with the default "none" must be in the file. The smallest file sets
`agent.model` and `agent.promptFile` only. It gives a project with
the `claude` harness, a git worktree for each task, and the task files in
`.factory/tasks`.

| Key | Type | Default | Read by |
| --- | --- | --- | --- |
| `project` | A name that matches `PATH_PART_PATTERN` | The base name of the project directory. When a different project owns the default state directory of that name, the base name, `-`, and 8 hexadecimal digits. | The task driver, as the `ownerName` of each claim and the `factoryId` of each event. `stateDir`. The header of each UI. |
| `slots` | Integer, 1 or more | 3 | The task driver |
| `pollIntervalMs` | Integer, 1 or more | 30000 | The Orchestrator |
| `maxRetries` | Integer, 1 or more | 3 | The task driver |
| `retryDelayMs` | Integer, 1 or more | 10000 | The task driver |
| `stateDir` | Path | `defaultStateDir(project, env)` | Each command, to find the state directory. The demo sets `.factory/history`. |
| `tracker.dir` | Path | `.factory/tasks` | `createFileTracker` |
| `tracker.idPrefix` | String | `TASK` | `createFileTracker` |
| `workspace.type` | `worktree` or `devbox` | `worktree`, when the file has no `workspace` key. A `workspace` key must hold `type`. | `factory run`, to select the `WorkspaceEnvironment` |
| `workspace.repo` | For `worktree`: the path of a repository on this machine. For `devbox`: the absolute path of a git repository on each devbox, for example `/home/coder/<repo>`. | For `worktree`: the project directory. For `devbox`: none. | The workspace |
| `workspace.baseBranch` | The name of a branch of the remote `origin` of `workspace.repo` | `main` | The workspace, to start the branch of each task. The task driver, to name the branch in each prompt. |
| `workspace.setupCommand` | List of one text value or more: the program, then its arguments | No command | The task driver, which runs the command in the workspace before each session |
| `workspace.root` | Path, for `worktree` | `<stateDir>/workspaces` | The worktree workspace |
| `workspace.coderUrl` | URL that starts with `http://` or `https://`, for `devbox` | none | `factory run`, which gives it to the `coder` program as `CODER_URL` |
| `workspace.template` | String, for `devbox` | none | The devbox workspace |
| `workspace.preset` | String, for `devbox` | none | The devbox workspace |
| `workspace.maxWorkspaces` | Integer, 1 or more, for `devbox` | none | The devbox pool |
| `workspace.poolSize` | Integer, 0 or more, for `devbox` | none | The devbox pool |
| `harness.type` | `claude` or `codex` | `claude`, when the file has no `harness` key. A `harness` key must hold `type` and `command`. | The launcher, to select the `HarnessAdapter` |
| `harness.command` | List of strings, 1 entry or more | `[claude]`, when the file has no `harness` key | `Workspace.startHarnessCommand`. `[claude]` for Claude Code. `[codex, app-server]` for Codex. |
| `agent.model` | String | none | The harness adapter |
| `agent.promptFile` | Path of a file that exists | none | The launcher |
| `agent.tools` | List of `{ name, url, headers }`. `url` starts with `http://` or `https://`. | `[]` | The harness adapter |
| `workspaceFiles.blueprints` | List of paths. Each one is a file with a name that ends with `.md`. | `[]` | The Claude adapter, which copies each file to `.claude/blueprints/factory/` of the workspace |
| `workspaceFiles.agents` | List of paths. Each one is a file with a name that ends with `.md`. It is a subagent file of Claude Code. | `[]` | The Claude adapter, which copies each file to `.claude/agents/factory/` of the workspace |
| `workspaceFiles.skills` | List of paths. Each one is a directory that holds `SKILL.md`. | `[]` | The Claude adapter, which copies each directory to `.claude/skills/` of the workspace |
| `schedule` | List of `{ name, everyMs, promptFile }` | `[]` | The task driver, in `runSchedule` |
| `logger.type` | `file`, `stderr`, `jsonl`, or `otlp` | `file`, when the file has no `logger` key. A `logger` key must hold `type`. | `main.ts`, to select where the log records and the metrics go |
| `logger.endpoint` | URL that starts with `http://` or `https://`, for `otlp` only. It has no user and no password: `loadConfig` refuses them, and its error does not print the value. The logger adds `/v1/logs` and `/v1/metrics` to it. | none | The `otlp` logger |

The meaning of each key is in the doc of its reader:
[server.md](server.md) for `slots`, `pollIntervalMs`, `maxRetries`,
`retryDelayMs`, and `schedule`. [tracker.md](tracker.md) for `tracker`.
[agent-runner.md](agent-runner.md) for `workspace`, `harness`, and
`blueprint`. [blueprints.md](blueprints.md) for `workspaceFiles`.
[logger.md](logger.md) for `logger`.

### The state directory

The key `stateDir` gives the state directory of a project. With no key,
`defaultStateDir(project, env)` gives it:
`<XDG_STATE_HOME>/factory/<project>`, or `~/.local/state/factory/<project>`
when `XDG_STATE_HOME` is not set.

A project in `~/hello` with the tracker directory `.factory/tasks`, the
prompt file `.factory/implementer.md`, and no `stateDir` key has this
layout:

```
~/hello/                           the project directory, a git repository
├── factory.yaml
└── .factory/
    ├── implementer.md             agent.promptFile
    └── tasks/                     tracker.dir
        └── TASK-1.md

~/.local/state/factory/hello/      the state directory (the default of stateDir)
├── project.json                   names ~/hello as the owner
├── events.jsonl                   history of the factory process
├── tasks/TASK-1.jsonl             history of the sessions of one task
├── factory.log                    the log of the factory process
├── endpoint.json, daemon.lock     only while `factory run` runs
└── workspaces/TASK-1/             the git worktree of the task
```

One state directory serves one project. The file `project.json` in the
state directory names its owner, which is the real path of a project
directory. `factory run` calls `claimStateDir` after it has the lock.
`claimStateDir` writes the file when the state directory has no owner. A
project directory that holds no `factory.yaml` owns nothing, so a project
can claim the state directory of a project directory that is gone.

`loadConfig` gives each project a state directory that no different project
owns. The rule has three cases.

| `factory.yaml` | A different project owns the state directory | Result |
| --- | --- | --- |
| No `project` key and no `stateDir` key | The default state directory of the base name of the project directory | `project` is `<base name>-<8 hexadecimal digits>`. The state directory is the default of that name. |
| A `project` key and no `stateDir` key | The default state directory of the key | A `ConfigError` that names the key, the state directory, and the project directory of the owner |
| A `stateDir` key | The directory of the key | A `ConfigError` that names the key, the state directory, and the project directory of the owner |

The 8 digits are the first digits of the SHA-256 of the real path of the
project directory. Each command of one project thus gets the same name, also
before the first `factory run`, and no command keeps a list of names. A
project that owns the state directory of its unique name keeps that name,
also when the first project is gone.

`loadConfig` finds a duplicate name through the state directory only. It
does not compare the name of a project that has a `stateDir` key with the
names of other projects.

With no terminal, `factory run` writes `tracker.dir`, the state directory,
`workspace.root`, and the place of the log in its first line on the
standard error.

| Path below the state directory | Written by | Holds |
| --- | --- | --- |
| `endpoint.json` | `serveProject` | The address, the token, and the process id of the API Server. See [server.md](server.md). |
| `daemon.lock` | `acquireDaemonLock` | The process id of the factory process and the start time of that process. See [server.md](server.md). |
| `project.json` | `claimStateDir` | `{"projectDir": "<absolute path>"}`, the project directory that owns the state directory |
| `factory.log` | The logger `file` | One text line for each log record, and the metrics. See [logger.md](logger.md). |
| `factory.log.jsonl` | The logger `jsonl` | One JSON object for each log record, and the metrics. See [logger.md](logger.md). |
| `events.jsonl` | The file store | Each event of the factory. See [storage.md](storage.md). |
| `tasks/` | The file store | One file of session events for each task. See [storage.md](storage.md). |
| `workspaces/` | The worktree workspace | One worktree for each task, when `workspace.root` has its default. See [agent-runner.md](agent-runner.md). |

A client finds the factory process of its project through this directory.
`factory ui` and `factory mcp` load the config, take `stateDir`, and read
`endpoint.json`. No command searches for the factory processes of other
projects.

## Behaviour

- `projectDir`, `stateDir`, `tracker.dir`, `workspace.repo`,
  `workspace.root`, `agent.promptFile`, each `schedule[].promptFile`,
  and each entry of `workspaceFiles` are absolute in the result. A relative path in the file is relative to the
  project directory. `workspace.repo` of a `devbox` is a path on the devbox.
  It is not relative to the project directory.
- With no `workspace.repo`, the repository of a `worktree` is the project
  directory. That is the current directory when the command has no
  `--project`. A `devbox` has no default, because its `repo` is a path on a
  different machine.
- With no `workspace.baseBranch`, the branch of each task starts from `main`
  of the remote `origin`. `loadConfig` does not read the repository. The
  workspace checks the remote and the branch when `factory run` starts.
- With no `workspace.setupCommand`, the task driver runs no command. An
  empty list is an error.
- A path that starts with `~` is an error. Factory does not expand `~`.
- A missing `factory.yaml` is an error that names the path.
- An unknown key is an error that names the key and the valid keys of its
  map.
- `loadConfig` reports each problem of the file in one error, one line for
  each problem.
- An unknown `workspace.type` or `harness.type` is an error with the value
  and the list of valid values.
- `agent.promptFile` and each `schedule[].promptFile` must exist.
- Each entry of `workspaceFiles.blueprints` and of `workspaceFiles.agents`
  must be a file that exists, with a name that ends with `.md`. Each entry
  of `workspaceFiles.skills` must be a directory that holds `SKILL.md`. The
  error gives the key, the value, the valid form, and the absolute path.
- Two entries of one list of `workspaceFiles` with the same last path part
  are an error, because the two get the same path in the workspace.
- A list of `workspaceFiles` that has entries is an error when
  `harness.type` is not `claude`. Factory copies the files for the `claude`
  harness only.
- `project` and each `schedule[].name` match `PATH_PART_PATTERN`, because
  each one becomes part of a path. Two schedule entries with one name are an
  error.
- A tool server with the name `tracker` is an error. The task driver adds
  that server. Two tool servers with one name are an error.
- A `workspace.repo` of a `devbox` that does not start with `/` is an
  error. Factory does not expand `~`, because `loadConfig` runs on the
  machine of the factory process and does not know the home directory of
  the devbox user.
- With no `project` key, the base name of the project directory must match
  `PATH_PART_PATTERN`. The error tells the user to set `project`.
- With no `stateDir` key, `XDG_STATE_HOME` or `HOME` must be set to an
  absolute path.
- With no `project` key and no `stateDir` key, a project whose default state
  directory has a different owner gets the name
  `<base name>-<8 hexadecimal digits>`. The name is the same at each load.
- A `project` key or a `stateDir` key that gives the state directory of a
  different project is an error. The error names the key, the state
  directory, and the project directory of the owner.
- A `project.json` that does not name an absolute path is an error. The
  error names the file and tells the user to remove it.
- `loadConfig` does not check that the harness program is installed. The
  launch fails with `harnessMissing`, and the task moves to `needsInput`
  with the name of the program.
- A `ConfigError` ends `factory run` with the exit status 1 and the message.
- The factory process does not read the file again. A change to
  `factory.yaml` applies at the next start.

## Alternatives

| Option | Why not |
| --- | --- |
| A Markdown file with YAML front matter and a prompt template, plus one persona file for each role | Project Config is one component with one file. The key `agent` names its prompt file, so the config file needs no prompt text and no role list. |
| Separate project and workflow config files | Project Config is one component. One file holds the config of the project and the config of its workflow. |
| A reload when the file changes | A reload must also make a new tracker, a new workspace environment, and a new launcher while sessions run. One read at the start has no such case. |

## Open questions

- **A secret in `agent.tools`.** A header of a tool server is plain text
  in `factory.yaml`. No key reads a value from an environment variable, so a
  token of a tool server would be in a file of the project.
