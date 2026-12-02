# Server

## What it does

The server is the factory process. `factory run` starts it. One factory
process serves one project. It has three parts.

| Part | Type | Does |
| --- | --- | --- |
| Orchestrator | `Orchestrator` | Owns the polling loop. It calls the task driver on each beat. |
| Task driver | `TaskDriver` | Decides which tasks can run now. It checks each running session, closes each finished task, retries a task that failed, claims tasks, and launches them. It also runs the scheduled jobs. |
| API Server | `ProjectServer` | Lets a client start, stop, pause, and resume the project, read the loop state, list the tasks, and read the two feeds. |

The task driver calls the tracker through `TrackerClient`, the AgentRunner
through `Runtime`, and Factory Storage through `TaskHistoryStore`. See
[tracker.md](tracker.md), [agent-runner.md](agent-runner.md), and
[storage.md](storage.md).

## Interface

### Orchestrator and task driver

The types are in `factory/src/orchestrator/types.ts`.

```typescript
import type { Task, IsoUtcTimestamp } from '../tracker/types.ts';
import type { AgentSession, Launcher, TrackerToolAccess, WorkspaceEnvironment, WorkspaceType } from '../agent-runner/types.ts';
import type { Config, ScheduleEntry } from '../config/types.ts';

export type LiveStatus = 'claimed' | 'awaitingRetry' | 'running' | 'failed';

export interface LiveTask {
  task: Task;
  status: LiveStatus;
  nextAttempt?: IsoUtcTimestamp;
  retries: number;
  error?: string;
}

export interface Runtime {
  environment: WorkspaceEnvironment;
  launch: Launcher;
  trackerTools: TrackerToolAccess;
}

export type BlockedReason = 'slots' | 'workspaceCapacity' | 'dependsOn';

export interface TaskInfo {
  task: Task;
  live?: { status: LiveStatus; retries: number; nextAttempt?: IsoUtcTimestamp; error?: string };
  blockedReason?: BlockedReason;
  session?: {              // the session that runs, or the last session of the task in this factory process
    sessionId: string; harness: string; model: string;
    turns: number; tokensIn: number; tokensOut: number; lastEvent: string | null;
  };
  workspace?: { type: WorkspaceType; key: string };
}

export type TaskId = Task['id'];
export type ScheduleEntryName = ScheduleEntry['name'];

export interface TaskDriver {
  readonly config: Config;
  readonly liveTasks: ReadonlyMap<TaskId, LiveTask>;
  readonly sessions: ReadonlyMap<TaskId | ScheduleEntryName, AgentSession>;
  /** Puts each `inProgress` task that this factory owns back as `claimed`. */
  recover(): Promise<void>;
  /** One pass: does the work of `check`, makes each retry that is due, claims tasks, then launches them. Gives true when a live task changed. */
  run(): Promise<boolean>;
  /** Claims and launches nothing. Gives true when a live task changed. */
  check(): Promise<boolean>;
  runSchedule(): Promise<void>;
  listTasks(): Promise<TaskInfo[]>;
  /**
   * Stops each session. A task whose session ended with no error gets its
   * status, as at the end of a session. Each other task stays `inProgress`.
   */
  shutdown(): Promise<void>;
}

export type LoopState = 'stopped' | 'running' | 'paused';

export interface Orchestrator {
  readonly state: LoopState;
  readonly taskDriver: TaskDriver;
  start(config: Config): Promise<void>;
  stop(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  beat(): Promise<void>;
}
```

```typescript
// factory/src/orchestrator/task-driver.ts
export function createTaskDriver(deps: {
  config: Config; tracker: TrackerClient; runtime: Runtime; store: TaskHistoryStore;
}): TaskDriver;
// factory/src/orchestrator/orchestrator.ts
export function createOrchestrator(deps: { taskDriver: TaskDriver; store: TaskHistoryStore }): Orchestrator;
```

### API Server

The type is in `factory/src/server/types.ts`.

```typescript
import type { LoopState, TaskInfo } from '../orchestrator/types.ts';
import type { FactoryEventDto, SessionEventDto } from '../storage/dto.ts';
export type { TaskInfo, BlockedReason, LiveStatus, LoopState } from '../orchestrator/types.ts';
export type { FactoryEventDto, SessionEventDto } from '../storage/dto.ts';

export interface FeedOptions {
  afterEventId?: string;
  signal?: AbortSignal;
}

export interface ProjectServer {
  startProject(): Promise<void>;
  stopProject(): Promise<void>;
  pauseProject(): Promise<void>;
  resumeProject(): Promise<void>;
  getLoopState(): Promise<LoopState>;
  listTasks(): Promise<TaskInfo[]>;
  /** Each stored event of the task, then each new one. */
  getTaskFeed(taskId: string, options?: FeedOptions): AsyncIterable<SessionEventDto>;
  /** Each stored event of the factory, then each new one. */
  getFactoryFeed(options?: FeedOptions): AsyncIterable<FactoryEventDto>;
}
```

| Function | File |
| --- | --- |
| `createProjectServer(deps: { orchestrator: Orchestrator; taskDriver: TaskDriver; store: TaskHistoryStore; config: Config }): ProjectServer` | `factory/src/server/project-server.ts` |
| `serveProject(server: ProjectServer, options: { stateDir: string }, idleTimeoutSeconds = 10): Promise<{ url: string; close(): Promise<void> }>` | `factory/src/server/http.ts` |
| `connectProject(stateDir: string): ProjectServer`, and `class ClientError extends Error` | `factory/src/server/client.ts` |
| `acquireDaemonLock(stateDir: string): Promise<{ release(): Promise<void> }>` | `factory/src/server/daemon-lock.ts` |
| `readEndpoint(stateDir: string): Endpoint \| null`, `writeEndpoint`, `removeEndpoint`, `interface Endpoint { url: string; token: Secret; pid: number }`, and `class Secret` | `factory/src/server/endpoint.ts` |

`serveProject` serves these routes on `127.0.0.1`. Each request needs the
bearer token.

| Route | Method of `ProjectServer` |
| --- | --- |
| `POST /api/v1/project/start` | `startProject` |
| `POST /api/v1/project/stop` | `stopProject` |
| `POST /api/v1/project/pause` | `pauseProject` |
| `POST /api/v1/project/resume` | `resumeProject` |
| `GET /api/v1/project` | `getLoopState`, as `{ "state": "running" }` |
| `GET /api/v1/tasks` | `listTasks` |
| `GET /api/v1/tasks/<id>/feed` | `getTaskFeed`, as server-sent events |
| `GET /api/v1/feed` | `getFactoryFeed`, as server-sent events |

`ProjectServer` has no method that creates or changes a task. A task change
goes through `TrackerClient`.

## Behaviour

### The polling loop

The Orchestrator has three loop states.

```mermaid
stateDiagram-v2
    [*] --> stopped
    stopped --> running: start
    running --> paused: pause
    paused --> running: resume
    running --> stopped: stop
    paused --> stopped: stop
```

| Method | Does |
| --- | --- |
| `start(config)` | Calls `recover()` of the task driver. Stores an `OrchestratorEventDto` with `started`. Runs one beat and waits for it. Starts the timer with `config.pollIntervalMs`. |
| `pause()` | Waits for the beat in progress. Stores `paused`. The timer keeps running. |
| `resume()` | Stores `resumed`. Starts one beat. |
| `stop()` | Stops the timer. Waits for the beat in progress. Calls `shutdown()` of the task driver. Stores `stopped`. |
| `beat()` | Runs one beat now. |

A call of `start`, `stop`, `pause`, or `resume` on a loop that has the state
of the call already does nothing and stores no event. `pause`, `resume`, and
`beat` of a stopped loop throw an error that says to call `start` first. The
four commands run one at a time, in the order of the calls.

One beat is `run()` of the task driver, then `runSchedule()`. A beat of a
paused loop is `check()` only.

The Orchestrator holds the task driver in the field `taskDriver`.

One beat runs at a time. A `beat()` call during a beat waits for it and then
runs one more. The Orchestrator drops a timer beat that comes during a beat.
A beat that throws gives one warning, and the loop continues.

### One pass of the task driver

Three functions do the single steps. `claim` and `launch` are private
methods of the task driver in `factory/src/orchestrator/task-driver.ts`.
`shouldRetry` is a pure function of `factory/src/orchestrator/live-task.ts`.

| Function | Does |
| --- | --- |
| `claim(task: Task): Promise<LiveTask>` | Calls `updateTask(id, 'inProgress', undefined, { ownerName: config.project })`. Gives the live task with the status `claimed`. |
| `launch(task: Task, shutdown: AbortSignal): Promise<void>` | Prepares the workspace and calls the `Launcher`. It throws `LaunchException`. |
| `shouldRetry(liveTask: LiveTask, nowMs: number): boolean` | Gives `true` when the task is `awaitingRetry` and the time of `nextAttempt` has come. |

`run()` does these steps in order.

1. Do the work of `check()`. The slot of a session that ended is then free
   for step 4 of the same beat.
2. Read `tracker.getTasks('done')` and `tracker.getTasks('cancelled')`.
   Call `teardown` for the workspace of each of those tasks that is not
   live and that got no `teardown` since it became `done` or `cancelled`.
3. Move each `awaitingRetry` task for which `shouldRetry` is true to
   `claimed`, and add 1 to `retries`.
4. Read `tracker.getTasks('ready')`. While
   `claimed + awaitingRetry + running + scheduled sessions < config.slots`,
   `claim` the next task whose `dependsOn` tasks are all `done`. Record a
   `BlockedReason` for each `ready` task that was not claimed.
5. Start the `launch` of each `claimed` task that has no launch in
   progress: `environment.prepare(task.id, config.workspace)`, the health
   command of the workspace, `workspace.setupCommand` of the project when
   it has one, `trackerTools.open({ task: task.id })`,
   `runtime.launch(spec, workspace)`, then `session.start(prompt)`. On
   success the task is `running`. On a `LaunchException` the rule of its
   reason applies. See the table of live tasks.

In step 5, `spec` is
`{ workspace: config.workspace, harness: config.harness, agent }`.
`agent` is `config.agent` with the entry of `trackerTools.open`
added to `tools`. `taskPrompt` of `factory/src/orchestrator/prompt.ts` makes
the prompt. It holds the task id, `desc`, the section "Branches", and each
update, oldest first. The section "Branches" names the branch of the
workspace and `workspace.baseBranch`. It tells the agent that its branch
started from the base branch on `origin` and that a merge goes into the
base branch on `origin`.

`run` does not wait for a launch or for a session. A launch runs outside
the beat. When it ends, the task driver records the result in a step of its
own and checks the task. The task driver reads the stream of a session in
the background. The steps of the task driver run one at a time: a beat, the
end of a launch, `recover`, and `shutdown` never change `liveTasks` at the
same time.

`check()` does these steps for each live task that has no launch in
progress.

1. Read the task with `readTaskThroughUpdateWithNoChange`. If the tracker
   does not have the task, or the task is not an `inProgress` task of this
   project, cancel and close the session and remove the live task.
2. If the stream of the session ended with `agentErrored`, close the
   session. The retry rule of the reason `failed` applies.
3. If the stream ended with `agentFinished`, close the session and write
   `updateTask(id, status)`. `status` is `trackerTools.requestedStatus(id)`,
   or `done` when the agent asked for no status.
4. For a `failed` live task, write
   `updateTask(id, 'needsInput', [update with the error])`. The update says
   how many attempts ran and gives the last error.

A task that the task driver removes from `liveTasks` gets
`trackerTools.closeAndForgetRequestedStatus({ task: id })`. The task driver calls
`teardown(id, config.workspace)` when the tracker status is `done` or
`cancelled`, also when it holds no workspace for the task. A `teardown`
runs outside the beat, one at a time. A `ready` task whose workspace the
task driver still removes gets no claim before the removal ends.

Step 2 of `run()` removes the workspace of a task that ends while it is not
live. An example is a `needsInput` task that a human moves to `done`, also
after a restart of the factory process. A second example is a task that a
human took from the factory, with the status `inProgress` and a different
owner. When the human moves that task to `done` or `cancelled`, the next
beat removes its workspace, with the work in it that is not committed.

The task driver keeps the ids of
the `done` and `cancelled` tasks that got a `teardown`, in memory only. A
task in that set gets no second `teardown`. A task that a human moves out
of `done` or `cancelled` leaves the set, so that task gets a `teardown` at
its next end. The queue holds one `teardown` for each task at most. A task
that ends again while the task driver still removes its workspace gets its
next `teardown` on a later beat, after the removal ends. A `teardown` that
fails gives one warning and gets no second attempt in the same factory
process. The next start tries again.

The cost of step 2 is two more task lists for each beat, `done` and
`cancelled`. On the first beat after a start, each `done` or `cancelled`
task gets one `teardown` call. For a task with no workspace, the call of
the worktree environment is one `git worktree list`. `shutdown()` waits for
the queue of `teardown` calls. A stop soon after a start with many `done`
or `cancelled` tasks thus waits for one `teardown` call for each such task.
When a read of step 2 fails, the task driver gives one warning and removes
nothing before the next beat.

`check()` also closes each scheduled session that ended and removes its
workspace.

`run` and `check` each give `true` when a live task changed.

A fault of one task does not stop the other tasks. A tracker call that
throws ends the step for that task with one warning. The next beat tries
again. A task file that is not valid during its session keeps the session,
with one warning for each beat. When the tracker does not have the task of
a session, the task driver stops the session with a warning, and the
workspace stays.

### Live tasks

A `LiveTask` is a task that the task driver took. `liveTasks` and `sessions`
are in memory. Only the task driver changes them.

```mermaid
stateDiagram-v2
    [*] --> claimed: claim, or recover at start
    claimed --> running: launch succeeds
    claimed --> awaitingRetry: launch fails
    running --> awaitingRetry: the agent fails
    awaitingRetry --> claimed: nextAttempt is reached
    claimed --> failed: harness missing, or the retry limit
    running --> failed: the agent fails at the retry limit
    running --> [*]: close
    failed --> [*]: close with needsInput
```

| From | To | When |
| --- | --- | --- |
| none | `claimed` | The task driver claims a `ready` task, or `recover()` takes an `inProgress` task of this project. |
| `claimed` | `running` | The launch succeeds. |
| `claimed` | `claimed` | The launch throws `LaunchException` with `workspaceCapacity`. `retries` does not change. |
| `claimed` | `failed` | The launch throws `LaunchException` with `harnessMissing`. A retry cannot install the program. |
| `claimed` | `awaitingRetry` | The launch throws `LaunchException` with `failed`. |
| `running` | `awaitingRetry` | The stream of the session ends with `agentErrored`. |
| `awaitingRetry` | `claimed` | `nextAttempt` is reached. `retries` goes up by 1. |
| `claimed` or `running` | `failed` | A failure that gets a retry, when `retries == maxRetries`. |
| `running` | removed | The session ends with `agentFinished`. |
| each status | removed | The tracker does not have the task, or the task is not an `inProgress` task of this project. |
| `failed` | removed | The task driver writes `needsInput` with the error. |

The retry delay is `min(retryDelayMs * 2^retries, 300000)` milliseconds.
With the defaults `retryDelayMs: 10000` and `maxRetries: 3`, a task waits
10 s, 20 s, and 40 s, and its fourth failure moves it to `needsInput`. A
retry uses the same workspace key, so it gets the same workspace. A status
that the agent asked for before its session failed does not go to the next
attempt.

A session that fails after a human took its task gets no retry. The task
driver closes it.

### Slots and blocked tasks

`config.slots` limits the number of agents. The count holds each `claimed`,
`awaitingRetry`, and `running` task and each session of a scheduled job.

The task driver claims `ready` tasks in the order of creation. For each task
that it does not start, it records one reason. `listTasks` gives the reason
in `TaskInfo.blockedReason`.

| `BlockedReason` | The task is | Cause |
| --- | --- | --- |
| `slots` | `ready` | No slot is free. |
| `dependsOn` | `ready` | A task in `dependsOn` is not `done`. |
| `workspaceCapacity` | `inProgress`, live status `claimed` | `prepare` found no free workspace. The next beat tries again. |

### Pause, stop, and restart

- **Pause.** A beat of a paused loop is `check()`. It claims nothing and
  launches nothing, no retry that is due starts, and no task that is not
  live gets a `teardown`. It still checks each
  running session and closes each one that ended.
- **Stop.** `shutdown()` cancels each session that runs, closes each
  session, and waits for each stream to end. A task whose session ended
  with no error gets its status, as at the end of a session: the status
  that the agent asked for, or `done`. A task whose session the stop
  cancelled, or whose session ended with an error, stays `inProgress` with
  the owner of the project. `shutdown()` writes no status to a task that is
  not an `inProgress` task of this project. A launch that is in progress at
  `shutdown()` starts no session.
- **Restart.** `recover()` reads `getTasks('inProgress')`. Each task whose
  owner is `config.project` and that is not live becomes `claimed` with
  `retries: 0`. `recover()` does not touch a task of a different owner or of
  no owner.
  The launch then calls `prepare` with the same key and gets the workspace
  of the stopped session.

The live tasks and the loop state do not survive a restart. `retries` and
`nextAttempt` start again, and a factory process that starts again is not
paused. The tracker keeps the status and the owner, and Factory Storage keeps
the events.

`factory run` handles SIGTERM and SIGINT, also during the start. In a
terminal, `q` in the factory UI of `factory run` stops the factory process
in the same way. The stop ends each part that started, in the reverse order
of the start: `stopProject()`, the HTTP listener, the tracker tool server,
and the lock of the state directory. The exit status is then 0. The whole
stop has the limit `STOP_LIMIT_MS` of `factory/src/stop-limit.ts`, which is
30 seconds. A stop that takes more time ends the factory process with the
status 1. The message names the part that did not end, and it says that a
harness process can continue and that `endpoint.json` and `daemon.lock` can
stay in the state directory.

### Scheduled jobs

A scheduled job is work that is not a task of the tracker, for example a
documentation clean-up or a skills clean-up. `config.schedule` lists the
jobs. See [project-config.md](project-config.md).

- An entry is due `everyMs` after the creation of the task driver and
  after its last start.
- A due entry starts when a slot is free and no session of that entry runs.
- The workspace key is `schedule-<name>`. The spec is the spec of the
  project with `agent.promptFile` of the entry. The prompt text is
  `Run the scheduled job "<name>".`, then the section "Branches" of a task
  prompt.
- The session gets the tracker tools, from
  `trackerTools.open({ scheduledJob: name })`. It has no task of its own,
  so each `update_task` call of its agent gives the `id` of a task. See
  [tracker.md](tracker.md). The task driver closes the tools when the
  session ends, when the launch fails, and in `shutdown`.
- The factory has no prompt file of its own for a job. The project writes
  one for each entry.
- The workspace gets a `teardown` when the session ends.
- A job that does not start gives one warning. Its next start is `everyMs`
  after that one. A job gets no retry.
- `listTasks` has no entry for a scheduled session. The factory feed shows
  it as an `AgentEventDto` with `taskId` set to the name of the entry.

### What the task driver stores

Each change of a `LiveStatus` goes to the store as one `TaskEventDto` for
the beat. Each start, error, and finish of an agent goes to the store as an
`AgentEventDto`. Each `LifecycleEvent` of a session goes to the store as a
`SessionEventDto`. A `StepEvent` of a session goes to no store and to no
feed. The task driver converts each domain value to its DTO.
[storage.md](storage.md) has the DTOs.

### The API Server

`createProjectServer` gives the `ProjectServer` object.

| Method | Calls |
| --- | --- |
| `startProject`, `stopProject`, `pauseProject`, `resumeProject` | The same method of the Orchestrator. `startProject` passes `config`. |
| `getLoopState` | Gives `orchestrator.state`. |
| `listTasks` | `taskDriver.listTasks()` |
| `getFactoryFeed` | `store.readFactory({ follow: true, afterEventId, signal })` |
| `getTaskFeed` | `store.readTask(taskId, { follow: true, afterEventId, signal })` |

`listTasks` gives one `TaskInfo` for each task of the tracker. A task that
is live has `live`. `session` is the session that runs, or the last session
of the task in this factory process. It has the count of turns, the token
totals, and the type of the last event. The count of turns and the token
totals are the sums of each session of the task in this factory process, so
they do not go down when a retry starts a new session. A task with a
workspace has `workspace`. On a stopped project no entry has `live`.

`serveProject` puts the object on HTTP.

- The listener is `Bun.serve` on `127.0.0.1` with a port that the system
  chooses.
- `serveProject` makes a new token of 32 random bytes for each listener.
  It writes `<stateDir>/endpoint.json` with `{ url, token, pid }` and the
  mode 0600 after the listener is open. The write puts the complete file in
  place in one step and follows no symbolic link. `close()` removes the file when the
  file holds the token of this listener.
- `readEndpoint` gives the token as a `Secret`. A print of a `Secret` and
  its JSON form are the text `<secret>`. Only `reveal()` gives the token.
- A request with no token gets the answer 401. The token is in the header
  `Authorization: Bearer <token>`.
- The listener closes a connection that is idle for 10 seconds. A command
  that runs and a feed keep their connection.
- No route reads a body. A body of more than 1024 bytes gets the answer
  413.
- A path of no route gets the answer 404 with the list of the routes. A
  different method on the path of a route gets 405.
- The server answers a request only when its `Host` header is `127.0.0.1`,
  `localhost`, or `[::1]`. An `Origin` header, when present, must name the
  same host with `http://`. A web page of a different site then cannot call
  the server.
- An error of a `ProjectServer` method is the answer 500 with its message.
- A feed route sends each stored event and then each new one. One
  server-sent event is one DTO, and its event id is `eventId`. The
  `Last-Event-ID` header of a request is the `afterEventId` of the read.
  For a `Last-Event-ID` that the store does not hold, the feed gives one
  `error` message and ends. When the client closes the request, the server
  aborts the signal of the feed.
- A failure of a feed after its start is one `error` message of the stream
  with the text of the failure. After the server sends the HTTP status
  line, only a message of the stream can carry a failure. The first chunk
  of a feed is the comment `: open`, because Bun sends the headers of an
  answer with the first chunk of its body.
- A `ReadableStream` that the client cancelled refuses each later call. The
  feed writes nothing to its stream after the cancel.

`connectProject` gives a `ProjectServer` in a second process. The factory UI
and the plugin use it.

- The call opens no connection. Each method reads `endpoint.json` from the
  state directory of the project when it runs.
- With no `endpoint.json`, or with one whose process is gone, a method
  throws `ClientError` with the state directory and the text "no factory
  process runs for this project". `isAlive` decides that. A signal 0 that
  fails with `EPERM` means that the process runs and a different user owns
  it.
- Its feed connects again after a lost connection, 1 second later, with
  `Last-Event-ID`. It gives each event one time and in order.

`acquireDaemonLock` keeps a second factory process off the same state
directory. The lock file is `<stateDir>/daemon.lock`. It holds the process
ID and the start of the process, so the lock of a process that is gone does
not block a new one. On Linux the start is the boot ID and the start time
in clock ticks from `/proc/<pid>/stat`. A correction of the clock of the
machine does not change that value. On a different system the start is the
`lstart` of `ps`. UNVERIFIED: the path for a system with no `/proc`, for
example macOS, did not run. A second `factory run` on the same project prints "a
factory process runs already for the state directory" with the directory
and the process ID, and exits with 1.

The API Server refuses two kinds of request that a web page of a different
site can make. A page can name a host that resolves to `127.0.0.1`, which
is DNS rebinding, and a page can send a request across sites. The check of
the `Host` header refuses the first, and the check of the `Origin` header
refuses the second. Each gets the answer 403, also with the token.

## Alternatives

| Option | Why not |
| --- | --- |
| Live tasks in a database | The tracker holds the status and the owner of each task, and `recover()` builds the live tasks from it. A second store would have to agree with the tracker. |
| A slot check that counts only `claimed` and `awaitingRetry` tasks | `slots` would not limit the number of agents that run. |
| A scheduled job as a task of the tracker | A decision of the human lead keeps a scheduled job out of the tracker. The task driver runs it in `runSchedule`. |
| A method that stops one task | A human moves the task in the tracker, and the task driver cancels the session. `ProjectServer` needs no method for it. |
| A method that creates a task | One path for task changes. The plugin and the tracker UI call `TrackerClient`. |
| JSON-RPC on a Unix socket | A feed is a one-way stream. Server-sent events carry it, and `curl` can read each route. |
| A turn limit, a token limit, and a review round limit | The factory has two limits, `slots` and the retries of a live task. No stated need uses a third. |
| A command `factory clean` that removes the workspace of each `done` or `cancelled` task | A human must remember to run it. The task driver reads the tracker on each beat, so it can remove the workspace with no command. |
| A new session for a task whose session ended with no error | The task driver writes `done` when a session ends with no error. An agent that needs more calls `update_task` with `needsInput`. |

## Open questions

- **A session that makes no progress.** No time limit exists for a session
  whose harness writes no line, for example when a background task of
  Claude Code never ends. The session holds its slot until a human moves
  the task in the tracker.
- **Agent processes after a hard stop.** After SIGKILL of the factory
  process, each harness process still runs. The next factory process cannot
  find it, and `recover()` starts a second session in the same workspace.
- **A schedule entry with the name of a task.** The task driver keeps the
  session of a schedule entry below the name of the entry, and the session
  of a task below the task id. The store does the same with its files. A
  schedule entry whose name equals a task id shares those keys with the
  task. `loadConfig` does not refuse such a name.
- **A usage limit of the model provider.** A session that fails at a
  provider limit gets the same retry delay as each other failure. The delay
  does not use the reset time of the limit.
