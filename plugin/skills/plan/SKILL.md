---
name: plan
description: Plan work with the human and create the tasks in the tracker of the factory. Use it when the human wants to divide a goal into tasks for the factory.
---

# Plan work for the factory

Divide the goal of the human into tasks. Create each task with the
`factory_create_task` tool of the `factory` MCP server. An agent of the
factory then does each task in its own workspace.

## Steps

1. Read the request of the human. Read the code and the documents that
   the goal changes.
2. Ask the human each question whose answer changes the tasks. Do not
   guess an acceptance criterion.
3. Divide the goal into tasks. One task is one change that one agent can
   complete and validate alone. A task that needs the result of a second
   task names that task in `dependsOn`.
4. Show the human the list: the title, `dependsOn`, and `ready` of each
   task. Wait for the agreement of the human before the first call.
5. Call `factory_create_task` one time for each task. Create a task
   before each task that depends on it, because `dependsOn` needs the id
   that the earlier call gave.
6. After the last call, list each new task with its id, its title, and
   its status. Tell the human what happens next:
   - The factory starts a `ready` task when a slot is free and each task
     of its `dependsOn` is `done`.
   - A `backlog` task waits until a human moves it to `ready`.
     `factory tracker` opens the tracker UI.

## The input of `factory_create_task`

Each argument is necessary.

- `desc`: Markdown. The first line is the title: one line that names the
  result. Then write the goal, the acceptance criteria, and the commands
  that validate the work. The agent gets this text and does not see this
  conversation. Write each fact that the agent needs: the files, the
  constraints, and the decisions of the human.
- `ready`: `false` gives the task the status `backlog`. `true` gives it
  the status `ready`, and the factory can start it at once. Use `false`
  unless the human said that the factory can start the task.
- `dependsOn`: the id of each task that must be `done` first, for example
  `["FAC-12"]`. Give `[]` when no such task exists.

## Rules

- Create only the tasks that the human agreed to.
- If a call fails, give the human the error text as it is, and stop. Do
  not create the remaining tasks. Tell the human which tasks exist.
- You cannot change or delete a task. The human does that in the tracker
  UI.
