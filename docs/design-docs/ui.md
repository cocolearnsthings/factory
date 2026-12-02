# User interfaces

## What it does

A human works with a project through four clients. Each one uses a command
of one executable, `factory`.

| Client | Command | Reaches | Use |
| --- | --- | --- | --- |
| Tracker UI | `factory tracker` | The task files, through `TrackerClient` | See, create, and update tasks |
| Factory UI | `factory run` in a terminal, and `factory ui` | The factory process, through `ProjectServer` | See what the factory process does. Pause, resume, stop, and start the polling loop. |
| Plugin | `factory mcp` | `ProjectServer` and `TrackerClient` | From a Claude Code session: see the state, pause, resume, and create tasks |
| Pane of the plugin | `factory state-dir` | The factory process, through the HTTP routes of the API Server | In a Claude Code session: see what the factory process does beside the chat. Pause and resume the polling loop. |

The tracker UI and the factory UI are two pages in OpenTUI. Each page runs
in its own terminal window. `factory run` shows the factory UI in the
terminal of the factory process. `factory ui` shows the same page from a
second process, through the HTTP client of `ProjectServer`.

Two rules hold for the clients.

- The tracker UI reaches tasks only through `TrackerClient`. It does not use
  the API Server, so it works with no factory process.
- The factory UI reaches the factory process only through `ProjectServer`.
  It holds no state that the API Server cannot give again.

## Interface

### Commands

| Command | Does |
| --- | --- |
| `factory run [--project <dir>]` | Starts the factory process: config, lock, storage, tracker, AgentRunner, API Server. Calls `startProject()`. In a terminal, it also shows the factory UI. |
| `factory ui [--project <dir>]` | The factory UI of a factory process that runs. It connects to the API Server of the project. |
| `factory tracker [--project <dir>]` | The tracker UI. It opens the file tracker of the project. |
| `factory mcp [--project <dir>]` | An MCP server on stdio for the plugin. |
| `factory state-dir [--project <dir>]` | Prints the state directory of the project on one line. It starts no process and prints no token. |
| `factory endpoint [--project <dir>]` | Prints `{"url": <url>, "token": <token>}` of the factory process of the project, as JSON on one line. With no factory process, it fails with the status 1. A client on a different machine can run it through `ssh` and get the token without a copy of `endpoint.json`. The token is then on a standard output, and a log can keep it. |

`--project` names the directory that holds `factory.yaml`. The default is
the current directory. `factory --help` and `factory -h` print the usage.
`factory --version` prints the version.

| Exit status | Meaning |
| --- | --- |
| 0 | The command did its work. |
| 1 | The command failed. The standard error has one line that starts with `factory <command>:`. |
| 2 | The command line is not valid: no command, a command that does not exist, or an option that does not exist. The standard error has the cause and the usage. |

`factory ui` and `factory tracker` need a terminal on the standard input
and on the standard output. With no terminal, each one fails with the
status 1.

`factory run` shows the factory UI when its standard input and its standard
output are a terminal. With no terminal it shows no UI and writes its log
lines to the standard error.

| `factory run` | In a terminal | With no terminal |
| --- | --- | --- |
| The log lines | In `factory.log` in the state directory. The last line on the terminal names the file. | On the standard error |
| It stops at | `q`, Ctrl+C, SIGINT, or SIGTERM | SIGINT or SIGTERM |
| The exit status after a stop | 0 | 0 |

`factory/src/main.ts` holds the six commands. Each client that is a
command has one entry function.

| Function | File |
| --- | --- |
| `runFactoryUi(server: ProjectServer, options: { project: string; endAlsoAt?: Promise<void> }): Promise<void>` | `factory/src/ui/factory/index.tsx` |
| `runTrackerUi(tracker: TrackerClient, options: { project: string }): Promise<void>` | `factory/src/ui/tracker/index.tsx` |
| `runMcpServer(deps: { server: ProjectServer; tracker: TrackerClient }): Promise<void>` | `factory/src/mcp/server.ts` |

`runFactoryUi` and `runTrackerUi` resolve after the human quits and the
terminal is in its normal mode again. `endAlsoAt` ends the factory UI when
the promise resolves. `factory run` passes the promise of its stop signal.

### Tools of the plugin

| Tool | Calls | Gives |
| --- | --- | --- |
| `factory_status` | `server.getLoopState()` and `server.listTasks()` | The state of the polling loop, the count of tasks with each status, each live task, each blocked task with the reason, and the token totals |
| `factory_pause` | `server.pauseProject()` | A confirmation |
| `factory_resume` | `server.resumeProject()` | A confirmation |
| `factory_create_task` with `desc`, `ready`, `dependsOn` | `tracker.createTask(desc, ready, dependsOn)` | The new task id |

The tools are in `factory/src/mcp/tools.ts`. `factory_status` gives the
answer as text and as structured content.

### Keys

| Key | Tracker UI | Factory UI |
| --- | --- | --- |
| Arrow keys, `h` `j` `k` `l` | Move between columns and cards | `j`, `k`, and the arrow keys move in a table |
| `tab` | In the create form, moves to the next field | Moves to the next table |
| `enter` | Opens the task view | Opens the task view |
| `esc` | Goes back to the board. In a form, cancels. | Goes back to the overview |
| `n` | Opens the create form | |
| `Ctrl+S` | In the create form, creates the task | |
| `space` | In the create form, changes the `ready` switch | |
| `s` | In the task view, changes the status | Calls `stopProject` or `startProject`, after a confirmation |
| `c` | In the task view, adds an update | |
| `p` | | Calls `pauseProject` or `resumeProject` |
| `q` | Quits, except in a form with a text field | Quits. In `factory run`, also stops the factory process. |

The bottom line of each page shows its keys.

## Behaviour

### The tracker UI

The page is a board on a terminal. `docs/images/tracker-ui.png` shows it.

- The board has one column for each `Status`, in this order: `backlog`,
  `ready`, `inProgress`, `needsInput`, `done`, `cancelled`. A column header
  shows the status name and the count of its tasks.
- On a narrow terminal the board shows the columns that fit and scrolls
  sideways with the cursor.
- One card is one task. It shows the task id, the first line of `desc`, and
  the date of the last update. A task with no update shows no date.
- A card shows a marker when a task in `dependsOn` is not `done`.
- The task view shows `id`, `desc` as Markdown, `status`, `owner`,
  `dependsOn`, and each `TaskUpdate`, oldest first.
- The create form has the description, a `ready` switch, and `dependsOn` as
  a list of ids. It calls `createTask`.
- The board reads the tasks again each second and after each write. A
  change by the factory process or by an editor shows with no key press.
- Text of a task cannot move the cursor or change the colours.
- An error of the tracker shows in the bottom line. The page stays open.

### The factory UI

The page is a dashboard on a terminal. `docs/images/factory-ui.png` shows
it.

| Element | Data |
| --- | --- |
| Header: the project name, the loop state, and `Streaming live` | `options.project`. The last `OrchestratorEventDto` of the factory feed. The feed is open. |
| Tile `Running` and table `Running sessions`, with `TASK`, `AGENT`, `WORKSPACE`, `TURNS`, `TOKENS`, `SESSION`, `LAST EVENT` | Each `TaskInfo` with `live.status` equal to `running`. `AGENT` is `session.harness`. `WORKSPACE` is `local` for a worktree and the key for a devbox. |
| Tile `Retrying` with the next due time, and table `Retry queue`, with `TASK`, `ATTEMPT`, `DUE`, `WORKSPACE`, `ERROR` | Each `TaskInfo` with `live.status` equal to `awaitingRetry`. `ATTEMPT` shows `live.retries` as lit dots. `DUE` is `live.nextAttempt`. `ERROR` is `live.error`. |
| Tile `Blocked` and table `Blocked tasks`, with `TASK` and `REASON` | Each `TaskInfo` with `blockedReason` |
| Tile `Total tokens`, with in and out | The sum of `session.tokensIn` and `session.tokensOut` over each `TaskInfo` |
| List `Recent tasks` | The 5 tasks with the newest event in the factory feed, with the first line of `desc` and the time since the event |
| Task view | `getTaskFeed(taskId)`: each stored event of the session, then each new one |

The page reads `listTasks()` at the start, after each event of
`getFactoryFeed()`, and each second. The read of each second keeps `TURNS`
and `TOKENS` current, because a turn of a session emits no event in the
factory feed. An event that comes during a read starts one more read after
it. When the feed ends, the header shows `Connection lost` in place of
`Streaming live`, and the page connects again after 1 second.

`p` with a stopped polling loop shows a message that tells the human to
press `s`.

`factory ui` with no factory process prints a message that names the
project and exits with 1. It calls `listTasks()` before it takes the
screen, so the message stays on the terminal.

### What holds for each page

- Each page has an error boundary. An error of a view ends the page,
  restores the terminal, and makes the command fail with the status 1.
  Without an error boundary, OpenTUI draws the stack of a view error on the
  screen.
- The renderer of OpenTUI restores the terminal when it is destroyed. It
  destroys itself at Ctrl+C and at each signal that ends the process.
- The factory UI sets `consoleMode` to `disabled`. OpenTUI then leaves
  `console` alone, and the log lines of `factory run` go to `factory.log`.

UNVERIFIED: the three statements about OpenTUI. They come from the code of
the two pages and from no page of the OpenTUI documents.

### The plugin

`plugin/` at the repository root is one plugin directory. `plugin/.mcp.json`
starts `factory mcp`. `plugin/skills/status/SKILL.md` reports the state of
the project with `factory_status`. `plugin/skills/plan/SKILL.md` plans work
with the human and creates tasks with `factory_create_task`.

`factory mcp` serves MCP on stdin and stdout until the client closes. With
no factory process, `factory_status` gives a tool error that names the
project.

Each skill holds one shell command that calls its tool through
`factory mcp --project .`, for a session with no plugin. Such a session has
no `factory` tools, and it reads the skill by its path. The command writes
three MCP messages to the standard input of `factory mcp`, one on each
line, and the output line with `"id":2` is the answer of the tool. The
command keeps standard input open with `sleep 2`, because `factory mcp`
stops when its standard input closes. The session must have permission to
read the skill file and to run `factory`. The reason is that the tools stay
the one way for an agent to reach the factory: a session with no plugin
calls the same tool, and does not read the state directory.

`factory/src/mcp/plugin-files.test.ts` proves the plugin directory with a
real Claude Code session. The session loads `plugin/` with `--plugin-dir`
and calls `factory_create_task`, and the tracker then has the new task.
The test also runs the shell command of each skill with `bash` and no MCP
client, and reads the answer of the tool.

`plugin/hooks/hooks.json` names the hooks module `plugin/hooks/register.tsx`.
Claude Code runs the module in the session. The module opens the pane
"Factory" when the session starts, and it registers the command `/factory`,
which opens the pane again.

Each 2 seconds, and at each press of a button, the module does these steps:

1. It runs `factory state-dir` when it keeps no state directory, and it
   keeps the answer. The rules of the state directory thus stay in
   `factory/src/config/`. A poll that fails drops the kept state
   directory. A change of the `project` key of `factory.yaml` thus needs
   no new session. While no factory process answers, each poll thus
   starts one `factory state-dir` process. The module cannot tell a
   factory process that stopped from a state directory that changed, and
   a limit on these starts would be one more state in the module. While a
   factory process answers, a poll starts no process.
2. It reads `endpoint.json` in the state directory. A factory process that
   starts again thus needs no new session.
3. It calls `GET /api/v1/project` and `GET /api/v1/tasks` with the token.
   A press on a button first calls `POST /api/v1/project/pause` or
   `POST /api/v1/project/resume`.
4. It writes a `FactoryView` to the state of the session. The pane draws
   that value. `plugin/types/index.d.ts` declares the type.

`$.http.fetch` has no time limit, so a poll can end after a poll that
started later. The module numbers the polls. A poll writes no
`FactoryView` and no status text when a poll with a higher number wrote
them before it.

The token is only in a local variable of one poll or one press.
`FactoryView` has no field for the token and no field for the URL. The
causes that the pane shows are fixed words of the module, or the stderr of
`factory state-dir`. That command reads `factory.yaml` and the
`project.json` of the state directory. It does not read `endpoint.json`,
so its stderr cannot hold the token. No text of another error reaches the
pane. An error of `JSON.parse` can quote `endpoint.json`, which holds the
token.

A step that fails gives the view `noProcess` with the cause. The pane then
names `factory run`, and the status line shows `factory: no process`. The
module does not look for the process of `endpoint.json`. A file that a
dead factory process left shows as a factory process that does not answer.

`plugin/hooks/register.test.tsx` proves the module with
`claude plugin test`. `./dev check:plugin` runs it after
`claude plugin validate`.

UNVERIFIED: the pane on a real surface. No real session drew the pane or
pressed a button, in a terminal or in the side panel of the Claude desktop
app. [testing.md](testing.md) has the detail.

UNVERIFIED: that the one plugin directory loads in Codex. It has a
`plugin/.codex-plugin/plugin.json` file, and no Codex session loaded it.

### One executable in TypeScript on Bun

Each part of factory is TypeScript on Bun. `./dev build`
makes the one executable with `bun build --compile`. A machine that runs
the executable needs no Bun and no JavaScript runtime.

The two pages use OpenTUI with its React binding, `@opentui/react`. Shared
parts of the two pages are in `factory/src/ui/kit/`. The facts about Bun and
OpenTUI are in [ui-and-stack.md](../references/ui-and-stack.md).

## Alternatives

| Option | Why not |
| --- | --- |
| One UI process with two pages in one window | The tracker UI runs in a window separate from the factory UI, a decision of the human lead. Two commands give two pages in two windows, and the tracker UI works with no factory process. |
| A factory process in Go with the UI in OpenTUI | Two languages, two toolchains, and two executables. The API types would exist two times. |
| Bubble Tea or Ink in place of OpenTUI | OpenTUI is the default UI, a decision of the human lead. |
| A command line client that pauses and resumes | The factory UI and the plugin each do that. |
| An `Issues` tab in the factory UI | The tracker UI is the task view, in its own window. |
| Trend lines in the tiles of the factory UI, and a link icon after a task id | The factory keeps no series data and no link of a task. |
| Plugin tools for one task, for a stop of one task, and for a verdict | Each tool calls only `ProjectServer` and `TrackerClient`. They have no such method. |
| A copy of the rules of the state directory in the hooks module of the pane | Two places would hold the rules, and one would go stale. `factory state-dir` gives the answer of `factory/src/config/`. |
| A command `factory status --json` with pause and resume commands, in place of HTTP calls from the pane | The command line would become a second API. Each poll would also start a process while the factory process answers. The pane starts a process only while no factory process answers. |
| The task feed and the factory feed in the pane | The pane polls two routes. A feed needs the event stream of the API Server. |
| A document view that the factory process serves | `ProjectServer` has no document method. |

## Open questions

- **Columns for a rework and for a merge.** `Status` has `needsInput` for a
  human review, and it has no value for a rework or for a merge. The
  tracker UI thus has no column for a rework and no column for a merge.
- **Text selection in a page.** OpenTUI turns on the mouse modes of the
  terminal. A human then needs the Shift key to select text. The setting
  `useMouse: false` stops that, and it also stops the mouse wheel.
- **A token count that is not known yet.** A session in its first turn shows
  0 tokens. `TaskInfo.session` gives 0, not "not known".
