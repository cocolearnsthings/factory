# Tracker

## What it does

The tracker stores the tasks of one project. It is the only store of `Task`
data. A human, the task driver, and an agent all read and change tasks
through one interface, `TrackerClient`.

The default tracker is a directory of Markdown files, one file for each
task. The directory can be a folder of an Obsidian vault. Jira is a possible
second implementation of `TrackerClient`. The factory does not have it.

A project names its tracker directory in `factory.yaml`, under `tracker`.
See [project-config.md](project-config.md).

## Interface

The types are in `factory/src/tracker/types.ts`. The file tracker, the task
driver, the tracker UI, and the tracker tools of the agent all import this
file. It imports nothing. `IsoUtcTimestamp` is a time in ISO 8601 form, in
UTC.

```typescript
export type IsoUtcTimestamp = string;

export type Status = 'backlog' | 'ready' | 'inProgress' | 'needsInput' | 'done' | 'cancelled';
export const STATUSES: readonly Status[] = ['backlog', 'ready', 'inProgress', 'needsInput', 'done', 'cancelled'];

export interface Owner { ownerName: string }
export interface TaskUpdate { id: string; created: IsoUtcTimestamp; comment: string }

export interface Task {
  id: string;
  desc: string;            // Markdown. The first line is the title.
  status: Status;
  owner: Owner | null;
  dependsOn: string[];
  updates: TaskUpdate[];   // oldest first
}

export interface TrackerClient {
  /** The tasks are in the order of creation. */
  getTasks(status: Status): Promise<Task[]>;
  /**
   * Appends each update whose `id` the task does not have. `owner: null`
   * removes the owner. An absent argument changes nothing.
   */
  updateTask(taskId: string, newStatus?: Status, updates?: TaskUpdate[], owner?: Owner | null): Promise<Task>;
  /** `ready: false` gives the status `backlog`. */
  createTask(desc: string, ready: boolean, dependsOn: string[]): Promise<Task>;
}

export function readTaskThroughUpdateWithNoChange(tracker: TrackerClient, taskId: string): Promise<Task> {
  return tracker.updateTask(taskId);
}

export function newTaskUpdate(comment: string): TaskUpdate {
  return { id: `u-${crypto.randomUUID().slice(0, 8)}`, created: new Date().toISOString(), comment };
}

export type TrackerErrorKind = 'notFound' | 'invalid';
export class TrackerError extends Error {
  constructor(readonly kind: TrackerErrorKind, message: string) {
    super(message);
    this.name = 'TrackerError';
  }
}
```

`TrackerClient` has no method that only reads one task.
`readTaskThroughUpdateWithNoChange` reads one task with an `updateTask` call
that has no change. The task driver and the tracker tools use it.

The file tracker is in `factory/src/tracker/obsidian/index.ts`:

```typescript
export function createFileTracker(options: { dir: string; idPrefix: string }, logger: Logger): TrackerClient;
```

### The task file

One task is one `.md` file in `<dir>`. `createTask` writes `<dir>/<id>.md`
with the id `<idPrefix>-<number>`. The `id` of the front matter is the id of
the task, not the file name. `idPrefix` must agree with
`/^[A-Za-z0-9][A-Za-z0-9._-]*$/`.

```markdown
---
id: FAC-12
status: ready
owner:
dependsOn: [FAC-11]
created: 2026-12-01T09:00:00.000Z
---
Add retry with backoff to the upload client

- The upload client tries again 3 times on a 5xx response.

## Updates

### 2026-12-01T09:14:00.000Z u-4f2a

Question: which status codes count?
```

| Part of the file | Field of `Task` |
| --- | --- |
| `id` | `id`. A human can write a file with no `id`. The file tracker writes the next free id into that file at the next read of the directory. |
| `status` | `status`, one of the six names |
| `owner` | `owner.ownerName`. An empty value is `owner: null`. |
| `dependsOn` | `dependsOn`. An entry is a task id, or a wikilink to one such as `[[FAC-11]]`. |
| `created` | Not in `Task`. It gives the order of `getTasks`. A file with no `created` has the creation time of the file. |
| The body above `## Updates` | `desc`. The first line is the title. |
| One `###` heading below `## Updates` | One `TaskUpdate`. The heading holds `created`, then `id`. The text below it is `comment`. |

### The tracker tools of the agent

An agent does not edit task files. It calls two MCP tools. The factory
process serves them over HTTP from `factory/src/agent-tools/`, on a free
port of `127.0.0.1`, at the path `/mcp`. The MCP server name is `tracker`,
so Claude Code names the tools `mcp__tracker__create_task` and
`mcp__tracker__update_task`.

| Tool | Arguments | Does |
| --- | --- | --- |
| `create_task` | `desc`, `ready`, `dependsOn` | Calls `createTask(desc, ready, dependsOn)`. Gives the id and the status of the new task. |
| `update_task` | `id?`, `status?`, `comment?` | Writes to one task. `comment` becomes one `TaskUpdate` at once. The next table gives the rule for `status`. A call with no `status` and no `comment` is a tool error. |

The session of a task has that task as its own task. The session of a
scheduled job has no own task.

| `update_task` writes to | `id` | `status` | When the status is written |
| --- | --- | --- | --- |
| The own task of the session | Absent, or the id of the own task | `needsInput` or `done` | The tool does not write it. It keeps the last status that the agent asked for, and the task driver writes that status when the session ends with no error. |
| A different task | The id of that task | `backlog`, `ready`, `needsInput`, `done`, or `cancelled` | The tool writes it in the call, with `updateTask(id, status, updates)`. |

- `update_task` refuses a `status` for the own task when that task is not
  `inProgress`, with the text "an agent can change the status of a task
  only from 'inProgress'". A status move by a human thus stays.
- `update_task` refuses the status `inProgress` for each task. Only the
  claim of the task driver gives a task that status, together with its
  owner.
- A call with no `id` from the session of a scheduled job is a tool error.
  The error tells the agent to give the `id` of the task.
- No tool lists the tasks. An agent gets the id of a different task from
  the text of its own task, from `create_task`, or from its prompt file.

| Limit | Value |
| --- | --- |
| `desc` and `comment` | 100000 characters |
| One task id of `dependsOn` | 300 characters, one line, no control character |
| `dependsOn` | 50 entries |
| The body of one HTTP request | 1048576 bytes |

A tool error has the text `<kind>: <message>` of the `TrackerError`. Each
other failure gives the text "internal: the factory process could not
execute the tool; its log has the cause", and the factory process logs the
error. The agent thus gets no path of the machine.

The task driver opens the tools for one session with
`TrackerToolAccess.open` and closes them with
`closeAndForgetRequestedStatus`. A session is `{ task: <task id> }` or
`{ scheduledJob: <name of the schedule entry> }`. The type is in
[agent-runner.md](agent-runner.md).

- `open(session)` gives the `McpHttpServer` entry
  `{ name: 'tracker', url, headers: { authorization: 'Bearer <token>' } }`.
  The token is 32 random bytes for that session. A second `open` of the
  same session gives the same entry. A task and a scheduled job with the
  same name are two sessions.
- `requestedStatus(taskId)` gives the last status that the agent of the task
  asked for its own task since `open`, or `null`.
- After `closeAndForgetRequestedStatus(session)` the server refuses each
  call with the token of that session, and it holds no status for the task
  of that session.
- A request with no token or an unknown token gets the answer 401. A web
  page of a browser on the same machine has no token, so the server refuses
  it. A different path gets 404. A method that is not `POST` gets 405.

A harness on a devbox reaches the server through a port forward of
`coder ssh`. See [agent-runner.md](agent-runner.md).

## Behaviour

### Statuses

| Status | Meaning |
| --- | --- |
| `backlog` | Not ready for an agent. The task driver starts nothing for it. |
| `ready` | An agent can start. The task driver claims the task when a slot is free and each task in `dependsOn` is `done`. |
| `inProgress` | The factory process owns the task. `owner` names the project. |
| `needsInput` | The task waits for a human. |
| `done` | The work is finished. |
| `cancelled` | A human stopped the task. |

```mermaid
stateDiagram-v2
    [*] --> backlog: createTask with ready false
    [*] --> ready: createTask with ready true
    backlog --> ready: human
    ready --> inProgress: task driver claims
    inProgress --> done: task driver
    inProgress --> needsInput: task driver
    needsInput --> ready: human
    done --> [*]
    cancelled --> [*]
```

The diagram leaves out two rules. A human can move a task from each status
to each other status, for example to `cancelled`. An agent can move a task
that is not its own task to each status except `inProgress`.

| From | To | Who | How |
| --- | --- | --- | --- |
| none | `backlog` or `ready` | A human in the tracker UI or an editor. The plugin tool `factory_create_task`. An agent with `create_task`. | `createTask(desc, ready, dependsOn)`. `ready: false` gives `backlog`. |
| `backlog` | `ready` | A human | The tracker UI or an editor |
| `ready` | `inProgress` | The task driver | One call: `updateTask(id, 'inProgress', undefined, { ownerName: config.project })` |
| `inProgress` | `done` | The task driver | When the session ends with no error and the task is still `inProgress`, the task driver writes `requestedStatus(id) ?? 'done'`. The status is `done` when the agent asked for `done` or for no status. |
| `inProgress` | `needsInput` | The task driver | The agent asks for `needsInput` with `update_task`, and the task driver writes it when the session ends with no error. The task driver also writes `needsInput` with one update that holds the error when the live task is `failed`. |
| `needsInput` | `ready` | A human | The tracker UI or an editor |
| each status | `cancelled` | A human | The tracker UI or an editor |
| each status | `backlog`, `ready`, `needsInput`, `done`, or `cancelled` | An agent, for a task that is not its own task | `update_task` with the `id` of the task |

A status move by a human wins. A status move by the agent of a different
session has the same effect. When the task driver finds that a running
task is not `inProgress`, it cancels and closes the session. See
[server.md](server.md).

### The three methods

- `getTasks(status)` gives each task with that status, in the order of
  creation. Tasks with the same `created` time sort by the number in the id.
- `updateTask` changes only what its arguments name. It appends each update
  whose `id` the task does not have, so a second call with the same update
  changes nothing. `owner: null` removes the owner.
- `updateTask` with a task id that has no file throws `TrackerError` of the
  kind `notFound`.
- `updateTask` refuses a value that the task file cannot hold, with a
  `TrackerError` of the kind `invalid`: a status that is not one of the six
  names, an update id with a space, an update time that is not ISO 8601, and
  an empty owner name.
- `createTask` takes the next free number for `idPrefix`. Two calls at the
  same time give two ids. `createTask` refuses an empty `desc` and a `desc`
  with a code fence that has no closing line.

### The file tracker

- A write changes only the lines that the factory owns. The notes of a human
  in the same file stay as they are.
- A status move that a human wrote after the factory read the file is not
  lost by a later `updateTask` that sets only an update.
- A write goes to a temporary file, then one rename. A lock file keeps two
  processes from writing one task at the same time. A process that stops
  during a write leaves its lock file. A later write waits 5000 ms for the
  lock file. Then it fails with a message that tells the human to delete the
  file.
- A read does not follow a symbolic link, and it reads only a regular file.
  The open of a file has the flag `O_NONBLOCK`, so the open of a named pipe
  does not wait for a writer.
- A file with bytes that are not UTF-8 is invalid. A conversion of those
  bytes to text gives U+FFFD for each of them, and a write of that text
  damages the file. The file tracker thus does not write such a file.
- `getTasks` skips a file that it cannot parse. It logs one warning with the
  file name, the field, and the problem. It does not throw. `updateTask` of
  such a task throws the same problem as a `TrackerError` of the kind
  `invalid`.
- Two files with the same `id` are both invalid. A tool that synchronizes a
  folder can leave a conflict copy of a task file, and the tracker cannot
  know which of the two files is the task. A human must delete one file.
- A `dependsOn` entry that names no task stays as text.
- The file tracker writes `Tasks.base` into the task directory. It is an
  Obsidian Bases view with one column for each front matter key.
  The file tracker writes the file only when the directory has none.
  `UNVERIFIED`: no Obsidian program ran here. No test opens `Tasks.base` in
  Obsidian, so no test shows that Obsidian draws the view, that it accepts
  the two `filters` lines together, and that it accepts the direction `ASC`
  of `groupBy`. The Bases facts are in
  [task-trackers.md](../references/task-trackers.md).

## Alternatives

| Option | Why not |
| --- | --- |
| A seventh status for a human review | `needsInput` covers each wait for a human, so `Status` keeps six values. |
| Separate methods to claim, set a status, add a comment, and add a link | `updateTask` sets the status, the updates, and the owner in one call, so a claim is one write. |
| Jira as a second tracker | A second tracker can plug in behind `TrackerClient`. No stated need uses Jira and no test covers it, so the factory has no Jira client. |
| A tracker server process | The tracker UI and the factory process each call `TrackerClient` in their own process. The task files are the one store. |
| The agent edits the task file | The agent tools are MCP servers. A tool call checks each argument, and it keeps the status `inProgress` to the claim of the task driver. |
| `update_task` for the own task only | A scheduled job has no task of its own, and its agent must update tasks. One tool with an optional `id` serves each session. |
| Tracker tools inside the harness stream | Claude Code has no documented way to define a tool in the stream. |
| Title, priority, labels, and links as fields of a task | A `Task` has six fields, and no stated need uses a seventh. The title is the first line of `desc`. |

## Open questions

- **Who refuses a status move that the table does not have?** `updateTask`
  accepts each status, and only the agent tool limits the moves. A human
  can move `done` to `ready` in the tracker UI.
- **The owner after a task leaves `inProgress`.** The claim sets the owner,
  and no step removes it. A task that a human cancels keeps the project
  name as its owner.
- **A bound on the old tasks of a list.** `getTasks('done')` gives each
  `done` task of the project, and the tracker UI reads all six statuses
  each second. No rule limits the list by age.
- **A task id after a delete.** `createTask` takes the next free number.
  After a human deletes the file with the highest number, the next task can
  get the id of the deleted one.
- **An update that a human writes in an editor.** Each update needs a `###`
  heading with a time and an id. Text below the last update with no heading
  becomes part of that update.
