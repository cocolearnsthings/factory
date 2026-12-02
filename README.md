# Factory

Factory runs coding agents on the tasks of one project. It polls the task
tracker of the project, starts one agent session for each `ready` task in a
workspace of its own, and stores the start and the end of each agent and
of each turn, with the token counts of the turn.

## Replace a part

Factory reaches each part below through one interface. To replace a part,
write a new implementation of its interface and select it in
`factory/src/main.ts`.

| Part | You can replace it with | In the repository now | Interface |
| --- | --- | --- | --- |
| Task tracker | A client for a task tracker of your choice, for example Jira or Linear | Only the file tracker in `factory/src/tracker/obsidian/`, which stores each task as a Markdown file. Each project uses it. | `TrackerClient`. See [Interface](docs/design-docs/tracker.md#interface). |
| Workspace, the place where an agent runs | A different place, for example a remote machine through SSH | The git worktree on this machine, which is the default, and the Coder devbox. No plain SSH workspace exists. | `WorkspaceEnvironment`. See [Interface](docs/design-docs/agent-runner.md#interface). |
| Harness, the agent program | An adapter for a different agent program. An adapter for the Agent Client Protocol (ACP) would fit each agent program that follows ACP. | The `claude` adapter and the `codex` adapter. No ACP adapter exists. | `HarnessAdapter`. See [Interface](docs/design-docs/agent-runner.md#interface). |

Task management is optional. Without the tracker and the Factory process, you
can use only the skills in `skills/` and the blueprints in `blueprints/` in
the harness that you prefer. For the steps with Claude Code, see
[Run a blueprint with Claude Code alone](blueprints/README.md#run-a-blueprint-with-claude-code-alone).

## Task UI

The factory UI and the tracker UI side by side, while Factory runs the tasks
of its own repository:

![The factory UI with three running sessions, next to the board of the tracker UI](docs/images/factory-in-progress.webp)

A human made the image above. The four images below are screens of the built
executable in a run of the demo.

The factory UI of `factory run` shows the running sessions, the retry
queue, the blocked tasks, the recent tasks, and the token totals:

![The overview of the factory UI with two running sessions](docs/images/factory-ui.png)

`Enter` on a task opens its task view, with the sessions and the events of
the task:

![The task view of the factory UI](docs/images/factory-ui-task.png)

The tracker UI of `factory tracker` shows one column for each status:

![The board of the tracker UI](docs/images/tracker-ui.png)

`Enter` on a card opens the task, with its text and its updates:

![The task view of the tracker UI](docs/images/tracker-ui-task.png)

## Get started in your repository

| To | You need |
| --- | --- |
| Build the executable | Linux on `x86_64` or `aarch64`, with `bash`, `curl`, `unzip`, and `sha256sum`. The build downloads Bun from `github.com` and the packages from the npm registry. |
| Run Factory | Linux, `git`, and a `claude` that is logged in. The executable needs no Bun and no packages. |

Each setting of Factory is a key of the file `factory.yaml`. Factory has no
environment variable of its own. The one option of each command is
`--project`.

### 1. Build the executable

Run these commands at the root of a clone of this repository:

```sh
./dev build
install -D factory/dist/factory ~/.local/bin/factory
factory --version
```

`./dev build` installs Bun into `.tools/bun/` and the packages into
`factory/node_modules/`, and then builds the executable. The last command
prints the version. If the shell finds no `factory`, add `~/.local/bin` to
`PATH`: `export PATH="$HOME/.local/bin:$PATH"`. The executable is one file
and needs no Bun.

### 2. Write the project files

A project is a directory that is the root of a git repository and holds a
`factory.yaml`. Run each command of this step and of the next steps in the
project directory.

The repository must have a remote `origin` that has the branch `main`. A
clone of a hosted repository has one. For a repository with no remote, see
"A repository with no remote".

Write `factory.yaml`. This file is complete:

```yaml
agent: { model: haiku, promptFile: .factory/implementer.md }
```

| Key | Meaning |
| --- | --- |
| `agent.model` | The model of each session |
| `agent.promptFile` | The file that holds the instructions of the agent |

Each other key has a default:

| Key | Default |
| --- | --- |
| `tracker.dir` | `.factory/tasks`. It is the directory of the task files. Each task is one Markdown file. |
| `tracker.idPrefix` | `TASK`. It is the prefix of each task id: `TASK-1`, `TASK-2`. |
| `workspace` | `{ type: worktree }`. Each task gets a git worktree on this machine. `type: devbox` gives each task a Coder devbox. See "A project with devboxes". |
| `workspace.repo` | The project directory. It is the repository that each worktree comes from. |
| `workspace.baseBranch` | `main`. It is a branch of the remote `origin`. The branch of each task starts from it, and a merge of a task goes into it. |
| `workspace.setupCommand` | No command. Set a command to make each workspace ready for the agent. See "Make each workspace ready". |
| `harness` | `{ type: claude, command: [claude] }`. It is the agent program, `claude` or `codex`, and the command that starts it. |
| `agent.tools` | `[]`. It lists the tool servers that the agent gets in addition to the tracker tools. |
| `stateDir` | `~/.local/state/factory/<project>`. It holds the stored events, the log, and the worktrees. See "Where Factory keeps its files". |
| `slots` | 3 sessions at one time |
| `pollIntervalMs` | 30000 |
| `maxRetries` | 3 |

A relative path is relative to the project directory. A path that starts
with `~` is an error. [project-config.md](docs/design-docs/project-config.md)
has each key.

Write the prompt file `.factory/implementer.md`. It must exist before the
start. This text is sufficient:

```markdown
You do one task in a git worktree of this repository.

1. Read the task with the tool `get_current_task`.
2. Make the change that the task asks for.
3. Commit the change on the current branch. Do not push.
4. Write what you did with the tool `update_task`.

Factory moves the task when your session ends.
```

Make the tracker directory, and write one task file,
`.factory/tasks/TASK-1.md`. The first line below the front matter is the
title:

```sh
mkdir -p .factory/tasks
```

```markdown
---
id: TASK-1
status: ready
owner:
dependsOn: []
---
Add the file HELLO.md

`HELLO.md` must hold the one line `hello from factory`.
```

Factory reads `factory.yaml`, the prompt file, and the task files from the
project directory. They need no commit.

#### A repository with no remote

The branch of each task starts from the branch `main` of the remote
`origin`. A merge of a task goes into `main` and then to `origin`. For a
new repository, a bare repository on this machine is sufficient:

```sh
mkdir hello && cd hello
git init --initial-branch main
git commit --allow-empty --message "First commit"
git clone --bare . ../hello-origin.git
git remote add origin "$PWD/../hello-origin.git"
git fetch origin
```

Give `git remote add` an absolute path. Git reads a relative path from the
directory of each worktree, and a worktree is in a different directory.

#### Make each workspace ready

A new worktree holds only the files that git tracks. It has no `.env` file
and no installed dependencies. `workspace.setupCommand` is a command that
Factory runs in the workspace of a task before each session of the task.
It is a list: the program, then its arguments.

```yaml
workspace:
  type: worktree
  setupCommand: [sh, -c, "cp ~/hello.env .env && bun install"]
```

The command runs in the working directory of the agent, with the
environment that the agent program gets. It runs before each session, so
it must be safe to run two times in one workspace. If the command ends
with a status other than 0, or runs for more than 10 minutes, the session
does not start and Factory tries again after `retryDelayMs`.

### 3. Run factory

```sh
factory run --project .
```

The command starts the factory process and shows the factory UI. `--project`
names the directory that holds `factory.yaml`. The default is the current
directory. The factory process claims `TASK-1` at once, makes a worktree
with the branch `factory/TASK-1`, and starts a `claude` session there. When
the session ends, the task is `done` and the worktree is gone. The branch
stays. In a second terminal:

```sh
grep '^status:' .factory/tasks/TASK-1.md
git log --oneline factory/TASK-1
git merge factory/TASK-1
git push origin main
```

The task file also holds the update that the agent wrote. Factory does not
merge and does not push. A human or a task does that. A merge is complete
when `origin` has it, because the branch of the next task starts from
`main` of `origin`. Factory does not move your local `main`. When a task
merges through a pull request, run `git pull` to get the merged work into
your checkout.

`q`, Ctrl+C, SIGINT, or SIGTERM stops each session and ends the factory
process with the exit status 0. A task whose session the stop cut stays
`inProgress`. The next `factory run` takes it again in the same workspace.

### A project with devboxes

`workspace.type: devbox` gives each task a Coder devbox in place of a
worktree. UNVERIFIED: on a real Coder deployment, `factory run` only read
the list of devboxes at its start. It never created a devbox and never ran
a command on one.

```yaml
workspace:
  type: devbox
  coderUrl: https://coder.example.com
  repo: /home/coder/hello
  baseBranch: main
  template: devbox
  preset: large
  maxWorkspaces: 3
  poolSize: 1
```

`factory run` of a devbox project needs these:

| Need | Meaning |
| --- | --- |
| `coder` | The Coder CLI, in a directory of `PATH` on the machine of the factory process |
| `workspace.coderUrl` | The address of the Coder deployment, in `factory.yaml` |
| `workspace.repo` | The absolute path of a git repository that each devbox of the template has, for example `/home/coder/<repo>`. Each agent starts in that directory, on the branch `factory/<key>`. Factory does not clone a repository and does not expand `~`. |
| `workspace.baseBranch` | A branch of the remote `origin` of that repository. The devbox must be able to run `git fetch origin` there. |
| `CODER_API_TOKEN` | An API token of the Coder user who owns the devboxes, in the environment of `factory run`. `coder tokens create` makes one. |
| The program of `harness.command` | `claude` or `codex`, installed on each devbox of the template. Factory installs no agent program. |

When `CODER_API_TOKEN` is absent or empty, `factory run` ends with the exit
status 1 and the name of the variable, before it creates a devbox. A
`CODER_SESSION_TOKEN` does not replace `CODER_API_TOKEN`, and a `CODER_URL`
of the environment does not replace `workspace.coderUrl`. An agent process
does not get `CODER_API_TOKEN`.

[project-config.md](docs/design-docs/project-config.md) has each key of
`workspace`.

### The tracker UI

```sh
factory tracker --project .
```

The tracker UI reads and writes the task files. It needs no factory process.
`n` opens the form for a new task. `Tab` goes to the next field, `Space`
sets the check box that makes the task `ready`, and Ctrl+S saves. The
factory process claims a `ready` task at the next poll. `Enter` on a card
opens the task. There, `s` sets the status and `c` adds an update. When an
agent asks a question, the task is `needsInput`. Write the answer as an
update and set the task to `ready`. `q` ends the tracker UI.

### The factory UI of a process with no terminal

`factory run` with no terminal, for example as a service, shows no UI and
writes its log lines to the standard error. It runs until SIGINT or
SIGTERM. To see the factory UI of that process, use a terminal:

```sh
factory ui --project .
```

`factory ui` finds the factory process through `endpoint.json` in the state
directory. See "Where Factory keeps its files".

### Where Factory keeps its files

Factory writes in three directories on the machine of the factory process.
Each directory is a key of `factory.yaml`. Factory reads the file one time,
at the start of each command, so a change applies at the next start.

| Directory | Key | Default | Holds |
| --- | --- | --- | --- |
| Tasks | `tracker.dir` | `.factory/tasks` in the project directory | One Markdown file for each task, with its status, its text, and its updates. `Tasks.base`, a table of the tasks for Obsidian. |
| State directory | `stateDir` | `$XDG_STATE_HOME/factory/<project>`. With no `XDG_STATE_HOME`, `~/.local/state/factory/<project>`. | `events.jsonl`, the events of the factory process. `tasks/<task id>.jsonl`, the events of the agent sessions of one task. `factory.log`, the log lines of `factory run` in a terminal, because the UI has the screen. `endpoint.json` and `daemon.lock` while the factory process runs. `project.json`, the project directory that owns the state directory. |
| Worktrees | `workspace.root` | `workspaces/` in the state directory | One git worktree for each task that has a session. Factory removes the worktree when the task is `done` or `cancelled`. The branch stays in the repository. |

`<project>` is the key `project`. Its default is the name of the project
directory. With the `factory.yaml` of step 2, a project in `~/hello` has
these files:

```
~/hello/                           the project directory, a git repository
├── factory.yaml
└── .factory/
    ├── implementer.md             agent.promptFile
    └── tasks/                     tracker.dir
        ├── TASK-1.md
        └── Tasks.base

~/.local/state/factory/hello/      the state directory
├── project.json                   names ~/hello as the owner
├── events.jsonl                   the events of the factory process
├── tasks/TASK-1.jsonl             the events of the sessions of TASK-1
├── factory.log
├── endpoint.json, daemon.lock     only while `factory run` runs
└── workspaces/TASK-1/             the git worktree of TASK-1
```

Each project has its own state directory. `factory run` writes the file
`project.json` in the state directory. The file names the project directory
that owns the state directory.

When two projects have the same name,
[project-config.md](docs/design-docs/project-config.md) says which state
directory each project gets.

To keep each file in the project directory, add one line to `factory.yaml`
and tell git to ignore the directory:

```yaml
stateDir: .factory/state
```

```sh
echo ".factory/state/" >> .gitignore
```

The worktrees are then in `.factory/state/workspaces/`. A relative path is
relative to the project directory, also when `--project` names a different
directory than the current one.

`factory run` writes the three directories in its first log line. With no
terminal, the line is on the standard error. In a terminal, the line is in
`factory.log`, and the last line on the terminal names that file.

Claude Code keeps the transcript of each session in `~/.claude/projects/`,
in a directory with the name of the worktree path. Factory does not set that
path.

### The tools for Claude Code

The plugin in `plugin/` gives a Claude Code session four tools and one
pane. The plugin starts `factory mcp` and `factory state-dir`, so the shell
must find `factory`. Start Claude Code in the project directory:

```sh
claude --plugin-dir <clone of this repository>/plugin
```

The four tools are `factory_status`, `factory_pause`, `factory_resume`, and
`factory_create_task`.

The pane "Factory" opens beside the chat when the session starts. It gets
new data each 2 seconds, and it shows these groups:

- The state of the polling loop, with a button that pauses or resumes it.
- The running sessions, each with its turns, its tokens, and its last event.
- The retry queue, each task with its attempt, its due time, and its error.
- The blocked tasks, each with the reason.
- The count of tasks for each status.

The pane does not show the events of a task. `factory ui` shows them.

The status line shows a text such as `factory: 2 running, 1 needsInput`.
The command `/factory` opens the pane again after you close it. With no
factory process, the pane says so and names `factory run`. It shows the
data after the factory process starts.

UNVERIFIED: the pane on a real surface, which is Claude Code in a terminal
or the side panel of the Claude desktop app. A real session with no
terminal ran the poll, the status text, and `/factory`. Only the tests of
the plugin drew the pane and pressed its buttons.

A session with no plugin has no `factory` tools. It can follow a skill by
its path, for example `plugin/skills/status/SKILL.md`. Each skill holds
the command that calls one tool through `factory mcp --project <dir>`:

```sh
{ cat <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"shell","version":"0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"factory_status","arguments":{}}}
EOF
sleep 2; } | factory mcp --project .
```

The output line with `"id":2` is the answer of the tool. The command has
two needs:

- The session must have permission to read the skill file and to run
  `factory`.
- Standard input must stay open until the answer arrives, because
  `factory mcp` stops when its standard input closes. `sleep 2` does this.

### Blueprints

A blueprint is one lead agent with a set of subagent roles, for example a
lead that plans, implements, reviews, and then merges the change.
`blueprints/` holds four blueprints, their role files, and the prompt file
`lead.md`. The optional key `workspaceFiles` of `factory.yaml` lists the
blueprint files, the subagent files, and the skill directories that Factory
copies into `.claude/` of each workspace of the `claude` harness. A task
names a blueprint in its text, for example `Blueprint: implement`.
[blueprints/README.md](blueprints/README.md) has the steps and a complete
spec.

The blueprints and the skills also run with Claude Code alone, with no
Factory process. `blueprints/README.md` has the commands.

## The demo

The demo is a small application with 9 tasks in the six statuses. Factory
runs on it with the worktree workspace, the real `claude`, and the model
`haiku`. Run it at the root of a clone, in two terminals with 150 columns
or more:

```sh
./dev demo:setup
factory/dist/factory run --project demo/working
factory/dist/factory tracker --project demo/working
```

`./dev demo:setup` builds the executable and makes `demo/working/` new
each time, with the bare
repository `demo/origin.git/` as its remote `origin`. One demo runs at
one time on one machine. [testing.md](docs/design-docs/testing.md) has the
tasks, the paths, and the commands for a run in `tmux`.

## Contributing

[AGENTS.md](AGENTS.md) has the rules for work in this repository.
[ARCHITECTURE.md](ARCHITECTURE.md) has the components and the place of each
part of the code.

Run each command at the repository root. `./dev <script>` runs one script
of `factory/package.json`. It first installs Bun into `.tools/bun/` and the
packages into `factory/node_modules/`, when they are absent.

| Command | What it proves |
| --- | --- |
| `./dev build` | The package compiles into one executable, `factory/dist/factory`. |
| `./dev typecheck` | TypeScript accepts each file of the package. |
| `./dev check:imports` | Each file of the package imports only what the import table of `ARCHITECTURE.md` permits, and each file of `demo/` imports only `demo/` and the package files that the script lists. |
| `./dev check:leftovers` | No file in `factory/src/` holds `SCAFFOLD:`, no `src/`, `tests/`, or `scripts/` directory is at the repository root, and no `demo/` directory is in the package root. |
| `./dev check:package src/storage` | One component is correct: the types of the paths, the imports, and each test file below a path. Give one path or more. |
| `./dev check:docs` | The standing documents have no dead link, no history phrase, no forbidden word, and no path in backticks that does not exist. A path that git ignores can be absent. |
| `./dev check:plugin` | Claude Code accepts the hooks module of `plugin/`, and the tests of the pane pass. It needs `claude` on `PATH`. |
| `./dev test` | Each component does what it promises, and the built executable does what it promises with no agent. It builds first. |
| `./dev test:devbox` | The devbox environment works on a real Coder deployment. `./dev check` does not run it. |
| `./dev demo:setup` | Nothing. It builds the executable and makes the project of the demo new in `demo/working/`. |
| `./dev demo` | The whole system works. It builds first. See "The end-to-end test". |
| `./dev screenshots` | Nothing. It copies four screens of the last demo run to `docs/images/`. |
| `./dev check` | All of the above except `check:package`, `test:devbox`, `demo:setup`, and `screenshots`, in this order: `typecheck`, `check:imports`, `check:leftovers`, `check:docs`, `check:plugin`, `test`, `demo`. A change is done when it exits with the status 0. |

Each command of this file ran on Linux, except `./dev test:devbox`.

### The tests

A component test is a `*.test.ts` file beside the code. The test files run
at the same time, one worker process for each processor core. The tests of
the AgentRunner call the real `claude` and the real model, and the test of
the `codex` adapter calls the real `codex`.

`./dev test` needs Linux, `git`, a `claude` that is logged in, and a
`codex` that is logged in. A test that needs a program or a credential
fails with the name of the missing one. It does not skip.

A test that fails keeps its temporary project in `tests/.kept/` below
`factory/` and prints the path. `FACTORY_TEST_KEEP=1` keeps the project of
each test.

`./dev test:devbox` needs `coder` on the path and `CODER_API_TOKEN`, as
"A project with devboxes" says. Only this test reads the variables below.
Each one is the value of a key of `workspace` in the `factory.yaml` of a
devbox project:

| Variable | Meaning |
| --- | --- |
| `FACTORY_TEST_DEVBOX_CODER_URL` | The address of the Coder deployment |
| `FACTORY_TEST_DEVBOX_TEMPLATE` | The Coder template of the devbox of the test |
| `FACTORY_TEST_DEVBOX_PRESET` | A preset of that template |
| `FACTORY_TEST_DEVBOX_REPO` | The absolute path of a git repository on the devbox |
| `FACTORY_TEST_DEVBOX_BASE_BRANCH` | A branch of the remote `origin` of that repository |

The test fails with the name of each absent variable. It creates one devbox
and deletes it at its end. A start of a devbox can take 20 minutes.

[testing.md](docs/design-docs/testing.md) has the rules for a test, the
test that proves each promise, and the parts that no test proves.

### The end-to-end test

```sh
./dev demo
cat demo/last-run/result.txt
ls demo/last-run/screens/
```

`./dev demo` is the demo with a program in place of the human. The
program operates the two UIs with the real `claude` and judges the
conditions that [testing.md](docs/design-docs/testing.md) lists. It prints
one line for each condition, with pass or fail and the time, and then the
tokens and the cost of each session. The last line is
`demo: <count> of <count> conditions passed in <seconds> s`, and the exit
status is 0 only then. `demo/last-run/result.txt` holds the same lines, and
`demo/last-run/screens/` holds each screen as text and as an image.

Five runs that passed took 61 to 97 seconds and cost 0.019 to 0.035 USD
each. The cost is a lower limit, because a session that the stop ends has
no token count.

### The screenshots

Four of the images at the top of this file are screens of the end-to-end
test. Make them again after a change to a UI:

```sh
./dev demo && ./dev screenshots
```

`./dev screenshots` fails when the last demo run did not pass.
`demo/screenshots.ts` names the screen of each image.

## Known future work

1. Prove the devbox workspace on a real Coder deployment with
   `./dev test:devbox`. The test also proves that a command on a devbox
   reaches a port of this machine, which the tracker tools of an agent on a
   devbox need.
2. Give the agent on a devbox variables that are valid on the devbox. Today
   it gets `PATH` and `HOME` of the machine of the factory process.
3. Run a whole project with `harness.type: codex`. The adapter approves
   each permission, uses no sandbox, and gives no cost.
4. Copy the files of `workspaceFiles` for the `codex` harness. Today
   `loadConfig` refuses an entry of `workspaceFiles` with
   `harness.type: codex`, because Codex reads no subagent file from
   `.claude/agents/`.
5. Publish the plugin for Codex. `plugin/.codex-plugin/plugin.json` is the
   manifest. Codex installs a plugin from a marketplace, and this
   repository has no marketplace file.
6. Remove what a factory process leaves when it ends with no `close()` of a
   session: the directory of `mktemp -d` with `mcp.json`, and a process
   that a hook of Claude Code started outside the process group of the
   harness.
7. Remove old events. Nothing deletes an event, so `events.jsonl` and each
   task file grow for the life of the project.

[testing.md](docs/design-docs/testing.md) lists the parts that no run
proved. The open questions of each design doc in `docs/design-docs/` hold
the points that no decision settles.
