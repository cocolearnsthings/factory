# Comparable orchestrators

Date of survey: 2026-11-30. All sources were accessed on that date.

## Question

We design a per-project coding-agent orchestrator ("factory") modelled on OpenAI Symphony. A daemon polls a task tracker. It dispatches each eligible task to an agent in an isolated workspace. It retries, reconciles, and reports status. This survey asks how comparable systems answer seven questions: (1) how a human gives feedback to a running or finished task, (2) how a chat-driven planner creates tickets that workers execute, (3) how the system pauses pickup of new tasks, (4) which multi-agent roles work inside one task, (5) where orchestrator state lives, (6) how failures are handled, and (7) how an architecture document stays current after merges.

## Summary

1. Human feedback is asynchronous in every unattended system. The tracker state is the control plane. PR review comments and tracker comments are the payload. The agent reads them at the start of its next run.
2. Symphony has no plan gate, no chat with a running agent, and no pause command. `Human Review` is a non-active state, so no agent runs while a human reviews. `Rework` is a full reset. `Merging` starts a land loop.
3. Five systems have a dedicated "needs your input" state. Symphony does not. It puts blocked work in `Human Review` with a blocker note.
4. Planner and worker separation is a pattern (Symphony, Gas Town, Cursor, Anthropic, Factory, Claude Code Projects). The planner writes tasks with acceptance criteria and blocker links. Workers take only unblocked tasks.
5. Pause exists at three levels: global dispatch pause, per-project pause, and per-task hold. Symphony has only the per-task level (tracker state or label). Two of its ports added a persisted global pause.
6. Inside one task, a single writer plus an independent reviewer with a clean context is the pattern that builders report as working. Parallel writers and deep role hierarchies are the pattern that builders warn against.
7. Symphony keeps scheduler state in memory. All three verified ports added a durable local store for retries, budgets, and pause flags. No surveyed builder reported a workflow engine in a primary source.
8. Failure handling converges on: exponential backoff, silence-based stall kill, a hard cap on attempts, a cost cap for each task, and conflict resolution by the agent at merge time.
9. Doc upkeep is done by a scheduled or merge-triggered agent that opens a PR. It does not write to the main branch directly.
10. Most multi-session products are operator consoles: a human starts each session. Automatic pickup exists in Symphony and its ports, in the Gas Town scheduler, and in trigger-based automations (tracker delegation, OpenHands issue-to-PR, PR Steward).

## Systems surveyed

Verification levels: "clone" means that the repository or documentation was downloaded and read directly. "fetch" means that the primary page was read through a fetch-and-summarize tool.

| Name | Type | URL | Relevance |
| --- | --- | --- | --- |
| OpenAI Symphony | Open-source spec and Elixir reference (clone, commit 2026-09-15) | https://github.com/openai/symphony | The model for the factory. Poll, dispatch, reconcile, retry. |
| Symphony announcement | Builder article, 2026-04-27 (fetch) | https://openai.com/index/open-source-codex-orchestration-symphony/ | Operating experience and reasons for the design. |
| oh-my-symphony | Open-source Python fork, active 2026-11 (fetch) | https://github.com/cskwork/oh-my-symphony | Runs Claude Code. Adds SQLite run registry, verify gates, inbox. |
| Automattic/symphony | Open-source Elixir fork (fetch) | https://github.com/Automattic/symphony | Runs Codex or Claude. Adds persisted pause, per-issue stop, durable run store, reviewer gate. |
| logicalicy/symphony | Open-source TypeScript fork, no adoption (fetch) | https://github.com/logicalicy/symphony | Runs Claude Code CLI on GitHub Projects. Adds cost caps and an operator halt. |
| Gas Town | Open-source orchestrator, v1.2.1 2026-06-06 (clone, commit 2026-11-12) | https://github.com/gastownhall/gastown | Role hierarchy, scheduler pause, merge queue, stall patrols. |
| Beads | Open-source issue tracker for agents, v1.3.4 2026-11-04 (clone) | https://github.com/gastownhall/beads | Task graph with blockers, atomic claim, deferral, duplicate detection. |
| Yegge, "The Shape of Things to Come" | Builder article, 2026-08 (fetch) | https://yegge.ai/essays/the-shape-of-things-to-come/ | Post-mortem of Gas Town and the successor design. |
| Claude Code subagents | Product documentation (fetch) | https://code.claude.com/docs/en/sub-agents | Delegation inside one session. Per-agent model, tools, turn limit. |
| Claude Code agent teams | Product documentation, experimental (fetch) | https://code.claude.com/docs/en/agent-teams | Lead and teammates with a shared task list. |
| Claude Code agent view | Product documentation, research preview (clone of page) | https://code.claude.com/docs/en/agent-view | Local background sessions with a supervisor process. |
| Claude Code cloud sessions | Product documentation (fetch) | https://code.claude.com/docs/en/claude-code-on-the-web | Cloud runs, queued follow-up messages, PR auto-fix. |
| Claude Code Projects | Product documentation, public beta (clone of page) | https://code.claude.com/docs/en/claude-projects | A coordinator conversation that starts and tracks worker sessions. |
| Claude Code dynamic workflows | Product documentation (clone of page) | https://code.claude.com/docs/en/workflows | Scripted fan-out with stall restart and agent caps. |
| Claude Code scheduled tasks | Product documentation (clone of page) | https://code.claude.com/docs/en/routines | Schedule, API, and GitHub-event triggers. |
| Claude PR Steward | Product documentation, public beta (clone of page) | https://code.claude.com/docs/en/pr-steward | Agent that fixes checks, conflicts, and review feedback on a PR. |
| Anthropic: multi-agent research system | Builder article, 2025-06-13 (fetch) | https://www.anthropic.com/engineering/multi-agent-research-system | Cost and fit of multi-agent systems. |
| Anthropic: effective harnesses | Builder article, 2025-11-26 (fetch) | https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents | Initializer agent, feature list, progress file. |
| Anthropic: C compiler with parallel Claudes | Builder article, 2026-02-05 (fetch) | https://www.anthropic.com/engineering/building-c-compiler | Sixteen agents without an orchestrator. |
| Anthropic: harness design | Builder article, 2026-03-24 (fetch) | https://www.anthropic.com/engineering/harness-design-long-running-apps | Planner, generator, evaluator. Cost figures. |
| Anthropic: Managed Agents | Builder article, 2026-04-08 (fetch) | https://www.anthropic.com/engineering/managed-agents | Durable session log outside the harness. |
| Vibe Kanban | Open-source kanban for agents, sunsetting since 2026-04-10 (fetch) | https://github.com/BloopAI/vibe-kanban | Inline diff comments that go to the agent. No automatic pickup. |
| Conductor | Commercial Mac app (fetch) | https://www.conductor.build/docs/ | Workspace for each shippable unit. Review loop in the app. |
| Claude Squad | Open-source terminal app (fetch) | https://github.com/smtg-ai/claude-squad | tmux plus worktrees. Pause by checkout. |
| Sculptor | Open-source desktop app, experimental (fetch) | https://github.com/imbue-ai/sculptor | Parallel agents in isolated copies. Review, then merge. |
| Crystal | Open-source desktop app, deprecated 2026-02 (fetch) | https://github.com/stravu/crystal | Its successor is Nimbalyst. No lessons published. |
| OpenHands | Open-source agent platform (fetch) | https://docs.openhands.dev/llms.txt | Stuck detector, pause API, budgets, issue-to-PR automation. |
| Cursor cloud agents | Product documentation (fetch) | https://cursor.com/docs/cloud-agent | Agents started from editor, web, Slack, Linear, GitHub, API. |
| Cursor: scaling agents | Builder article, 2026-01-14 (fetch) | https://cursor.com/blog/scaling-agents | Planner, worker, judge. What failed first. |
| GitHub Copilot cloud agent and Agent HQ | Product documentation and article, 2025-12-01 (fetch) | https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent | Steering, session logs, Agent Merge. |
| Google Jules | Product documentation (fetch) | https://jules.google/docs/ | Plan approval with a timer. Task limits. |
| Devin | Builder articles and documentation (fetch) | https://cognition.com/blog/devin-can-now-manage-devins | Coordinator session with managed child sessions. |
| Cognition: multi-agents | Builder article, 2026-04-22 (fetch) | https://cognition.com/blog/multi-agents-working | Which multi-agent patterns work in production. |
| Factory Droids | Product documentation (fetch) | https://docs.factory.com/llms.txt | Missions, Workstreams, AutoWiki, delegation from trackers. |
| Amp | Product documentation (fetch) | https://ampcode.com/manual | Remote threads and a coordinating agent. Few details published. |
| Linear agents | Product and developer documentation (fetch) | https://linear.app/developers/agent-interaction | Agent session states, elicitation, stop signal. |
| Jira agents | Product documentation (fetch) | https://support.atlassian.com/jira-software-cloud/docs/collaborate-on-work-items-with-ai-agents/ | Assignment and workflow-transition triggers. |
| OpenAI: harness engineering | Builder article, 2026-02-11 (fetch) | https://openai.com/index/harness-engineering/ | Doc-gardening agent, agent review, merge philosophy. |
| Stripe Minions, part 2 | Builder article, 2026-02-19 (fetch) | https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2 | Bounded CI rounds, deterministic steps, human review. |
| Ramp Inspect | Builder article, date not shown (fetch) | https://builders.ramp.com/post/why-we-built-our-background-agent | Queued follow-ups, SQLite for each session. |
| Mintlify Autopilot | Vendor article, 2026-10-20 (fetch) | https://mintlify.com/blog/autopilot | Merge-triggered documentation PRs. |
| Fowler site: durable execution | Practitioner article, 2026-11-10 (fetch) | https://martinfowler.com/articles/durable-execution-agents.html | Costs of workflow engines. |

Systems that were dropped: other Symphony ports (`symphony-cli`, `markoinla/symphony`, `ivobrett/symphony`, `zack-nova/symphony`) appeared only in search results. Sourcegraph has no verified "agent fleet" product separate from Amp. Devin Bots (reported for 2026-11-17) appeared only in secondary reports.

### Architecture notes for the reference systems

- **Symphony.** One orchestrator process owns an in-memory state (`running`, `claimed`, `retry_attempts`). A tracker adapter supplies issues. A workspace manager gives each issue a directory and runs hooks. An agent runner starts one agent session for each issue and streams events back. Policy lives in a repository file, `WORKFLOW.md`, which the service reloads when the file changes.
- **Gas Town.** A chat agent (Mayor) turns requests into beads and convoys. A scheduler dispatches beads to worker agents (polecats) in git worktrees. Supervisors (Witness, Deacon) patrol for stuck workers. A merge queue agent (Refinery) lands the work. All work state is in Beads on a Dolt SQL server.
- **Claude Code Projects.** One long coordinator conversation routes each message to a new or existing thread. Each thread is a full session in a cloud sandbox on its own branch. An Overview pane groups threads by state. The vendor stores all state.
- **Claude Code agent view.** A supervisor process hosts each background session as its own process. Each session moves into a git worktree before it edits. State is in `~/.claude/daemon/roster.json` and `~/.claude/jobs/<id>/state.json`.
- **Cursor long-running harness.** Planners explore and create tasks. Workers complete tasks and do not coordinate with other workers. A judge decides at the end of each cycle whether to continue.

## Patterns

### 1. Human in the loop

**What Symphony does exactly.** These statements come from `SPEC.md` and the reference `elixir/WORKFLOW.md`.

- The reference workflow sets the active states to `Todo`, `In Progress`, `Merging`, and `Rework`. The terminal states are `Closed`, `Cancelled`, `Canceled`, `Duplicate`, and `Done`. `Human Review` and `Backlog` are in neither list.
- The orchestrator dispatches only issues in active states. It stops a run when the issue state is neither active nor terminal, and it keeps the workspace (SPEC 8.5). It stops a run and removes the workspace when the state is terminal.
- The agent, not the orchestrator, writes to the tracker. The agent moves the issue to `Human Review` when it meets a written completion bar. The bar includes green checks, a linked PR, and no open review comments.
- Inference: No agent runs while an issue is in `Human Review`, because that state is not active.
- A human gives feedback in two places: PR review comments and tracker comments. Then the human moves the issue to `Rework` or `Merging`.
- `Rework` is a full reset. The agent reads the issue and all human comments again. It closes the PR, deletes its workpad comment, makes a new branch from `origin/main`, and starts again.
- An issue in `Todo` that already has a PR starts an incremental feedback loop. The agent does a "PR feedback sweep". It reads top-level PR comments, inline review comments, and review states. Each actionable comment blocks until the agent changes the code or posts a reasoned reply.
- `Merging` starts a `land` skill loop. The agent lands the PR and then moves the issue to `Done`.
- The agent reports through one persistent tracker comment, the "workpad". The workpad holds the plan, acceptance criteria, validation, notes, and confusions.
- There is no plan-approval gate. The agent writes the plan in the workpad and reviews its own plan.
- There are no live permission requests in the reference configuration (`approval_policy: never`). The spec says that an approval request or a user-input request "MUST NOT leave a run stalled indefinitely". The example policy fails the turn. The Elixir implementation marks the issue as "blocked" in memory and shows it on the dashboard.
- There is no channel to chat with a running agent. The announcement says that some work still needs engineers in interactive sessions.
- A human stops a run through the tracker: a terminal state stops and cleans, a non-active state stops and keeps the workspace (SPEC 14.4).
- If the agent is blocked by missing access, it moves the issue to `Human Review` with a blocker brief. There is no separate "blocked" tracker state.

**Catalogue of mechanisms.**

| Mechanism | Timing | Systems that use it |
| --- | --- | --- |
| Tracker state handoff (`Human Review`, `Rework`, `Merging`, lanes) | Asynchronous | Symphony; oh-my-symphony (lanes, "Needs your decision" inbox, "Request changes"); Jira (agent trigger on a workflow transition); Linear (session states) |
| Tracker comment that the agent reads on its next run | Asynchronous | Symphony (all human comments in `Rework`); Linear (`prompted` event for a reply in the session); Jira (@mention in a comment); Cursor (@cursor on an issue) |
| PR review comment | Asynchronous | Symphony (feedback sweep); Claude auto-fix and PR Steward; Copilot Agent Merge; Conductor (inline comment becomes an attachment for the agent); Vibe Kanban; Ramp Inspect; Stripe Minions (human reviews the PR) |
| Plan approval before implementation | Blocking, with a timeout in some systems | Jules (approve, or the plan is approved automatically after a time); Factory Missions (execution starts after approval); Claude Code workflows and plan mode; Claude Code Projects (as a spoken preference) |
| Live permission request | Synchronous | Claude Code (subagent and teammate prompts go to the main session; agent view shows "Needs input"); OpenHands confirmation mode; Factory Workstreams |
| Direct message to a running agent | Synchronous, or queued until the current step ends | Claude Code agent teams, agent view, cloud sessions (`claude -p "<message>" --cloud <id>` queues a message); Copilot steering; Cursor follow-ups; Devin; Ramp Inspect; OpenHands; Gas Town (`gt nudge`, mail) |
| Stop or kill | Synchronous | Symphony (tracker state); Linear stop signal; Claude Code (`claude stop`, Stop button, `@claude stop`); Automattic fork (per-issue Stop that leaves the tracker state unchanged); logicalicy fork (operator halt) |

**Patterns.**

- Unattended systems do not ask for live permission. Symphony uses `approval_policy: never`. Stripe runs agents with full permissions in an isolated machine and no confirmation prompts. Claude Code Projects runs threads in auto mode. The Claude Code documentation lists "Too many permission prompts" as a known friction and says to approve common operations before the run.
- A separate "needs you" bucket is common. Claude Code Projects has "Waiting on you" and "Ready for review". Agent view has "Needs input". Factory Workstreams has "Waiting on you". Linear has `awaitingInput`. oh-my-symphony has "Needs your decision".
- A wait for input can expire. A Claude cloud session counts as inactive while it waits for an approval, and it can expire during the wait. Linear marks a session as unresponsive if the agent does not answer in 10 seconds.
- Two builders queue mid-run messages. Ramp chose to queue follow-ups because that was "easier to manage". Claude cloud sessions queue a message until Claude reads it. Copilot applies steering input while the run continues. Each Copilot steering message costs credits.
- GitHub recommends early steering. Its guidance says that a problem caught five minutes in can save an hour, and that a restart with better direction is often faster than a correction.
- The Devin interactive-planning timer and the `@copilot` PR-comment trigger are UNVERIFIED. The pages that were read did not cover them.

### 2. Chat-driven intake

**Systems that separate "planner creates tickets" from "workers execute tickets".**

- **Symphony.** The announcement says that a task can ask an agent to analyse sources and produce a plan. The agent then creates a tree of tasks with dependencies in the tracker. "Agents only start working on tasks that aren't blocked." In the Elixir Linear adapter, a `Todo` issue with a blocker in a non-terminal state is not dispatchable. The reference workflow tells a worker to file out-of-scope work as a new issue in `Backlog`. The new issue must have a title, a description, acceptance criteria, a `related` link, and a `blockedBy` link when it depends on the current issue. `Backlog` is not an active state, so a human must move the issue to `Todo`.
- **Gas Town.** The human talks to the Mayor. The Mayor breaks the request into beads, groups them in a convoy, and assigns them with `gt sling`. Workers execute.
- **Yegge's successor system.** Crew agents produce designs and beads. Fleet workers consume them. Yegge calls this "the core of a Beads machine". Each implementation bead passes through design, implementation, and review by different models.
- **Beads.** `bd ready` lists tasks with no open blockers. `bd update --claim` claims a task atomically. Dependency types are blocks, related, parent-child, and discovered-from. Each issue has an `acceptance_criteria` field. Hash IDs prevent ID collisions between branches. `bd find-duplicates` and `bd duplicates --merge` exist.
- **Cursor.** Planners explore the code and create tasks. Workers do not coordinate with each other. A flat design without planners failed: agents avoided hard work and made small, safe changes.
- **Anthropic.** An initializer agent writes a full feature list with every item marked as failing. Later agents may change only the `passes` field. In the three-agent harness, the planner stays at product context and high-level technical design. The generator and the evaluator agree on what "done" means before code is written.
- **Factory Missions.** Planning is a conversation. Execution starts only after the human approves the plan. The plan has features and milestones.
- **Claude Code Projects.** The human writes in one conversation. The coordinator starts a thread for each task, or sends a follow-up to the thread that already works in that area. It can show "Suggested threads" and wait.
- **Claude Code agent teams.** The lead creates tasks in a shared list. Tasks can depend on other tasks. Teammates claim only unblocked tasks. A file lock protects the claim. The list lives only for the session.

**What builders report.**

- Granularity. Conductor says to make one workspace for each unit that is reviewed and merged together. The Claude Code agent teams page says that a task that is too small costs more in coordination than it returns, and a task that is too large runs too long without a check. It recommends self-contained units with a clear deliverable. Anthropic reports that an agent with one large goal tried to do too much at once and ran out of context.
- Task independence. In the C compiler project, one large task made every agent hit the same bug and overwrite the fixes of the others. The work had to be split before parallel agents helped.
- Dependency ordering. Blocker links plus a "ready" filter are the common mechanism (Symphony, Beads, Claude Code agent teams). GitHub says to keep dependent tasks sequential. Claude Code reports that a teammate sometimes does not mark a task as completed, which blocks the dependent tasks.
- Acceptance criteria. Symphony treats a `Validation`, `Test Plan`, or `Testing` section in the ticket as non-negotiable. The agent copies it into the workpad and must execute it. Anthropic says that each delegated task needs an objective, an output format, tool guidance, and clear boundaries. Without these, agents duplicate work and leave gaps.
- Duplicates. Only Beads ships a duplicate finder. Claude Code Projects reduces duplicates by routing: related work goes to the existing thread. A Claude scheduled task with a GitHub trigger starts a new session for each event and does not reuse sessions.
- Manager errors. Cognition reports that a manager agent is too prescriptive by default and assumes that child agents share its state.
- Inference: A human promotion step between planner output and worker pickup is the low-risk default. Symphony's reference workflow has it (`Backlog` to `Todo`). Factory and Jules have it as plan approval.

### 3. Pausing

| Level | Mechanism | Does running work continue? | Where the state is stored |
| --- | --- | --- | --- |
| Global | Gas Town `gt scheduler pause` | Dispatch stops. The documentation does not say that running workers stop. | `.runtime/scheduler-state.json`, atomic write, with actor and time |
| Global | Automattic fork Pause and Resume | New dispatch is blocked. | Durable run store. Survives a restart. |
| Global | oh-my-symphony pause flag | Not stated | SQLite run registry. Survives a restart. |
| Global | logicalicy operator halt | Not stated | Filesystem lock. No programmatic clear. |
| Global | Symphony: edit `WORKFLOW.md` | Depends on the edit. Inference: a new required label or a removed active state also stops running work at the next reconciliation. | The repository file. Reloaded without a restart. |
| Project | Gas Town `gt rig park` | Services stop. | Local, ephemeral layer. Lost on cleanup. |
| Project | Gas Town `gt rig dock` | Services stop. | A `status:docked` label on the rig bead. Syncs through git. |
| Project | Claude Code Projects Pause | No. Every thread and the conversation are interrupted. Scheduled tasks do not run. | Vendor server |
| Project | PR Steward repository setting; Copilot per-repository disable | Not stated | Vendor server |
| Task | Symphony: move the issue to `Backlog`, or remove a required label | The run stops. The workspace is kept. | Tracker |
| Task | Beads `bd defer` (to a date or without a date) | Not applicable | Beads database. A deferred parent hides its children from `bd ready`. |
| Task | PR Steward: remove the watching label, comment `@claude stop`, or add a disable marker to the PR description | Stops | GitHub label, comment, or PR text |
| Capacity | Gas Town `scheduler.max_polecats`; Symphony `max_concurrent_agents`; Jules plan limits | Yes | Configuration |

**Patterns.**

- Symphony has no pause command. The spec lists three operator controls: edit `WORKFLOW.md`, change issue states, restart the service (SPEC 14.4).
- The Elixir reference rejects `max_concurrent_agents: 0`. The schema requires a value greater than zero. Concurrency zero is therefore not a pause in the reference.
- Three systems give pause two scopes. Gas Town has park (local, temporary) and dock (shared, permanent). PR Steward has a label for one PR and a setting for the repository. The Automattic fork has a global pause and a per-issue stop.
- Drain and interrupt are different actions. Gas Town and the Automattic fork stop new dispatch. Claude Code Projects interrupts all running work.
- Pause also occurs without an operator. Claude Code workflows and Projects threads pause at a usage limit and continue when the limit resets. PR Steward pauses at its monthly spend limit. The Automattic fork can pause on low disk space.
- Hold state in memory does not survive a restart. Symphony's "blocked" map is cleared by a restart, and the blocked issue becomes a dispatch candidate again. The Elixir README states this.

### 4. Multi-agent roles inside one task

**What works.**

- Independent reviewer with a clean context. Anthropic found that an agent praises its own work and that a separate, sceptical evaluator is easier to tune. Cognition runs a review agent that sees only the diff. It reports two bugs for each PR on average, and about 58% are severe. Yegge gates each task through design, implementation, and review. OpenAI moved most review to agents. The Automattic fork has an optional read-only reviewer that gates the push.
- Planner separate from executor. Anthropic removed the sprint structure for a newer model but kept the planner, because the generator under-scoped the work without it. Cursor, Factory, Devin, and Gas Town all keep a planner role.
- One writer. Cognition says that multi-agent systems work best when one agent writes and the others add intelligence. Claude Code tells teams to give each teammate a different set of files, because teammates are not isolated in worktrees. Symphony runs one agent for each issue.
- A model for each role. Cursor assigns models by role and found one model better for planning. Yegge plans and reviews with one model and implements with another. Claude Code sets a model for each subagent definition and separate models for the Projects coordinator and threads. Gas Town assigns agents to roles to reduce cost.
- Deterministic steps around the agent. Stripe mixes agent steps with code steps (run linters, push). Yegge's rule is "crons watch, models act".

**What builders warn against.**

- Cost. Anthropic measured about 4 times the tokens of chat for one agent and about 15 times for a multi-agent system. Its full three-agent harness cost $200 and 6 hours against $9 and 20 minutes for a solo run. The C compiler project cost almost $20,000. Claude Code says that team token use scales with the number of teammates. Cognition reports an "explosion of costs".
- Locks and shared coordination files. Cursor reports that agents held locks too long or forgot to release them. Twenty agents fell to the throughput of two or three.
- An integrator role. Cursor removed it because it "created more bottlenecks than it solved".
- Supervisor hierarchies. Yegge reports that Gas Town "fell apart at the seams" with a newer model that preferred to adjust the orchestrator itself. He stopped adding named agents because more "overwhelms the fleet". He says that he has "given up on building reusable harnesses".
- Stale assumptions. Anthropic says that every harness component encodes an assumption about what the model cannot do, and that these assumptions go stale. It removed context resets and sprints when newer models did not need them.
- Weak reviewers. Anthropic says that Claude is a poor QA agent out of the box. The evaluator approved flawed work until its prompt was tuned against human judgement.
- Team features in a daemon. Claude Code does not spawn agent-team teammates in non-interactive mode or in Agent SDK sessions. Teammates also do not survive a session resume. Subagents work in both modes.
- Fit for coding. Anthropic said in 2025 that coding has fewer truly parallel tasks than research and is a weaker fit for multi-agent work. Cognition said in 2026 that parallel-writer swarms still lack real adoption.

### 5. Orchestrator state

**Position A: in memory, with the tracker as the source of truth.**

- Symphony states this as a goal: restart recovery "without requiring a persistent database". After a restart, retry timers and running sessions are gone. The service polls the tracker again, removes workspaces of terminal issues, and dispatches eligible work.
- The spec defines no maximum number of retries. Attempt counts live only in memory.
- The C compiler project had no orchestrator state at all. Agents claimed tasks with lock files in git.

**Position B: a durable local store.**

- oh-my-symphony keeps run leases and retry, pause, and budget flags in SQLite (WAL mode). They survive a restart.
- The Automattic fork keeps a "durable run store" with run history, retry backoff, learnings, token totals, and notification dedupe.
- The logicalicy fork keeps budget state in an atomic JSON file and events in append-only NDJSON logs.
- Gas Town keeps all work state in Beads on a Dolt SQL server. Beads removed its SQLite backend. Its FAQ gives the reasons: cell-level merge, native sync, and multiple writers.
- Claude Code agent view keeps a roster file and a state file for each session. The supervisor reconnects to sessions after it restarts.
- Ramp gives each session its own SQLite database.
- Anthropic Managed Agents keeps an append-only session log outside the harness. A new harness calls `wake(sessionId)` and resumes from the last event. The earlier design, with state inside one container, lost the session when the container failed.
- Anthropic's research system resumes from checkpoints because a restart is expensive.

**Position C: a workflow engine.**

- No surveyed coding orchestrator reported a workflow engine in a primary source that was read. Statements that agent teams move to Temporal after reliability problems come from vendor material and are UNVERIFIED.
- The article on the Fowler site lists the costs: replay time grows with the log, code changes must stay compatible with old logs, and retry safety still needs idempotency keys from the application.

**What builders report after operation.**

- All three verified Symphony ports added durable state. They persist the same things: attempts and backoff, budgets and token totals, pause flags, and run history.
- Inference: These are the facts that the tracker cannot hold. Position A loses them on each restart.
- A database has an operating cost. Gas Town now requires a minimum Dolt version and warns that mixed binaries on one store are unsafe. Beads fails on a schema that is newer than the binary. Yegge calls Beads "a bit janky" under load.
- Yegge reports a limit of tracker-as-truth: "You can't usually boot from beads". His system keeps strategy and playbooks in a separate store.

### 6. Failure handling

**Retries and backoff.**

- Symphony retries a failed run after `min(10000 * 2^(attempt - 1), max_retry_backoff_ms)` ms. The default cap is 5 minutes. After a normal exit it checks again after 1 second and continues if the issue is still active. One worker session has at most `max_turns` turns (default 20).
- Bounded attempts are the pattern outside Symphony. Stripe allows two CI rounds and then returns the branch to a human, because more rounds give "diminishing marginal returns". Claude Code workflows restart a stalled agent at most five times. The logicalicy fork adds `max_continuations` and `max_failure_retries`.

**Stall detection.**

- Silence-based. Symphony kills a run with no agent event for `stall_timeout_ms` (default 5 minutes) and queues a retry. Claude Code workflows restart an agent whose output stops. Time in the agent's own tool calls does not count. Gas Town supervisors patrol and classify agents as stalled or zombie.
- Loop-based. OpenHands detects five patterns, for example the same action with the same result four times, or the same error three times. GitHub lists "circular behavior" as a signal to stop. The logicalicy fork has a loop detector.
- A restarted Claude workflow agent starts without the transcript of the stalled attempt. The files that it changed stay changed.

**Cost limits and token budgets.**

- Symphony counts tokens and tracks rate-limit data. It has no cap.
- Caps exist at three scopes. For one task: the logicalicy fork (`max_cost_per_issue_usd`), Claude Code print mode (`--max-budget-usd`, `--max-turns`), PR Steward (spend cap for each PR). For a period: PR Steward monthly limit, Devin budgets and user limits, Cursor spend limit, OpenHands organisation budgets. As a count: Claude Code workflows (1,000 agents for each run, 16 concurrent), Claude Code Projects (500 new threads each day), Jules (daily and concurrent task limits).
- Caps are estimates. Claude Code checks `--max-budget-usd` against a client-side estimate. PR Steward says that spend can pass the cap before it stops.
- A usage limit is a pause, not a failure, in Claude Code Projects and workflows. The run waits and continues after the reset.

**Conflicting changes between parallel tasks.**

- Every system isolates each task in a worktree, a clone, or a virtual machine.
- The agent resolves conflicts at merge time. Symphony's workflow merges `origin/main` before handoff and again in the land loop. Carlini reports frequent conflicts that the agents resolved. PR Steward and Copilot Agent Merge resolve conflicts on the PR.
- Prevention is by partition and by blocker links. Claude Code and GitHub both say to give parallel agents separate files.
- Claude auto-fix does not react to a new conflict, because GitHub sends no event when the base branch moves. The documentation states this.

**Merge queues.**

- Gas Town has a merge queue agent. Workers never push to main. The queue batches merge requests, runs gates, and bisects a failed batch.
- Yegge later replaced bisecting with one large batch and agent diagnosis, because volume grew.
- Symphony has a `Merging` state. The agent that did the work runs the land loop. There is no central queue.
- OpenAI's harness team uses minimal blocking merge gates and short-lived PRs. It says that this would be irresponsible at low throughput.

**Workspace cleanup.**

- Symphony keeps a workspace across runs and after success. It removes the workspace when the issue is terminal: during reconciliation, on a retry refresh, and in a sweep at startup. A `before_remove` hook runs first.
- Agent view deletes a session's worktree with the session and has a troubleshooting entry for a full `.claude/worktrees/` directory. Vibe Kanban cleans orphan and expired workspaces. Gas Town has a long cleanup reference (`docs/CLEANUP.md`). Claude Code agent teams can leave orphan tmux sessions.

### 7. Architecture-document upkeep

- **OpenAI harness team.** The `docs/` directory is the system of record. It holds an architecture document, design documents, and execution plans. `AGENTS.md` is a table of contents of about 100 lines. A recurring "doc-gardening" agent looks for documentation that does not match the code and opens fix-up PRs. Linters and CI jobs check that the documentation is current and cross-linked. One large `AGENTS.md` failed: it went stale quickly and could not be verified mechanically.
- **Factory AutoWiki.** `/install-wiki` adds a CI job that runs on each push to the default branch. The job runs `droid exec --auto high "/wiki"` and regenerates the wiki. The output goes to the Factory app or the GitHub wiki, not to the repository tree. Factory also documents a nightly job that updates docs for recently changed code.
- **Mintlify Autopilot.** An agent reads each merged diff and drafts a documentation update. It opens a PR. "Nothing ships until someone on your team merges." A run that finds nothing to update costs nothing.
- **Claude Code scheduled tasks.** The documentation gives "Docs drift" as an example: a weekly task scans merged PRs and opens update PRs. A GitHub trigger on merged PRs is also available.
- **C compiler project.** One agent role maintained documentation. All agents updated READMEs and progress files.
- **Symphony.** The spec has no documentation step. The announcement says that the team improved its documentation as part of adoption.

**Patterns.**

- The doc agent opens a PR or writes to a separate store. No surveyed system lets it write to the main branch without review.
- Two triggers exist: each merge (Factory, Mintlify) and a schedule (OpenAI, Claude Code example, Factory nightly).
- A no-op result is a designed outcome (Mintlify).
- Mechanical checks complement the agent (OpenAI).
- Inference: A hand-written architecture document needs the PR path. Full regeneration, as in AutoWiki, fits a generated wiki and would overwrite human decisions in a design document.

## Disagreements

| Topic | Position 1 | Position 2 |
| --- | --- | --- |
| Orchestrator state | In memory, tracker as truth: Symphony spec | Durable local store: oh-my-symphony, Automattic fork, logicalicy fork, Gas Town, Anthropic Managed Agents |
| Human review | Required before merge: Symphony, Stripe, Ramp, PR Steward (does not approve or merge) | Optional, agents review agents: OpenAI harness team. Yegge plans to replace human review with many agent review rounds. |
| Rework after review | Full reset on a new branch: Symphony `Rework` | Incremental commits on the same PR: PR Steward, Copilot Agent Merge, Symphony's own `Todo` with PR path |
| Plan gate | Required: Factory Missions. Default with a timer: Jules | None: Symphony, Stripe ("one-shot") |
| Mid-run message | Queue until the step ends: Ramp, Claude cloud sessions | Apply during the run or interrupt: Copilot steering, Claude Agent SDK interrupt, Claude agent teams (Escape) |
| Pause | Drain (stop dispatch only): Gas Town, Automattic fork | Interrupt everything: Claude Code Projects |
| Blocked work | Same state as review, with a note: Symphony | Separate "needs you" state: Claude Code Projects, agent view, Factory, Linear, oh-my-symphony |
| Agent-created tickets | Land in `Backlog` for human promotion: Symphony reference workflow | Dispatched directly: Gas Town Mayor, Claude Code Projects (unless told to propose first) |
| Multi-agent for coding | Avoid parallel writers: Anthropic (2025), Cognition (2025 and 2026) | Use planner, worker, judge at scale: Cursor. Use a role hierarchy: Gas Town (its author later withdrew from it) |
| Merge | Batch and bisect queue: Gas Town | One large batch, roll forward: Yegge (2026). Minimal gates: OpenAI. Land loop for each PR: Symphony |
| Supervision | Agent supervisors watch agents: Gas Town | Timers watch, agents act: Yegge (2026), Symphony (the orchestrator is code) |
| Harness reuse | Publish a spec and let each team build its own: Symphony. Bespoke harness for each application: Yegge | Shared products: Conductor, Claude Code Projects, Factory |

## Recommendations

**1. Human in the loop: default set for the first version.**

- Use tracker states as the control plane: `Backlog`, `Todo`, `In Progress`, `Human Review`, `Rework`, `Merging`, `Done`. Symphony and oh-my-symphony support this.
- Add one state that Symphony does not have: `Needs Input`. The agent moves the issue there with one question or one blocker in the workpad. Claude Code Projects, agent view, Factory, Linear, and oh-my-symphony support the separation.
- Use PR review comments and tracker comments as the feedback payload. The agent does a full sweep at the start of each run. Symphony, PR Steward, and Conductor support this.
- Make incremental rework the default and full reset the explicit choice. Symphony has both paths. PR Steward and Copilot use only the incremental path.
- Allow no live permission requests. Run the agent with pre-approved permissions in an isolated workspace. Map a user-input request to `Needs Input` and end the run. Symphony, Stripe, and Claude Code Projects support this.
- Keep one persistent workpad comment for each issue as the agent's report. Symphony supports this.
- Stop a run through the tracker: a non-active state stops and keeps the workspace, a terminal state stops and cleans. Add a CLI command that does the same for the chat-driven owner. Symphony and the Automattic fork support this.
- Make the plan gate optional for each ticket (a `plan-first` label). The agent writes the plan to the workpad and moves the issue to `Needs Input`. Do not add an automatic approval timer. Jules and Factory support a gate. Symphony and Stripe show that a gate is not necessary for small tickets.
- Do not build chat with a running agent in the first version. Record the session ID so that the owner can resume the session by hand in the workspace. The Symphony announcement supports the need for an interactive path for unclear work.

**2. Chat-driven intake.**

- Let the planner run create tickets in `Backlog`, not in `Todo`. The owner promotes them, or tells the planner in chat to promote them. Symphony's reference workflow, Factory Missions, and Jules support a human step between plan and execution.
- Require these fields on each ticket: goal, acceptance criteria, validation commands, blocker links, and scope limits. Symphony, Beads, and Anthropic's delegation guidance support this.
- Size a ticket as one PR that a human reviews in one sitting. Conductor and the Claude Code agent teams guidance support this.
- Dispatch only tickets whose blockers are all terminal. Symphony and Beads support this.
- Make the planner search open tickets before it creates one, and link new tickets to the planning run. Beads (duplicate finder, discovered-from link) supports this.
- Keep the planner out of implementation detail. Anthropic and Cognition support this.

**3. Pausing.**

- Provide a global drain pause: `pause` stops new dispatch and lets running tasks finish. Gas Town and the Automattic fork support this.
- Provide a separate hard stop that ends running tasks and keeps their workspaces. Claude Code Projects shows that users also need this, but it must be a different command.
- Use tracker state or a `hold` label for a per-task hold. Symphony, Beads, and PR Steward support this.
- Store the global pause in a small durable file with actor, time, and reason. Show it on the status surface. Gas Town supports this.
- Accept `max_concurrent_agents: 0` as a valid drain setting. The Symphony reference rejects zero, and that removes a simple control.
- The factory is per-project, so a project pause and a global pause are the same thing in the first version.

**4. Roles inside one task.**

- Use one implementer for each task. It is the only writer. It may use subagents for research. Cognition, Symphony, and the Claude Code guidance support this.
- Add one reviewer pass with a fresh context before `Human Review`. Give it the diff, the ticket, and the acceptance criteria only. Cap the review rounds at two. Anthropic, Cognition, Yegge, and the Automattic fork support the reviewer. Stripe supports the cap.
- Put the planner in intake, not inside the task. Cursor, Factory, and Anthropic support this.
- Make the model a per-role setting in the workflow file. Cursor, Yegge, and Claude Code support this.
- Do not build lead and worker teams, an integrator role, or agent supervisors. Cursor, Yegge, and Anthropic warn against them. Claude Code agent teams do not run in a headless daemon.
- Review each role when the model changes, and remove each role that adds no value. Anthropic supports this.

**5. Orchestrator state.**

- Keep the tracker as the source of truth for task state and human intent. Symphony supports this.
- Add a small durable local journal (SQLite or append-only files) for the facts that the tracker cannot hold: attempt counts, retry due times, token and cost totals, session IDs, the pause flag, and the reason for `Needs Input`. The three Symphony ports, agent view, and Ramp support this.
- Make the journal disposable. The orchestrator must start correctly from the tracker and the workspaces when the journal is missing. Symphony's recovery design supports this.
- Do not use a workflow engine or a database server in the first version. The Fowler-site article and the Dolt operating notes in Gas Town support this.

**6. Failure handling.**

- Copy Symphony's backoff and silence-based stall timeout.
- Add a maximum attempt count for each ticket. After the limit, move the ticket to `Needs Input` with the last error. Stripe, Claude Code workflows, and the logicalicy fork support this.
- Add a cost cap for each run and a daily cap for the project. Count cost in the journal so that it survives a restart. The logicalicy fork, PR Steward, Claude Code (`--max-budget-usd`), and Devin support this. Treat the cap as an estimate.
- Treat a provider usage limit as a pause of dispatch, not as a failure that consumes attempts. Claude Code Projects and workflows support this.
- Add a simple loop detector later (the same failing command N times). OpenHands supports this.
- Resolve conflicts in the agent: merge the main branch before handoff and again before landing. Symphony, PR Steward, and the C compiler project support this.
- Limit `Merging` to one ticket at a time instead of a merge queue. Symphony's per-state concurrency limit supports this. Gas Town and Yegge show that a queue is needed only at high volume.
- Copy Symphony's cleanup: keep the workspace until the ticket is terminal, sweep at startup, and run a hook before removal.

**7. Architecture-document upkeep.**

- Make "update the affected docs" an acceptance criterion of each ticket. OpenAI's in-repository documentation practice supports this.
- Add a doc-steward task that the factory creates as a normal ticket. Trigger it on a schedule or after N merges, not after each merge. Keep at most one open doc ticket. The agent reads the merged diffs since its last run and opens a PR, or closes the ticket with no change. OpenAI, Mintlify, and the Claude Code "Docs drift" example support this.
- Add a mechanical check in CI: each path and symbol that the architecture document names must exist. OpenAI supports this.
- Do not regenerate the whole document. Factory AutoWiki does this for a generated wiki, which is a different artifact.

## Open questions

1. Which tracker does the factory use? The states above need custom workflow states. Linear, Jira, and GitHub Projects have them. A local file board (oh-my-symphony) or Beads removes the network dependency but needs its own UI.
2. Who promotes planner tickets from `Backlog` to `Todo`: always the owner, or the planner after a spoken approval in chat?
3. Is `Rework` a full reset (Symphony) or an incremental fix? The recommendation is incremental by default. The team must decide how the owner asks for a reset.
4. Is the reviewer pass a second model call inside the worker session (a subagent) or a second dispatch by the orchestrator? The second form is visible in the tracker and costs one more session start.
5. Does the agent merge after approval (Symphony `Merging`), or does the owner merge by hand in the first version?
6. What are the default caps: attempts for each ticket, cost for each run, cost for each day?
7. How does the factory start Claude Code: the CLI in print mode with `--resume`, or the Agent SDK with streaming input? The SDK form allows interrupt and mid-run messages later. The CLI form is what the verified ports use.
8. Does the agent hold the tracker credential, or does the orchestrator execute tracker tools for the agent (Symphony's host-side tool pattern)?
9. Where does the journal live: in the project directory (visible, per-project) or in a user state directory?
10. What triggers the doc-steward: a count of merges, a schedule, or a label on a merged PR?
11. Is a second "needs you" notification channel necessary (desktop notification, chat message), or is the tracker state enough for one owner?

## Sources

All URLs were accessed on 2026-11-30.

Symphony and ports
- https://github.com/openai/symphony (cloned at commit be10a1b, dated 2026-09-15; `SPEC.md`, `elixir/WORKFLOW.md`, `elixir/README.md`, `elixir/lib/symphony_elixir/orchestrator.ex`, `elixir/lib/symphony_elixir/linear/client.ex`, `elixir/lib/symphony_elixir/config/schema.ex`)
- https://openai.com/index/open-source-codex-orchestration-symphony/ (published 2026-04-27)
- https://openai.com/index/harness-engineering/ (published 2026-02-11)
- https://github.com/cskwork/oh-my-symphony
- https://github.com/Automattic/symphony
- https://github.com/logicalicy/symphony

Gas Town and Beads
- https://github.com/gastownhall/gastown (cloned at commit 94cc822, dated 2026-11-12; `README.md`, `CHANGELOG.md`, `docs/design/scheduler.md`, `docs/design/property-layers.md`, `docs/design/dolt-storage.md`, `docs/CLEANUP.md`)
- https://github.com/gastownhall/beads (cloned at commit 3b9e971, dated 2026-11-28; `README.md`, `CHANGELOG.md`, `docs/reference/faq.md`, `docs/reference/json-schema.md`, `plugins/beads/skills/beads/resources/DEPENDENCIES.md`)
- https://yegge.ai/essays/the-shape-of-things-to-come/ (published 2026-08)
- https://simonwillison.net/2026/Aug/4/steve-yegge/ (published 2026-08-04; quotation of the essay above)
- https://steve-yegge.medium.com/gas-town-from-clown-show-to-v1-0-c239d9a407ec (not readable, HTTP 403; not used for any statement)

Claude Code
- https://code.claude.com/docs/llms.txt
- https://code.claude.com/docs/en/agents
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/agent-teams
- https://code.claude.com/docs/en/agent-view
- https://code.claude.com/docs/en/claude-code-on-the-web
- https://code.claude.com/docs/en/claude-projects
- https://code.claude.com/docs/en/workflows
- https://code.claude.com/docs/en/routines
- https://code.claude.com/docs/en/pr-steward
- https://code.claude.com/docs/en/pr-steward-setup
- https://code.claude.com/docs/en/pr-steward-pull-requests
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode
- https://code.claude.com/docs/en/agent-sdk/user-input

Anthropic guidance
- https://www.anthropic.com/engineering/multi-agent-research-system (published 2025-06-13)
- https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents (published 2025-11-26)
- https://www.anthropic.com/engineering/building-c-compiler (published 2026-02-05)
- https://www.anthropic.com/engineering/harness-design-long-running-apps (published 2026-03-24)
- https://www.anthropic.com/engineering/managed-agents (published 2026-04-08)

Session managers
- https://github.com/BloopAI/vibe-kanban
- https://vibekanban.com/blog/shutdown (published 2026-04-10)
- https://www.conductor.build/docs/
- https://www.conductor.build/docs/concepts/workflow
- https://github.com/smtg-ai/claude-squad
- https://github.com/imbue-ai/sculptor
- https://github.com/stravu/crystal

Cloud agents and platforms
- https://docs.openhands.dev/llms.txt
- https://docs.openhands.dev/sdk/guides/agent-stuck-detector.md
- https://docs.openhands.dev/sdk/guides/convo-send-message-while-running.md
- https://cursor.com/docs/cloud-agent
- https://cursor.com/blog/scaling-agents (published 2026-01-14)
- https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent
- https://docs.github.com/en/copilot/concepts/agents/cloud-agent/agent-management
- https://github.blog/ai-and-ml/github-copilot/how-to-orchestrate-agents-using-mission-control/ (published 2025-12-01)
- https://jules.google/docs/
- https://jules.google/docs/review-plan/
- https://jules.google/docs/usage-limits/
- https://cognition.com/blog/devin-can-now-manage-devins (published 2026-03-19)
- https://cognition.com/blog/multi-agents-working (published 2026-04-22)
- https://docs.devin.ai/llms.txt
- https://docs.devin.ai/enterprise/features/usage-policies.md
- https://docs.factory.com/llms.txt
- https://docs.factory.com/missions/overview.md
- https://docs.factory.com/workstreams/steer.md
- https://docs.factory.com/automations/wiki/auto-refresh.md
- https://ampcode.com/manual

Trackers
- https://linear.app/docs/agents-in-linear
- https://linear.app/developers/agent-interaction
- https://linear.app/developers/agent-signals
- https://support.atlassian.com/jira-software-cloud/docs/collaborate-on-work-items-with-ai-agents/

Other builder reports
- https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2 (published 2026-02-19)
- https://builders.ramp.com/post/why-we-built-our-background-agent (publication date not shown)
- https://mintlify.com/blog/autopilot (published 2026-10-20)
- https://martinfowler.com/articles/durable-execution-agents.html (published 2026-11-10)
- https://github.com/github/spec-kit (read, but not used for any statement; the page did not describe the task phase)
