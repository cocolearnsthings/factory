# Architecture

## What factory is

Factory runs coding agents on the tasks of one project. One factory process
serves one project. The process polls the task tracker of the project, claims
each `ready` task that can run now, and starts one agent session for the task
in a workspace of its own. It retries a session that fails, closes the task
when the session ends, and stores each event. A human writes tasks in the
tracker UI and watches the factory process in the factory UI. Factory is
modelled on OpenAI Symphony. One Bun and TypeScript package in `factory/`
builds one executable, `factory`.

## Component map

```mermaid
flowchart LR
  subgraph Clients["Clients, OpenTUI by default"]
    TrackerUI["tracker UI and file tracker"]
    FactoryUI["factory UI"]
  end
  TrackerClient["TrackerClient"]
  subgraph Process["factory process"]
    Api["API Server"]
    Driver["task driver<br/>what tasks can be run now"]
    Orch["Orchestrator<br/>polls periodically for tasks"]
  end
  Runner["AgentRunner"]
  Workspace["workspace"]
  Harness["harness"]
  AgentSpec["agent spec"]
  Config["Project Config"]
  Storage["Factory Storage"]

  TrackerUI -->|implements| TrackerClient
  TrackerClient -->|getTasks| Process
  Process -->|updateTask| TrackerClient
  FactoryUI -->|"listTasks, getFactoryFeed, getTaskFeed"| Api
  Orch --> Orch
  Driver -->|start on these tasks| Runner
  Workspace --- Runner
  Harness --- Runner
  AgentSpec --- Runner
  Config --> Runner
  Process -->|streams events| Storage
```

Each directory in the last column is below `factory/src/`.

| Component | What it does | What it owns | What it calls | Directory |
| --- | --- | --- | --- | --- |
| Tracker UI | The tracker UI shows the tasks of the project as a board with one column for each status. A human creates a task, changes its status, adds an update, and opens one task. `factory tracker` runs it in its own terminal window. | The tracker UI owns no task data. | The tracker UI calls `TrackerClient`. | `ui/tracker/` |
| `TrackerClient` | `TrackerClient` is the one interface between factory and a tracker. It has three methods: `getTasks`, `updateTask`, and `createTask`. A caller reads one task with `readTaskThroughUpdateWithNoChange`, which calls `updateTask` with the id only. | `TrackerClient` owns the boundary types `Task`, `TaskUpdate`, `Owner`, and `Status`. | `TrackerClient` is an interface. It calls nothing. | `tracker/types.ts` |
| File tracker | The file tracker implements `TrackerClient` on a directory of Markdown files. One file holds one task. Obsidian can open the directory. | The file tracker owns the task files and the Obsidian view file `Tasks.base`. The task files are the only store of task data. | The file tracker calls the file system. | `tracker/obsidian/` |
| API Server | The API Server lets a caller start, stop, pause, and resume the project, read the loop state, list the tasks, and read the task feed and the factory feed. Its type is `ProjectServer`. It has no method that creates or changes a task. `server/http.ts` serves it as HTTP on `127.0.0.1` with a bearer token. | The API Server owns `endpoint.json` and `daemon.lock` in the state directory. It owns no task state. | The API Server calls the Orchestrator for the four project methods and for `getLoopState`, the task driver for `listTasks`, and Factory Storage for the two feeds. | `server/` |
| Task driver | The task driver decides which tasks can run now. On each beat it checks each running session, closes each task whose session ended, removes the workspace of each `done` or `cancelled` task, retries a launch or a session that failed, claims `ready` tasks, and launches a session for each claimed task. Before each session it runs `workspace.setupCommand` in the workspace, when the project has one. It also starts each schedule entry that is due, in the workspace `schedule-<name>`. Its type is `TaskDriver`. | The task driver owns `liveTasks` and `sessions`. Both are in memory only. | The task driver calls `TrackerClient`, the AgentRunner through `Runtime`, and Factory Storage. | `orchestrator/` |
| Orchestrator | The Orchestrator runs the polling loop. One beat calls `taskDriver.run()` and then `taskDriver.runSchedule()`. A beat of a paused loop calls `taskDriver.check()` only. It then starts no session, and it still closes each session that ends. | The Orchestrator owns the timer and the loop state: `stopped`, `running`, or `paused`. | The Orchestrator calls the task driver. It writes one event to Factory Storage for each `start`, `stop`, `pause`, and `resume`. | `orchestrator/` |
| AgentRunner | The AgentRunner starts one agent for one task and reports what the agent does as a stream of `AgentEvent` values. It has three parts: workspace, harness, and agent spec. A `Spec` names one of each. `Launcher` takes a `Spec` and a `Workspace` and gives an `AgentSession`. | The AgentRunner owns the workspaces, the processes in them, and the sessions. | The AgentRunner calls `git`, the `coder` CLI, and the harness program. | `agent-runner/` |
| Workspace | A workspace is the place where one agent works. The kind `worktree` is a git worktree on this machine. The kind `devbox` is a Coder workspace, where the agent works in the repository at the path `workspace.repo` of the devbox. The branch of each workspace starts from `workspace.baseBranch` of the remote `origin`. `WorkspaceEnvironment` has `setup`, `prepare`, `exec`, and `teardown`. A harness on a devbox reaches a tool server at `127.0.0.1` of the machine of the factory process through a port forward of `coder ssh`. | The worktree environment owns the worktree root and the branch `factory/<key>` of each task. The devbox environment owns the devbox pool. | A workspace environment calls `git` or the `coder` CLI. | `agent-runner/workspace/` |
| Harness | A harness is the agent program. The two kinds are `claude` and `codex`. One `HarnessAdapter` exists for each kind. It starts the program in the workspace and converts its output to `AgentEvent` values. | A harness adapter owns the `Connection` to its harness program. | A harness adapter calls `WorkspaceEnvironment.exec`. | `agent-runner/harness/` |
| Agent spec | An agent spec says which agent runs. It is the key `agent` of `factory.yaml`. It has the `model`, the `promptFile` with the instructions of the agent, and the `tools`, a list of MCP servers over HTTP. One project has one agent spec. | An agent spec is data in `Config`. It owns nothing. | An agent spec calls nothing. | `config/types.ts` |
| Project Config | Project Config reads `factory.yaml` in the project directory one time at the start and gives a `Config`. A wrong key or value stops the start with a message that names the key. | Project Config owns the format of `factory.yaml`, the path of the state directory, and `project.json` in the state directory, which names the project that owns it. | Project Config calls the file system. | `config/` |
| Factory Storage | Factory Storage keeps each event that the factory process emits. Its type is `TaskHistoryStore`, with `append`, `readFactory`, and `readTask`. `append` adds one event. A read can follow the file, so a feed gives each stored event and then each new one. | Factory Storage owns `events.jsonl` and one `tasks/<encoded task id>.jsonl` for each task, in the state directory. | Factory Storage calls the file system. | `storage/` |
| Factory UI | The factory UI shows the state of the factory process: the running sessions, the retry queue, the blocked tasks, the token totals, and the feed of one task. `factory run` shows it when the command runs in a terminal. `factory ui` runs it in a second terminal for a factory process that runs. | The factory UI owns no state that the API Server cannot give again. | The factory UI calls `ProjectServer` only. | `ui/factory/` |

The flowchart does not show these parts:

| Part | What it does | Directory |
| --- | --- | --- |
| `main.ts` | `main.ts` reads the command line and runs one of six commands: `run`, `ui`, `tracker`, `mcp`, `state-dir`, or `endpoint`. `state-dir` prints the state directory of the project. `endpoint` prints the URL and the token of its factory process. It builds each implementation and connects them. `run` in a terminal also shows the factory UI and writes the log of the factory process to `factory.log` in the state directory. On a stop, `main.ts` ends each part in the reverse order of the start. The whole stop has the time limit `STOP_LIMIT_MS` of `stop-limit.ts`, which is 30 seconds. | `main.ts`, `stop-limit.ts` |
| Tracker tool server | The tracker tool server gives each session two MCP tools, `create_task` and `update_task`. The session of a task has that task as its own task. The session of a scheduled job has no own task. `update_task` writes a comment at once. For the own task, it keeps the status that the agent asked for, `needsInput` or `done`, and the task driver writes that status when the session ends with no error. For a different task, it writes the status in the call, and it refuses `inProgress`. The task driver opens the tools when it launches a session and closes them when the session ends. | `agent-tools/` |
| MCP server of the plugin | `factory mcp` is an MCP server on stdio for Claude Code and Codex. It has four tools: `factory_status`, `factory_pause`, `factory_resume`, and `factory_create_task`. It calls `ProjectServer` and `TrackerClient`. The plugin files are in `plugin/`. | `mcp/` |
| Pane of the plugin | The pane "Factory" shows the state of the factory process beside the chat of a Claude Code session: the state of the polling loop, the running sessions, the retry queue, the blocked tasks, and the count of tasks for each status. It has a button that pauses or resumes the polling loop. It is a hooks module that Claude Code runs. It gets the state directory from `factory state-dir`, reads `endpoint.json`, and calls the HTTP routes of the API Server each 2 seconds. It imports no file of `factory/src/`. | `plugin/hooks/` at the repository root |
| UI kit | The UI kit holds the OpenTUI parts that both UIs use: a row list, a view of a stack of views, a hook for the value after the last key, text functions, styles, and a Markdown view. | `ui/kit/` |

A design doc gives the reasons and the full interface of each component:

| Component | Design doc |
| --- | --- |
| Tracker UI, `TrackerClient`, file tracker, tracker tool server | `docs/design-docs/tracker.md` |
| API Server, task driver, Orchestrator | `docs/design-docs/server.md` |
| AgentRunner, workspace, harness, agent spec | `docs/design-docs/agent-runner.md` |
| Project Config | `docs/design-docs/project-config.md` |
| The bundled blueprints in `blueprints/`, which no code of `factory/src/` loads by a name. The key `workspaceFiles` of `factory.yaml` lists the files that the Claude adapter copies into each workspace. | `docs/design-docs/blueprints.md` |
| Factory Storage | `docs/design-docs/storage.md` |
| Tracker UI, factory UI, plugin, commands of the executable | `docs/design-docs/ui.md` |
| Tests of each component | `docs/design-docs/testing.md` |

## Repository layout

| Path | Content |
| --- | --- |
| `README.md` | How to start factory in a repository, and how to build and test it |
| `ARCHITECTURE.md` | The components, the place of each part of the code, the boundaries, the invariants, and the design principles |
| `AGENTS.md` | The map of the documents and the rules for work in this repository |
| `docs/design-docs/` | The decisions and their reasons, one doc for each component |
| `docs/references/` | Facts about external systems, with sources |
| `docs/images/` | The screens of the two UIs that `README.md` shows. `./dev screenshots` makes the four `.png` files from the last demo run. A human made `factory-in-progress.webp` in a run of Factory on its own repository, and no command makes it again. |
| `skills/` | How to write code and prose |
| `blueprints/` | The bundled blueprint files `implement.md`, `plan.md`, `debug.md`, and `hillclimb.md`, the prompt file `lead.md`, the role files in `roles/`, and an example spec in `example/factory.yaml`. A project lists the files that it uses in `workspaceFiles`. With the skills in `skills/`, the files also run with Claude Code alone. `blueprints/README.md` has the commands. |
| `plugin/` | The plugin for Claude Code and Codex: `.mcp.json`, one manifest for each program, the skills `status` and `plan`, the hooks module of the pane in `hooks/`, and the type of the value that the pane keeps in `types/` |
| `dev` | The script that runs one script of `factory/package.json`. It first installs Bun and the packages when they are absent. `README.md` lists the scripts. |
| `.tools/bun/` | Bun 1.4.5. Git ignores it. |
| `factory/` | The package root: `package.json`, `tsconfig.json`, `bun.lock` |
| `factory/scripts/` | `install-bun.sh`, `build.ts`, `typecheck.ts`, `check-imports.ts`, `check-leftovers.ts`, `check-package.ts`, `check-docs.ts` |
| `factory/dist/factory` | The executable. `./dev build` makes it. Git ignores it. |
| `factory/src/` | The code of the components. The last column of each table of "Component map" names the directory of a component. `main.test.ts` runs the built executable with no agent. |
| `factory/tests/support/` | Shared test support: a temporary project, a wait with a time limit, a terminal, a screen of one UI page, an MCP client, task file edits, the factory process |
| `factory/tests/fixtures/` | The fake agent runtime, a repository, task files, prompt files, and recorded harness streams |
| `factory/tests/agent-runner/` | The AgentRunner with a real workspace, the real harness, and the real model |
| `factory/tests/blueprints/` | The example spec of `blueprints/` loads. |
| `factory/tests/devbox/` | The devbox environment on a real Coder deployment |
| `demo/` | The demo, outside the package: `setup.ts` makes `working/` from `seed/`, `run.ts` runs the demo with no human and judges it, `processes.ts` finds the processes of a worktree, `screenshots.ts` copies screens of the last demo run to `docs/images/`. `seed/` holds the application, the spec, the prompt file, and the tasks. `setup.ts` also makes the bare repository `origin.git/`, the remote `origin` of `working/`. Git ignores `working/`, `origin.git/`, and `last-run/`. |

A component test is a `*.test.ts` file beside the code.

## Boundaries

### Import rules

`factory/scripts/check-imports.ts` enforces this table on each file that is
not a test file. A file can import each file of its own directory. A test
file can import each implementation that it needs as a real collaborator,
plus `factory/tests/support/` and `factory/tests/fixtures/`. Each path in the
table is below `factory/src/`.

A file of the package imports no file outside the package. `demo/` is
outside the package and uses factory through the built executable. The
script lets a file of `demo/` import a file of `demo/` and the package files
of its list `DEMO_MAY_IMPORT`: the types, the config loader, the file store,
the file tracker, and the client that the judged run and the seed data
need, and `factory/tests/support/terminal.ts`.

| Module | May import from `factory/src/` |
| --- | --- |
| `tracker/types.ts` | Nothing |
| `tracker/obsidian/` | `tracker/types.ts` |
| `config/` | Nothing outside `config/` |
| `storage/` | Nothing outside `storage/` |
| `agent-runner/types.ts` | `config/types.ts` |
| `agent-runner/workspace/` | `agent-runner/types.ts`, `config/types.ts`, `agent-runner/workspace/key.ts`, `agent-runner/workspace/local-process.ts` |
| `agent-runner/harness/` | `agent-runner/types.ts`, `config/types.ts`, `agent-runner/harness/lines.ts` |
| `agent-runner/` other files | `agent-runner/types.ts`, `config/types.ts` |
| `agent-tools/` | `tracker/types.ts`, `agent-runner/types.ts`, `config/types.ts` |
| `orchestrator/` | `tracker/types.ts`, `agent-runner/types.ts`, `storage/dto.ts`, `storage/store.ts`, `config/types.ts` |
| `server/` | `orchestrator/types.ts`, `storage/dto.ts`, `storage/store.ts`, `tracker/types.ts`, `config/types.ts` |
| `ui/kit/` | Nothing outside `ui/kit/` |
| `ui/tracker/` | `tracker/types.ts`, `ui/kit/` |
| `ui/factory/` | `server/types.ts`, `ui/kit/` |
| `mcp/` | `server/types.ts`, `tracker/types.ts` |
| `stop-limit.ts` | Nothing |
| `main.ts` | Each module. It is the only file that names an implementation. |

Three rules follow from the table:

- A `types.ts` file imports no implementation.
- No tracker implementation imports the orchestrator. Both import the task
  types of `tracker/types.ts`.
- The DTOs of `storage/dto.ts` are separate from the domain types. The task
  driver converts a domain value to a DTO before it calls the store.

### Where external data is parsed

Each row is the one place that converts bytes or text into a typed value.
Code after that place trusts the type. Each path is below `factory/src/`,
except the path that starts with `plugin/`.

| External data | Parsed in | Result |
| --- | --- | --- |
| The command line | `main.ts` | A command and the project directory |
| `factory.yaml` | `config/load.ts`, one time at the start | `Config` |
| Task files | `tracker/obsidian/` | `Task` |
| Bytes from the harness program on `Connection.readable` | `agent-runner/harness/claude/stream.ts` and `agent-runner/harness/codex/stream.ts` | `AgentEvent` |
| Output of `git` and of the `coder` CLI | `agent-runner/workspace/` | `Workspace`, or a `LaunchException` |
| Tool calls of an agent | `agent-tools/` | Arguments of `createTask` and `updateTask` |
| HTTP requests to the API Server | `server/http.ts` | Method arguments |
| HTTP responses and server-sent events from the API Server | `server/client.ts` and `server/client-event-stream.ts` | `TaskInfo`, `FactoryEventDto`, `SessionEventDto` |
| Lines read back from Factory Storage | `storage/file-store.ts` | `FactoryEventDto`, `SessionEventDto` |
| Tool calls from Claude Code or Codex through the plugin | `mcp/` | Arguments of the `ProjectServer` and `TrackerClient` methods |
| `endpoint.json` and the HTTP responses of the API Server, in the pane of the plugin | `plugin/hooks/register.tsx` | `FactoryView` |

## Invariants

| Rule | Proven by |
| --- | --- |
| Only the task driver changes `liveTasks` and `sessions`. Each other component gets them as a `ReadonlyMap`. | `factory/scripts/typecheck.ts`, on the type `TaskDriver` in `factory/src/orchestrator/types.ts` |
| Only `main.ts` names an implementation. Each other file imports what the import table permits. | `factory/scripts/check-imports.ts`, with its own test `factory/scripts/check-imports.test.ts` |
| The factory UI reaches the factory process only through `ProjectServer`. | `factory/scripts/check-imports.ts` |
| The tracker UI reaches tasks only through `TrackerClient`. | `factory/scripts/check-imports.ts` |
| `storage/` imports no domain type. | `factory/scripts/check-imports.ts` |
| An agent process gets each variable of the factory process except `CODER_API_TOKEN`. `envWithoutCoderCredential` makes that environment. A devbox project needs `CODER_API_TOKEN` in the environment of the factory process, and `factory run` ends with the name of the variable when it is absent. The `coder` program gets only `PATH`, `workspace.coderUrl` as `CODER_URL`, and the value of `CODER_API_TOKEN` as `CODER_SESSION_TOKEN`. | `factory/src/agent-runner/workspace/devbox/coder-env.test.ts`, `factory/src/main.test.ts` |
| A workspace key is valid as a directory name, a branch part, and an argument. A task with the id `../a b` gets a workspace below the workspace root. | `factory/src/agent-runner/workspace/key.test.ts`, `factory/src/agent-runner/workspace/worktree.test.ts` |
| The task files are the only store of task state. A factory process that starts takes each `inProgress` task that it owns again, in the same workspace. | `factory/src/orchestrator/task-driver.test.ts`, and the condition "The next start takes the task again" of `demo/run.ts` |
| One task has one session at a time. | `factory/src/orchestrator/task-driver.test.ts` |
| The number of sessions is never more than `config.slots`. A claimed task, a task that waits for a retry, a running task, and a scheduled session each use one slot. | `factory/src/orchestrator/task-driver.test.ts`, `factory/src/server/load.test.ts` |
| A status that a human sets wins. The task driver cancels and closes the session of a task that a human moved out of `inProgress`. | `factory/src/orchestrator/task-driver.test.ts`, `factory/tests/agent-runner/stop.test.ts` |
| A bad task file does not stop the factory process. The log names the file and the field. | `factory/src/tracker/obsidian/index.test.ts`, `factory/src/orchestrator/task-driver.test.ts` |
| Pause starts no session and stops none. | `factory/src/orchestrator/orchestrator.test.ts` |
| A stop with no session, also during the start, leaves no `endpoint.json` and no lock. | `factory/src/main.test.ts` |
| A stop during a session leaves no harness process, no `endpoint.json`, and no lock. | The condition "SIGTERM during a session stops the factory process and each harness process" of `demo/run.ts` |
| The token of the API Server is on no screen of a UI, in no line of `factory.log`, in no answer of an error, and in no file of the store. | `factory/src/main.test.ts`, `factory/src/server/http.test.ts` |
| The token of the API Server is in no text that the pane of the plugin draws, in no text of the status line, and in no value that the pane keeps in the session. | `plugin/hooks/register.test.tsx` |
| One factory process runs for one project. A second `factory run` on the same project fails and prints the process id of the first. | `factory/src/server/daemon-lock.test.ts`, `factory/src/main.test.ts` |
| One state directory serves one project. A second project in a directory with the same name gets the name `<name>-<8 hexadecimal digits>` and its own state directory. A `project` key with the name of a different project stops the command. | `factory/src/config/state-dir.test.ts`, `factory/src/config/load.test.ts`, `factory/src/main.test.ts` |
| The API Server listens on `127.0.0.1` only. It refuses a request with no token, a request for a host that is not loopback, and a request across sites. | `factory/src/server/http.test.ts`, `factory/src/main.test.ts` |
| A feed loses no event. A client that sends `Last-Event-ID` gets each event after that one. | `factory/src/server/http.test.ts`, `factory/src/server/client-event-stream.test.ts` |

## Design principles

1. **Code decides, and agents do the work.** The Orchestrator and the task
   driver are code. A timer and the `liveTasks` table decide claim, retry,
   and stop. An agent does the work of one task.
   Source: `docs/references/comparable-orchestrators.md`.
2. **An interface has only the methods that a component calls.** Each method
   has a named caller. Each implementation is behind an interface, and only
   `main.ts` selects it. Sources: `docs/references/task-trackers.md`,
   `docs/references/agent-runner-acp.md`.
3. **One session writes in the workspace of a task.** A subagent belongs to
   that session. The feed shows it with its own agent name.
   Source: `docs/references/comparable-orchestrators.md`.
4. **A human can read which agents ran and what each turn used.** Factory
   Storage keeps each `LifecycleEvent` of each session: the start and the
   end of each agent, and the start and the end of each turn. `getTaskFeed`
   gives them again after the session ended. The steps of an agent are
   `StepEvent` values in the stream of `AgentSession.start`, and the store
   keeps none of them. Source: `docs/references/observability.md`.
5. **A token count is a fact, and a cost is an estimate.** A `turnCompleted`
   event carries the token counts of the harness stream. Its `costUsd` is
   the number that the harness reports, or `null`.
   Source: `docs/references/observability.md`.
