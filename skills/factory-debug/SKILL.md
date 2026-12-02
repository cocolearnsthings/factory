---
name: factory-debug
description: Debug issues with tasks in the factory, workspaces and agent sessions
disable-model-invocation: true
---

# Debug Factory

Find the first event that shows the fault. Read the log of the factory
process before you read code. One log record is one event. Each event has a
name, a level (`info`, `warn`, or `error`), and fields. The first part of the
name is the component: `task`, `workspace`, `session`, `harness`.
`docs/design-docs/logger.md` lists each event, its fields, and each metric.

## Where the log is

The key `logger.type` of `factory.yaml` selects the place. With no `logger`
key, the type is `file`. The state directory is
`~/.local/state/factory/<project>`, or `$XDG_STATE_HOME/factory/<project>`.

| `logger.type` | Place | Form |
| --- | --- | --- |
| `file` | `factory.log` in the state directory | One text line for each event: `<time> <level> <event> key=value ...` |
| `stderr` | The standard error of `factory run`. The service manager or the shell redirect holds it. | The same text line |
| `jsonl` | `factory.log.jsonl` in the state directory | One JSON object for each line, with `time`, `level`, `component`, `event`, and the fields |
| `otlp` | The OpenTelemetry collector at `logger.endpoint`. The exporter of the collector decides the file or the service. | OTLP log records. The attribute `task` holds the task id, and `eventName` holds the event. |

The start line of `factory run` names the place of the log.

## Read the events of one task

Set the state directory and the task id one time:

```sh
STATE=~/.local/state/factory/<project>
TASK=<task id>
```

For `file`, and for `stderr` with the file that holds the standard error:

```sh
grep -E " (task|workspace)=$TASK( |\$)" "$STATE/factory.log"
```

For `jsonl`:

```sh
jq -c --arg task "$TASK" 'select(.task == $task or .workspace == $task)' "$STATE/factory.log.jsonl"
```

To see only the faults, add the level:

```sh
grep -E " (warn|error) " "$STATE/factory.log" | grep "task=$TASK"
jq -c --arg task "$TASK" 'select(.task == $task and (.level == "warn" or .level == "error"))' "$STATE/factory.log.jsonl"
```

A session of a scheduled job has the name of the job in `task`. Its
workspace events have `schedule-<name>`.

The metrics are one record with the event `metrics`. The logger writes it
each 60 seconds when a value changed, and one time at the stop. The last one
has the totals since the start:

```sh
grep " metric metrics " "$STATE/factory.log" | tail -1 | tr ' ' '\n'
jq -c 'select(.event == "metrics") | .metrics[]' "$STATE/factory.log.jsonl" | tail -40
```

## The order of a task that works

A task that Factory completes gives these events in this order. The first
one that is absent names the component to examine.

1. `task.claimed`
2. `workspace.created`, or `workspace.reused` for a retry
3. `workspace.command.finished` with `name=health`, then with `name=setup`
   when `workspace.setupCommand` is set
4. `workspace.files.copied`, when `workspaceFiles` has an entry
5. `session.started`
6. `session.turn.completed`, one for each turn
7. `session.ended` with `outcome=finished`
8. `harness.exited`
9. `task.closed` with `status=done`
10. `workspace.removed`

## The factory server

Read `task.claimed` and `task.closed` of the task first. With no
`task.claimed`, read `task.blocked`, `tracker.read.failed`, and
`loop.changed`. The metric `factory.loop.beats` with `outcome=failed` counts
the beats that failed.

| Symptom | Event that shows it | Read next |
| --- | --- | --- |
| A `ready` task gets no session | `task.blocked` with `reason` | `dependsOn`: a task that it depends on is not `done`. `slots`: each slot has a task. `workspaceCapacity`: no devbox is free. |
| No task gets a session | `loop.changed` with `action=stop` or `action=pause`, or no `factory.started` | The state of the loop in the factory UI, then start the loop |
| Factory does not see a task file | `tracker.file.skipped` with `file` and `error` | Correct the front matter of the file |
| The tracker cannot be read | `tracker.read.failed`, `loop.beat.failed` | The `error` field has the path and the cause |
| The task starts again and again | `task.launch.failed`, then `task.retry.scheduled` with `retries` | The `error` field, then the workspace or the harness section |
| The task went to `needsInput` with no work | `task.failed` | The `error` field holds the last launch error |
| A session stops with no task status | `task.lost`: the tracker does not have the task. `task.check.failed`: a step for the task threw. | The task file in the tracker directory, and the `error` field |
| The UI or the CLI gets an error | `api.request.failed` with `route` and `error`, `api.request.refused` with `kind` | The stack in `error` |
| A tracker tool call of an agent fails | `tools.call.failed` with `tool` and `error` | The stack in `error` |
| A scheduled job does not run | `schedule.failed` with `job` and `error` | `schedule` of `factory.yaml` |

## The workspace

Read `workspace.created` or `workspace.create.failed` of the task first. Then
read the `workspace.command.` events. The metric
`factory.workspace.create.duration` shows a slow creation, and
`factory.workspace.commands.failed` counts the commands that failed for each
`name`.

| Symptom | Event that shows it | Read next |
| --- | --- | --- |
| The worktree or the devbox is not made | `workspace.create.failed` with `error` | The `git` or `coder` command in the error text |
| The setup command fails | `workspace.command.failed` with `name=setup`, `exitCode`, and `outputTail` | `outputTail` holds the end of the output of the command |
| The workspace is not usable | `workspace.command.failed` with `name=health` | `outputTail`, then the repository of the workspace |
| The setup command is slow | `workspace.command.finished` with a large `durationMs` | The command in `workspace.setupCommand` |
| The agent does not have its blueprints or skills | `workspace.files.copy.failed` with `error` | The paths in `workspaceFiles` of `factory.yaml` |
| A workspace stays after the task is `done` | `workspace.remove.failed` with `error` | Remove the worktree by hand with `git worktree remove` |
| The devbox pool cannot make a devbox | `workspace.devbox.warning` with `message` | The Coder deployment and `CODER_API_TOKEN` |

## The harness

Read `session.started` or `session.start.failed` of the task first. Then
read `session.ended`: `outcome` and `error` say how the session ended. Then
read `harness.exited` and `harness.stderr`. The metrics `factory.tokens.input`,
`factory.tokens.output`, and `factory.cost.usd` have the totals for each
harness and model.

| Symptom | Event that shows it | Read next |
| --- | --- | --- |
| The harness program does not start | `session.start.failed` with `reason=harnessMissing` | Install the program of `harness.command`, or correct the key |
| The session does not start | `session.start.failed` with `reason=failed` and `error` | `harness.stderr` of the same task |
| The harness program ends during the session | `harness.exited` with `exit=error` or `exit=signal`, then `session.ended` with `outcome=errored` | `harness.stderr` has each line of its error output |
| The session ends with an error | `session.ended` with `outcome=errored` and `error` | `session.turn.completed` with `stopReason`: `maxTurns`, `budgetExhausted`, or `failed` |
| Factory stopped the session | `session.ended` with `outcome=stopped` | `error` has the reason: the factory process stopped, or the task left the project |
| A session uses too many tokens | `session.turn.completed` with `tokensIn`, `tokensOut`, and `costUsd` for each turn | `session.ended` has the totals |
| A subagent fails | `agent.errored` with `agent` and `error` | The transcript of the harness |
| Factory cannot stop a session | `session.stop.failed` with `error` | The process list for the session id |
| The token file of a tool server stays | `harness.cleanup.failed` | Remove the directory that the `error` field names |
| Codex sends a request that Factory does not serve | `harness.request.unserved` with `method` | The Codex version |

The log has no text of an agent and no tool call. For those, read the
transcript of the harness. Claude Code keeps it in `~/.claude/projects/`, in
a directory with the name of the worktree path. The stored events of a task
are in `tasks/<task id>.jsonl` in the state directory.
