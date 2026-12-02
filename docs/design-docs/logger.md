# Logger

## What it does

The logger writes the log lines and the metrics of the factory process. Each
component gets one `Logger` through its constructor and calls
`logger.emit(event, fields)`. One call writes the log line of the event and
adds to each metric of the event, so a line and a metric cannot disagree.

The key `logger.type` of `factory.yaml` selects where the records go: `file`,
`stderr`, `jsonl`, or `otlp`. `main.ts` reads the key one time at the start and
builds the logger. No other file names a sink.

The logger does not hold the history of a task. Factory Storage holds the
events of each session, and the two feeds read them
([storage.md](storage.md)). The log is for a person or an agent that debugs
the factory process.

## Interface

`factory/src/logger/types.ts` holds the interface. `factory/src/logger/events.ts`
holds the type map `Events` and the table `EVENTS`.

```typescript
export interface Logger {
  emit<E extends EventName>(event: E, fields: Events[E]): void;
}
export interface OwnedLogger extends Logger { close(): Promise<void> }

export type LoggerSpec =
  | { type: "file" } | { type: "stderr" } | { type: "jsonl" }
  | { type: "otlp"; endpoint: string };

export function createLogger(
  spec: LoggerSpec,
  options: { stateDir: string; project: string; stderr: TextStream },
): OwnedLogger;
```

- `Events` maps the name of each event to the object of its fields. A field
  is a string, a number, a boolean, or `null`. The compiler refuses an event
  name that is not in the map and a field that the event does not have.
- `EVENTS` has one row for each event: its `level` and its `metrics`. The
  type of `EVENTS` makes the compiler refuse an event with no row.
- The level is `info`, `warn`, `error`, or `metric`. An event with the level
  `metric` writes no line. It only adds to its metrics.
- The component of an event is the first part of its name.
- `emit` does not throw.
- `nullLogger` and `memoryLogger()` of `factory/src/logger/index.ts` are for
  tests. `memoryLogger()` keeps each emitted event in `records`.

### The key of `factory.yaml`

```yaml
logger:
  type: file          # file | stderr | jsonl | otlp. The default is file.
  endpoint: http://127.0.0.1:4318   # only for otlp, and required for otlp
```

The key has no `path`, no `level`, and no `headers`. No stated need uses one.
[project-config.md](project-config.md) has the rules of each key.

### The four logger types

| `logger.type` | Where it writes | Format | Who reads it |
| --- | --- | --- | --- |
| `file` | `factory.log` in the state directory, with the mode 0600 | `<ISO time> <level> <event> key=value ...` | A human with `tail` and `grep`. It is the default. |
| `stderr` | The standard error | The same text format | A service manager or a container that collects the standard error |
| `jsonl` | `factory.log.jsonl` in the state directory, with the mode 0600 | One JSON object for each line | An agent or `jq`. The form agrees with `events.jsonl` of Factory Storage. |
| `otlp` | `POST <endpoint>/v1/logs` and `POST <endpoint>/v1/metrics` | OTLP over HTTP with JSON | An OpenTelemetry collector. Claude Code and Codex also export OTLP, so one collector can hold the three ([agent-runner-logging.md](../references/agent-runner-logging.md)). |

### Events of the factory server

| Event | Level | Fields | Emitted by |
| --- | --- | --- | --- |
| `factory.started` | info | `pid`, `project`, `logger`, `url` | `main.ts`, after the API Server listens |
| `factory.stopped` | info | `pid`, `durationMs` | `main.ts`, at the end of the stop |
| `factory.stop.failed` | error | `error` | `main.ts` |
| `loop.changed` | info | `action` (`start`, `stop`, `pause`, or `resume`) | Orchestrator |
| `loop.beat` | metric | `state`, `outcome`, `durationMs` | Orchestrator, for each beat |
| `loop.beat.failed` | warn | `error` | Orchestrator |
| `task.claimed` | info | `task`, `freeSlots` | Task driver |
| `task.blocked` | info | `task`, `reason` | Task driver, when the reason of a waiting task changes |
| `task.claim.failed` | warn | `task`, `error` | Task driver |
| `task.launch.failed` | warn | `task`, `reason`, `error`, `retries` | Task driver |
| `task.retry.scheduled` | info | `task`, `reason`, `retries`, `nextAttempt` | Task driver, after a launch or a session that failed |
| `task.retry.started` | info | `task`, `retries` | Task driver, when the retry is due |
| `task.closed` | info | `task`, `status`, `reason` | Task driver, when the task is not a live task any more |
| `task.failed` | error | `task`, `error` | Task driver, when it moves the task to `needsInput` |
| `task.check.failed` | warn | `task`, `error` | Task driver, when a step for one task throws |
| `task.lost` | warn | `task` | Task driver, when the tracker does not have a live task |
| `tracker.read.failed` | warn | `error` | Task driver, when it cannot read the `ready` tasks |
| `tracker.file.skipped` | warn | `file`, `error` | File tracker, for each task file that is not valid |
| `schedule.started` | info | `job` | Task driver, when the session of a scheduled job starts |
| `schedule.failed` | warn | `job`, `error` | Task driver, when a scheduled job does not start or its session ends with an error |
| `api.listening` | info | `url` | API Server |
| `api.request` | metric | `route`, `status`, `durationMs` | API Server, for each request |
| `api.command` | info | `action` | API Server, for `start`, `stop`, `pause`, and `resume` |
| `api.request.refused` | warn | `route`, `status`, `kind` | API Server, for each request that it refuses |
| `api.request.failed` | error | `route`, `error` | API Server, for each answer with the status 500 |
| `tools.call.failed` | error | `tool`, `task`, `job`, `error` | Tracker tool server |

### Events of the workspace

`task` is the key that the task driver gives to `prepare`: the task id, or
`schedule-<name>` for a scheduled job.

| Event | Level | Fields | Emitted by |
| --- | --- | --- | --- |
| `workspace.created` | info | `task`, `workspace`, `type`, `branch`, `durationMs` | Workspace environment, in `prepare` |
| `workspace.reused` | info | `task`, `workspace`, `type` | Workspace environment, in `prepare` |
| `workspace.create.failed` | error | `task`, `type`, `error`, `durationMs` | Workspace environment, in `prepare` |
| `workspace.command.finished` | info | `task`, `workspace`, `name` (`health` or `setup`), `exitCode`, `durationMs` | Task driver |
| `workspace.command.failed` | error | `task`, `workspace`, `name`, `exitCode`, `signal`, `outputTail`, `durationMs` | Task driver |
| `workspace.files.copied` | info | `task`, `workspace`, `blueprints`, `agents`, `skills`, `durationMs` | Claude adapter, when `workspaceFiles` has an entry |
| `workspace.files.copy.failed` | error | `task`, `workspace`, `error` | Claude adapter |
| `workspace.removed` | info | `workspace`, `type`, `durationMs` | Workspace environment, in `teardown` |
| `workspace.remove.failed` | warn | `task`, `workspace`, `error` | Task driver |
| `workspace.devbox.warning` | warn | `workspace`, `message` | Devbox environment |

### Events of the agent harness

`task` is the task id, or the name of a scheduled job. An `agent.` event is
for a subagent. The start and the end of the lead agent are `session.started`
and `session.ended`.

The `outcome` of `session.ended` is `stopped` when Factory stopped the
session: the factory process stops, a human moved the task, or the tracker
does not have the task. Its `error` then has the reason of the stop. The
outcome `errored` is for a session that failed with no stop, or whose lead
agent failed before the stop. The first `agentFinished` or `agentErrored` of
the lead agent decides the `outcome` and the `error`.

| Event | Level | Fields | Emitted by |
| --- | --- | --- | --- |
| `session.started` | info | `task`, `session`, `workspace`, `harness`, `model`, `durationMs` | Task driver |
| `session.start.failed` | error | `task`, `harness`, `reason`, `error` | Task driver |
| `session.turn.completed` | info | `task`, `session`, `harness`, `model`, `stopReason`, `tokensIn`, `tokensOut`, `costUsd`, `durationMs` | Task driver |
| `session.ended` | info | `task`, `session`, `harness`, `outcome` (`finished`, `errored`, or `stopped`), `error`, `turns`, `tokensIn`, `tokensOut`, `costUsd`, `durationMs` | Task driver |
| `session.stop.failed` | warn | `task`, `session`, `error` | Task driver |
| `agent.started` | info | `task`, `session`, `agent` | Task driver |
| `agent.finished` | info | `task`, `session`, `agent` | Task driver |
| `agent.errored` | warn | `task`, `session`, `agent`, `error` | Task driver |
| `harness.exited` | info | `task`, `session`, `harness`, `exitCode`, `signal`, `exit` (`ok`, `error`, or `signal`) | Harness adapter, when the harness program ends |
| `harness.stderr` | warn | `task`, `session`, `harness`, `line` | Harness adapter, for each line of the error output of the harness program |
| `harness.stderr.lost` | warn | `task`, `session`, `harness`, `error` | Harness adapter |
| `harness.request.unserved` | warn | `task`, `method` | Codex adapter |
| `harness.cleanup.failed` | warn | `task`, `session`, `error` | Claude adapter |

### Metrics

Each metric is cumulative since the start of the factory process. A
`counter` is a sum that only grows. A `duration` has a count, a sum, a
minimum, and a maximum.

| Metric | Kind | Unit | Attributes | From event |
| --- | --- | --- | --- | --- |
| `factory.loop.beats` | counter | 1 | `state`, `outcome` | `loop.beat` |
| `factory.loop.beat.duration` | duration | ms | none | `loop.beat` |
| `factory.tasks.claimed` | counter | 1 | none | `task.claimed` |
| `factory.tasks.closed` | counter | 1 | `status` | `task.closed` |
| `factory.tasks.launch.failures` | counter | 1 | `reason` | `task.launch.failed` |
| `factory.tasks.retries` | counter | 1 | `reason` | `task.retry.scheduled` |
| `factory.schedule.runs` | counter | 1 | `outcome` | `schedule.started`, `schedule.failed` |
| `factory.api.requests` | counter | 1 | `route`, `status` | `api.request` |
| `factory.api.request.duration` | duration | ms | `route` | `api.request` |
| `factory.workspace.created` | counter | 1 | `type` | `workspace.created` |
| `factory.workspace.create.duration` | duration | ms | `type` | `workspace.created` |
| `factory.workspace.command.duration` | duration | ms | `name` | `workspace.command.finished` |
| `factory.workspace.commands.failed` | counter | 1 | `name` | `workspace.command.failed` |
| `factory.workspace.files.copy.duration` | duration | ms | none | `workspace.files.copied` |
| `factory.workspace.removed` | counter | 1 | `type` | `workspace.removed` |
| `factory.workspace.remove.failures` | counter | 1 | none | `workspace.remove.failed` |
| `factory.sessions.started` | counter | 1 | `harness`, `model` | `session.started` |
| `factory.sessions.ended` | counter | 1 | `harness`, `outcome` | `session.ended` |
| `factory.session.duration` | duration | ms | `harness` | `session.ended` |
| `factory.turns` | counter | 1 | `harness`, `stopReason` | `session.turn.completed` |
| `factory.tokens.input` | counter | token | `harness`, `model` | `session.turn.completed` |
| `factory.tokens.output` | counter | token | `harness`, `model` | `session.turn.completed` |
| `factory.cost.usd` | counter | USD | `harness`, `model` | `session.turn.completed` |
| `factory.agents.started` | counter | 1 | none | `agent.started` |
| `factory.agents.errored` | counter | 1 | none | `agent.errored` |
| `factory.harness.exits` | counter | 1 | `harness`, `exit` | `harness.exited` |

`factory/src/logger/events.test.ts` compares the tables of this section with
`EVENTS`: each event with its level, and each metric with its kind, its
unit, its attributes, and its events.

The same test file fails when no test file of a component has the name of
an event. The name in a test file does not prove an assertion. A new event
gets one assertion on its fields for each place that emits it, in the test
file of that component.

## Behaviour

### The records

The logger adds the time, the level, and the component to each event. A text
line of the event `task.claimed`:

```text
2026-12-02T05:48:08.693Z info task.claimed task=FAC-1 freeSlots=2
```

A text value with a space, a quote, `=`, `,`, or a brace is a JSON string. A
field with the value `null` is not in a text line. The same event as a JSON
line:

```json
{"time":"2026-12-02T05:48:08.693Z","level":"info","component":"task","event":"task.claimed","task":"FAC-1","freeSlots":2}
```

### When the metrics leave

Each 60 seconds, the logger gives the sink the metrics when one value
changed. At `close` it gives them one more time. A text sink writes one line
with the level `metric` and the event `metrics`. A counter is
`name{attribute=value}=number`. A duration is the four pairs `name.count`,
`name.sum`, `name.min`, and `name.max`. The JSON sink writes one object with
`"event":"metrics"` and the list `metrics`. The `otlp` sink keeps the log
records in memory and posts them together with the metrics, at each interval
and at `close`. It sends a counter as a cumulative monotonic sum and a
duration as a cumulative histogram with a count, a sum, a minimum, and a
maximum. It sends the project as the resource attribute `factory.project`
and the name `factory` as `service.name`. A post has an answer limit of 10
seconds, so that `close` ends when the collector does not answer. A post
that fails loses its records.

### Rules

- A line carries `task`, `session`, and `workspace` when the component has
  them.
- A metric attribute never carries a task, a session, or a workspace. The
  attributes are `harness`, `model`, `type`, `status`, `outcome`, `reason`,
  `route`, `name`, `state`, `stopReason`, and `exit`. Each has a small set
  of values.
- `route` is the method and the path of the route as the API Server
  declares it, for example `GET /api/v1/tasks/:taskId/feed`. It is `none`
  for a request that the API Server refuses before it finds a route.
- Each component emits a failure one time. The task driver emits the
  consequence for the task: a retry, or `needsInput`.
- `logger.endpoint` holds no credential. `factory run` prints the endpoint
  as the place of the log, so `loadConfig` refuses an endpoint with a user
  or a password, and its error does not print the value. For each key, an
  error of `loadConfig` prints no value that looks like a URL with a user or
  a password, also when the value is not a valid URL.
- No record holds the token of the API Server, the token of a tracker tool
  session, or `CODER_API_TOKEN`. The devbox environment removes the Coder
  token from each message before it emits.
- A sink that fails does not stop the factory process. The logger writes
  one line to the standard error when the sink fails, and one when it works
  again. The records between the two lines are lost.
- `stderr` together with a UI on a terminal fails at the start when the
  standard error is that terminal. The rule applies to `factory run` in a
  terminal and to `factory tracker`. The message tells the human to
  redirect the standard error or to use `file`.
- No file below `factory/src/` calls `console`, except `main.ts`, the UIs,
  and the tests. `./dev check:leftovers` proves it.

### The lines of `main.ts`

`factory run` with no UI writes two lines to the standard error for each
logger type: one when the factory process runs, and one when it stops. A
command error also goes to the standard error. They are the answer of the
command to the human who started it, not log records.

`factory tracker` and `factory mcp` build the logger of the project for the
file tracker, which emits `tracker.file.skipped`.

## Alternatives

| Option | Why not |
| --- | --- |
| `logger.info("text", fields)` with free text | Each call site invents a name. No table lists what the process can write, so the design doc, the debug skill, and `./dev demo:logs` have nothing to read. |
| A second interface for metrics, `metrics.count(name)` | Each call site needs two calls, and a line and its metric can disagree. |
| The OpenTelemetry SDK for the `otlp` type | About ten packages for two POST calls. The sink writes the OTLP JSON by hand, and a real collector accepts it. |
| JSON on the standard error, or a list of sinks | No stated need uses one. A deployment that wants both runs a collector. |
| A scalar key, `logger: file` | It has no place for `endpoint`. A map with `type` mirrors `workspace.type` and `harness.type`. |
| `stderr` as the default when the command has no terminal | Two rules for one key. With one default, a start with no key behaves the same with and without a terminal. |
| A silent switch to `file` when `stderr` meets the factory UI | The human asked for the standard error and gets a file with no message. |
| A level filter, a `path` key, a `headers` key, a gauge | No stated need uses one. |

## Open questions

- **Rotation.** Nothing rotates `factory.log` or `factory.log.jsonl`. Each
  file grows for the life of the project.
- **The OTLP settings of the harness.** Factory does not pass
  `logger.endpoint` to Claude Code as `OTEL_*` variables or to Codex as
  `[otel]` keys. A human sets them in the environment of the factory
  process.
- **Authentication of the `otlp` endpoint.** The key has no headers, and
  `loadConfig` refuses an `endpoint` with a user or a password. A collector
  on the same machine adds the credential.
- **A session with no count.** A session that a stop ends has no
  `session.turn.completed`, so the token metrics miss it
  ([storage.md](storage.md)).
