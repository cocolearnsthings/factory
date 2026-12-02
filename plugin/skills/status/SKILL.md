---
name: status
description: Report what the factory of the project does now. The report has the live tasks, the retries, the blocked tasks, the count of tasks with each status, and the token totals. Use it when the human asks about the factory, its tasks, or its agents.
---

# Factory status

Report the state of the factory of the project. Use only the tools of the
`factory` MCP server. Do not read the state directory of the factory.

## If the session has no `factory` tools

Call the same tool through `factory mcp` on its standard input and output.
Run this command in the project directory. Put the name of the tool and its
arguments in the third message.

```sh
{ cat <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"shell","version":"0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"factory_status","arguments":{}}}
EOF
sleep 2; } | factory mcp --project .
```

- The output line with `"id":2` is the answer of the tool.
  `result.structuredContent` holds the fields that the steps name. If
  `result.isError` is `true`, the tool failed, and
  `result.content[0].text` is the error text.
- `sleep 2` keeps the standard input open until the answer arrives. The
  server stops when its standard input closes. If the output has no line
  with `"id":2`, use a larger number.

## Steps

1. Call `factory_status`.
2. If the tool fails, give the human the error text as it is, and stop.
   The text names the cause. If the text says "no factory process runs
   for this project", tell the human to start `factory run` in the
   project directory.
3. Report in this order. Omit a group that has no task.
   - Polling loop: `loop`. It is `running`, `paused`, or `stopped`. Only a
     `running` loop starts a task. If it is `paused`, say that
     `factory_resume` continues it.
   - Running: each entry of `live` with the status `running`. Give the id,
     the title, the harness, the model, the turns, the tokens, and the
     last event.
   - Retrying: each entry of `live` with the status `awaitingRetry`. Give
     the id, the title, `retries`, `nextAttempt`, and `error`.
   - Starting or failed: each entry of `live` with the status `claimed` or
     `failed`. Give the id, the title, the status, and `error` if the
     entry has one.
   - Blocked: each entry of `blocked`, with its `reason`.
   - Needs input: the count of `needsInput` in `tasks`, if it is not 0.
     Tell the human that `factory tracker` shows these tasks.
   - Tasks: the count of each status in `tasks`.
   - Tokens: `tokens.in` and `tokens.out`. They are the totals of the
     sessions since the factory process started.

## The statuses of a task

`tasks` counts the tasks of the tracker by status.

| Status | Meaning |
| --- | --- |
| `backlog` | The task waits for a human. The factory does not start it. |
| `ready` | The factory starts the task when a slot is free and each task of its `dependsOn` is `done`. |
| `inProgress` | The factory owns the task. Each entry of `live` is such a task. |
| `needsInput` | The task waits for an answer of a human. An agent asked a question, or each attempt of the factory failed. |
| `done` | The work is complete. |
| `cancelled` | A human stopped the task. |

## The live statuses

Each entry of `live` is a task that the factory works on now.

| Live status | Meaning |
| --- | --- |
| `claimed` | The factory took the task. It prepares the workspace and starts the agent. |
| `running` | The session of an agent runs. |
| `awaitingRetry` | A launch or a session failed. The factory tries again at `nextAttempt`. |
| `failed` | No attempt is left, or a retry cannot help. The factory moves the task to `needsInput` and writes the error as an update of the task. |

## The reasons of a blocked task

| Reason | Meaning |
| --- | --- |
| `slots` | Each slot of the factory has a task. |
| `dependsOn` | A task of its `dependsOn` is not `done`. |
| `workspaceCapacity` | No workspace is free. The task stays `claimed`. |

## Rules

- Report only what the tool gives. Do not estimate a number.
- Give each task by its id, for example `FAC-12`.
- Do not call `factory_pause`, `factory_resume`, or `factory_create_task`
  unless the human asks for that action.
