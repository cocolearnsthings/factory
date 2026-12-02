# Bundled blueprints

## What it does

Factory comes with four blueprints in `blueprints/`. A blueprint is one lead
agent and a set of subagent roles. The lead gets the task as its prompt,
gives work to the roles, checks each report, and writes the result to the
task. The factory process checks no step of the lead.

| Blueprint | The lead does | Roles | Skills |
| --- | --- | --- | --- |
| `implement` | Plan, implement, and review in cycles. Merge the change. | `planner`, `implementer`, `reviewer`, `merge` | `write-good-software` |
| `plan` | Explore from more than one point of view. Prototype the options. Write a design document with a verification strategy. Ask a human until the human approves. Create the tasks. | `explorer`, `prototyper`, `merge` | `write-good-software`, `technical-writing` |
| `debug` | Give each symptom to one investigator. Find the root cause. Find the other tasks with the same cause. Correct the cause one time. | `investigator`, `implementer`, `reviewer`, `merge` | `write-good-software` |
| `hillclimb` | Build the benchmark tooling if the repository has none. Then, in rounds: propose one change, run the benchmark, compare with the baseline, keep or discard. | `planner`, `implementer`, `reviewer`, `benchmarker`, `merge` | `write-good-software` |

A project lists the blueprint files, the role files, and the skills in the
key `workspaceFiles` of `factory.yaml`. At each launch, the Claude adapter
copies those files into the workspace. A task names a blueprint in its
text, and the lead agent finds the file with that name in the workspace.
"The architecture" shows the code. "The blueprints in a workspace" shows
what the lead agent does with the files. `index.md` says who took each
decision.

## The architecture

### The parts

```mermaid
flowchart LR
    Y[factory.yaml] --> C[loadConfig]
    C --> M[main]
    M --> O[Orchestrator]
    O --> D[Task driver]
    D --> T[TrackerClient]
    T --> F[Task files]
    D --> E[WorkspaceEnvironment]
    D --> L[Launcher]
    L --> A[HarnessAdapter]
    A --> E
    E --> H[Harness program in the workspace]
    H --> S[Tracker tool server]
    S --> T
```

| Part | What it knows about a blueprint | Code |
| --- | --- | --- |
| `loadConfig` | `Config.agent` is one `{ model, promptFile, tools }`. `Config.workspaceFiles` holds the absolute paths of the files that a launch copies. An unknown key of `factory.yaml` is an error. | `factory/src/config/load.ts`, `factory/src/config/types.ts` |
| Task driver | Each task and each scheduled job gets `config.agent`. | `factory/src/orchestrator/task-driver.ts` |
| Launcher | It reads the full text of `agent.promptFile`, with the front matter. It gives `workspaceFiles` to the adapter and reads none of those files. | `factory/src/agent-runner/launcher.ts` |
| Claude adapter | It copies the files of `workspaceFiles` below `.claude/` of the workspace. It puts the text of the prompt file into the `--agents` value below the key `lead`. It writes `mcp.json` to a private directory outside the workspace. | `factory/src/agent-runner/harness/claude/index.ts` |
| Codex adapter | It sends the text of the prompt file as `developerInstructions`. It writes no file. | `factory/src/agent-runner/harness/codex/index.ts` |
| Tracker | A `Task` has six fields. None is a blueprint. The file tracker keeps an unknown front matter key and does not read it. | `factory/src/tracker/types.ts`, `factory/src/tracker/obsidian/task-file.ts` |

No code of `factory/src/` reads the content of a blueprint file, of a role
file, or of a skill. The factory process selects no file. It copies the
files that the project lists.

### The start of the process

```mermaid
sequenceDiagram
    participant M as main
    participant C as loadConfig
    participant E as WorkspaceEnvironment
    participant S as Tracker tool server
    participant O as Orchestrator
    M->>C: loadConfig(projectDir)
    C-->>M: Config with one agent spec and the workspace files
    M->>E: setup({ workspace, harness, agent })
    M->>M: createLauncher(environment, adapters, config.workspaceFiles, logger)
    M->>S: startTrackerToolServer(tracker, logger)
    M->>O: start
    loop each pollIntervalMs
        O->>O: taskDriver.run()
        O->>O: taskDriver.runSchedule()
    end
```

### One task, from `ready` to its result

```mermaid
sequenceDiagram
    participant D as Task driver
    participant T as TrackerClient
    participant E as WorkspaceEnvironment
    participant L as Launcher
    participant A as Claude adapter
    participant H as claude
    D->>T: getTasks("ready")
    D->>T: updateTask(id, "inProgress", owner)
    D->>E: prepare(task.id)
    E-->>D: Workspace on the branch factory/<key>, from the base branch of origin
    D->>E: exec, the health command, then workspace.setupCommand
    D->>D: spec = { workspace, harness, agent: config.agent + tracker tools }
    D->>L: launch(spec, workspace, task)
    L->>L: read agent.promptFile
    L->>A: launch({ spec, workspace, instructions, workspaceFiles, exec, task, logger })
    A->>A: make one tar archive of the workspace files
    A->>E: exec, sh with the archive on stdin, write the files below .claude/
    A->>E: exec, write mcp.json to a private directory
    A->>E: exec, claude -p --agents {lead} --agent lead --mcp-config
    E-->>A: Connection
    A-->>D: AgentSession
    D->>H: the task prompt
    H->>T: update_task, create_task through the tracker tool server
    H-->>D: the session ends
    D->>T: the requested status, or done
    D->>E: teardown, when the task is done or cancelled
```

A launch failure has a reason. `workspaceCapacity` and `failed` get a retry.
`harnessMissing` gets none. After the last retry the task driver writes a
comment with the reason and moves the task to `needsInput`.

### One scheduled job

The task driver makes the workspace `schedule-<name>` and the `Spec` from
`config.agent` with `promptFile` of the schedule entry. The prompt is
`Run the scheduled job "<name>".` and the section "Branches". The session gets the tracker tools, and
it has no task of its own. The launch copies the workspace files, as the
launch of a task does.

### One tool call of an agent

The task driver calls `trackerTools.open` for the session and adds the result, an
`McpHttpServer` on `127.0.0.1`, to the tools of the session. The harness
calls `create_task(desc, ready, dependsOn)` or `update_task` on that server.
The server calls the `TrackerClient`, which writes the task file.

## The blueprints in a workspace

### The idea

- A project lists the blueprint files, the role files, and the skills in
  `workspaceFiles` of `factory.yaml`.
- At each launch, Factory copies those files into the workspace.
- A task names a blueprint in its text. A task has no field for it.
- The lead agent reads the task, finds the blueprint file with that name,
  and follows it. A blueprint file tells the lead how to work.
- Each role that a blueprint names is a subagent file of Claude Code. The
  lead starts a role by its name.
- A task that names no blueprint gets no workflow. The lead does the task
  directly.

The factory process selects nothing and reads no blueprint. A `Task` keeps
its six fields.

### The files in the workspace

```
<workingDir>/.claude/blueprints/factory/<file>     each entry of workspaceFiles.blueprints
<workingDir>/.claude/agents/factory/<file>         each entry of workspaceFiles.agents
<workingDir>/.claude/skills/<directory name>/      each entry of workspaceFiles.skills
```

- The name of a copy is the last part of the path in `workspaceFiles`.
- `.claude/blueprints/factory/`, `.claude/agents/factory/`, and each copied
  skill directory hold a `.gitignore` with the one line `*`. It hides the
  directory and itself from `git status` and from `git add -A`. No file
  outside the directory changes.
- Each file is a copy of the bytes. A role file is a valid agent file of
  Claude Code: Markdown with the front matter `name` and `description`.
- The copy gives the same result each time. The adapter removes each
  directory that it writes, then writes it new. A later session of the same
  task gets the current files.
- A project adds its own blueprint as a file in `.claude/blueprints/` of
  its repository, and its own role as a file in `.claude/agents/`. A project
  file wins over a copied file with the same name. A project can also list
  its own files in `workspaceFiles`.
- `mcp.json` stays in the private directory outside the workspace, because
  it can hold a token. A blueprint, a role, and a skill hold no secret.

### The lead prompt

`blueprints/lead.md` is a prompt file of 1 KB. A project sets
`agent.promptFile` to it. It tells the lead these three things.

| The task | The lead |
| --- | --- |
| Names a blueprint, for example with the line `Blueprint: plan` | Reads `.claude/blueprints/<name>.md`, then `.claude/blueprints/factory/<name>.md`, and follows the file for the full session |
| Names a blueprint that has no file | Does no work. Moves the task to `needsInput` with the name and the names that exist. |
| Names no blueprint | Does the task directly |

It also tells the lead to commit each change, to push the branch, and to
open a draft pull request before it stops. The prompt gives the reason: when
the task ends, factory deletes each change that has no commit, and on a
devbox factory also deletes the branch of the task.

### Three set-ups of a project

| Set-up | `agent.promptFile` | `workspaceFiles` | The task |
| --- | --- | --- | --- |
| Each task runs as one blueprint | The blueprint file, for example `implement.md` | The roles and the skills of that blueprint | Names nothing |
| The blueprint depends on the task | `lead.md` | Each blueprint that a task can name, with its roles and its skills | Names a blueprint, or none |
| No blueprint | `lead.md`, or a prompt file of the project | Not set | Names nothing |

`blueprints/example/factory.yaml` is the second set-up. It lists the four
blueprints, the eight roles, and the skills `write-good-software` and
`technical-writing`. `demo/seed/factory.yaml` lists the same files and
keeps its own prompt file.

A task that names a blueprint is a task file with that line in its text.

```markdown
---
id: FAC-12
status: ready
owner:
dependsOn: []
created: 2026-12-01T09:00:00.000Z
---
Design the retry behaviour of the upload client

Blueprint: plan
```

### One session that follows a blueprint

```mermaid
sequenceDiagram
    participant D as Task driver
    participant A as Claude adapter
    participant E as WorkspaceEnvironment
    participant H as claude, the lead
    participant R as claude, a role
    D->>A: launch, through the launcher
    A->>E: exec, write the blueprints, agents, and skills below .claude/
    A->>E: exec, claude -p --agents {lead} --agent lead
    A-->>D: AgentSession
    D->>H: the task prompt, with "Blueprint: plan" in its text
    H->>H: read .claude/blueprints/factory/plan.md
    H->>R: start the subagent "explorer" by its name
    R->>R: read .claude/skills/write-good-software/SKILL.md
    R-->>H: report
    H-->>D: update_task, then the session ends
```

### Claude Code with no factory process

The blueprints, the role files, and the skills need no factory process. A
person copies them into `.claude/` of a repository, with `blueprints/lead.md`
as one of the agent files, and runs `claude --agent lead`. A run of
`claude --agent lead` in a repository with these files is the test.

## Interface

### The files

A blueprint file is Markdown with YAML front matter. The text below the
front matter tells the lead how to work.

| Key | Meaning |
| --- | --- |
| `name` | The name that a task uses. It is the file name with no `.md`. |
| `description` | One sentence that says what the lead does |
| `roles` | The names of the roles that the lead starts |
| `skills` | The names of the skills that the lead and each role read |

No code reads `roles` and `skills`. They tell a person which files to list
in `workspaceFiles`.

A blueprint file names each skill by the path
`.claude/skills/<name>/SKILL.md` and tells the lead to give that path to
each subagent. Factory adds no text to a prompt.

A role file is Markdown with the front matter `name` and `description`. The
text below it is the prompt of the subagent.

### The key `workspaceFiles`

```yaml
workspaceFiles:
  blueprints:
    - ../implement.md
    - ../plan.md
  agents:
    - ../roles/planner.md
    - ../roles/explorer.md
  skills:
    - ../../skills/write-good-software
```

| Key | Each entry | Default |
| --- | --- | --- |
| `workspaceFiles.blueprints` | The path of a Markdown file | `[]` |
| `workspaceFiles.agents` | The path of a Markdown file that is a subagent file of Claude Code | `[]` |
| `workspaceFiles.skills` | The path of a directory that holds `SKILL.md` | `[]` |

The key is optional. A path is absolute, or relative to the project
directory. [project-config.md](project-config.md) has the validation rules
of `loadConfig`.

### The types

```typescript
// factory/src/config/types.ts
export interface Config {
  // each other field stays as it is
  workspaceFiles: WorkspaceFiles;
}

/**
 * The files that Factory copies into `.claude/` of each workspace of the
 * `claude` harness. A blueprint and an agent are one Markdown file each. A
 * skill is a directory that holds `SKILL.md`.
 */
export interface WorkspaceFiles { blueprints: string[]; agents: string[]; skills: string[] }

// factory/src/agent-runner/types.ts
export interface HarnessStart {
  spec: Spec;
  workspace: Workspace;
  instructions: string;
  workspaceFiles: WorkspaceFiles;
  exec: (command: Command) => Promise<Connection>;
  task: string;
  logger: Logger;
}

// factory/src/agent-runner/launcher.ts
export function createLauncher(
  environment: WorkspaceEnvironment,
  adapters: Record<HarnessType, HarnessAdapter>,
  workspaceFiles: WorkspaceFiles,
  logger: Logger,
): Launcher;
```

Each path of `Config.workspaceFiles` is absolute. `Spec`, `AgentSpec`,
`Task`, and each tool have no field for a blueprint file.

## Behaviour

### The rules

1. The copy runs after `prepare` and before the harness starts, in each
   launch of the `claude` harness, for a task and for a scheduled job.
2. Factory writes only below `.claude/blueprints/factory/`, below
   `.claude/agents/factory/`, and below `.claude/skills/<directory name>/`
   for each entry of `workspaceFiles.skills`.
3. The factory process reads no task text for a blueprint name. Only the
   lead reads it.
4. A blueprint name with no file moves the task to `needsInput`. The lead
   never uses a different blueprint in its place.
5. A task that names no blueprint gets no workflow from Factory.
6. Factory adds no text to a prompt and changes no copied file.
7. One session has one model and one set of tool servers, from
   `factory.yaml`. A blueprint does not have its own.
8. Claude Code loads a role from the workspace only with the project
   settings. A `harness.command` with `--setting-sources` must have
   `project` in the list.
9. The `codex` harness gets no copy. `loadConfig` refuses a list of
   `workspaceFiles` that has entries when `harness.type` is `codex`.
10. With three empty lists, the Claude adapter runs no copy command.

### The copy

`copyWorkspaceFiles` of the Claude adapter does the copy in two steps.

1. On the machine of the factory process, it copies each entry into a
   temporary directory with the layout below `.claude/`, adds each
   `.gitignore`, and makes one tar archive of that directory.
2. It runs one `sh` command in the working directory of the workspace
   through `exec`, with the archive on stdin. The command lists the files
   that git tracks at the target paths. With no such file, it removes each
   target directory and extracts the archive below `.claude/`.

The command goes through `exec`, the path that `mcp.json` uses. Thus a
worktree workspace and a devbox workspace use the same code. The command
has a limit of 60 s.

### What a launch refuses

| Case | Reason | Result |
| --- | --- | --- |
| The repository tracks a file below `.claude/blueprints/factory/`, below `.claude/agents/factory/`, or below `.claude/skills/<directory name>/` of a listed skill | `failed` | The launch changes no file. The message lists the tracked paths and tells the project to remove the entry from `workspaceFiles`, or to remove the files from the repository. |
| A listed file is absent at the launch, or `tar` fails on the machine of the factory process | `failed` | The message starts with `cannot copy the workspace files` and has the error text |
| The copy command ends with an error | `failed` | The message has the error text of the command |

`loadConfig` checks each entry one time, at the start of the factory
process. [project-config.md](project-config.md) has those errors.

### What the workflows depend on

- **A question to a human.** The lead calls `update_task` with
  `status: needsInput`. A later session of the same task gets the answer as
  an update and continues on the same branch, because the task driver keeps
  the workspace of a task that is not `done` and not `cancelled`.
- **The approval of a design.** `TaskUpdate` has no author. The `plan` lead
  starts each of its comments with the line `Agent:`, and it reads an update
  with no such line as the text of a human.
- **The base branch.** The section "Branches" of the task prompt names
  the branch of the task and the base branch. With Claude Code alone, the
  prompt has no such section, and the lead takes the base branch from the
  task text, then from the instruction files of the repository.
- **The merge.** Each project has a remote `origin`. `merge` pushes the
  task branch, opens a pull request into the base branch with `gh`, and
  squash-merges it. A merge is complete when `origin` has it. `merge` does not
  move the local base branch of the human. With no `origin`, or with an
  `origin` that `gh` cannot reach, `merge` reports `blocked`.
- **Tasks with the same cause.** An agent has no tool that lists the tasks.
  The `debug` lead
  finds related work in the `factory/*` branches and writes the list of
  related tasks into its own task. A human then closes those tasks.

### What a run of Claude Code showed

The runs used `claude` 2.1.332 in `-p` mode with the text of
`blueprints/lead.md` as the lead in the `--agents` value, in a linked
worktree with a test blueprint, a test role, and two test skills.

| Question | Result |
| --- | --- |
| Does the lead find a blueprint that the task names? | Yes. With `Blueprint: demo` in the task, the lead read `.claude/blueprints/factory/demo.md` and did its steps. |
| Does the lead start a role that is a file of the workspace? | Yes, by the `name` of the role |
| What does the lead do with a name that has no file? | It did no work and reported the name and the valid name. |
| What does the lead do with a task that names no blueprint? | It did the task directly. |
| Does a subagent call a skill of the workspace? | Yes, with the Skill tool |
| Does an agent get a skill that has `disable-model-invocation: true`? | Not in its skill list. It reads the `SKILL.md` by the path. |
| Does the nested `.gitignore` hide the files? | Yes. `git status` shows nothing, and `git add -A` adds nothing. |
| Does `--setting-sources user` load the role? | No. The copy needs the project settings. |

`UNVERIFIED`: a name that is only in the middle of a long task text, the
behaviour with stream-json input, a full session of a bundled blueprint
through the factory process, and the copy in a devbox workspace.

### The tests

| Promise | Test |
| --- | --- |
| `loadConfig` makes each path of `workspaceFiles` absolute, gives an empty list for a kind that the file does not set, and refuses a wrong entry, two entries with the same last part, and an entry with the `codex` harness | `factory/src/config/load.test.ts`, the group "loadConfig: `workspaceFiles`" |
| A launch writes each file below `.claude/` with the bytes of the source, and `git status` shows no change. A second launch removes a file that is not in its list and keeps a blueprint of the project. A tracked path fails the launch and changes no file. | `factory/src/agent-runner/harness/claude/session.test.ts`, the group "claude adapter: the workspace files of `factory.yaml`" |
| `blueprints/example/factory.yaml` loads, its prompt file is `blueprints/lead.md`, and it lists each bundled blueprint, each bundled role, and each skill that a blueprint names | `factory/tests/blueprints/example.test.ts` |
| The workspace of a session of the factory process holds the copies, and `git status` does not show them | `demo/run.ts`, the step "The workspace of a session holds the blueprints, the agents, and the skills of the spec" |

## Alternatives

| Option | Why not |
| --- | --- |
| A field `blueprint` on a task, and the factory process selects | A seventh field of `Task`, two config keys, and a new launch failure. Its gain is a model and a set of tool servers for each blueprint. |
| A task has a `type`, and `factory.yaml` maps each type to a blueprint | Two names and one map for one selection |
| The lead selects a blueprint from the task text when the task names none | A wrong selection runs the wrong workflow with no error. |
| Only the roles of one blueprint in the workspace | The factory process must then know the blueprint before the launch. |
| A blueprint as a skill in `.claude/skills/` | The name of a blueprint, for example `plan` or `debug`, can be the name of a skill or a command that the session has from a different source. |
| Each role in the `--agents` value | A role is then not a file, and all roles share the limit of 131072 bytes of one argument. |
| A private directory outside the workspace, with `--add-dir` or `--plugin-dir` | `UNVERIFIED`: that Claude Code loads a role from such a directory. |
| `WorkspaceEnvironment.prepare` does the copy | The layout `.claude/` belongs to one harness. The workspace does not know the harness. |
| A line in `.git/info/exclude` | A linked worktree shares the file with each other worktree and with the main checkout. The line stays after teardown. |
| A bundle that the build puts beside the executable | The project cannot choose its own files, and the build gets a step. |
| The files inside the executable | The build needs a step that embeds each file, and a person cannot read a bundled blueprint to copy it. |
| Keep the skill of the repository and log a warning, when the repository tracks a file at a target path | The session then runs with a file that the project did not list, and only a log line says so. |
| Options of a blueprint, for example no approval in `plan` | Each option is a branch in a prompt. A project copies the blueprint file and edits the copy. |
| The factory process checks that the lead ran the review | The lead manages its subagents. The factory process checks no step. |

## Open questions

- **One model and one set of tools.** The `plan` blueprint needs the tool
  servers of the data stores of the company. With one set, each session
  gets them.
- **Files in the working directory.** The agent can commit them with
  `git add -f`, and `git clean -fdx` removes them. The design accepts both
  limits for files that hold no secret.
- **A skill that leaves the list.** A launch removes only the directories
  of its own list. A workspace that a task keeps holds the directory of a
  skill that the project removed from `workspaceFiles.skills`, until
  teardown.
- **Codex.** How a role reaches a Codex subagent is not known. A Codex
  session with `lead.md` finds no blueprint file.
- **Tracker tools for `debug`.** A tool that lists the tasks by status, and
  a `taskId` argument of `update_task` for a comment on a different task,
  let the lead write to each task with the same cause.
- **A remote that is not on GitHub.** `merge` uses `gh`. A project whose
  `origin` is a bare repository or a different host gets `blocked` from
  `merge`. A `git push origin <task branch>:<base>` path can serve such a
  project.
- **The author of an update.** An `author` field of `TaskUpdate` removes the
  `Agent:` line of the `plan` lead.
