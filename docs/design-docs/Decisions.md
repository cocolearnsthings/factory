## Decisions

"Human lead" means that the human lead took the decision.
"Planner, not confirmed" means that an agent of the build chose it and the
human lead did not confirm it. The human lead can overrule each of those.
The id of a decision names its row in a question or in an answer.

### Repository and documents

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `repo-1` | The repository holds the design documents and one package, `factory/`, that builds one executable. `plugin/`, `blueprints/`, and `skills/` are at the root of the repository, beside the package. The Bun program of the build is in `.tools/`. | [ARCHITECTURE.md](../../ARCHITECTURE.md) | confirmed |
| `repo-2` | The design docs are one doc for each component and the testing doc. A doc has a name and no number. | This file | confirmed |
| `repo-3` | Each document follows `skills/technical-writing/SKILL.md`. `./dev check:docs` checks the words, the links, and the paths of each document. | [testing.md](testing.md) | confirmed |
| `repo-4` | An exact name follows the convention of TypeScript: `IsoUtcTimestamp`, `timeoutMs`, `taskDriver`, and the private methods `claim` and `launch`. | [server.md](server.md) | confirmed |
| `repo-5` | `./dev <script>` at the repository root runs one script of `factory/package.json`. It first installs the pinned Bun and the packages when they are absent. Each document names a script as `./dev <script>`. | `README.md` | planner, not confirmed |

### Tracker

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `tracker-1` | A task has six statuses: `backlog`, `ready`, `inProgress`, `needsInput`, `done`, `cancelled`. | [tracker.md](tracker.md) | human lead |
| `tracker-2` | `TrackerClient` has three methods: `getTasks`, `updateTask`, `createTask`. | [tracker.md](tracker.md) | human lead |
| `tracker-3` | A `Task` has `id`, `desc`, `status`, `owner`, `dependsOn`, and `updates`. | [tracker.md](tracker.md) | human lead |
| `tracker-4` | The tracker and the orchestrator both import the task types. | [tracker.md](tracker.md) | human lead |
| `tracker-5` | `createTask` can create a task as `ready`. | [tracker.md](tracker.md) | human lead |
| `tracker-6` | In a claim, the task driver sets `inProgress` and the owner. | [tracker.md](tracker.md) | human lead |
| `tracker-7` | The default tracker is a file tracker that Obsidian can read. | [tracker.md](tracker.md) | human lead |
| `tracker-8` | Each method gives a `Promise`. `getTasks` gives a list of tasks. `IsoUtcTimestamp` is an ISO 8601 string in UTC. | [tracker.md](tracker.md) | confirmed |
| `tracker-9` | `Task.owner` is `Owner \| null`, and `updateTask` has a fourth argument, `owner`. | [tracker.md](tracker.md) | confirmed |
| `tracker-10` | `updateTask` with the task id only changes nothing and gives the task. `readTaskThroughUpdateWithNoChange` is the name of that read of one task. | [tracker.md](tracker.md) | planner, not confirmed |
| `tracker-11` | When a session ends with no error, the task driver writes the status that the agent requested with `update_task`, or `done` with no request. A session that ends with an error drops the request. The task driver writes `needsInput` when a live task failed. A human who moves a running task to a different status stops its session. | [tracker.md](tracker.md) | planner, not confirmed |
| `tracker-12` | An agent writes to the tracker through two MCP tools, `create_task` and `update_task`. `update_task` with no `id` writes to the own task of the session. With the `id` of a different task it writes each status except `inProgress` in the call. The session of a task and the session of a scheduled job get the same two tools. | [tracker.md](tracker.md) | planner, not confirmed |
| `tracker-13` | The tracker tool server listens on `127.0.0.1` and gives each session its own token. | [tracker.md](tracker.md) | planner, not confirmed |
| `tracker-14` | One task is one Markdown file with YAML front matter. A task id is `<idPrefix>-<number>`. `getTasks` gives the order of creation. The file tracker writes the Obsidian view `Tasks.base`. | [tracker.md](tracker.md) | planner, not confirmed |
| `tracker-15` | `factory/src/tracker/types.ts` adds `STATUSES`, `newTaskUpdate`, and `TrackerError`. | [tracker.md](tracker.md) | planner, not confirmed |
| `tracker-16` | The factory has no Jira client. | [tracker.md](tracker.md) | planner, not confirmed |

### Server

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `server-1` | The Orchestrator owns the polling loop, with `start`, `stop`, `pause`, `resume`, and `beat`. | [server.md](server.md) | human lead |
| `server-2` | The task driver owns `liveTasks` and `sessions`, in memory, and decides claim, launch, and retry. | [server.md](server.md) | human lead |
| `server-3` | A live task is `claimed`, `awaitingRetry`, `running`, or `failed`. | [server.md](server.md) | human lead |
| `server-4` | Scheduled jobs are not tasks of the tracker. The task driver runs them in `runSchedule`. | [server.md](server.md) | human lead |
| `server-5` | `ProjectServer` has the seven methods `startProject`, `stopProject`, `pauseProject`, `resumeProject`, `listTasks`, `getTaskFeed`, and `getFactoryFeed`. One server manages one project. | [server.md](server.md) | human lead |
| `server-6` | `ProjectServer` has an eighth method, `getLoopState`. The API has the route `GET /api/v1/project` for it. | [server.md](server.md) | planner, not confirmed |
| `server-7` | The loop has three states: `stopped`, `running`, `paused`. The state is in memory, so a factory process that starts again is not paused. | [server.md](server.md) | planner, not confirmed |
| `server-8` | `TaskDriver` adds `recover`, `check`, `listTasks`, and `shutdown`. `run` does the work of `check` first, then the retries that are due, the claims in the order of creation, and the launches. A beat of a paused loop is `check()` only. It claims and launches nothing, and still checks and closes sessions. | [server.md](server.md) | planner, not confirmed |
| `server-9` | `slots` counts each `claimed`, `awaitingRetry`, and `running` task and each scheduled session. `run` claims one task for each free slot. | [server.md](server.md) | planner, not confirmed |
| `server-10` | A `ready` task with a `dependsOn` task that is not `done` is not claimed. The task driver records one of three blocked reasons: `slots`, `workspaceCapacity`, `dependsOn`. | [server.md](server.md) | planner, not confirmed |
| `server-11` | The retry delay is `min(retryDelayMs * 2^retries, 300000)`. At `maxRetries` the task moves to `needsInput`. A missing harness program gets no retry. A full devbox pool counts no retry. | [server.md](server.md) | planner, not confirmed |
| `server-12` | `shouldRetry(liveTask, nowMs)` is a function of `factory/src/orchestrator/live-task.ts` that reads no clock. | [server.md](server.md) | planner, not confirmed |
| `server-13` | `liveTasks` is a map from the task id to the `LiveTask`. `sessions` is a map from the task id, or from the name of a schedule entry, to the `AgentSession`. The private method `launch` gives no value and throws `LaunchException`. | [server.md](server.md) | planner, not confirmed |
| `server-14` | `createTaskDriver` takes `config`, `tracker`, `runtime`, `store`, and `logger` as arguments. They are not properties of `TaskDriver`. | [server.md](server.md) | planner, not confirmed |
| `server-15` | `stop` gives a task whose session ended with no error its status, as at the end of a session. `stop` cancels each session that runs and leaves its task `inProgress`. The next `start` takes those tasks again with `recover`. | [server.md](server.md) | planner, not confirmed |
| `server-16` | The factory process stops its parts in the reverse order of their start, with one limit of 30 seconds for the whole stop. SIGTERM and SIGINT stop it, also during the start. | [server.md](server.md) | planner, not confirmed |
| `server-17` | The task driver removes a workspace when its task is `done` or `cancelled`. | [server.md](server.md) | planner, not confirmed |
| `server-18` | A schedule entry is `{ name, everyMs, promptFile }`. One entry has at most one session. Its session counts against `slots`, runs in the workspace `schedule-<name>`, and is not in `listTasks`. | [server.md](server.md) | planner, not confirmed |
| `server-19` | `Runtime` is `{ environment, launch, trackerTools }`. | [server.md](server.md) | planner, not confirmed |
| `server-20` | `TaskInfo` is `{ task, live?, blockedReason?, session?, workspace? }`. | [server.md](server.md) | planner, not confirmed |
| `server-21` | The two feeds give an `AsyncIterable` and take `afterEventId` and a `signal`. | [server.md](server.md) | planner, not confirmed |
| `server-22` | The API Server is HTTP on `127.0.0.1` with a bearer token. The feeds are server-sent events. `endpoint.json` gives the address and the token to a client. The token in memory is a `Secret`, which no log line and no error text can print. | [server.md](server.md) | planner, not confirmed |
| `server-23` | A lock file permits one factory process for each project. | [server.md](server.md) | planner, not confirmed |
| `server-24` | The API has no stop of one task, no refresh, and no task creation. The factory has no turn limit, no token limit, and no review round limit. | [server.md](server.md) | planner, not confirmed |
| `server-25` | The session of a scheduled job gets the tracker tools, and it can update each task. | [server.md](server.md) | human lead |
| `server-26` | The prompt of each task and of each scheduled job has a section "Branches". It names the branch of the workspace and the base branch, and it says that a merge goes into the base branch on `origin`. | [server.md](server.md) | human lead |

### AgentRunner

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `runner-1` | The environment of an agent is a workspace, a harness, and an agent spec. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-2` | A workspace is a `worktree` or a `devbox`. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-3` | `WorkspaceEnvironment` has `setup`, `prepare`, `exec`, and `teardown`, and manages the devbox pool. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-4` | A harness is a program that runs from a `Command` and talks over a `Connection`. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-5` | `Launcher(spec, workspace, task)` gives an `AgentSession` with `start`, `cancel`, and `close`. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-6` | The harness kinds are `claude` and `codex`. The factory has no harness for the Agent Client Protocol. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-7` | An agent spec is `{ model, promptFile, tools }`. One project has one agent spec. A tool server of `tools` is an `McpHttpServer`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-8` | The field names of `AgentEvent` and of `PlanEntry`, and the five values of `StopReason`: `completed`, `interrupted`, `failed`, `budgetExhausted`, and `maxTurns`. `LaunchException` has one of three reasons. `HarnessAdapter` is what one harness kind implements. `Prompt` is `{ text }`. The lead agent has the name `lead`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-9` | A `Command` holds the entire environment of its process in `entireEnv`, and a time limit in `timeoutMs`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-10` | One session takes one prompt. A session cannot resume. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-11` | The worktree branch is `factory/<key>`. `teardown` keeps the branch. `prepare` gives the same result when it runs again. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-12` | The workspace key is the task id, or a hash of it when the id is not safe as a path part. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-13` | An agent process gets the variables of the factory process without `CODER_API_TOKEN`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-14` | A Claude Code agent runs with `--permission-mode bypassPermissions`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-15` | A Claude Code session runs with `--strict-mcp-config`. It gets the tool servers of `agent.tools` and no MCP server of the user account, of a plugin, or of the project settings. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-16` | A Codex agent runs with the approval policy `never` and the sandbox `danger-full-access`. `cancel` sends `turn/interrupt` and then stops the program. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-17` | The `codex` harness is verified by real turns with the real `codex` program and the real model. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-18` | The devbox workspace stays in the code and is UNVERIFIED. On a real Coder deployment, it only read the list of devboxes in `setup`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-19` | A devbox has the name `factory-<hash of the project>-<number>`. `prepare` fetches the base branch in the repository of the devbox and makes the branch `factory/<key>` there. Factory does not clone a repository. The branch is the mark of a `prepare` that came to its end. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-20` | The `coder` program gets only `PATH`, `workspace.coderUrl` as `CODER_URL`, and the value of `CODER_API_TOKEN` as `CODER_SESSION_TOKEN`. An error text shows `<CODER_API_TOKEN>` in place of the value. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-21` | The `coder ssh` call of the harness command on a devbox forwards the port of each tool server at `127.0.0.1` of the factory machine to the same port of `127.0.0.1` on the devbox. A tool server with a different loopback host fails the launch. The forward is UNVERIFIED on a real Coder deployment. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-22` | The factory process has no gates. It checks no step of a lead agent. The one command of a project that it runs is `workspace.setupCommand`. | [agent-runner.md](agent-runner.md) | planner, not confirmed |
| `runner-23` | `AgentEvent` carries each step of an agent as a typed event: a message, a thought, the start of a tool call with its input, the end of a tool call with its output, and a plan. `agentFinished` carries the final answer of the agent as `result`. `turnCompleted` carries a `stopReason`. Each step names its agent. One event is one whole message or one whole thought. No event holds a text that a consumer must parse. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-24` | A devbox project needs `CODER_API_TOKEN`, an API token of the Coder user, in the environment of the factory process. `factory run` ends with the exit status 1 and the name of the variable before it makes the workspace environment. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-25` | The program of `harness.command` is installed on each devbox. Factory installs no agent program. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-26` | The branch of each task starts from the branch `workspace.baseBranch` of the remote `origin`, as `origin` has it when the workspace is new. The worktree workspace and the devbox workspace do the same. The base branch can be a branch other than `main`, and it can be old. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-27` | The repository of a project has a remote `origin` that has the base branch. `factory run` with a worktree workspace fails at the start when the repository has no `origin`. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-28` | `workspace.setupCommand` is a command of the project that makes a workspace ready for the agent, for example a copy of a `.env` file and an install of dependencies. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-29` | The task driver runs the setup command after the health command and before each session, also in a workspace that is not new. The command has the working directory and the environment of the harness command and a time limit of 10 minutes. A failure is a `failed` launch, which gets a retry. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-30` | The start point of a task branch is a branch of `origin`. A `workspace.baseBranch` that is a tag or a commit is an error. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-31` | Factory does not move a local branch of `workspace.repo` that it did not make. After a merge, `origin` and `refs/remotes/origin/<baseBranch>` have the new commits. The local base branch follows when a human runs `git pull`. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-32` | The repository of a devbox workspace is a key of the spec. `workspace.repo` of a `devbox` is the absolute path of a git repository on each devbox, for example `/home/coder/<repo>`. Each agent on a devbox starts in that directory. | [agent-runner.md](agent-runner.md) | human lead |
| `runner-33` | The reset of a devbox discards each change of the repository that has no commit, deletes each untracked file, keeps each file that `.gitignore` names, and deletes each branch below `factory/`. It does not undo a change inside `.git`. A commit that no remote has is lost, and `blueprints/lead.md` tells the lead agent to push before it stops. | [agent-runner.md](agent-runner.md) | confirmed |

### Bundled blueprints

The human lead asked for the four blueprints. A project lists the blueprint
files, the role files, and the skills in the key `workspaceFiles` of
`factory.yaml`, and the Claude adapter copies them into each workspace. No
code of `factory/src/` reads the content of a blueprint file, and none
selects a blueprint.

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `blueprints-1` | Factory comes with four blueprints in `blueprints/`: `implement`, `plan`, `debug`, and `hillclimb`. | [blueprints.md](blueprints.md) | human lead |
| `blueprints-2` | A blueprint file tells the lead how to work. Its front matter is `name`, `description`, and the names of its `roles` and `skills`. A role file is the prompt of one subagent. A blueprint has no options. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-3` | The eight roles are `planner`, `implementer`, `reviewer`, `merge`, `explorer`, `prototyper`, `investigator`, and `benchmarker`. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-4` | A key of `factory.yaml` lists the files that Factory copies into each workspace. Factory selects no file. `blueprints/example/factory.yaml` and `demo/seed/factory.yaml` list the bundled blueprints, roles, and skills. | [blueprints.md](blueprints.md) | human lead |
| `blueprints-5` | A task names a blueprint in its text. A `Task` has no field and no type for it. The lead agent finds the blueprint file with that name in the workspace and follows it. The factory process selects nothing. | [blueprints.md](blueprints.md) | human lead |
| `blueprints-6` | At each launch, Factory copies the listed blueprints, roles, and skills into the workspace. Each role is a subagent file of Claude Code. | [blueprints.md](blueprints.md) | human lead |
| `blueprints-7` | A project sets `agent.promptFile` to `blueprints/lead.md`, or to one blueprint file when each task uses that blueprint. One session has one model and one set of tool servers. `blueprints/example/factory.yaml` uses `blueprints/lead.md`, and a test proves that `loadConfig` accepts it. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-8` | A task that names no blueprint gets no workflow. The lead does the task directly. | [blueprints.md](blueprints.md) | human lead |
| `blueprints-9` | The `codex` harness gets no copy. A list of `workspaceFiles` that has entries is a `ConfigError` when `harness.type` is `codex`. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-10` | The key is `workspaceFiles`. It has three optional lists of paths: `blueprints` and `agents` hold Markdown files, and `skills` holds directories with a `SKILL.md`. The default of each list is empty. An entry that is absent or has the wrong form, and two entries of one kind with the same last path part, are a `ConfigError`. The build makes no bundle. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-11` | The copy goes to `.claude/blueprints/factory/`, `.claude/agents/factory/`, and `.claude/skills/<skill>/`. A `.gitignore` in each directory hides it from git. The Claude adapter sends one tar archive on stdin of one `sh` command through `exec`. Each launch removes the target directories and writes them new. A file that the repository tracks at a target path fails the launch with `failed`, and the launch changes no file. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-12` | A blueprint name with no file moves the task to `needsInput`. The lead never uses a different blueprint in its place. | [blueprints.md](blueprints.md) | planner, not confirmed |
| `blueprints-13` | A merge of a task goes into the base branch and is complete when `origin` has it. The `merge` role has no local merge. With no `origin` it reports `blocked`. | [blueprints.md](blueprints.md) | human lead |
| `blueprints-14` | The `merge` role merges through a pull request of `gh`, always with a squash merge. A project whose `origin` is not on GitHub gets `blocked` from `merge`. | [blueprints.md](blueprints.md) | human lead |

### Project Config

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `config-1` | Project Config is one component. It gives `config.slots` to the task driver. | [project-config.md](project-config.md) | human lead |
| `config-2` | One YAML file, `factory.yaml`, in the project directory. It holds the config of the project and the config of its workflow. | [project-config.md](project-config.md) | planner, not confirmed |
| `config-3` | `loadConfig` reads the file one time, at the start. No reload. | [project-config.md](project-config.md) | planner, not confirmed |
| `config-4` | The state directory is the optional key `stateDir` of `factory.yaml`. A relative path is relative to the project directory. With no key, it is `<XDG_STATE_HOME>/factory/<project>`, or `~/.local/state/factory/<project>` when `XDG_STATE_HOME` is not set. | [project-config.md](project-config.md) | human lead |
| `config-5` | `loadConfig` refuses a `workspace.repo` of a devbox that is not an absolute path. Factory does not expand `~`. | [project-config.md](project-config.md) | planner, not confirmed |
| `config-6` | `project` is optional. Its default is the base name of the project directory. A path that starts with `~` is an error. `loadConfig` reports each problem of the file in one error. | [project-config.md](project-config.md) | planner, not confirmed |
| `config-7` | `workspace.repo` of a `worktree` is optional. Its default is the project directory, which is the current directory when the command has no `--project`. `workspace.baseBranch` is optional. Its default is `main`. | [project-config.md](project-config.md) | human lead |
| `config-8` | Each project has its own state directory. A second project in a directory with the same name, with no `project` key, gets the name `<name>-<8 hexadecimal digits>`. A `project` key with the name of a different project is an error. | [project-config.md](project-config.md) | human lead |
| `config-9` | `project.json` in the state directory names the project directory that owns it. `factory run` writes it. The 8 digits of a unique name are the first digits of the SHA-256 of the real path of the project directory. A project directory with no `factory.yaml` owns nothing. A `stateDir` key that gives the state directory of a different project is an error. | [project-config.md](project-config.md) | planner, not confirmed |
| `config-10` | The key of the base branch is `workspace.baseBranch`. The key of the setup command is `workspace.setupCommand`, a list with the program and its arguments. Its default is no command. | [project-config.md](project-config.md) | human lead |
| `config-11` | The address of the Coder deployment is the key `workspace.coderUrl` of a `devbox` workspace. It has no default, and no variable of the environment replaces it. | [project-config.md](project-config.md) | human lead |
| `config-12` | The smallest `factory.yaml` sets `agent.model` and `agent.promptFile` only. The defaults are `tracker.dir` `.factory/tasks`, `tracker.idPrefix` `TASK`, `workspace` `{ type: worktree }`, `harness` `{ type: claude, command: [claude] }`, and `agent.tools` `[]`. | [project-config.md](project-config.md) | planner, not confirmed |
| `config-13` | The key of `factory.yaml` that holds the model, the prompt file, and the tool servers is `agent`. The type is `AgentSpec`. The word blueprint names only a workflow file of `workspaceFiles.blueprints`. | [project-config.md](project-config.md) | human lead |

### Factory Storage

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `storage-1` | Each stored event is a flat DTO with `factoryId`, `eventId`, and `currentTime`. | [storage.md](storage.md) | human lead |
| `storage-2` | The factory emits `OrchestratorEventDto`, `TaskEventDto`, and `AgentEventDto`. | [storage.md](storage.md) | human lead |
| `storage-3` | `WorkspaceTypeDto` is `worktree` or `coder`. | [storage.md](storage.md) | human lead |
| `storage-4` | A run must give back the token cost and each agent event of a task. | [storage.md](storage.md) | human lead |
| `storage-5` | Each DTO has a `kind`. `AgentEventDto` has `action` and `agent`. `AgentActionTypeDto` adds `finished`. `OrchestratorEventDto` has `action`. | [storage.md](storage.md) | planner, not confirmed |
| `storage-6` | The task driver writes the workspace type `devbox` as `coder`. | [storage.md](storage.md) | planner, not confirmed |
| `storage-7` | The field names of `SessionEventDto`. The store has `append`, `readFactory`, and `readTask`. | [storage.md](storage.md) | planner, not confirmed |
| `storage-8` | The store is JSON Lines files: `events.jsonl`, and one file for each task. | [storage.md](storage.md) | planner, not confirmed |
| `storage-9` | The token counts come from the `turnCompleted` events of the harness stream. | [storage.md](storage.md) | planner, not confirmed |
| `storage-10` | The factory has no event bus, no state reducer, no archive of raw harness streams, and no provenance record. | [storage.md](storage.md) | planner, not confirmed |
| `storage-11` | `tokensIn` includes the cached input tokens. For `claude`, the counts include the tokens of each subagent. For `codex`, `tokensOut` includes the reasoning tokens and `costUsd` is `null`. | [storage.md](storage.md) | planner, not confirmed |
| `storage-12` | The store keeps only the agent events and the turn events of a session: `agentStarted`, `agentErrored`, `agentFinished`, `turnStarted`, and `turnCompleted`. It keeps no step of an agent, no `result`, and no `stopReason`. The task feed has the stored events only. | [storage.md](storage.md) | human lead |

### Logger

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `logger-1` | Each component writes its log lines and its metrics through one interface, `Logger`, with one method, `emit(event, fields)`. One table, `EVENTS`, lists each event with its fields, its level, and its metrics. | [logger.md](logger.md) | planner, not confirmed |
| `logger-2` | The key `logger.type` of `factory.yaml` selects the logger at the start: `file`, `stderr`, `jsonl`, or `otlp`. `otlp` needs `logger.endpoint`. | [logger.md](logger.md) | planner, not confirmed |
| `logger-3` | With no `logger` key the type is `file`, with a terminal and with no terminal. The start line and the stop line of `factory run` stay on the standard error. | [logger.md](logger.md) | human lead |
| `logger-4` | The `otlp` logger is part of factory. It writes OTLP over HTTP with JSON by hand, with no OpenTelemetry package. | [logger.md](logger.md) | human lead |
| `logger-5` | Each metric is cumulative since the start of the process. A metric attribute never names a task, a session, or a workspace. | [logger.md](logger.md) | planner, not confirmed |
| `logger-6` | A sink that fails does not stop the factory process. The standard error gets one line when the sink fails and one when it works again. | [logger.md](logger.md) | planner, not confirmed |
| `logger-7` | No file below `factory/src/` calls `console`, except `main.ts`, the UIs, and the tests. | [logger.md](logger.md) | planner, not confirmed |
| `logger-8` | `./dev demo:logs` runs the demo one time for each logger type and reads each event and each metric from the sink. It is not part of `./dev check`. | [logger.md](logger.md) | human lead |
| `logger-9` | `logger.endpoint` has no user and no password. `loadConfig` refuses them, and its error does not print the value. | [logger.md](logger.md) | reviewer, not confirmed |
| `logger-10` | `session.ended` has the outcome `stopped` when Factory stopped the session, and `errored` only for a session that failed with no stop. | [logger.md](logger.md) | reviewer, not confirmed |

### User interfaces

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `ui-1` | The default UI is OpenTUI with two pages: the tracker UI and the factory UI. | [ui.md](ui.md) | human lead |
| `ui-2` | The tracker UI runs in a window separate from the factory UI. | [ui.md](ui.md) | human lead |
| `ui-3` | The factory UI reads the state and the events of the factory process from the API Server. | [ui.md](ui.md) | human lead |
| `ui-4` | A Claude plugin is a client beside the two pages. | [ui.md](ui.md) | human lead |
| `ui-5` | The tracker UI calls `TrackerClient` in its own process. No tracker server process exists. | [ui.md](ui.md) | planner, not confirmed |
| `ui-6` | One executable, `factory`, in TypeScript on Bun, with the commands `run`, `ui`, `tracker`, and `mcp`. | [ui.md](ui.md) | planner, not confirmed |
| `ui-7` | `factory run` in a terminal shows the factory UI on the `ProjectServer` of its own process. `q`, Ctrl+C, SIGTERM, and SIGINT stop the factory process with the exit status 0. With no terminal, `factory run` shows no UI. `factory ui` is a client of a factory process that runs, for a second terminal. | [ui.md](ui.md) | planner, not confirmed |
| `ui-8` | The factory UI reads `listTasks()` at its start, after each event of the factory feed, and each second. | [ui.md](ui.md) | planner, not confirmed |
| `ui-9` | The plugin has four tools: `factory_status`, `factory_pause`, `factory_resume`, `factory_create_task`. | [ui.md](ui.md) | planner, not confirmed |
| `ui-10` | The tracker UI has six columns, one for each status. | [ui.md](ui.md) | planner, not confirmed |
| `ui-11` | The factory UI has no `Issues` tab, no trend line, and no link icon. The tracker UI has no tab, no filter, and no hidden column. | [ui.md](ui.md) | planner, not confirmed |

### Testing

| Id | Decision | Doc | Taken by |
| --- | --- | --- | --- |
| `testing-1` | The five test principles. | [testing.md](testing.md) | human lead |
| `testing-2` | What to test for each component, and one end-to-end test with a task that needs a plan and a code change. | [testing.md](testing.md) | human lead |
| `testing-3` | The tests of the server and the task driver can use agent runner fixtures. | [testing.md](testing.md) | human lead |
| `testing-4` | The fake agent runtime in `factory/tests/fixtures/fake-agent-runtime.ts` is the one fake. The tests of the factory UI and of the plugin tools use it too. | [testing.md](testing.md) | planner, not confirmed |
| `testing-5` | Three more test inputs or substitutes exist: lines of real harness streams, an answer of `coder list` that a person wrote, and the in-memory transport of the MCP SDK. | [testing.md](testing.md) | planner, not confirmed |
| `testing-6` | A demo run with tasks that exist before the start, a local workspace, and a `claude` session. The tasks have different statuses, and some are `done`. One start gives the orchestrator and the UI. | [testing.md](testing.md) | human lead |
| `testing-7` | The demo run is the one end-to-end test and the last gate. `./dev demo` sets the demo up, starts it, operates the tracker UI and the factory UI in a terminal, and judges 21 conditions. | [testing.md](testing.md) | planner, not confirmed |
| `testing-8` | The demo is `demo/`, at the repository root and outside the package. It uses factory through the built executable. The working directory is `demo/working/`, with the tasks in `.factory/tasks/` and the history in `.factory/history/`. The workspaces are below `/tmp/factory-demo/`. One demo runs at one time. | [testing.md](testing.md) | planner, not confirmed |
| `testing-9` | The one start of the demo is `factory run` in a terminal. The demo has no start program of its own. | [testing.md](testing.md) | planner, not confirmed |
| `testing-10` | The demo has 9 tasks with the six statuses. The history of the tasks that ran before the start is seed data that the setup writes through the file store. The model is `haiku`. | [testing.md](testing.md) | planner, not confirmed |
| `testing-11` | `factory/src/main.test.ts` proves each promise of the executable that needs no agent. A human cancel of a running task, a start after SIGKILL, and the main path of the `codex` harness have a component test and no test with the built executable. | [testing.md](testing.md) | planner, not confirmed |
| `testing-12` | `./dev test` also runs the tests of the demo support in `demo/`. `./dev check` runs the type check, the import check, the leftover check, the document check, the tests, and the demo run. | [testing.md](testing.md) | planner, not confirmed |
| `testing-13` | A real Claude Code session proves the plugin: it loads `plugin/` and creates a task with `factory_create_task`. | [testing.md](testing.md) | planner, not confirmed |
| `testing-14` | The devbox test runs with `./dev test:devbox`, outside `./dev check`. | [testing.md](testing.md) | planner, not confirmed |
| `testing-15` | No fake clock, no tracker or store in memory, and no recording in place of the harness. | [testing.md](testing.md) | planner, not confirmed |
