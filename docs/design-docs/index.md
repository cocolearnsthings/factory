# Design docs

One doc for each component of the system, plus the testing doc. Each doc
states the decision that holds now. The component map, the repository
layout, and the invariants are in [ARCHITECTURE.md](../../ARCHITECTURE.md).

## Docs

| Doc | Subject |
| --- | --- |
| [tracker.md](tracker.md) | `Task`, the six statuses, who makes each status move, `TrackerClient`, the task file, the tracker tools of the agent |
| [server.md](server.md) | The factory process: the polling loop of the Orchestrator, the task driver, the scheduled jobs, `ProjectServer` and its HTTP routes |
| [agent-runner.md](agent-runner.md) | Workspace, harness, and agent spec. The worktree and devbox workspaces, the `claude` and `codex` harnesses, `AgentSession` and `AgentEvent` |
| [project-config.md](project-config.md) | `factory.yaml`, each key, and the state directory |
| [blueprints.md](blueprints.md) | The four bundled blueprints in `blueprints/`, the format of a blueprint file and of a role file, the key `workspaceFiles` of `factory.yaml`, and the copy of the listed files into each workspace |
| [storage.md](storage.md) | The event DTOs, `TaskHistoryStore`, the two file kinds, the feeds, the token counts |
| [logger.md](logger.md) | `Logger`, the events and the metrics of the factory server, the workspace, and the harness, the four logger types, and the key `logger` of `factory.yaml` |
| [ui.md](ui.md) | The tracker UI, the factory UI, the plugin, and the four commands of the executable |
| [testing.md](testing.md) | The test principles, the test kinds, the one fake, the demo run, and what is not proven |

Each component doc has the same sections, in this order: what the component
does, its interface, its behaviour, the alternatives, and the open
questions.

## Decisions

[Decisions.md](Decisions.md) lists each decision and who took it.

## References

A reference holds facts about an external system or practice.

| File | Question that it answers |
| --- | --- |
| [symphony.md](../references/symphony.md) | What does OpenAI Symphony specify, and what does it leave out? |
| [comparable-orchestrators.md](../references/comparable-orchestrators.md) | How do comparable systems handle feedback, pause, roles, state, and failure? |
| [agent-runner-acp.md](../references/agent-runner-acp.md) | How do Claude Code, Codex, and the Agent Client Protocol start a session and report events? |
| [task-trackers.md](../references/task-trackers.md) | Which APIs do task trackers have, and how does Obsidian show a folder of task files? |
| [coder-workspaces.md](../references/coder-workspaces.md) | How does a program create a Coder devbox, run a command in it, and remove it? |
| [observability.md](../references/observability.md) | Which telemetry models exist, and where do token numbers come from? |
| [agent-runner-logging.md](../references/agent-runner-logging.md) | How do agent runners select a log destination, and which formats, metrics, and fields do they write? |
| [harness-engineering.md](../references/harness-engineering.md) | How does a repository stay usable for agents, and how do its docs stay true? |
| [ui-and-stack.md](../references/ui-and-stack.md) | What do Bun and OpenTUI give, and which other stacks exist? |
