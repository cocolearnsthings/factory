# OpenAI Symphony: contracts, state machines, and fit

## Question

We design our own agent-orchestration "factory" on the model of OpenAI Symphony.
What does Symphony promise, how does it keep each promise, and what does it leave
out? This document extracts the component list, the orchestrator state machine,
the `WORKFLOW.md` schema, the tracker contract, the workspace lifecycle, the
agent-runner contract, the status surface, the human-steering model, the stated
non-goals, and the reason for the implementation language. It then compares
Symphony with our eight requirements and recommends what to copy, change, and
drop.

## Summary

1. Symphony is a specification (`SPEC.md`, "Draft v1") plus one Elixir reference implementation. One daemon reads one `WORKFLOW.md`, polls one tracker scope, and runs one Codex session for each issue in an isolated directory.
2. The orchestrator is one in-memory authority. Its claim states are `Unclaimed`, `Claimed`, `Running`, `RetryQueued`, `Released`. It has no database. A restart recovers from the tracker and the filesystem.
3. The tracker contract is two reads: `fetch_issues_by_states` and `fetch_issues_by_ids`. Tracker writes go through adapter-owned agent tools, not through the orchestrator.
4. `WORKFLOW.md` is YAML front matter (`tracker`, `polling`, `workspace`, `hooks`, `agent`, `codex`) plus one Liquid prompt body. It reloads without a restart.
5. The runner is specific to the Codex app-server (JSON-RPC on stdio: `initialize`, `thread/start`, `turn/start`). It has one prompt, one agent for each issue, and no role or model field.
6. Structured logs are required. The status surface is optional: a snapshot, `GET /api/v1/state`, `GET /api/v1/<issue_identifier>`, `POST /api/v1/refresh`, a terminal dashboard, and a LiveView page.
7. Humans steer through tracker states and `WORKFLOW.md` edits. Symphony has no pause switch, no retry cap, no persisted metrics, and no channel to answer an agent question.
8. Fit: requirements 1 and 3 are covered. Requirements 2, 4, 5, 6, 7, and 8 are partly covered. The pause part of requirement 8 is not covered.
9. Copy the claim state machine, the two-read tracker kernel, the workspace safety rules, the retry constants, and the snapshot shape. Change the runner, the config, and the metrics.

## Findings

### 1. Sources and versions

- Repository `openai/symphony`, HEAD `be10a1b79df723d6d7612b5651c8522704dafb2e`, commit date 2026-09-15. The Elixir application version is `0.0.3` (`elixir/mix.exs`).
- `SPEC.md` has 2312 lines. Its status line is "Draft v1 (language-agnostic)".
- The reference implementation states that it "may be a superset of the spec" and "must not conflict with the spec" (`elixir/AGENTS.md`).
- The root `README.md` calls Symphony "a low-key engineering preview for testing in trusted environments". The Elixir `README.md` calls the implementation "prototype software intended for evaluation only".
- Article: see section 12 for the verification limits.

### 2. Components

Source: `SPEC.md:71-150`. The module column comes from `elixir/lib/`.

| Component | Responsibility | Inputs | Outputs | State that it owns | Module |
| --- | --- | --- | --- | --- | --- |
| `Workflow Loader` | Reads `WORKFLOW.md`. Splits YAML front matter from the prompt body. | File path | `{config, prompt_template}` | Last known good workflow and a file stamp | `workflow.ex`, `workflow_store.ex` |
| `Config Layer` | Gives typed getters. Applies defaults and `$VAR` indirection. Validates before dispatch. | Raw front matter map, environment | Typed settings | None (derived) | `config.ex`, `config/schema.ex` |
| `Issue Tracker Adapter` | Fetches candidates by state. Refreshes issues by ID. Normalizes payloads. Can expose provider-native agent tools. | Tracker settings, state names, issue IDs | Normalized `Issue` list, or an adapter error | None | `tracker.ex`, `<provider>/adapter.ex`, `<provider>/client.ex` |
| `Orchestrator` | Owns the poll tick and the runtime state. Decides dispatch, retry, stop, and release. Tracks session metrics. | Ticks, worker exits, agent events, retry timers | Worker spawns, worker kills, workspace cleanup, snapshot | `running`, `claimed`, `retry_attempts`, `completed`, `codex_totals`, `codex_rate_limits` | `orchestrator.ex` |
| `Workspace Manager` | Maps an issue identifier to a path. Creates the directory. Runs hooks. Removes workspaces of terminal issues. | `issue.identifier`, hooks config | Workspace path, `created_now` | Directories under `workspace.root` | `workspace.ex`, `path_safety.ex` |
| `Agent Runner` | Creates the workspace. Builds the prompt. Starts the app-server client. Streams agent events to the orchestrator. | `Issue`, `attempt`, worker host | Event messages, normal or abnormal exit | One live session for the lifetime of the worker | `agent_runner.ex`, `codex/app_server.ex`, `prompt_builder.ex` |
| `Status Surface` (OPTIONAL) | Shows runtime status to a human. | Orchestrator snapshot | Terminal frame, HTML, JSON | Token samples for a throughput figure | `status_dashboard.ex`, `symphony_elixir_web/*` |
| `Logging` | Writes structured logs to one or more sinks. | Log calls | Log lines | Rotating log file | `log_file.ex` |

The specification also names six layers (`SPEC.md:118-141`): `Policy Layer`, `Configuration Layer`, `Coordination Layer`, `Execution Layer`, `Integration Layer`, `Observability Layer`.

Important boundary (`SPEC.md:36-44`): "Symphony is a scheduler/runner and tracker reader." The coding agent does ticket writes through tools.

### 3. Domain model

Source: `SPEC.md:152-316`.

`Issue` fields: `id`, `native_ref`, `identifier`, `title`, `description`, `priority`, `state`, `branch_name`, `url`, `assignee_id`, `labels`, `blocked_by` (each ref has `id`, `identifier`, `state`), `dispatchable`, `created_at`, `updated_at`.

- `id` is an opaque dispatch identity. The orchestrator uses it as the map key.
- `identifier` is the human key (example `ABC-123`). It names the workspace and the API route. It must be unique in the tracker scope.
- `dispatchable` is REQUIRED. The adapter derives it from provider rules (assignment, blockers, board membership).
- `native_ref` is opaque, non-secret data for provider-native tools.

Orchestrator runtime state (`SPEC.md:280-293`): `poll_interval_ms`, `max_concurrent_agents`, `running` (map `issue_id -> running entry`), `claimed` (set), `retry_attempts` (map `issue_id -> RetryEntry`), `completed` (set, "bookkeeping only, not dispatch gating"), `codex_totals`, `codex_rate_limits`.

`RetryEntry` fields: `issue_id`, `identifier`, `attempt` (1-based), `due_at_ms`, `timer_handle`, `error`.

Live session fields: `session_id` (`<thread_id>-<turn_id>`), `thread_id`, `turn_id`, `codex_app_server_pid`, `last_codex_event`, `last_codex_timestamp`, `last_codex_message`, `codex_input_tokens`, `codex_output_tokens`, `codex_total_tokens`, `last_reported_input_tokens`, `last_reported_output_tokens`, `last_reported_total_tokens`, `turn_count`.

Normalization rules (`SPEC.md:295-316`):

- Issue state: compare after `trim` and `lowercase`. Keep the provider spelling in `state`.
- Labels: trimmed, lowercased, blanks dropped.
- Workspace key: replace each character not in `[A-Za-z0-9._-]` with `_`. If the replacement changes the identifier, append a hash of the original identifier with at least 64 bits. The implementation appends `--` and the first 16 hex characters of SHA-256 (`workspace.ex:266-287`).

### 4. Orchestrator state machine

#### 4.1 Claim states for one issue

Sources: `SPEC.md:635-731`, `SPEC.md:733-849`, `SPEC.md:1799-2047`, `orchestrator.ex`.

| State | Event | Next state | Side effect |
| --- | --- | --- | --- |
| `Unclaimed` | Poll tick. Issue is eligible. Global, per-state, and per-host slots are free. | `Running` (also in `claimed`) | Spawn the worker. Add the entry to `running`. Add the ID to `claimed`. Remove the ID from `retry_attempts`. |
| `Unclaimed` | Worker spawn fails. | `RetryQueued` | Schedule a retry with the error `failed to spawn agent`. |
| `Running` | Agent update event. | `Running` | Update the live session fields, the token counters, and the rate limits. |
| `Running` | Reconciliation: tracker state is active and the issue is routable. | `Running` | Replace the issue snapshot in the `running` entry. |
| `Running` | Reconciliation: tracker refresh fails. | `Running` | Log. Keep the worker. Try again on the next tick. |
| `Running` | Worker exits normally. | `RetryQueued` | Remove the `running` entry. Add the runtime seconds to `codex_totals`. Add the ID to `completed`. Schedule a continuation retry: attempt `1`, delay `1000` ms. |
| `Running` | Worker exits abnormally. | `RetryQueued` | Remove the `running` entry. Add the runtime seconds. Schedule a retry with exponential backoff. |
| `Running` | Stall: no agent event for more than `codex.stall_timeout_ms`. | `RetryQueued` | Kill the worker. Keep the workspace. Schedule a retry with backoff. |
| `Running` | Reconciliation: tracker state is terminal. | `Released` | Kill the worker. Run `before_remove`. Delete the workspace. |
| `Running` | Reconciliation: issue is not routable, or the state is neither active nor terminal, or the issue is missing. | `Released` | Kill the worker. Keep the workspace. |
| `RetryQueued` | Timer fires. `fetch_issues_by_ids` fails. | `RetryQueued` | Schedule again with `attempt + 1` and the error `retry poll failed`. |
| `RetryQueued` | Timer fires. The issue is missing. | `Released` | Remove the claim. |
| `RetryQueued` | Timer fires. The issue is terminal. | `Released` | Delete the workspace. Remove the claim. |
| `RetryQueued` | Timer fires. The issue is active and routable. Slots are free. | `Running` | Dispatch with the stored `attempt`. Prefer the previous worker host. |
| `RetryQueued` | Timer fires. The issue is active and routable. No slot is free. | `RetryQueued` | Schedule again with `attempt + 1` and the error `no available orchestrator slots`. |
| `RetryQueued` | Timer fires. The issue is not active or not routable. | `Released` | Remove the claim. |

The reference implementation adds one state that the specification does not have (`orchestrator.ex:659-779`):

| State | Event | Next state | Side effect |
| --- | --- | --- | --- |
| `Running` | The worker exits or stalls, and the last agent event is `turn_input_required` or `approval_required`, or the last message is `mcpServer/elicitation/request`. | `blocked` (still in `claimed`) | Remove the entry from `running` and `retry_attempts`. Store the error, `blocked_at`, and the last event in the `blocked` map. Schedule no retry. |
| `blocked` | Reconciliation: tracker state is still active and the issue is routable. | `blocked` | Replace the issue snapshot. |
| `blocked` | Reconciliation: tracker state is terminal. | `Released` | Delete the workspace. Remove the claim. |
| `blocked` | Reconciliation: issue is not routable, not active, or missing. | `Released` | Remove the claim. |
| `blocked` | Service restart. | `Unclaimed` | The map is in memory only. An active issue becomes a candidate again. |

Eligibility for dispatch (`SPEC.md:754-769`). All of these must be true:

- The issue has `id`, `identifier`, `title`, and `state`.
- The state is in `active_states` and not in `terminal_states`.
- `dispatchable` is `true`.
- The issue has every label in `tracker.required_labels`.
- The issue is not in `running` and not in `claimed`.
- A global slot is free: `available_slots = max(max_concurrent_agents - running_count, 0)`.
- A per-state slot is free: `max_concurrent_agents_by_state[state]`, or the global limit.

`issue_routable(issue)` means: `dispatchable` is true and all `required_labels` match.

Sort order for dispatch: `priority` ascending for `1..4` (other values and null go last), then `created_at` oldest first, then `identifier`.

#### 4.2 Tick sequence

Source: `SPEC.md:733-752`.

1. Reconcile the running issues (stall detection, then tracker state refresh).
2. Run the dispatch preflight validation.
3. Fetch the candidate issues with the active states.
4. Sort the issues.
5. Dispatch the eligible issues while slots remain.
6. Notify the status consumers.

If validation fails, the tick skips dispatch. Reconciliation continues.

Startup: validate the config, remove the workspaces of terminal issues, schedule a tick with delay `0`, then repeat each `polling.interval_ms`.

#### 4.3 Retry and backoff

Source: `SPEC.md:790-817`, `orchestrator.ex:13-14`, `orchestrator.ex:1232-1243`.

- Continuation retry after a clean exit: fixed `1000` ms, attempt `1`.
- Failure retry: `delay = min(10000 * 2^(attempt - 1), agent.max_retry_backoff_ms)`. The default cap is `300000` ms.
- The implementation also caps the exponent at `10`.
- A new retry cancels the old timer for the same issue.
- Symphony has no maximum attempt count. Inference: an issue that stays in an active state is retried or continued without a limit, and it uses tokens until a human changes the tracker state.

#### 4.4 Stall detection

Source: `SPEC.md:819-829`. For each running issue, `elapsed_ms` is the time since `last_codex_timestamp`, or since `started_at` if no event exists. If `elapsed_ms > codex.stall_timeout_ms`, the orchestrator kills the worker and queues a retry. A value `<= 0` disables stall detection.

Three timeouts exist (`SPEC.md:1142-1149`):

| Field | Default | Owner | Meaning |
| --- | --- | --- | --- |
| `codex.read_timeout_ms` | `5000` | Runner | Request and response timeout for startup and sync requests. |
| `codex.turn_timeout_ms` | `3600000` | Runner | Maximum silence while a turn streams. Each output resets it. It is not a total runtime cap. |
| `codex.stall_timeout_ms` | `300000` | Orchestrator | Event inactivity for a running issue. |

#### 4.5 Run attempt phases

Source: `SPEC.md:676-692`. The phases are `PreparingWorkspace`, `BuildingPrompt`, `LaunchingAgentProcess`, `InitializingSession`, `StreamingTurn`, `Finishing`, `Succeeded`, `Failed`, `TimedOut`, `Stalled`, `CanceledByReconciliation`.

The reference implementation does not use these names. It reports the worker exit reason and the last agent event.

#### 4.6 Worker turn loop

Source: `SPEC.md:1932-1993`, `agent_runner.ex:88-140`.

| Step | Action | On failure |
| --- | --- | --- |
| 1 | Create or reuse the workspace. Run `after_create` if the directory is new. | Fail the attempt. |
| 2 | Run `before_run`. | Fail the attempt. |
| 3 | Start the app-server session. | Run `after_run`. Fail the attempt. |
| 4 | Turn 1: send the full rendered prompt. Later turns: send only continuation guidance on the same thread. | Stop the session. Run `after_run`. Fail the attempt. |
| 5 | After a turn completes, call `fetch_issues_by_ids([issue.id])`. | Fail the attempt. |
| 6 | If the issue is missing, not active, or not routable: stop. If `turn_number >= agent.max_turns`: stop. Otherwise go to step 4. | |
| 7 | Stop the session. Run `after_run`. Exit normally. | |

After a normal exit, the orchestrator schedules the `1000` ms continuation retry. If the issue is still active, a new worker starts a new thread with the full prompt and `attempt = 1`.

#### 4.7 Restart recovery

Source: `SPEC.md:1690-1704`. The scheduler state is in memory only. After a restart, no retry timer and no running session survives. The service removes the workspaces of terminal issues, polls the active issues, and dispatches again. Workspaces persist, thus the agent resumes from the files and from the tracker comments.

### 5. `WORKFLOW.md` and config schema

#### 5.1 File contract

Source: `SPEC.md:318-353`.

- Path precedence: the explicit CLI path, then `WORKFLOW.md` in the current working directory.
- If the file starts with `---`, the lines up to the next `---` are YAML front matter. The rest is the prompt body.
- The front matter must decode to a map. The loader trims the prompt body.
- Unknown top-level keys SHOULD be ignored. Extensions MAY add top-level keys.
- Error classes: `missing_workflow_file`, `workflow_parse_error`, `workflow_front_matter_not_a_map`, `template_parse_error`, `template_render_error`.

#### 5.2 Core fields

Sources: `SPEC.md:355-491` and `SPEC.md:605-633` for the specification. `elixir/lib/symphony_elixir/config/schema.ex` for the implementation (line numbers in the last column).

| Field | Type | Default | Notes | `schema.ex` |
| --- | --- | --- | --- | --- |
| `tracker.kind` | string | none, REQUIRED | Selects the adapter. | 51 |
| `tracker.provider` | object | `{}` | Adapter-owned endpoint, scope, and credentials. | 56 |
| `tracker.required_labels` | list of strings | `[]` | An issue must have every label. A blank label matches no issue. | 58 |
| `tracker.active_states` | list of strings | adapter-defined | Linear default in the implementation: `["Todo", "In Progress"]`. | 59, 12 |
| `tracker.terminal_states` | list of strings | adapter-defined | Linear default in the implementation: `["Closed", "Cancelled", "Canceled", "Duplicate", "Done"]`. | 60, 13 |
| `polling.interval_ms` | integer | `30000` | Applies at runtime. | 96 |
| `workspace.root` | path or `$VAR` | `<system-temp>/symphony_workspaces` | `~` expands. A relative path resolves from the directory of `WORKFLOW.md`. | 114 |
| `hooks.after_create` | shell script | null | Runs only for a new directory. A failure aborts workspace creation. | 237 |
| `hooks.before_run` | shell script | null | Runs before each attempt. A failure aborts the attempt. | 238 |
| `hooks.after_run` | shell script | null | Runs after each attempt. A failure is logged and ignored. | 239 |
| `hooks.before_remove` | shell script | null | Runs before deletion. A failure is logged and ignored. | 240 |
| `hooks.timeout_ms` | integer | `60000` | Applies to all hooks. | 241 |
| `agent.max_concurrent_agents` | integer | `10` | Applies at runtime. | 152 |
| `agent.max_turns` | positive integer | `20` | Turns in one worker session. | 153 |
| `agent.max_retry_backoff_ms` | integer | `300000` | Cap for failure backoff. | 154 |
| `agent.max_concurrent_agents_by_state` | map `state -> positive integer` | `{}` | Keys are normalized with `trim` and `lowercase`. | 155 |
| `codex.command` | shell command string | `codex app-server` | Launched with `bash -lc` in the workspace. | 181 |
| `codex.approval_policy` | Codex `AskForApproval` | implementation-defined | Implementation default: `{"reject":{"sandbox_approval":true,"rules":true,"mcp_elicitations":true}}`. | 183-191 |
| `codex.thread_sandbox` | Codex `SandboxMode` | implementation-defined | Implementation default: `workspace-write`. | 193 |
| `codex.turn_sandbox_policy` | Codex `SandboxPolicy` | implementation-defined | Implementation default: `workspaceWrite` with the issue workspace as the only writable root and `networkAccess: false`. | 194, 570-579 |
| `codex.turn_timeout_ms` | integer | `3600000` | | 195 |
| `codex.read_timeout_ms` | integer | `5000` | | 196 |
| `codex.stall_timeout_ms` | integer | `300000` | `<= 0` disables stall detection. | 197 |

#### 5.3 Extension fields

| Field | Type | Default | Source |
| --- | --- | --- | --- |
| `server.port` | integer | none (server off) | `SPEC.md:1470-1486`. `0` asks for an ephemeral port. CLI `--port` overrides it. |
| `server.host` | string | `127.0.0.1` | `schema.ex:281`. Implementation only. |
| `worker.ssh_hosts` | list of strings | `[]` (local) | `SPEC.md:2257-2262`, `schema.ex:131`. |
| `worker.max_concurrent_agents_per_host` | positive integer | none | `SPEC.md:2261`, `schema.ex:132`. |
| `observability.dashboard_enabled` | boolean | `true` | `schema.ex:259`. Implementation only. |
| `observability.refresh_ms` | integer | `1000` | `schema.ex:260`. Implementation only. |
| `observability.render_interval_ms` | integer | `16` | `schema.ex:261`. Implementation only. |
| `tracker.endpoint`, `tracker.api_key`, `tracker.project_slug`, `tracker.assignee` | string | none | `schema.ex:52-55`. Legacy flat aliases for the Linear adapter. |

#### 5.4 Resolution and reload

- Order (`SPEC.md:535-548`): select the path, parse the YAML, apply the defaults, resolve `$VAR_NAME`, coerce and validate.
- Environment variables do not override YAML. A value must reference `$VAR_NAME`, or the adapter must document a fallback.
- Dynamic reload is REQUIRED (`SPEC.md:560-578`). An invalid reload must not crash the service. The service keeps the last known good config and shows an error.
- The implementation does not use a file watcher. `WorkflowStore` polls each `1000` ms and compares `{mtime, size, phash2(content)}` (`workflow_store.ex:13`, `workflow_store.ex:169-176`). The orchestrator also forces a reload before each dispatch cycle.
- Preflight checks (`SPEC.md:597-603`): the file parses, `tracker.kind` is supported, the adapter accepts `tracker.provider`, and `codex.command` is not empty.

#### 5.5 Prompt template

Source: `SPEC.md:493-516`, `prompt_builder.ex`.

- The engine has Liquid semantics. The implementation uses the `solid` library with `strict_variables: true` and `strict_filters: true`.
- Variables: `issue` (all normalized fields) and `attempt` (null on the first run, an integer on a retry or continuation).
- An unknown variable or filter fails the attempt, not the service.
- `attempt` does not tell a continuation from a failure retry. The specification permits an optional `retry_kind` field. The implementation does not supply it.
- If the body is empty, the implementation uses a default prompt with the identifier, the title, and the description (`config.ex:9-21`).

#### 5.6 Example file

`elixir/WORKFLOW.md` has 40 lines of front matter and about 290 lines of prompt. The prompt, not the orchestrator, holds the team process: a status map (`Backlog`, `Todo`, `In Progress`, `Human Review`, `Merging`, `Rework`, `Done`), one persistent `## Codex Workpad` comment for each issue, a "PR feedback sweep protocol", a "Blocked-access escape hatch", and a completion bar before `Human Review`. The example sets the model only in the command line: `codex --config 'model="gpt-5.5"' --config model_reasoning_effort=xhigh app-server`.

### 6. Tracker contract

Source: `SPEC.md:1179-1322`, `tracker.ex:22-31`.

#### 6.1 Required operations

| Operation | Use | Rules |
| --- | --- | --- |
| `fetch_issues_by_states(state_names)` | Candidate polling (active states). Startup cleanup (terminal states). | The adapter applies scope and pagination. The result includes issues with `dispatchable=false`. An empty list returns an empty result with no provider request. The adapter MAY omit a malformed record, and SHOULD log it. |
| `fetch_issues_by_ids(issue_ids)` | Reconciliation, retry refresh, continuation check, revalidation before dispatch. | Returns full snapshots, not only states. Omits IDs that are not visible. MUST fail on a malformed requested record. An empty list returns an empty result with no provider request. |

Both return `ok(list<Issue>)` or an adapter error. "The orchestrator relies only on success versus failure."

#### 6.2 Optional agent-tool hooks

```text
agent_tool_specs() -> list<ToolSpec>
secret_environment_names() -> list<string>
execute_agent_tool(name, arguments, context={issue}) -> ToolResult
```

- Tools run in the Symphony host process with the adapter credential. The agent child process gets the result, not the token.
- The adapter declares the secret environment names. The launcher removes them from the child environment. The implementation runs `unset <names>` before `exec` (`app_server.ex:221-251`).
- The tool binding is a snapshot for one session. A workflow reload applies to later sessions.
- The implementation adds `validate_config(tracker_settings)` as an optional callback.
- Tool result shape in the implementation: `{"success": bool, "output": string, "contentItems": [{"type": "inputText", "text": ...}]}`.

#### 6.3 Adapters in the reference implementation

| `tracker.kind` | Scope key | Agent tool | State source |
| --- | --- | --- | --- |
| `linear` | `provider.project_slug` | `linear_graphql` | Linear workflow state |
| `github` | `provider.repo` | `github_api` | `open` / `closed` |
| `jira` | `provider.project_key` | `jira_rest` | Jira status name |
| `asana` | `provider.project_gid` | `asana_api` | Project section name |
| `gitlab` | `provider.project_path` | `gitlab_api` | `opened` / `closed` |
| `memory` | application env | none | In-memory list, for tests |

`dispatchable` examples: the Linear adapter requires the optional assignee to match, and a `Todo` issue must have no non-terminal blocker. The Jira adapter gates on blockers only while the status category is `new`.

#### 6.4 Error handling

Recommended categories (`SPEC.md:1288-1297`): `unsupported_tracker_kind`, `invalid_tracker_config`, `missing_tracker_secret`, `tracker_request`, `tracker_status`, `tracker_response`, `tracker_pagination`, `tracker_rate_limited`.

Orchestrator behavior: a candidate fetch failure skips dispatch for the tick. A refresh failure keeps the workers. A startup cleanup failure logs a warning.

#### 6.5 Writes

"Do not add generic comment/state/attachment CRUD merely to make providers look alike" (`SPEC.md:1181-1184`). A TODO in the specification says to extract common helper tools only after several adapters show real duplication (`SPEC.md:2242-2243`).

### 7. Workspace lifecycle and hooks

Source: `SPEC.md:851-948`, `workspace.ex`.

| Stage | Trigger | Action |
| --- | --- | --- |
| Create | First attempt for an identifier | `mkdir` `<workspace.root>/<workspace_key>`. Run `after_create`. If the hook fails, remove the new directory. |
| Reuse | Each later attempt | Use the same directory. Do not run `after_create`. |
| Before run | Each attempt | Run `before_run`. |
| After run | Each attempt end (success, failure, timeout, cancel) | Run `after_run`. |
| Keep | Successful run, non-active state, stall | Do not delete. |
| Remove | Terminal state (startup sweep, reconciliation, retry refresh) | Run `before_remove`. Delete the directory. |

- Hooks run with the workspace as `cwd`. The local shell is `sh -lc <script>`. The timeout is `hooks.timeout_ms`.
- The specification does not require a VCS. The example uses `git clone --depth 1 ... .` in `after_create`. The repository does not use `git worktree`.
- Safety invariants (`SPEC.md:928-948`): the agent `cwd` equals the workspace path. The workspace path stays inside the workspace root. The directory name uses only `[A-Za-z0-9._-]`.
- The implementation also rejects a symlink escape and a workspace equal to the root (`workspace.ex:483-510`).
- The example `before_remove` hook closes the open GitHub pull requests of the branch (`mix workspace.before_remove`).

SSH extension (`SPEC.md:2252-2312`): the orchestrator stays central. `workspace.root` is a path on the remote host. The app-server starts over SSH stdio. The implementation runs `ssh -T <host> bash -lc '<command>'`. It selects the least-loaded host and prefers the previous host on a retry. It does not fall back to local execution when all hosts are full.

### 8. Agent-runner contract

Source: `SPEC.md:950-1177`, `codex/app_server.ex`.

#### 8.1 Launch

- Command: `bash -lc <codex.command>`, `cwd` = workspace path.
- The process speaks JSON-RPC 2.0 as line-delimited JSON on stdio. The Codex app-server protocol is the source of truth for the message shapes.

#### 8.2 Handshake in the reference implementation

| Order | Message | Key parameters |
| --- | --- | --- |
| 1 | `initialize` (id 1) | `capabilities.experimentalApi: true`, `clientInfo.name: "symphony-orchestrator"` |
| 2 | `initialized` (notification) | |
| 3 | `thread/start` (id 2) | `approvalPolicy`, `sandbox`, `cwd`, `dynamicTools` |
| 4 | `turn/start` (id 3) | `threadId`, `input: [{type: "text", text: prompt}]`, `cwd`, `title: "<identifier>: <title>"`, `approvalPolicy`, `sandboxPolicy` |

The response to `thread/start` gives `thread.id`. The response to `turn/start` gives `turn.id`. The runner emits `session_id = "<thread_id>-<turn_id>"`.

#### 8.3 Turn stream

| Incoming method | Runner action | Event to the orchestrator |
| --- | --- | --- |
| `turn/completed` | End the turn with success. | `turn_completed` |
| `turn/failed` | End the turn with failure. | `turn_failed` |
| `turn/cancelled` | End the turn with failure. | `turn_cancelled` |
| `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` | Reply `acceptForSession` if auto-approve is on. | `approval_auto_approved` or `approval_required` |
| `execCommandApproval`, `applyPatchApproval` | Reply `approved_for_session` if auto-approve is on. | `approval_auto_approved` or `approval_required` |
| `item/tool/call` | Run the adapter tool in the host process. Reply with the result. | `tool_call_completed`, `tool_call_failed`, or `unsupported_tool_call` |
| `item/tool/requestUserInput` | Auto-answer only MCP tool approval questions. | `approval_auto_approved` or `turn_input_required` |
| `mcpServer/elicitation/request` | End the turn with failure. | `turn_input_required` |
| Other method | Continue. | `notification` |
| Non-JSON line | Log. Continue. | `malformed` (only if the line starts with `{`) |
| No output for `turn_timeout_ms` | End the turn with `turn_timeout`. | `turn_ended_with_error` |
| Process exit | End the turn with `port_exit`. | `turn_ended_with_error` |

- Auto-approve is on only when `codex.approval_policy` is the string `never` (`app_server.ex:55`).
- Other events: `session_started`, `startup_failed`, `other_message`.
- Each event SHOULD carry `event`, `timestamp`, `codex_app_server_pid`, and an optional `usage` map (`SPEC.md:1039-1048`).
- Recommended error categories (`SPEC.md:1151-1161`): `codex_not_found`, `invalid_workspace_cwd`, `response_timeout`, `turn_timeout`, `port_exit`, `response_error`, `turn_failed`, `turn_cancelled`, `turn_input_required`.
- A run MUST NOT stall indefinitely on an approval or a user-input request (`SPEC.md:1073-1075`).

#### 8.4 Continuation

- The first turn uses the full rendered prompt.
- A continuation turn in the same worker sends fixed guidance text on the same `thread_id` (`agent_runner.ex:144-154`). The app-server process stays alive between turns.
- A new worker after the `1000` ms continuation retry starts a new thread with the full prompt and `attempt` set.

#### 8.5 Token accounting

Source: `SPEC.md:1419-1448`, `elixir/docs/token_accounting.md`, `orchestrator.ex:1688-1797`.

- Prefer absolute thread totals: `thread/tokenUsage/updated` (`tokenUsage.total`) or `total_token_usage` in a token-count event.
- Ignore delta payloads such as `last_token_usage`.
- For an absolute total, add only the difference from the last reported total. The entry keeps `last_reported_*_tokens` for this.
- Do not treat a generic `usage` map as cumulative, unless the event type defines it so. The implementation accepts `usage` only on `turn/completed`.
- The orchestrator adds the deltas to `codex_totals`. It adds the runtime seconds when a session ends. A snapshot adds the elapsed time of the active sessions.
- The orchestrator keeps the latest rate-limit payload in `codex_rate_limits`.
- Per-issue token counters live in the `running` entry. They start at `0` for each new worker. Inference: Symphony has no cumulative token count for one issue across workers.

### 9. Observability and status surface

Source: `SPEC.md:1359-1632`.

#### 9.1 Logs

- REQUIRED context fields: `issue_id`, `issue_identifier`, and `session_id` for session lifecycle logs.
- Format: stable `key=value` phrasing with the outcome (`completed`, `failed`, `retrying`) and a short reason.
- The implementation writes a rotating file at `./log/symphony.log` (10 MB, 5 files) and removes the console handler (`log_file.ex:9-11`). CLI flag: `--logs-root`.

#### 9.2 Snapshot

The specification recommends a synchronous snapshot with `running`, `retrying`, `codex_totals` (`input_tokens`, `output_tokens`, `total_tokens`, `seconds_running`), and `rate_limits`. Error modes: `timeout`, `unavailable`.

The implementation adds `blocked` and `polling` (`checking?`, `next_poll_in_ms`, `poll_interval_ms`) (`orchestrator.ex:1409-1485`).

#### 9.3 HTTP API (OPTIONAL extension)

The server starts when `server.port` or CLI `--port` is present. It binds loopback by default.

| Route | Method | Result |
| --- | --- | --- |
| `/` | GET | Human-readable dashboard |
| `/api/v1/state` | GET | Runtime summary |
| `/api/v1/<issue_identifier>` | GET | Detail for one issue. `404` with `issue_not_found` if the issue is not in memory. |
| `/api/v1/refresh` | POST | `202`. Queues a poll and a reconciliation. |

Other rules: an unsupported method returns `405`. The error envelope is `{"error":{"code":"...","message":"..."}}`.

`GET /api/v1/state` fields in the specification: `generated_at`, `counts.running`, `counts.retrying`, `running[]` (`issue_id`, `issue_identifier`, `issue_url`, `state`, `session_id`, `turn_count`, `last_event`, `last_message`, `started_at`, `last_event_at`, `tokens.input_tokens`, `tokens.output_tokens`, `tokens.total_tokens`), `retrying[]` (`issue_id`, `issue_identifier`, `issue_url`, `attempt`, `due_at`, `error`), `codex_totals`, `rate_limits`.

`GET /api/v1/<issue_identifier>` fields: `issue_identifier`, `issue_id`, `status`, `workspace.path`, `attempts.restart_count`, `attempts.current_retry_attempt`, `running`, `retry`, `logs.codex_session_logs[]` (`label`, `path`, `url`), `recent_events[]` (`at`, `event`, `message`), `last_error`, `tracked`.

`POST /api/v1/refresh` response: `queued`, `coalesced`, `requested_at`, `operations: ["poll", "reconcile"]`.

Implementation additions (`presenter.ex`): `counts.blocked`, `blocked[]`, `worker_host` and `workspace_path` on each row, `workspace.host`, and the error codes `snapshot_timeout`, `snapshot_unavailable`, `orchestrator_unavailable`, `method_not_allowed`, `not_found`.

#### 9.4 Dashboards in the implementation

- Terminal dashboard (`status_dashboard.ex`): on by default, and off in the test environment. It redraws the full screen. It shows `Agents: <running>/<max>`, `Throughput: <n> tps`, `Runtime`, `Tokens: in | out | total`, `Rate Limits`, `Project` URL, `Next refresh`, a `Running` table (`ID`, `STAGE`, `PID`, `AGE / TURN`, `TOKENS`, `SESSION`, `EVENT`), and a `Backoff queue` list.
- Web dashboard (`dashboard_live.ex`): Phoenix LiveView at `/`. It shows metric cards (`Running`, `Retrying`, `Blocked`, `Total tokens`, `Runtime`), `Rate limits`, `Running sessions`, `Blocked sessions`, and `Retry queue`.
- Both read the orchestrator snapshot. The orchestrator publishes `:observability_updated` on the topic `observability:dashboard`.
- Humanized event summaries are OPTIONAL (`SPEC.md:1450-1457`). Orchestrator logic must not depend on them.

### 10. How humans steer and review

Sources: `SPEC.md:1706-1717`, `elixir/WORKFLOW.md`, `elixir/README.md:33-36`.

| Lever | Effect |
| --- | --- |
| Move an issue into an active state (`Todo`) | The next poll dispatches it. |
| Move an issue to a non-active state (`Human Review`, `Backlog`) | Reconciliation stops the run. The workspace stays. |
| Move an issue to a terminal state | Reconciliation stops the run and deletes the workspace. |
| Move an issue to `Rework` or `Merging` (example workflow) | Both are active states. A new run starts. The prompt tells the agent what to do for each state. |
| Add or remove a required label, change the assignee, add a blocker | The adapter or the scheduler changes `dispatchable` or routability. The run stops or starts. |
| Edit `WORKFLOW.md` | The new prompt and settings apply to later dispatches, with no restart. |
| `POST /api/v1/refresh` | An immediate poll and reconciliation. |
| Review the pull request and the workpad comment | The agent reads the feedback on the next run ("PR feedback sweep protocol"). |
| Restart the service | Process recovery. It clears the in-memory state. |

- The orchestrator does not write to the tracker. The handoff state (`Human Review`) is a prompt convention.
- Symphony has no explicit pause switch. `agent.max_concurrent_agents` must be greater than `0` (`schema.ex:166`).
- Inference: an operator can pause pickup only by indirect means. A label filter that no issue matches also stops the running issues, because reconciliation stops an issue that is not routable.
- The implementation keeps an issue in a `blocked` map when Codex asks for operator input, approval, or an MCP elicitation. The issue stays claimed. The API and the web dashboard show it. No API answers the request. A restart clears the map.

### 11. Non-goals

Source: `SPEC.md:60-69`. The specification lists the non-goals. It gives a reason only for the fourth one.

| Non-goal | Reason |
| --- | --- |
| "Rich web UI or multi-tenant control plane." | No reason given. Inference: the article says that the tracker is the control plane. |
| "Prescribing a specific dashboard or terminal UI implementation." | No reason given. The status surface is OPTIONAL and "MUST NOT be REQUIRED for correctness" (`SPEC.md:1416-1417`). |
| "General-purpose workflow engine or distributed job scheduler." | No reason given. |
| "Built-in business logic for how to edit tickets, PRs, or comments." | "That logic lives in the workflow prompt and agent tooling." |
| "Mandating strong sandbox controls beyond what the coding agent and host OS provide." | No reason given. Each implementation must document its trust posture (`SPEC.md:1719-1732`). |
| "Mandating a single default approval, sandbox, or operator-confirmation posture for all implementations." | No reason given. |

Other things that the specification leaves out:

- A persistent database. Restart recovery is "tracker/filesystem-driven" (`SPEC.md:57-58`). The persistence of the retry queue is a TODO (`SPEC.md:2239`).
- First-class tracker write APIs in the orchestrator (`SPEC.md:1310-1322`).
- A generic CRUD tool layer across providers (`SPEC.md:1181-1184`).
- A VCS or repository bootstrap (`SPEC.md:888-893`).

### 12. Article

Verification limit: I read the article through a fetch tool that returns a model-written digest. I did not see the raw page text. Each statement in this section is `UNVERIFIED` at the level of exact wording.

- Title: "An open-source spec for Codex orchestration: Symphony". Date: 2026-04-27. Authors: Alex Kotliarskyi, Victor Zhu, Zach Brock.
- Problem: an engineer could manage about three to five agent sessions before context switching hurt. The team moved from session supervision to work that agents pull from the tracker.
- Linear is the control plane. Ticket statuses act as a state machine. Blocked tasks wait for their blockers.
- The post says that rigid state-machine nodes for agents do not work well. The team gives agents objectives.
- Agents file follow-up tickets. A planning step can produce a dependency tree.
- Review: agents move tickets to a review status with the PR and a video walkthrough. `Merging` means high confidence.
- The team cannot nudge an agent in the middle of a task. When an agent misses, the team adds guardrails and skills for the next run.
- Ambiguous work still uses interactive Codex sessions.
- The Codex App Server is a headless mode with a JSON-RPC API. A raw `linear_graphql` function keeps the Linear token away from the agent.
- Elixir: the post says that the language has "excellent primitives for orchestrating and supervising concurrent processes".
- Codex also implemented the specification in TypeScript, Go, Rust, Java, and Python. The team used these to find ambiguities.
- The authors do not plan to maintain Symphony as a standalone product.
- Result figure: landed PRs increased by 500% in three weeks for some teams. A search result reports "6x" on another locale page. This figure is `UNVERIFIED`.
- The post does not give token or cost figures.

The article describes an older specification: it names the `Issue Tracker Client` and Linear only. The repository at HEAD names the `Issue Tracker Adapter` and ships five adapters. Inference: the specification became tracker-neutral after the article.

### 13. Why Elixir

Primary source, `elixir/README.md:392-396`: "Elixir is built on Erlang/BEAM/OTP, which is great for supervising long-running processes. It has an active ecosystem of tools and libraries. It also supports hot code reloading without stopping actively running subagents, which is very useful during development."

How the implementation uses the platform:

| Need | OTP mechanism |
| --- | --- |
| One authority for state changes | The orchestrator is one `GenServer`. Its mailbox makes all events serial. |
| Worker lifecycle | `Task.Supervisor` starts each worker. `Process.monitor` sends a `:DOWN` message with the exit reason. |
| Retry and poll timers | `Process.send_after` with a token. A stale timer message does not match the token. |
| Agent subprocess | An Erlang `Port` with line framing. |
| Crash containment | `AgentRuntimeSupervisor` uses `:one_for_all` for the task supervisor and the orchestrator. |
| Live dashboard | Phoenix PubSub and LiveView. |
| Distribution | Burrito builds one executable for `macos_arm64`, `macos_x86_64`, `linux_arm64`, `linux_x86_64`. |

The specification is "language-agnostic". The root `README.md` gives "Make your own" as option 1.

### 14. Differences between the specification and the implementation

| Topic | Specification | Implementation |
| --- | --- | --- |
| User input requests | Example policy: fail the turn. | `blocked` map. The issue stays claimed and is not retried (`orchestrator.ex:757-779`). The specification has no `blocked` state. |
| Events | Lists `approval_auto_approved`. | Adds `approval_required`, `tool_call_completed`, `tool_call_failed`. |
| Dispatch | `dispatch_issue` spawns the worker directly (`SPEC.md:1893-1930`). | Calls `fetch_issues_by_ids` again for each issue immediately before the spawn (`orchestrator.ex:907-938`). |
| Retry timer | Section 7.3 says "Re-fetch active candidates". Section 8.4 says refresh by ID. | Refreshes by ID. |
| Slot exhaustion on retry | Requeue with an error. | Requeue with `attempt + 1`. So the delay grows with the failure backoff. |
| Run phases | Names 11 phases. | Does not use the names. |
| Max line size | RECOMMENDED 10 MB. | Port line size is 1 MB (`app_server.ex:12`). The reader joins partial lines. |
| Workflow reload | "MUST detect `WORKFLOW.md` changes". | Polls a file stamp each `1000` ms. |
| Snapshot | `running`, `retrying`, `codex_totals`, `rate_limits`. | Adds `blocked`, `polling`, `worker_host`, `workspace_path`. |
| `GET /api/v1/state` | No `polling` field. | The API drops `polling`. Only the terminal dashboard shows it. |
| Issue detail | `logs.codex_session_logs` has entries. `recent_events` is a list. | `codex_session_logs` is always `[]`. `recent_events` has only the last event (`presenter.ex:82-85`, `presenter.ex:210-221`). |
| Terminal dashboard | Not specified. | Does not show the `blocked` entries (`status_dashboard.ex:551-576`). |
| Observability config | A TODO (`SPEC.md:2240-2241`). | Has `observability.*` fields. |
| CLI | Positional path, `--port`. | Also requires `--i-understand-that-this-will-be-running-without-the-usual-guardrails` (`cli.ex:8`, `cli.ex:111-117`). The run command in `elixir/README.md:74` omits the flag. |
| Tracker defaults | Adapter-defined. | Only `linear` and `memory` have default states. The other adapters require explicit states. |
| Legacy keys | Not in the core schema. | Accepts flat `tracker.endpoint`, `api_key`, `project_slug`, `assignee` for Linear. |
| Sandbox defaults | Implementation-defined. | Restrictive defaults (section 5.2). The example `WORKFLOW.md` overrides them with `approval_policy: never` and `networkAccess: true`. |

## Fit to our requirements

| # | Requirement | Verdict | Evidence and gap |
| --- | --- | --- | --- |
| 1 | One orchestrator per project, each with its own config; easy to deploy on a devbox | Covered | One process reads one `WORKFLOW.md` and one tracker scope. The CLI takes the path. No database. One executable. Gap: each instance needs its own `server.port`, `workspace.root`, and logs root. |
| 2 | Tracker adapters for Jira, Linear, Obsidian notes, local files | Partly covered | The adapter boundary is `tracker.kind` plus two reads. Linear and Jira adapters exist. Gap: no Obsidian or local-file adapter. The `memory` adapter is for tests only. |
| 3 | Orchestrator owns in-memory runtime; decides dispatch, retry, stop, release | Covered | `SPEC.md:93-97` states this almost word for word. Section 4 gives the full state machine. |
| 4 | A task-run config that declares available agents by role (prompt + optional model) and the runner config | Partly covered | `WORKFLOW.md` holds the runner config (`codex`, `agent`, `hooks`) and one prompt. Gap: no role list. No model field. The model is a flag in `codex.command`. |
| 5 | Agent runner with pluggable harness and pluggable execution environment, with a lead agent plus other available agents | Partly covered | `codex.command` can be any program that speaks the Codex app-server protocol. Execution is a local directory or SSH (`worker.ssh_hosts`). A git worktree is possible only through hooks. Gap: no harness interface. No `claude -p`. No Agent Client Protocol. No lead agent or sub-agent concept in the orchestrator. |
| 6 | A status surface with a clean API; terminal UI by default; pluggable into Claude Code / Codex; shows running tasks, agents per task, queue, retries, LLM usage overall and per task; can render architecture documents | Partly covered | JSON API with three routes. Terminal dashboard on by default. Running rows, retry rows, and total tokens exist. Gap: no list of queued candidates. One agent for each task. Per-task tokens cover only the live worker. No plug-in for Claude Code or Codex. No document rendering. |
| 7 | Observability: task success, failure, latency, token usage | Partly covered | Structured logs with `issue_id`, `issue_identifier`, `session_id`. `codex_totals` with tokens and `seconds_running`. Rate limits. Gap: no success or failure counters. No latency for each task. `completed` is a set of IDs for bookkeeping only. Nothing survives a restart. |
| 8 | Human feedback in the loop, and the ability to pause automatic task pickup | Partly covered (feedback); not covered (pause) | Feedback goes through tracker states, PR review, and the workpad comment. The implementation shows `blocked` issues. Gap: no channel to answer an agent request. No pause switch. |

## Recommendations

### Copy

| Item | Reason |
| --- | --- |
| The claim state machine in section 4.1, with one authority that makes all state changes serial | It prevents duplicate dispatch with no lock and no database. |
| Reconcile before dispatch on each tick | A tracker change stops stale work before new work starts. |
| The two-read tracker kernel (`fetch_issues_by_states`, `fetch_issues_by_ids`) and the normalized `Issue` with `dispatchable` and `native_ref` | A local-file adapter and a Jira adapter can satisfy the same small contract. |
| Tracker writes through adapter-owned agent tools that run in the host process, with `secret_environment_names` removed from the child | The agent does not get the tracker token, and the orchestrator has no provider-specific write logic. |
| `WORKFLOW.md` as front matter plus prompt body, with strict templates and last-known-good reload | The policy is in the repository, and a bad edit cannot stop the service. |
| The retry constants: `1000` ms continuation, `10000 * 2^(attempt - 1)` capped by `max_retry_backoff_ms` | They are tested defaults, and they keep our behavior comparable with other Symphony ports. |
| The workspace key rule, the root containment check, and the four hooks with their failure rules | These are the safety invariants that the specification calls "the most important portability constraint". |
| The snapshot and the `/api/v1/state`, `/api/v1/<issue_identifier>`, `/api/v1/refresh` shapes as the base of our status API | One snapshot can feed the terminal UI, an editor plug-in, and tests. |
| The token rule: use absolute totals and add only the difference from the last reported total | It prevents double counts when a harness reports usage many times. |
| The `blocked` map from the implementation | It keeps an issue that waits for a human out of the retry loop. |
| Restart recovery from the tracker and the workspaces, with no scheduler database | It keeps the devbox deployment to one process and one file. |

### Change

| Item | Change | Reason |
| --- | --- | --- |
| `codex` block | Replace it with a `runner` block that selects a harness by kind (`codex`, `claude`, `acp`) and holds the timeouts. | Requirement 5 needs more than one harness. |
| Runner events | Keep the event names (`session_started`, `turn_completed`, `turn_failed`, `turn_input_required`). Rename the `codex_*` state and snapshot fields to harness-neutral names. | The orchestrator must not depend on one vendor. |
| Agents | Add a role map: each role has a prompt and an optional model. Name one role as the lead. | Requirement 4. Symphony has one prompt and no model field. |
| Execution environment | Make it an interface (`directory`, `git_worktree`, `ssh`) with `prepare`, `run`, `remove`. Keep the hooks for project setup. | Requirement 5. In Symphony, a worktree is possible only through hooks, and SSH is a special case in the runner. |
| Pause | Add a `paused` flag to the orchestrator state and a control route. The flag gates only new dispatch. Reconciliation and running workers continue. | Requirement 8. Symphony has no clean pause. |
| Retry limit | Add a maximum attempt count and a token budget for each task. Move the task to `blocked` at the limit. | Symphony retries without a limit and can use tokens without an end. |
| Metrics | Append one record for each ended attempt (task, outcome, start, end, tokens, attempt) to a local file. | Requirement 7 needs success, failure, and latency, and Symphony loses all totals on a restart. |
| Snapshot | Add the queued candidates, the agents of each task, and cumulative usage for each task. | Requirement 6 names these fields. |
| Human answers | Add a channel to answer a `blocked` task (a tracker comment or a control route), then dispatch again. | Symphony shows the block, but only a restart or a tracker state change clears it. |
| Slot exhaustion on retry | Requeue with the same attempt number and a fixed short delay. | A full orchestrator is not a task failure, and the Symphony implementation makes the backoff longer. |
| `attempt` template variable | Supply `retry_kind` (`continuation` or `failure`) in addition. | The prompt can then give different guidance, and the specification already permits this field. |

### Drop

| Item | Reason |
| --- | --- |
| The Phoenix LiveView web dashboard | Our default surface is a terminal UI on top of the API. |
| The legacy flat Linear keys under `tracker` | They exist only for backward compatibility in Symphony. |
| Codex-specific config (`approval_policy`, `thread_sandbox`, `turn_sandbox_policy`) in the core schema | These are pass-through values of one harness. They belong in the config of that harness. |
| The SSH host pool scheduling (least-loaded host, per-host cap) in the first version | One devbox does not need a pool. The environment interface can add it later. |
| The run attempt phase names from `SPEC.md:676-692` | The reference implementation does not use them, and the exit reason plus the last event give the same information. |
| The long acknowledgement CLI flag | A documented trust posture in the README gives the same warning with less friction. |

## Open questions

1. Language: do we use a runtime with supervision primitives, or do we build the single-authority loop in another language? This decision belongs to the stack evaluation.
2. Roles: does the role map live in the front matter of `WORKFLOW.md`, or in persona files such as `agents/*.md` that the config references?
3. Lead and other agents: does the orchestrator see each sub-agent (for the status surface and for usage), or does the lead harness hide them?
4. File-based trackers: which field holds the task state in an Obsidian note or a local file, how do we derive `dispatchable`, and who writes the state (an adapter tool, or the agent directly)?
5. Workspace isolation against file-based trackers: the notes are outside the task workspace. Do we permit a host-side tool to write them?
6. Pause semantics: does pause stop only new dispatch, or also continuation retries and failure retries?
7. Persistence: do we accept the loss of metrics on a restart, or do we add the attempt ledger from the start?
8. Usage accounting: which usage signal does each harness give (`claude -p`, Codex, an ACP agent), and is it an absolute total or a delta?
9. Human answers: does the answer to a `blocked` task go through the tracker, through the status API, or through both?
10. Status transport: is loopback HTTP sufficient for a Claude Code or Codex plug-in, or do we also need a snapshot file or a socket?
11. Trust posture: which approval and sandbox defaults do we set for each harness, and where do we document them?
12. Handoff states: do we keep the handoff state as a prompt convention, or does the config name a `review` state that the orchestrator knows?
13. Compatibility: do we keep the Symphony field names so that a Symphony `WORKFLOW.md` loads in the factory?

## Sources

All sources were accessed on 2026-11-30.

- https://github.com/openai/symphony at commit `be10a1b79df723d6d7612b5651c8522704dafb2e`.
  - `SPEC.md`
  - `README.md`
  - `elixir/README.md`
  - `elixir/WORKFLOW.md`
  - `elixir/AGENTS.md`
  - `elixir/mix.exs`
  - `elixir/docs/logging.md`
  - `elixir/docs/token_accounting.md`
  - `elixir/lib/symphony_elixir.ex`
  - `elixir/lib/symphony_elixir/orchestrator.ex`
  - `elixir/lib/symphony_elixir/agent_runner.ex`
  - `elixir/lib/symphony_elixir/agent_runtime_supervisor.ex`
  - `elixir/lib/symphony_elixir/codex/app_server.ex`
  - `elixir/lib/symphony_elixir/codex/dynamic_tool.ex`
  - `elixir/lib/symphony_elixir/config.ex`
  - `elixir/lib/symphony_elixir/config/schema.ex`
  - `elixir/lib/symphony_elixir/workflow.ex`
  - `elixir/lib/symphony_elixir/workflow_store.ex`
  - `elixir/lib/symphony_elixir/workspace.ex`
  - `elixir/lib/symphony_elixir/ssh.ex`
  - `elixir/lib/symphony_elixir/tracker.ex`
  - `elixir/lib/symphony_elixir/tracker/issue.ex`
  - `elixir/lib/symphony_elixir/tracker/memory.ex`
  - `elixir/lib/symphony_elixir/linear/adapter.ex`, `linear/agent_tool.ex`, `linear/client.ex` (dispatch rule only)
  - `elixir/lib/symphony_elixir/jira/adapter.ex`, `jira/client.ex` (dispatch rule only)
  - `elixir/lib/symphony_elixir/prompt_builder.ex`
  - `elixir/lib/symphony_elixir/cli.ex`
  - `elixir/lib/symphony_elixir/log_file.ex`
  - `elixir/lib/symphony_elixir/http_server.ex`
  - `elixir/lib/symphony_elixir/status_dashboard.ex` (render path and snapshot fixtures)
  - `elixir/lib/symphony_elixir_web/router.ex`
  - `elixir/lib/symphony_elixir_web/presenter.ex`
  - `elixir/lib/symphony_elixir_web/controllers/observability_api_controller.ex`
  - `elixir/lib/symphony_elixir_web/live/dashboard_live.ex`
  - `elixir/lib/symphony_elixir_web/observability_pubsub.ex`
  - `elixir/lib/mix/tasks/workspace.before_remove.ex`
- https://openai.com/index/open-source-codex-orchestration-symphony/ (read through a digest tool; see section 12).
- Web search results for the article (secondary, used only for the "6x" note): https://www.helpnetsecurity.com/2026/04/28/openai-symphony-codex-orchestration-linear/ and https://allthings.how/symphony-openais-open-source-orchestrator-that-turns-linear-into-a-codex-command-center/. I did not open these pages.

Not read: the GitHub, Asana, and GitLab clients and tools, the test suite, and the `.codex/skills` files.
