# Factory Storage

## What it does

Factory Storage keeps each event that the factory process emits and gives
the events back as a feed. The Orchestrator and the task driver write to it.
The API Server reads it for `getFactoryFeed` and `getTaskFeed`.

The interface is `TaskHistoryStore`. It has one implementation, the file
store.

## Interface

The DTOs are in `factory/src/storage/dto.ts`. The store interface is in
`factory/src/storage/store.ts`. The block below holds the two files.

```typescript
export interface EventDto { factoryId: string; eventId: string; currentTime: string }

export type OrchestratorActionDto = 'started' | 'stopped' | 'paused' | 'resumed';
export interface OrchestratorEventDto extends EventDto { kind: 'orchestrator'; action: OrchestratorActionDto }

export type LiveStatusDto = 'claimed' | 'awaitingRetry' | 'running' | 'failed';
export interface SingleTaskEventDto { status: LiveStatusDto; taskId: string }
export interface TaskEventDto extends EventDto { kind: 'task'; taskIds: string[]; emitted: SingleTaskEventDto[] }

export type AgentActionTypeDto = 'started' | 'errored' | 'finished';
export const DTO_OF_WORKSPACE_TYPE = { worktree: 'worktree', devbox: 'coder' } as const;
export type WorkspaceTypeDto = (typeof DTO_OF_WORKSPACE_TYPE)[keyof typeof DTO_OF_WORKSPACE_TYPE];
export interface AgentEventDto extends EventDto {
  kind: 'agent';
  action: AgentActionTypeDto;
  agent: string;
  taskId: string;
  workspaceKey: string;
  workspaceType: WorkspaceTypeDto;
  sessionId: string;
  error?: string;
  model: string;
  harness: string;
}

export type FactoryEventDto = OrchestratorEventDto | TaskEventDto | AgentEventDto;

export type SessionEventTypeDto =
  'agentStarted' | 'agentErrored' | 'agentFinished' | 'turnStarted' | 'turnCompleted';
export interface SessionEventDto extends EventDto {
  kind: 'session';
  taskId: string;
  sessionId: string;
  type: SessionEventTypeDto;
  agent?: string;
  model?: string;
  error?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number | null;
}

import type { FactoryEventDto, SessionEventDto } from './dto.ts';

export interface ReadOptions {
  follow: boolean;
  afterEventId?: string;
  signal?: AbortSignal;
}
export interface TaskHistoryStore {
  append(event: FactoryEventDto | SessionEventDto): Promise<void>;
  readFactory(options: ReadOptions): AsyncIterable<FactoryEventDto>;
  readTask(taskId: string, options: ReadOptions): AsyncIterable<SessionEventDto>;
}
```

The file store is in `factory/src/storage/file-store.ts`:

```typescript
export function createFileStore(stateDir: string): TaskHistoryStore;
```

| File | Holds |
| --- | --- |
| `<stateDir>/events.jsonl` | One JSON line for each `FactoryEventDto` |
| `<stateDir>/tasks/<name>.jsonl` | One JSON line for each `SessionEventDto` of one task. `<name>` is `encodeURIComponent(taskId)`, so a task id cannot name a path outside the directory. |

| Field of `ReadOptions` | Meaning |
| --- | --- |
| `follow` | With `false`, the stream ends after the last stored event. With `true`, it then gives each new event. |
| `afterEventId` | An `eventId`. The stream starts after that event. |
| `signal` | Ends a stream that follows |

`append` adds one event to the end of the stored events.

[project-config.md](project-config.md) says where the state directory is.

## Behaviour

### The events

Each DTO is a flat message of keys and values. Each one has `factoryId`,
`eventId`, and `currentTime`. `factoryId` is the project name. `eventId` is
a new UUID.

| DTO | `kind` | One event for | Written by |
| --- | --- | --- | --- |
| `OrchestratorEventDto` | `orchestrator` | Each `started`, `stopped`, `paused`, and `resumed` of the polling loop | The Orchestrator |
| `TaskEventDto` | `task` | The live tasks that changed status in one beat. `emitted` has one entry for each change. `taskIds` lists the tasks. | The task driver |
| `AgentEventDto` | `agent` | Each start, error, and finish of an agent. A subagent has its own events, with its name in `agent`. | The task driver |
| `SessionEventDto` | `session` | Each `LifecycleEvent` of one session: the start and the end of each agent, and the start and the end of each turn | The task driver |

`FactoryEventDto` is the first three. They are the factory feed. The
`SessionEventDto`s of one task are the task feed.

The store holds no `StepEvent`: no message, no thought, no tool call, and
no plan of an agent. A `SessionEventDto` has no `result` of an
`agentFinished` and no `stopReason` of a `turnCompleted`. Thus the size of
a task file does not grow with the output of a tool. `sessionEventDto` in
`orchestrator/dto.ts` takes a `LifecycleEvent`, so the compiler refuses a
`StepEvent` there.

A scheduled job has no task. Its `AgentEventDto` and each
`SessionEventDto` of its session have the name of the schedule entry in
`taskId`.

`factory/src/storage/` imports no domain type. `LiveStatusDto` repeats
`LiveStatus`. `WorkspaceTypeDto` repeats `WorkspaceType` with one
difference: it writes `coder` for the workspace type `devbox`. The task
driver converts each domain value to its DTO before it calls `append`, in
`factory/src/orchestrator/dto.ts`.

### The file store

- `append` routes by `kind`. A `session` event goes to the file of its
  task. Each other kind goes to `events.jsonl`.
- `append` checks the event against its DTO with `zod` before the write. An
  event that is not valid throws an error and adds no line.
- `append` completes after the line is in the file. Two `append` calls keep
  their order.
- One process writes one state directory. The lock of
  [server.md](server.md) keeps a second factory process out.
- The store makes each directory with the mode 0700 and each file with the
  mode 0600. It opens no symbolic link, and it refuses a `tasks` directory
  that is a symbolic link.
- The store opens each file with `O_NONBLOCK`. Without it, the open of a
  named pipe at the path of a file waits for a writer and stops the factory
  process.
- A read parses each line into its DTO with `zod`. A line that is not valid
  throws an error with the file and the line number. A last line with no
  line end throws an error that tells the reader to remove the line. A file
  that became shorter during a read throws an error.

### How a feed replays and follows

- A read with `follow: false` ends after the last stored line.
- A read with `follow: true` gives each stored line, then each new line. It
  leaves no gap and gives no line two times, also when an `append` happens
  during the replay. It ends when `signal` aborts.
- `afterEventId` names an `eventId`. The stream starts with the next event. An
  `eventId` that the file does not hold throws an error that names it.
- A read of a task with no file gives an empty stream. With `follow: true`
  it waits for the first event.

The store delivers each new event to each reader that follows. No
other component passes events between the task driver and a client.

[server.md](server.md) has the two feed routes of the API Server.

### Where the token counts come from

The token counts come from the stream of the harness. The factory process
reads no telemetry export of a harness.

1. The harness adapter emits one `turnCompleted` event for each turn, with
   `tokensIn`, `tokensOut`, and `costUsd` of that turn only.
2. The task driver stores it as a `SessionEventDto` with the type
   `turnCompleted`.
3. The total of a task is the sum over its `turnCompleted` events.

`TaskInfo.session` has the totals that the task driver keeps as it reads the
stream. They equal the sum of the stored events of the task.

| Harness | Source of the counts | `costUsd` |
| --- | --- | --- |
| `claude` | `modelUsage` of each `result` line, as the sum over its models. `tokensIn` is the plain input tokens plus the cache read tokens plus the cache creation tokens. The counts hold the tokens of each subagent. `modelUsage` holds totals of the process, so the adapter gives the difference from the turn before. | The sum of `costUSD` over the models |
| `codex` | The totals of each thread in `thread/tokenUsage/updated`, as the sum over the threads of the session. `tokensIn` includes the cached tokens, and `tokensOut` includes the reasoning tokens. Real turns showed these counts. | Always `null`. Codex gives no cost. |

For each adapter, the sum of `tokensIn` and `tokensOut` over all
`turnCompleted` events of a session equals the totals that the harness
reports for the session.

The fields of each harness stream are in
[agent-runner-acp.md](../references/agent-runner-acp.md) and
[observability.md](../references/observability.md).

## Alternatives

| Option | Why not |
| --- | --- |
| An event bus that delivers each event to all sinks, and a reducer that builds a live view from the events | The task driver holds `liveTasks` and `sessions`, and `listTasks` reads them. The store delivers new events to the readers. |
| A journal file for each day, an archive of the raw harness stream, a provenance record, and human verdicts | Each stored event is a flat DTO of keys and values, and no stated need uses one of these. The `SessionEventDto`s give the start and the end of each agent, and the token cost of a task. |
| A database such as SQLite | A feed needs an append and a read in order. A JSON Lines file does both, and a human can read it with a text tool. |
| DTOs that reuse the domain types | `storage/` would import the orchestrator and the AgentRunner. A stored line would change its form when a domain type changes. |
| Token numbers from a telemetry export of the harness | The stream already holds the counts, and the factory process needs no collector. |

## Open questions

- **The model of the history.** The human lead did not decide how the
  factory reads its history. `SessionEventDto`, `readFactory`, and `readTask` are
  the planner's design.
- **Old events.** Nothing deletes an event. `events.jsonl` and each task
  file grow for the life of the project, and a feed with no `afterEventId`
  replays the file from its first line.
- **Which tokens count.** `tokensIn` holds the cached input tokens, so the
  number shows the size of the input and not its price. In one real run of
  a small task with Claude Code, 20 of 164,035 input tokens were plain. No
  decision says which tokens a UI must show.
- **A session with no count.** A session that a stop ends has no
  `turnCompleted` event, so the store has no token count for it.
- **A store that cannot write.** `append` throws when a write fails. No
  rule says if the task driver then stops the launch of an agent.
