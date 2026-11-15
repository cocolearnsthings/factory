# Agent runner and execution environment: protocol research

Date of research: 2026-11-30. All sources were read on that date. The two sections with a version in the heading hold facts from tests on this machine, with their own dates.

Statements marked `UNVERIFIED` were not confirmed in a primary source during this research.
Sentences that start with "Inference:" are conclusions of the researcher, not facts from a source.

## Question

How does a program drive Claude Code, Codex, and an agent that speaks the Agent Client Protocol (ACP)?
How does the stdio of the agent cross each boundary: a git worktree on the same machine, a remote machine over SSH, a container, a sandbox?

## Summary

1. ACP is the only open standard that covers "one program drives a coding agent through a session". It is JSON-RPC 2.0, newline-delimited, on stdio. Version 1 is stable. Version 2 is in Preview since 2026-11-20 and changes how a turn ends.
2. Claude Code and Codex both have maintained ACP adapters in the ACP GitHub organisation (`claude-agent-acp` 0.113.0, `codex-acp` 2.12.1). The ACP registry lists 46 agents.
3. ACP does not standardise four things: per-turn token counts (Draft), an unattended permission policy, definitions of role agents, and budget limits. Adapters carry these in `_meta`, in environment variables, or in harness files.
4. Claude Code has a native stream: `claude -p` with `stream-json` on stdin and stdout. Codex has a native protocol: `codex app-server` with JSON-RPC on stdio.
5. Stdio crosses each boundary without change for local, `ssh -T`, and `docker exec -i`. Cloud sandbox SDKs give RPC calls for stdin and callbacks for stdout. Cloudflare Sandbox documents no stdin write, so it needs a network bridge.
6. Session state lives on the disk of the environment (`~/.claude/projects/`, `~/.codex/sessions`). Resume works only if the environment keeps that disk.

## Systems

### ACP (Agent Client Protocol)

Sources: protocol repository at commit `927e3186` (2026-11-26), schema `v1.35.0` (2026-11-23), schema `v2.0.0-beta.4` (2026-11-23).

**Transport.** "The protocol currently defines one transport mechanism for agent-client communication: stdio." The client launches the agent as a subprocess. Messages are JSON-RPC 2.0, UTF-8, "delimited by newlines (`\n`), and **MUST NOT** contain embedded newlines". The agent "**MUST NOT** write anything to its `stdout` that is not a valid ACP message". The agent "**MAY** write UTF-8 strings to its standard error (`stderr`) for logging". A remote transport (Streamable HTTP with SSE, and WebSocket, on one `/acp` endpoint) is a Draft RFD. It is not in v1 and not in the v2 Preview.

**Lifecycle (v1).**

| Step | Method | Direction | Notes |
|---|---|---|---|
| Handshake | `initialize` | client to agent | Sends `protocolVersion`, `clientCapabilities`, `clientInfo`. Returns `protocolVersion`, `agentCapabilities`, `agentInfo`, `authMethods`. |
| Auth | `authenticate`, `logout` | client to agent | `session/new` can fail with `auth_required`. |
| New session | `session/new` | client to agent | Params `cwd` (absolute), `mcpServers`. Optional `additionalDirectories`, `systemPrompt`. Returns `sessionId`. |
| Resume with replay | `session/load` | client to agent | Needs `agentCapabilities.loadSession`. The agent replays the full history as `session/update`. |
| Resume without replay | `session/resume` | client to agent | Needs `sessionCapabilities.resume`. |
| Turn | `session/prompt` | client to agent | Params `sessionId`, `prompt: ContentBlock[]`. The response carries `stopReason`. In v1 the response ends the turn. |
| Stream | `session/update` | agent to client (notification) | Field `update.sessionUpdate` selects the variant. |
| Permission | `session/request_permission` | agent to client (request) | Params `toolCall`, `options[]`. Response `outcome`: `selected` with `optionId`, or `cancelled`. |
| Cancel | `session/cancel` | client to agent (notification) | The agent must answer the open `session/prompt` with `stopReason: "cancelled"`. |
| Close | `session/close` | client to agent | Needs `sessionCapabilities.close`. Idempotent. |
| Other | `session/list`, `session/delete`, `session/set_mode`, `session/set_config_option`, `$/cancel_request` | | |
| Client services (optional) | `fs/read_text_file`, `fs/write_text_file`, `terminal/create`, `terminal/output`, `terminal/release`, `terminal/wait_for_exit`, `terminal/kill`, `elicitation/create` | agent to client | Each needs a client capability. |

Baseline for every agent: "`session/new`, `session/prompt`, `session/cancel`, and `session/update`".

**`session/update` variants (v1, complete list).** `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `plan_update`, `plan_removed`, `available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, `usage_update`, `notice`, `compaction_update`, `compaction_summary_chunk`, `subagent_update`, `session_message`, `session_message_chunk`.

**Tool calls.** `tool_call` carries `toolCallId`, `title`, `name`, `kind`, `status`, `content`, `locations`, `rawInput`, `rawOutput`. `kind` values: `read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `switch_mode`, `other`. `status` values: `pending`, `in_progress`, `completed`, `failed`. Content types: `content`, `diff` (`path`, `oldText`, `newText`), `terminal`, `session`.

**Plans.** `plan` carries `entries[]` with `content`, `priority`, `status`. `plan_update` and `plan_removed` need the client capability `plan`.

**Permissions.** Option `kind` values: `allow_once`, `allow_always`, `reject_once`, `reject_always`. "Clients **MAY** automatically allow or reject permission requests according to the user settings." The agent owns remembered decisions.

**Stop reasons (v1).** `end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`.

**Usage and cost.** Stable: `usage_update` with `used` and `size` (tokens in the current context window) and optional `cost` with `amount` and `currency`. Cost is cumulative for the session and includes child sessions. Not stable: per-turn token counts. The RFD "End-Turn Token Usage" is Draft. Its strawman adds `usage` (`totalTokens`, `inputTokens`, `outputTokens`, `thoughtTokens`, `cachedReadTokens`, `cachedWriteTokens`) to `PromptResponse`. The field exists only in `schema.unstable.json`.

**MCP pass-through.** `session/new` takes `mcpServers`. Every agent must support stdio servers (`name`, `command`, `args`, `env`). `mcpCapabilities.http` and `mcpCapabilities.sse` are optional. "Clients **MAY** use this ability to provide tools directly to the underlying language model by including their own MCP server." A Draft RFD (MCP-over-ACP) adds `"type": "acp"` servers. The client then serves MCP requests on the ACP connection through the method `mcp/message`.

**System prompt and model.** `sessionCapabilities.systemPrompt` lets the client send `systemPrompt` with `mode` `append` (or `override` if advertised) and text `content`. The model is a session config option with `category: "model"`. The client sets it with `session/set_config_option`. Other categories: `mode`, `model_config`, `thought_level`, `speed`.

**Subagents.** Stable in v1 since schema 1.34.0 (2026-11-20). The agent creates and owns child sessions. It announces a child with `subagent_update` on the parent session. The child sends normal `session/update` notifications with its own `sessionId`. The client must advertise `clientCapabilities.subagents: {}`. The client cannot create a child. "There is no Agent capability."

**Workspace boundary.** `cwd` "**MUST** be an absolute path" and "**MUST** be used for the session regardless of where the Agent subprocess was spawned". "The root set declares the session's scope. It confines shell commands only when a sandbox enforces it."

**Version 2 (Preview).** The five largest changes: `session/prompt` does not end the turn (it returns `messageId`); completion arrives as a `state_update` with state `idle` and a `stopReason` (states: `running`, `requires_action`, `idle`, `unknown`; new stop reason `error`); updates are upserts by ID; `fs/*`, `terminal/*`, `session/load`, and `session/set_mode` are removed; `session/resume`, `session/list`, `session/close` are required. "Adding v2 support still should not mean dropping v1." Version negotiation selects the version for each connection.

**Official SDKs.**

| Language | Package | Maturity (fact from docs) |
|---|---|---|
| TypeScript | `@agentclientprotocol/sdk` | 1.0.0 announced 2026-06-25. The Claude adapter pins 2.12.0. v2 API at `@agentclientprotocol/sdk/experimental/v2`. |
| Rust | `agent-client-protocol` | 1.0.0 announced 2026-06-25. v2 behind feature `unstable_protocol_v2`. Used by Zed. |
| Python | `agent-client-protocol` (pip) | Pydantic models and async base classes. Has a v2 API that lags the latest schema. |
| Kotlin | `com.agentclientprotocol:acp:0.1.0-SNAPSHOT` | "It currently supports JVM, other targets are in progress." Has a v2 API that lags the latest schema. |
| Java | `agentclientprotocol/java-sdk` | In the official organisation. The docs state no version. |
| Go | none official | Community only: `coder/acp-go-sdk` and six others. |
| Elixir | none official | Community: `raxol_agent_client_protocol`. |
| Test kit | `agentclientprotocol/acp-tck` | "The TCK is experimental and does not cover the full protocol." |

**Agents.** The registry (`registry.json`, 46 entries, only agents that support authentication) gives the launch command for each agent.

| Agent | Launch (from registry or vendor docs) | Native or adapter | Completeness (verified facts) |
|---|---|---|---|
| Claude | `npx @agentclientprotocol/claude-agent-acp` | Adapter on the Claude Agent SDK | See "Claude Code" below. Serves v1 and v2. |
| Codex | `npx @agentclientprotocol/codex-acp` | Adapter on Codex App Server | See "Codex" below. Serves v1 and v2. |
| Gemini CLI | `gemini --acp` | Native | Docs list `initialize`, `authenticate`, `newSession`, `loadSession`, `prompt`, `cancel`, `setSessionMode`, `unstable_setSessionModel`. Uses the client file system proxy when offered. |
| OpenCode | `opencode acp` | Native | v1. `session/load` replays. No resume, no fork. MCP stdio and HTTP per session. No SSE, no MCP-over-ACP. One prompt at a time per session. Needs `opencode auth login` first. |
| Cursor | `agent acp` | Native | `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/request_permission`. Modes `agent`, `plan`, `ask`. MCP servers only from `.cursor/mcp.json`. Auth by `CURSOR_API_KEY` or `CURSOR_AUTH_TOKEN`. |
| GitHub Copilot CLI | `copilot --acp` (`--stdio` or `--port`) | Native | "in public preview and subject to change". Also offers TCP. A client cannot set tool filters or effort per session. |
| Goose | `goose acp` | Native | Feature completeness `UNVERIFIED` (the vendor page did not load). |
| Others | Junie `--acp=true`, Kiro `acp`, Qwen Code `--acp`, Cline `--acp`, Mistral Vibe, Factory Droid `exec --output-format acp-daemon`, Devin `acp`, Amp, Kimi `acp`, and more | Mixed | Completeness `UNVERIFIED`. |

### Claude Code (headless and Agent SDK)

**CLI.** `claude -p "<prompt>"` runs without a terminal UI. `--output-format` takes `text`, `json`, `stream-json`. `--input-format` takes `text`, `stream-json`. `stream-json` is newline-delimited JSON. A long-lived two-way session is `claude -p --input-format stream-json --output-format stream-json --verbose`. A user message on stdin has the shape `{"type":"user","message":{"role":"user","content":...},"parent_tool_use_id":null}`.

**Stream events.** The first event is `system` with subtype `init` (`session_id`, `cwd`, `model`, `tools`, `mcp_servers`, `permissionMode`, `agents`, `claude_code_version`, `capabilities`). Then `assistant`, `user`, and with `--include-partial-messages` also `stream_event`. Each turn ends with a `result` message. "Find each `result` message by `type`, because a message such as a task notification can follow a result and start another turn."

**Result message.** Fields: `subtype` (`success`, `error_max_turns`, `error_during_execution`, `error_max_budget_usd`, `error_max_structured_output_retries`), `is_error`, `num_turns`, `duration_ms`, `duration_api_ms`, `session_id`, `result`, `stop_reason`, `total_cost_usd`, `usage`, `modelUsage`, `permission_denials`, `structured_output`, `errors`. `ModelUsage` holds `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `costUSD`, `contextWindow`. `usage` "covers the main agent loop only and excludes subagent" calls. Costs "are client-side estimates". After `--continue` or `--resume`, "the run reports the conversation's whole total, earlier runs' spend included".

**Session resume.** `--resume <id-or-jsonl-path>`, `--continue`, `--session-id <uuid>`, `--fork-session`, `--no-session-persistence`. Transcripts are in `~/.claude/projects/` or under `CLAUDE_CONFIG_DIR`. They do not survive a container restart. The Agent SDK has a `SessionStore` adapter that mirrors transcripts to other storage.

**Permission modes.** `default` (alias `manual`), `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`. `--dangerously-skip-permissions` equals `--permission-mode bypassPermissions`. Since v2.1.302 a `-p` run starts in Manual mode if nothing sets a mode. In that mode a call that needs approval is denied unless a `PermissionRequest` hook or a `--permission-prompt-tool` approves it. `--permission-prompts none` denies all prompts without waiting. `--allowedTools`, `--disallowedTools`, `--tools` use permission rule syntax. Limits: `--max-turns`, `--max-budget-usd`.

**System prompt, model, MCP.** `--append-system-prompt`, `--system-prompt`, `--model`, `--mcp-config <file-or-json>`, `--strict-mcp-config`, `--settings`, `--setting-sources`, `--add-dir`. `--bare` skips discovery of hooks, skills, subagents, plugins, MCP servers, auto memory, and `CLAUDE.md`. "`--bare` is the recommended mode for scripted and SDK calls that don't need hooks, and will become the default for `-p` in a future release." Bare mode needs `ANTHROPIC_API_KEY`. It never reads OAuth credentials.

**Subagents.** Files in `.claude/agents/` (project) and `~/.claude/agents/` (user). Priority: managed settings, `--agents`, project, user, plugin. Frontmatter fields: `name`, `description` (required), `tools`, `disallowedTools`, `model` (`sonnet`, `opus`, `haiku`, `fable`, a full model ID, or `inherit`), `permissionMode`, `maxTurns`, `skills`, `mcpServers`, `hooks`, `memory`, `background`, `effort`, `isolation` (`worktree`), `color`, `initialPrompt`, `omitClaudeMd`, `autoCompactWindow`. `--agents` takes a JSON object keyed by agent name. Each value has `prompt` plus the frontmatter fields. The lead calls the `Agent` tool (named `Task` before v2.1.63). A subagent can spawn subagents "up to three layers below the main conversation". `--agent <name>` runs the main session as that agent. In `stream-json`, subagent messages carry `parent_tool_use_id`. `--forward-subagent-text` adds their text and thinking blocks.

**Agent teams.** "Agent teams are experimental and disabled by default" (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`). "In non-interactive mode with the `-p` flag, including Agent SDK sessions, Claude doesn't spawn teammates." Agent teams are not usable by an orchestrator.

**Hooks.** Events include `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Stop`, `SubagentStart`, `SubagentStop`, `SessionStart`, `SessionEnd`, `WorktreeCreate`, `WorktreeRemove`. Handler types: `command`, `http`, `mcp_tool`, `prompt`, `agent`. A `PreToolUse` hook denies with exit code 2 or with `hookSpecificOutput.permissionDecision: "deny"`. A `Stop` hook with exit code 2 prevents the stop. Hooks do not run in bare mode.

**Agent SDK.** TypeScript `@anthropic-ai/claude-agent-sdk`: `query({prompt, options})` returns a `Query` with `interrupt()`, `setPermissionMode()`, `setModel()`, `streamInput()`, `close()`. Python `claude-agent-sdk`: `query()` and `ClaudeSDKClient` (`connect`, `query`, `receive_response`, `interrupt`, `set_permission_mode`, `set_model`, `disconnect`). Options include `cwd`, `resume`, `forkSession`, `permissionMode`, `canUseTool`, `allowedTools`, `agents`, `mcpServers`, `hooks`, `systemPrompt`, `model`, `maxTurns`, `maxBudgetUsd`, `env`, `settingSources`, `pathToClaudeCodeExecutable`. The SDK "spawns a separate `claude` CLI process and talks to it over stdio". The TypeScript option `spawnClaudeCodeProcess: (options: SpawnOptions) => SpawnedProcess` lets the host supply the process. `SpawnOptions` has `command`, `args`, `cwd`, `env`, `signal`. `SpawnedProcess` has `stdin`, `stdout`, `kill`, `exitCode`, and `exit` and `error` events.

`UNVERIFIED`: the wire format that carries `interrupt()` and `canUseTool` over the stdio stream. The pages that I read do not specify it.

**Process signals.** SIGTERM makes `claude -p` exit with code 143 and leaves the turn unfinished. "To end the turn instead, send SIGINT, or call the Agent SDK's `interrupt()`."

**ACP adapter.** `@agentclientprotocol/claude-agent-acp` 0.113.0 (commit `e28b50d4`, 2026-11-27). It depends on `@anthropic-ai/claude-agent-sdk` 0.3.331 and `@agentclientprotocol/sdk` 2.12.0. Standalone executables exist for Linux, macOS, and Windows. Declared v1 capabilities: `loadSession: true`; `sessionCapabilities` `resume`, `close`, `delete`, `fork`, `list`, `additionalDirectories`, `systemPrompt`; `mcpCapabilities` `http`, `sse`, `acp`; `promptCapabilities` `image`, `embeddedContext`. It reports tool calls with permission requests, plans (TODO lists), nested subagent transcripts, and `usage_update`. Its `PromptResponse` carries the unstable `usage` field and `_meta.quota` with `token_count` (`totalTokens`, `inputTokens`, `cachedInputTokens`, `cachedWriteTokens`, `outputTokens`, `reasoningOutputTokens`) and `model_usage`. `session/new` accepts `_meta.claudeCode.options`, which the adapter forwards as Agent SDK `Options`. The adapter ignores `cwd`, `includePartialMessages`, `permissionMode`, `canUseTool`, `executable` in that object. It merges `hooks`, `mcpServers`, `disallowedTools`. `CLAUDE_AGENT_ACP_PROTOCOL` takes `v1`, `v2`, `auto`. "Steering is v1 only for now." The adapter has many JetBrains AIR extensions behind `_meta.jetbrains.air`.

### Claude Code 2.1.332: tested behaviour

Sources: `claude --help`, the CLI reference at `code.claude.com/docs/en/cli-reference`, two runs with the model alias `haiku` on 2026-11-30, and the runs of factory with the real `claude` on 2026-12-01.

#### Flags

| Need | Flag |
| --- | --- |
| Headless stream | `-p --input-format stream-json --output-format stream-json --verbose` |
| Subagent text in the stream | `--forward-subagent-text`. Without it, the stream omits the text of a subagent that runs in the foreground. |
| Role definitions | `--agents '<json>'`. One key for each role. Fields: `description`, `prompt`, and the optional `tools` and `model`. With `-p`, the value can be the path of a JSON file. |
| Role of the session | `--agent <name>` |
| All permissions approved | `--permission-mode bypassPermissions`. `--dangerously-skip-permissions` is the same. Modes: `acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk`, `plan`. |
| Resume | `--resume <session-id>`. `--session-id <uuid>` sets the ID of a new session. `--fork-session` makes a new ID on resume. |
| MCP servers | `--mcp-config <json-or-file>` and `--strict-mcp-config`. With `-p`, Claude Code waits for the servers before the first turn. |
| Model | `--model <alias-or-id>` |
| Cost limit | `--max-budget-usd <amount>` |

The runs of 2026-12-01 used `--permission-mode bypassPermissions`. The `init` line of each run has `permissionMode: "bypassPermissions"`.

#### Input

One JSON object on each line of stdin:

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"..."}]}}
```

The process reads more lines after a turn ends. It exits with status 0 when stdin closes.

#### Output events

Claude Code writes one JSON object on each line of stdout. Each event has `type`, `session_id`, and `uuid`.

| `type` and `subtype` | Fields that a harness adapter reads |
| --- | --- |
| `system`, `init` | `session_id`, `model`, `cwd`, `claude_code_version`, `permissionMode`, `tools`, `agents`, `mcp_servers`. It comes at the start of each turn, not one time. |
| `system`, `hook_started` and `hook_response` | Hooks of the user settings. They carry nothing about the turn. |
| `assistant` | `message.content[]` with `text`, `thinking`, and `tool_use` blocks, `message.usage`, `message.model`, `parent_tool_use_id`. A message of a subagent also has `agent_id` and `subagent_type`. |
| `user` | `message.content[]` with `tool_result` blocks, `parent_tool_use_id`, `tool_use_result` |
| `system`, `task_started` | `task_id`, `tool_use_id`, `subagent_type`, `description`, `prompt`, `is_backgrounded` |
| `system`, `task_updated` | `task_id`, `patch.status`, `patch.end_time` |
| `system`, `task_notification` | `task_id`, `tool_use_id`, `status`, `summary`, `usage.total_tokens`, `usage.tool_uses`, `usage.duration_ms` |
| `system`, `background_tasks_changed` | `tasks[]`, the subagents that run now |
| `system`, `thinking_tokens`, `task_summary`, `post_turn_summary` | Nothing that a turn count or a token count needs |
| `rate_limit_event` | `rate_limit_info.status`, `rate_limit_info.resetsAt` |
| `result` | `subtype`, `is_error`, `stop_reason`, `terminal_reason`, `num_turns`, `result`, `usage`, `modelUsage`, `total_cost_usd`, `permission_denials`, `subagent_stats`, `duration_ms` |

#### Tool calls, tool results, and the result text

Source: the recorded streams in `factory/tests/fixtures/claude-streams/`.

- A `tool_use` block has `id`, `name`, and `input`. `input` is a JSON object.
- A `tool_result` block has `tool_use_id`, `content`, and for some tools `is_error`. A failed call has `is_error: true`: `tool-error.jsonl` has a `Bash` call with the exit code 1 and a `Read` call of a file that does not exist. A call with no error has `is_error: false` or no `is_error`.
- `content` of a `tool_result` block is a text or a list of blocks. The recorded lists have `text` blocks, with a `text`, and `tool_reference` blocks, which have no text.
- The `result` field of a `result` line with `subtype: success` is the final answer of the lead for that turn. A `result` line with an error subtype has no `result` field.
- A session with `--max-turns 1` and a prompt that needs a tool call ends with `subtype: error_max_turns`, `is_error: true`, `stop_reason: tool_use`, `terminal_reason: max_turns`, and `errors: ["Reached maximum number of turns (1)"]`. The record is `error-max-turns.jsonl`.
- The `tools` list of the `init` line names no todo tool in a recorded stream. `UNVERIFIED`: a todo tool in a different version of Claude Code, or with different arguments.

#### Subagents and the end of a turn

- The tool call that starts a subagent has the name `Agent` in the `tool_use` block. The `init` event lists the tool as `Task`. The `task_started` event identifies a subagent in both cases.
- A subagent ran in the background by default, with `is_backgrounded: true`. The order of the stream was `background_tasks_changed` with the task, `task_started`, `task_updated` and `task_notification` with `completed`, `background_tasks_changed` with an empty list, then the first `result`. This `result` has no `origin`. Then Claude Code started a turn by itself: `init`, `assistant`, and a second `result` with `origin.kind: "task-notification"` and `origin.runId` equal to the `run_id` of the task. One prompt can give more than one `result`.
- A prompt is complete when its own `result`, the one with no `origin`, came and each background task that the turn started is closed.
- A background task closes in one of two ways. The first is its `task-notification` result. The second is a tool result of the lead that comes after the `task_notification` line of the task and before the own `result` of the prompt. In the second case the lead read the notification inside the turn, and Claude Code writes no `task-notification` result. 1 of 10 launches with a subagent had the second form.
- One race stays. A notification after the last tool result of the lead and before its next model request keeps the prompt open.
- The `tasks` list of `background_tasks_changed` does not show that a prompt is complete. The list is empty before the first `result`.
- Each task event, `task_started`, `task_updated`, and `task_notification`, has a `run_id`. A background task has `is_backgrounded: true` in `task_started` or in the `patch` of `task_updated`.
- The lead can call `ScheduleWakeup`. Claude Code then starts a turn that no prompt asked for.
- `UNVERIFIED`: two background tasks at one time, a task that fails, a background Bash command, a foreground subagent.

#### Session and process

- `claude --version` prints `2.1.332 (Claude Code)`. The `init` line has `2.1.332`.
- `--session-id <uuid>` fixes the session ID of a new session. Each line of the stream had that ID.
- Hook lines of the user settings come before the first prompt. The `init` line comes only after the first prompt.
- Claude Code refuses `--resume` together with `--session-id` and writes no line, unless `--fork-session` is present.
- `--resume` with a session ID that does not exist gives one line on stderr, one `result` line with `subtype: error_during_execution`, no `init` line, and exit status 1.
- A budget error gives a `result` with `subtype: error_max_budget_usd`.
- With `--strict-mcp-config --setting-sources project`, the `init` line has no setting of the user. The managed hooks of the machine still run. On this machine each stream starts with 8 hook lines, and the program of a hook leaves a process in the workspace for about 40 seconds.
- A `thinking` block of a real stream has an empty text.
- The login of `claude` needs only `HOME` in the environment.
- `claude` writes its own session files below `~/.claude/projects/` for each session and each subagent.
- `UNVERIFIED`: the control message that interrupts a turn in progress. A signal to the process stops the turn without such a message.
- `UNVERIFIED`: each `subtype` value of a `result` that is an error, other than the two above.

#### Tokens and cost

- `usage.input_tokens` does not include cached tokens. The cached tokens are in `cache_read_input_tokens` and `cache_creation_input_tokens`.
- `result.usage` holds the tokens of the lead for that one `result`. It does not include the subagents.
- `result.modelUsage` is a total for each model, with the subagents. For a resumed session it includes the earlier processes of the session. The source is the cost tracking page of the Agent SDK. Its fields are `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, and `costUSD`.
- `result.total_cost_usd` is a total, with the same rule for a resumed session.
- Each `result` has `model_usage_since_last_result`. It holds the usage of each model after the last `result`, with `costUSD`. In the runs it was equal to the difference of `modelUsage` between two `result` lines. `UNVERIFIED`: its value in the first `result` after a resume.
- The only token number of one subagent is `task_notification.usage.total_tokens`.
- A turn that a signal stops, or that ends with the process, has no `result` line. No usage event holds its tokens.
- `rate_limit_info.status` can be `allowed_warning`. That value is not a limit.

### Codex

Sources: `openai/codex` at commit `ae78265f` (2026-11-30) and the Codex docs.

**`codex exec`.** `codex exec "<prompt>"` runs one task. The prompt can come from stdin (`codex exec -`). `--json` makes stdout a JSONL stream. Event types: `thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.*`, `error`. `turn.completed` carries `usage` with `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`. Flags: `-o`/`--output-last-message`, `--output-schema`, `--sandbox` (default read-only; `workspace-write`, `danger-full-access`), `--skip-git-repo-check`, `--ephemeral`. Codex does not support `--full-auto`. Resume: `codex exec resume <SESSION_ID>` or `codex exec resume --last`. Auth: saved CLI auth, or `CODEX_API_KEY` for one run. The stream is one-way. There is no approval channel.

**`codex app-server`.** JSON-RPC 2.0 "with the `"jsonrpc":"2.0"` header omitted on the wire". Transports: `--listen stdio://` (default, JSONL), `--listen ws://IP:PORT` ("experimental and unsupported"), `--listen unix://PATH`, `--listen off`. Handshake: `initialize` with `clientInfo` and `capabilities` (`experimentalApi`, `optOutNotificationMethods`), then the `initialized` notification.

| Purpose | Method | Notes |
|---|---|---|
| New thread | `thread/start` | Params include `model`, `cwd`, `approvalPolicy`, `sandbox`, `dynamicTools` (experimental). Returns `thread.id`. |
| Resume, fork | `thread/resume`, `thread/fork` | By `threadId`. |
| Turn | `turn/start` | Params `threadId`, `input[]` (`text`, `image`, `localImage`, `skill`, `mention`), optional `cwd`, `approvalPolicy`, `sandboxPolicy`, `model`, `effort`, `summary`, `outputSchema`. |
| Mid-turn input | `turn/steer` | Appends input to the active turn. |
| Cancel | `turn/interrupt` | The turn ends with `status: "interrupted"`. |
| Review | `review/start` | Items `enteredReviewMode`, `exitedReviewMode`. |
| Other | `thread/list`, `thread/read`, `thread/archive`, `thread/compact/start`, `model/list`, `command/exec` | |

Notifications in a turn: `turn/started`, `item/started`, `item/completed`, `item/agentMessage/delta`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta`, `item/plan/delta`, `turn/plan/updated`, `turn/diff/updated`, `thread/tokenUsage/updated`, `turn/completed`, `error` (with `willRetry`). `turn.status` values: `completed`, `interrupted`, `failed`, `inProgress`. Item types in the schema: `userMessage`, `agentMessage`, `plan`, `reasoning`, `commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`, `collabAgentToolCall`, `subAgentActivity`, `webSearch`, `imageView`, `contextCompaction`, and more. The docs page names the collaboration item `collabToolCall`.

Server requests: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/call`, `item/tool/requestUserInput`, `mcpServer/elicitation/request`. Decisions: `accept`, `acceptForSession`, `decline`, `cancel`.

Token usage: `thread/tokenUsage/updated` carries `tokenUsage.total` and `tokenUsage.last`. Each has `inputTokens`, `cachedInputTokens`, `cacheWriteInputTokens`, `outputTokens`, `reasoningOutputTokens`, `totalTokens`. `tokenUsage.modelContextWindow` gives the window size. The app-server reports no cost in currency.

Schema generation: `codex app-server generate-json-schema --out <dir>` and `generate-ts`. "The output matches the specific Codex version that generated it."

**SDKs.** TypeScript `@openai/codex-sdk`: "wraps the `codex` CLI"; it runs `codex exec --experimental-json`. API: `new Codex()`, `startThread({workingDirectory, skipGitRepoCheck})`, `thread.run()`, `thread.runStreamed()`, `resumeThread(id)`. "Threads are persisted in `~/.codex/sessions`." Python `openai-codex`: `Codex().thread_start()`, `thread.run()`; its docs refer to the app-server.

**Subagents.** Built-in agents: `default`, `worker`, `explorer`. Custom agents are TOML files in `~/.codex/agents/` or `.codex/agents/`. Required fields: `name`, `description`, `developer_instructions`. Optional: `model`, `model_reasoning_effort`, and feature switches. A custom agent file cannot set `sandbox_mode`, `approval_policy`, or `mcp_servers`. Config keys: `agents.enabled` (default `true`), `agents.max_concurrent_threads_per_session` (`agents.max_threads` is a legacy alias), `agents.default_subagent_model`. Subagents inherit the sandbox and approval settings of the parent turn. "In non-interactive flows, or when no fresh approval can surface, actions needing approval fail and the error returns to the parent." Thread list filters `parentThreadId` and `ancestorThreadId` exist (experimental). `UNVERIFIED`: that subagents work the same under `codex exec` and under the app-server; the subagent docs page names only the app, CLI, IDE, and web surfaces.

**Remote pieces in Codex.** `codex exec-server` is "a small JSON-RPC server for spawning and controlling subprocesses". It listens on `ws://IP:PORT`. The app-server can register it as an environment (`environment/add`, `environments.toml`). Notifications `thread/environment/connected` and `thread/environment/disconnected` exist. `codex-app-server-daemon` "is experimental" and "is intended for Codex instances launched over SSH". Inference: Codex can split the agent loop from the command executor without help from the orchestrator. This is a Codex-only feature.

**ACP adapter.** `@agentclientprotocol/codex-acp` 2.12.1 (commit `68096e5a`, 2026-11-27), TypeScript. "It starts the Codex App Server, translates ACP requests into Codex operations, and maps Codex events back into the client." It depends on `@openai/codex` `^0.172.0`. Declared v1 capabilities: `loadSession: true`; `sessionCapabilities` `resume`, `list`, `close`, `delete`, `fork`, `additionalDirectories`, `systemPrompt`; `mcpCapabilities` `http: true`, `sse: false`, `acp`. It maps `thread/tokenUsage/updated` to `usage_update` (`used` from `last.totalTokens`, `size` from `modelContextWindow`). Environment: `CODEX_API_KEY`, `OPENAI_API_KEY`, `CODEX_PATH`, `CODEX_CONFIG` (JSON merged into the Codex config), `MODEL_PROVIDER`, `INITIAL_AGENT_MODE` (`read-only`, `workspace-write`, `agent`, `agent-full-access`, `permission-profile:<profile-id>`), `NO_BROWSER`. Codex subagents appear as ACP child sessions. The older `zed-industries/codex-acp` repository has its last commit on 2026-07-22.

### Codex 0.156.1: the app-server schema

Sources: `codex --help`, `codex app-server --help`, and the schema from `codex app-server generate-json-schema --out <dir>`. The schema is the exact wire format of the Codex version that wrote it.

- `codex app-server` uses JSON-RPC on stdio by default, `--listen stdio://`.
- The client requests are `initialize`, which requires `clientInfo`, `thread/start`, `thread/resume`, `turn/start`, which requires `threadId` and `input`, and `turn/interrupt`, which requires `threadId` and `turnId`. The client notification is `initialized`.
- `thread/start` accepts `cwd`, `model`, `developerInstructions`, `baseInstructions`, `approvalPolicy`, `sandbox`, and `config`. The values of `approvalPolicy` are `untrusted`, `on-request`, and `never`. The values of `sandbox` are `read-only`, `workspace-write`, and `danger-full-access`.
- The server notifications are `thread/started`, `turn/started`, `turn/completed`, `item/started`, `item/completed`, `item/agentMessage/delta`, `thread/tokenUsage/updated`, `error`, and `warning`. The values of `turn.status` in `turn/completed` are `completed`, `interrupted`, `failed`, and `inProgress`.
- `thread/tokenUsage/updated` has `threadId`, `turnId`, and `tokenUsage` with `total` and `last`. Each one has `inputTokens`, `cachedInputTokens`, `cacheWriteInputTokens`, `outputTokens`, `reasoningOutputTokens`, and `totalTokens`. `inputTokens` includes the cached tokens.
- The item types include `agentMessage`, `reasoning`, `commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`, `plan`, `collabAgentToolCall`, and `subAgentActivity`. A `collabAgentToolCall` has `tool`, `status`, `senderThreadId`, `receiverThreadIds`, `agentsStates`, `prompt`, and `model`. The values of `tool` include `spawnAgent`, `wait`, and `closeAgent`.
- `turn/plan/updated` has `threadId`, `turnId`, `explanation`, and `plan`. Each element of `plan` has a `step` and a `status`. The values of `status` are `pending`, `inProgress`, and `completed`. `plan` is the whole plan.
- An `agentMessage` item has `id`, `text`, and `phase`. The values of `phase` are `commentary`, `final_answer`, and `null`. A `reasoning` item has `id`, `summary`, and `content`. `summary` and `content` are lists of texts.
- A `commandExecution` item has `id`, `command`, `cwd`, `status`, `aggregatedOutput`, and `exitCode`. The values of `status` are `inProgress`, `completed`, `failed`, and `declined`. `aggregatedOutput` is a text or `null`.
- A `fileChange` item has `id`, `changes`, and `status`. Each element of `changes` has `path`, `kind`, and `diff`.
- An `mcpToolCall` item has `id`, `server`, `tool`, `arguments`, `status`, `result`, and `error`. The values of `status` are `inProgress`, `completed`, and `failed`. `result` is `null` or has a `content` list of MCP content blocks. `error` is `null` or has a `message`.
- The values of `status` of a `collabAgentToolCall` item are `inProgress`, `completed`, `failed`, and `interrupted`.
- The server requests that need an answer are `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/call`, `item/tool/requestUserInput`, and `mcpServer/elicitation/request`.
- A custom agent is one TOML file in `~/.codex/agents/` or `.codex/agents/`. The required fields are `name`, `description`, and `developer_instructions`. The optional fields are `model` and `model_reasoning_effort`. The source is `learn.chatgpt.com/docs/agent-configuration/subagents`.
- `UNVERIFIED`: a `codex app-server` thread loads the files in `.codex/agents/`.
- `UNVERIFIED`: each behaviour at run time. The research of 2026-11-30 started no Codex session.

### Symphony

Source: `openai/symphony` at commit `be10a1b7` (2026-09-15), `SPEC.md` and the Elixir reference.

- One coding agent per issue. The spec has no role agent, subagent, or review-stage concept. Tracker states (for example `Rework` in the sample `WORKFLOW.md`) cause a new dispatch of the same single agent.
- Launch: `bash -lc <codex.command>` with the workspace as cwd. Default command `codex app-server`. Recommended maximum line size 10 MB.
- The runner starts a thread, starts the first turn with the rendered prompt, and starts continuation turns on the same thread (`agent.max_turns`, default 20). `session_id = "<thread_id>-<turn_id>"`.
- Timeouts: `codex.read_timeout_ms` 5000, `codex.turn_timeout_ms` 3600000 (silence interval, not total run time), `codex.stall_timeout_ms` 300000.
- Runtime events to the orchestrator: `session_started`, `startup_failed`, `turn_completed`, `turn_failed`, `turn_cancelled`, `turn_ended_with_error`, `turn_input_required`, `approval_auto_approved`, `unsupported_tool_call`, `notification`, `other_message`, `malformed`.
- Approval policy is implementation-defined. A run "MUST NOT stall indefinitely waiting for user input".
- Orchestrator tools reach the agent as Codex `dynamicTools` on `thread/start`. The app-server calls back with `item/tool/call`. The adapter hooks are `agent_tool_specs()`, `secret_environment_names()`, `execute_agent_tool(name, arguments, context={issue})`. Tracker credentials are removed from the child environment.
- Token accounting: prefer absolute thread totals (`thread/tokenUsage/updated`), track deltas, ignore `last_token_usage` for totals.
- Workspace: `<workspace.root>/<workspace_key>`. Hooks `after_create`, `before_run`, `after_run`, `before_remove`, with `hooks.timeout_ms` (default 60000). The spec requires no VCS step. Hooks populate the workspace.
- Safety invariants: cwd equals the workspace path; the workspace path stays under the workspace root; the workspace key contains only `[A-Za-z0-9._-]`, with a hash suffix if sanitisation changed it. The Elixir `PathSafety.canonicalize` resolves symlinks segment by segment.
- SSH worker extension (Appendix A): `worker.ssh_hosts`, `worker.max_concurrent_agents_per_host`. "`workspace.root` is interpreted on the remote host." "The coding-agent app-server is launched over SSH stdio instead of as a local subprocess." The Elixir code runs `ssh [-F $SYMPHONY_SSH_CONFIG] -T [-p <port>] <host> "bash -lc '<cd workspace && exec codex app-server>'"`. Workspace creation, hooks, and removal are also remote shell commands over the same SSH call form.

### A2A and MCP (contrast)

**A2A (Agent2Agent).** Version 1.0.0. Bindings: JSON-RPC, gRPC, HTTP+JSON/REST. Objects: `AgentCard`, `Task`, `Message`, `Part`, `Artifact`. Operations: `SendMessage`, `SendStreamingMessage`, `GetTask`, `ListTasks`, `CancelTask`, `SubscribeToTask`. Task states include `TASK_STATE_WORKING`, `TASK_STATE_INPUT_REQUIRED`, `TASK_STATE_COMPLETED`, `TASK_STATE_FAILED`, `TASK_STATE_CANCELED`. Agents collaborate "without needing to share their internal thoughts, plans, or tool implementations". The ACP docs say: "Use ACP when a program drives an Agent and stays involved during each turn. Use A2A when an agent hands a task to another agent, often one run by a different party."

A2A has no working directory, no tool call stream, no diff, no permission request, and no usage report.

**MCP (Model Context Protocol).** Specification revision 2026-07-28. Roles: hosts, clients, servers. Servers offer resources, prompts, tools. Base protocol: JSON-RPC, "Stateless, self-contained requests". MCP gives an agent tools and data. It does not drive an agent session. The ACP docs say: "You don't choose between them. Most ACP Agents are also MCP clients."

Inference: MCP is the correct layer for tools that the orchestrator gives to the agent (tracker access, spawn a sibling agent). It is not a runner protocol.

## Comparison matrix

### Harness protocols

| Capability | ACP v1 (stable) | Claude Code native (`stream-json` / Agent SDK) | Codex `app-server` | Codex `exec --json` |
|---|---|---|---|---|
| Transport | stdio | stdio (CLI subprocess) | stdio; `ws://` experimental; `unix://` | stdout only |
| Framing | JSON-RPC 2.0, one message per line | JSON objects, one per line, not JSON-RPC | JSON-RPC 2.0 without the `jsonrpc` field, one per line | JSON objects, one per line |
| Handshake | `initialize` | none (first event `system`/`init`) | `initialize` + `initialized` | none |
| Create session | `session/new` | process start (`--session-id`) | `thread/start` | process start |
| Working directory | `cwd` on `session/new` | process cwd; SDK `cwd` | `cwd` on `thread/start` and `turn/start` | `-C`, process cwd |
| Resume | `session/load`, `session/resume` | `--resume`, `--continue` | `thread/resume` | `codex exec resume` |
| Send a turn | `session/prompt` | stdin user message | `turn/start` | argument or stdin, one turn per process |
| Turn end signal | `session/prompt` response `stopReason` | `result` message | `turn/completed` | `turn.completed`, `turn.failed` |
| Text stream | `agent_message_chunk`, `agent_thought_chunk` | `assistant`, `stream_event` | `item/agentMessage/delta`, `item/reasoning/textDelta` | `item.*` |
| Tool calls | `tool_call`, `tool_call_update` | `tool_use` and `tool_result` blocks | `item/started`, `item/completed` by item type | `item.started`, `item.completed` |
| Plan | `plan`, `plan_update` | TODO tool calls | `turn/plan/updated`, `item/plan/delta` | plan items |
| Permission request | `session/request_permission` | SDK `canUseTool`; `--permission-prompt-tool`; `PermissionRequest` hook | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` | none |
| Unattended policy | not in protocol; mode config option per agent | `--permission-mode`, `--allowedTools`, `--permission-prompts none` | `approvalPolicy`, `sandbox`, `sandboxPolicy` | `--sandbox` |
| Cancel | `session/cancel` | SIGINT; SDK `interrupt()` | `turn/interrupt` | kill the process |
| Mid-turn input | not in v1 (adapter extension `_session/steering`) | queued stdin message | `turn/steer` | no |
| Token usage per turn | Draft (`usage` in unstable schema) | `result.usage`, `result.modelUsage` | `thread/tokenUsage/updated` (`total`, `last`) | `turn.completed.usage` |
| Context window use | `usage_update` `used`, `size` | `ModelUsage.contextWindow` | `modelContextWindow` | no |
| Cost | `usage_update.cost` (optional, cumulative) | `total_cost_usd` (client estimate) | no | no |
| System prompt | `systemPrompt` (capability) | `--append-system-prompt`, `--system-prompt` | `baseInstructions`, `developerInstructions` (`UNVERIFIED` in docs excerpt) | config |
| Model select | config option `category: "model"` | `--model` | `model` on thread or turn | `--model` (`UNVERIFIED` on the docs page) |
| MCP servers from client | `mcpServers` on `session/new` | `--mcp-config` | Codex config (`CODEX_CONFIG`, `config.toml`) | config |
| Inline client tools | Draft MCP-over-ACP (`mcp/message`) | SDK in-process MCP server | `dynamicTools` + `item/tool/call` (experimental) | no |
| Subagent definitions | not in protocol | `.claude/agents/*.md`, `--agents`, SDK `agents` | `.codex/agents/*.toml` | same files |
| Subagent events | `subagent_update`, child `sessionId` | `parent_tool_use_id` | `collabAgentToolCall`, `subAgentActivity` items | `UNVERIFIED` |
| Budget limit | no | `--max-turns`, `--max-budget-usd` | no (`UNVERIFIED`) | no |
| Structured final output | no | `--json-schema`, `structured_output` | `outputSchema` | `--output-schema` |
| Stability | v1 stable; v2 Preview | CLI and SDK released; fields grow often | "source of truth" is the generated schema of each version | released |

### Execution environments

| Environment | Create | Run a process and attach stdio | Credentials in | Cleanup | Isolation and cost |
|---|---|---|---|---|---|
| Git worktree, same machine | `git worktree add [-b <branch>] <path> [<commit-ish>]` | local spawn with pipes | inherits the user home; pass env | `git worktree remove [-f] <worktree>`, `git worktree prune` | No isolation. Shared `.git`, shared home, shared network. Fastest. |
| Clone per task | `git clone` into the workspace (hook) | local spawn with pipes | same | delete the directory | No process isolation. Independent `.git`. More disk and time. |
| Docker container | `docker run -d` with a keep-alive main process and a mounted workspace (`UNVERIFIED`, not read in the Docker docs) | `docker exec -i [-w <dir>] [-e K=V] [-u <user>] <container> <argv>` | `-e`, `--env-file`, mounted files | `docker rm -f` (`UNVERIFIED`, not read in the Docker docs) | File system and process isolation. Network isolation is optional. Image build and start time. |
| Dev container | `devcontainer up --workspace-folder <path>` | `devcontainer exec --workspace-folder <path> <cmd>` | `devcontainer.json`, env | The CLI reference lists no stop or down command. Remove the container with Docker. | Same as Docker. Reuses the repository's own container definition. |
| Remote host over SSH | `ssh -T <host> "bash -lc '<mkdir and hooks>'"` | `ssh -T [-p <port>] <host> "bash -lc 'cd <ws> && exec <agent-cmd>'"` | must exist on the host; or env in the remote command | `ssh ... 'rm -rf <ws>'` after `before_remove` | Machine boundary only. Host drift. One SSH session per agent process. |
| E2B | SDK sandbox create | `commands.run(cmd, {background: true})`; write with `sendStdin(pid, data)`; read with `onStdout`; `commands.connect(pid)` reattaches | `UNVERIFIED` | `UNVERIFIED` | Default command timeout 60 s; `timeoutMs: 0` disables it. The Python SDK needs `stdin=True` at start and has `close_stdin`. This row comes from a search summary of the E2B docs, so treat the exact names as `UNVERIFIED`. |
| Daytona | SDK sandbox create | `createSession`; `executeSessionCommand` with `runAsync: true`; read with `getSessionCommandLogs`; write with `sendSessionCommandInput` | `env` on exec | sandbox delete (`UNVERIFIED` method name) | Sandbox. "SendSessionCommandInput is not available in Go SDK." |
| Modal | `modal.Sandbox.create(app=...)` | `p = sb.exec(...)`; `p.stdin.write`, `p.stdin.drain()`, `p.stdin.write_eof()`; iterate `p.stdout` | Modal secrets (`UNVERIFIED` on the page read) | `sb.terminate()` | Container sandbox. Python SDK shown. |
| Fly.io Sprites | `sprite create <name>` | `sprite exec --stdin -- <cmd>` ("Read and forward stdin (non-TTY only)") | `UNVERIFIED` | `sprite destroy <name>` | Persistent VM with `sprite checkpoint create` and `sprite restore`. "Sprites pause when idle." Piped stdin "cannot reconnect safely after a connection loss". |
| Cloudflare Sandbox SDK | SDK | `exec()`, `execStream()`, `startProcess()`, `streamProcessLogs()`, `killProcess()` | `env` option | `destroy()` | Container. The commands page documents no stdin write to a running process. |

### How stdio crosses each boundary

ACP and the Codex app-server need a clean 8-bit byte stream in both directions, with stderr on a different stream.

- **Local.** Spawn the agent with three pipes. Do not allocate a pseudo-terminal.
- **SSH.** `ssh -T <host> <remote-command>`, the form that Symphony uses. `UNVERIFIED` (the OpenSSH manual was not available during this research): `-T` disables the pseudo-terminal, the stdin and stdout of the local `ssh` process are the stdin and stdout of the remote command, and remote stderr arrives on the stderr of the local `ssh` process. Symphony's Elixir port merges stderr into stdout (`:stderr_to_stdout`). Inference: do not copy that for ACP, because ACP agents log on stderr and a merged stream breaks the JSON framing.
- **Docker.** `docker exec -i <container> <argv>`. `-i` means "Keep STDIN open even if not attached". Do not pass `-t`. Inference: a TTY changes line endings and echoes input, which corrupts JSON lines. The command "only runs while the container's primary process (`PID 1`) is running".
- **Dev container.** `devcontainer exec --workspace-folder <path> <argv>`. Inference: it forwards stdio like `docker exec -i`. `UNVERIFIED`.
- **Sandbox SDKs with a stdin call (E2B, Daytona, Modal).** There is no pipe. The environment adapter builds one: each write becomes a `sendStdin` / `sendSessionCommandInput` / `stdin.write` call, and each stdout callback or log chunk goes into a line buffer. The adapter must keep the order of chunks and must split on `\n` itself.
- **Sandbox CLI (Sprites).** Spawn `sprite exec --stdin -- <argv>` locally. The local process then has normal pipes.
- **Sandbox without a stdin call (Cloudflare).** Inference: run a network transport inside the sandbox and expose a port. Options: `codex app-server --listen ws://IP:PORT` (Codex only, "experimental and unsupported"), `copilot --acp --port <n>` (Copilot only), or a small bridge process from stdio to WebSocket. The ACP remote transport RFD will remove this need when it is complete.

Inference: process termination differs by boundary. Local: close stdin, then signal. SSH without a TTY: killing the local `ssh` does not always kill the remote process, so the remote command must exit when stdin closes (ACP agents do: "Close stdin, terminate subprocess"), and the environment adapter needs a remote kill as a fallback. Sandboxes: use the provider kill call.

## Existing standards

| Standard | Covers | Implemented by | Sufficient for the runner contract? |
|---|---|---|---|
| ACP v1 | Session, turn, update stream, tool calls, plans, permission requests, cancel, resume, MCP pass-through, context and cost | 46 registry agents; Claude and Codex through adapters; clients Zed, JetBrains | Almost. Gaps: per-turn token usage, unattended permission policy, role definitions, budget limits, remote transport. |
| ACP v2 (Preview) | Same, plus background work, required session methods, idempotent prompts | Claude and Codex adapters; Rust and TypeScript SDKs | Not yet. "It is not frozen." |
| Codex app-server protocol | Thread, turn, item, approvals, token usage, dynamic tools | Codex only | No. Single vendor. Symphony uses it. |
| Claude `stream-json` | Messages, result with cost | Claude Code only | No. Single vendor. |
| A2A 1.0 | Opaque task delegation between agents | Many agent platforms | No. Wrong layer. |
| MCP 2026-07-28 | Tools and data for an agent | All harnesses in scope | No. It is the tool channel, not the session channel. |
| Dev Container spec | Container definition for a workspace | `devcontainer` CLI, editors | Partly. It can define one environment type. |

No open standard exists for the execution environment interface (create workspace, exec with stdio, destroy). Each sandbox vendor has its own SDK.

## Sources

All accessed 2026-11-30.

ACP
- https://github.com/agentclientprotocol/agent-client-protocol at commit `927e31867b31b1e3c961c7edee7e3680b90be718`. Files read: `docs/protocol/v1/overview.mdx`, `transports.mdx`, `initialization.mdx`, `session-setup.mdx`, `prompt-turn.mdx`, `tool-calls.mdx`, `agent-plan.mdx`, `subagents.mdx`, `session-config-options.mdx`; `docs/protocol/v2/migration.mdx`, `prompt-lifecycle.mdx`; `docs/announcements/acp-v2-preview.mdx`, `acp-v2-draft.mdx`, `sdk-1-0-releases.mdx`, `session-usage-stabilized.mdx`; `docs/rfds/end-turn-token-usage.mdx`, `session-usage.mdx`, `streamable-http-websocket-transport.mdx`, `mcp-over-acp.mdx`; `docs/get-started/agents.mdx`, `related-protocols.mdx`, `_registry_agents.mdx`; `docs/libraries/*.mdx`; `docs/docs.json`; `schema/v1/schema.json`, `schema.unstable.json`, `meta.json`, `CHANGELOG.md`; `schema/v2/schema.json`, `CHANGELOG.md`.
- https://agentclientprotocol.com (rendered form of the same docs).
- https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json
- https://github.com/agentclientprotocol/claude-agent-acp at commit `e28b50d4f401dc9c3a4fdc8eda27e29989658ba8` (cloned through the redirect from `zed-industries/claude-code-acp`). Files read: `README.md`, `package.json`, `src/v1/acp-agent.ts`, `src/session-usage.ts`, `src/session-mode.ts`, `src/new-session-meta.ts`.
- https://github.com/agentclientprotocol/codex-acp at commit `68096e5a80fb5705a86332edd0039d0afd68168c`. Files read: `README.md`, `package.json`, `src/CodexAcpServer.ts`, `src/CodexEventHandler.ts`.
- https://github.com/zed-industries/codex-acp at commit `296069e841634cd4bb9bc4515602d836e49231ec` (last commit date only).

Claude Code
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/agent-teams
- https://code.claude.com/docs/en/hooks
- https://code.claude.com/docs/en/agent-sdk/typescript
- https://code.claude.com/docs/en/agent-sdk/python
- https://code.claude.com/docs/en/agent-sdk/hosting
- https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode

Codex
- https://github.com/openai/codex at commit `ae78265f08244e7543e783f217a8b07102653208`. Files read: `codex-rs/app-server/README.md`, `codex-rs/app-server-protocol/schema/json/ClientRequest.json`, `ServerNotification.json`, `ServerRequest.json`, `ClientNotification.json`, `codex-rs/exec-server/README.md`, `codex-rs/app-server-daemon/README.md`, `sdk/typescript/README.md`, `sdk/typescript/src/exec.ts`, `sdk/python/README.md`, `docs/exec.md`.
- https://learn.chatgpt.com/docs/app-server (redirect target of https://developers.openai.com/codex/app-server)
- https://learn.chatgpt.com/docs/non-interactive-mode (redirect target of https://developers.openai.com/codex/noninteractive)
- https://learn.chatgpt.com/docs/agent-configuration/subagents.md

Symphony
- https://github.com/openai/symphony at commit `be10a1b79df723d6d7612b5651c8522704dafb2e`. Files read: `SPEC.md` (sections 5.3, 9, 10, 13.5, 15, Appendix A), `elixir/lib/symphony_elixir/ssh.ex`, `codex/app_server.ex`, `workspace.ex`, `path_safety.ex`, `elixir/WORKFLOW.md`, `elixir/README.md`.

Other agents
- https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/acp-mode.md
- https://opencode.ai/docs/acp/
- https://cursor.com/docs/cli/acp
- https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server
- https://block.github.io/goose/docs/guides/acp-clients (HTTP 503; not read)

Other protocols
- https://a2a-protocol.org/latest/specification/
- https://modelcontextprotocol.io/specification/latest

Execution environments
- `git worktree -h`, git 2.56.1 (local).
- https://docs.docker.com/reference/cli/docker/container/exec/
- https://containers.dev/implementors/reference/
- https://e2b.dev/docs/commands/background and the E2B SDK reference pages under https://docs.e2b.dev/sdk-reference/ (read through a search summary; the stdin page returned HTTP 404)
- https://www.daytona.io/docs/en/process-code-execution/
- https://modal.com/docs/guide/sandbox-spawn
- https://docs.fly.io/sprites/cli/commands
- https://developers.cloudflare.com/sandbox/api/commands/
