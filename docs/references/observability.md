# Observability: data model, standards, and sources

Date of research: 2026-11-30. Each statement comes from a primary source in `Sources`, unless the
statement has the mark `UNVERIFIED` or starts with "Inference:".

## 1. Question

Which telemetry models and standards exist for a program that runs coding agents? Where does each
number come from: task success and failure, latency, retries, queue time, and LLM token usage and
cost? What do published tools record about the history of one agent run?

## 2. Summary

- Claude Code gives token counts in the `result` line of its stream. Codex gives them in
  `thread/tokenUsage/updated`. ACP alone gives no token counts.
- Each OTel GenAI convention has the status `Development`. The conventions are in their own
  repository, `open-telemetry/semantic-conventions-genai`, from version 0.1.0.
- A token count is a fact from the harness. A cost in currency is an estimate from a price table.
  A subscription has no bill for each token.
- Claude Code and Codex each keep a native transcript of a session on the disk of the machine
  where the harness runs.
- Symphony keeps its scheduler state in memory and reports it through a snapshot API.
- Langfuse, Phoenix, LangSmith, Braintrust, and OTel GenAI record feedback in one shape: a target
  ID, a name, a value, a comment, and a source.

## 3. Systems

### 3.1 OpenTelemetry GenAI semantic conventions

Location and status:

- The GenAI conventions moved out of `open-telemetry/semantic-conventions` into
  `open-telemetry/semantic-conventions-genai`. The old pages say "GenAI semantic conventions have
  moved" and say that the old repository does not maintain them.
- The first standalone release is `v0.1.0`. It "Depends on semantic-conventions v1.45.0". It lists
  changes since semantic-conventions v1.41.0.
- Every GenAI document has `**Status**: [Development]`. Each `gen_ai.*` attribute has the
  `Development` badge. Only `error.type`, `server.address`, and `server.port` are `Stable`.
- The README of the new repository has `## Schema URL` followed by `TODO`.

Spans (name, kind, key attributes):

| Operation | Span name | Kind | Key attributes |
| --- | --- | --- | --- |
| Model call (`gen_ai.client.inference`) | `{gen_ai.operation.name} {gen_ai.request.model}` | `CLIENT` | `gen_ai.operation.name` (Required), `gen_ai.provider.name` (Required), `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.response.id`, `gen_ai.response.finish_reasons`, `gen_ai.conversation.id`, `gen_ai.usage.*`, `error.type` |
| In-process agent (`invoke_agent` internal) | `{gen_ai.operation.name} {gen_ai.agent.name}` | `INTERNAL` | `gen_ai.operation.name` = `invoke_agent`, `invoke_workflow`, or `invoke_{framework_entrypoint}`; `gen_ai.agent.name`; `gen_ai.conversation.id`; `gen_ai.request.model`; `gen_ai.usage.input_tokens`; `gen_ai.usage.output_tokens` |
| Remote agent (`gen_ai.client.invoke_agent`) | defined in `client-invoke-agent.md` | `CLIENT` | as above, plus `gen_ai.provider.name` (Conditionally Required) |
| Tool call (`gen_ai.execute_tool`) | `execute_tool {gen_ai.tool.name}` | `INTERNAL` | `gen_ai.tool.name` (Required), `gen_ai.tool.call.id`, `gen_ai.tool.type`, `gen_ai.agent.name`, `gen_ai.conversation.id`, `error.type`; Opt-In: `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result` |
| Command execution (refinement of tool call) | `execute_tool {gen_ai.tool.name} {process.executable.name}` | `INTERNAL` | adds `gen_ai.skill.name`, `gen_ai.skill.resource.name` |
| Agent creation | `create_agent {gen_ai.agent.name}` | `CLIENT` | `gen_ai.agent.id`, `gen_ai.agent.name` |

Usage attributes on the inference span:

- `gen_ai.usage.input_tokens`: "This value SHOULD include cached tokens and input tokens of all
  modalities."
- `gen_ai.usage.output_tokens`: "This value SHOULD include reasoning tokens and tokens of all
  modalities."
- `gen_ai.usage.cache_read.input_tokens` and `gen_ai.usage.cache_write.input_tokens`: "The value
  SHOULD be included in `gen_ai.usage.input_tokens`."
- `gen_ai.usage.reasoning.output_tokens`: "The value SHOULD be included in
  `gen_ai.usage.output_tokens`."
- v0.1.0 renamed `gen_ai.usage.cache_creation.input_tokens` to
  `gen_ai.usage.cache_write.input_tokens`.
- The Anthropic page says: "Anthropic reports this separately from `input_tokens`. This value MUST
  be added to the Anthropic `input_tokens` to compute `gen_ai.usage.input_tokens`."
- The conventions define no cost attribute. A search of the `gen_ai` attribute registry for
  "cost" finds no attribute.

Other attributes that matter to an orchestrator: `gen_ai.prompt.name`, `gen_ai.prompt.version`,
`gen_ai.request.reasoning.level`, `gen_ai.conversation.compacted`,
`gen_ai.request.service_tier`, `gen_ai.response.service_tier`.

Metrics in v0.1.0:

| Metric | Instrument | Unit | Note |
| --- | --- | --- | --- |
| `gen_ai.client.inference.usage.input_tokens` | Counter | `{token}` | "including cached tokens" |
| `gen_ai.client.inference.usage.output_tokens` | Counter | `{token}` | "including reasoning tokens" |
| `gen_ai.client.inference.usage.cache_read.input_tokens` | Counter | `{token}` | subset of input |
| `gen_ai.client.inference.usage.cache_write.input_tokens` | Counter | `{token}` | subset of input |
| `gen_ai.client.inference.usage.reasoning.output_tokens` | Counter | `{token}` | subset of output |
| `gen_ai.client.inference.operation.input_tokens` | Histogram | `{token}` | distribution only; "should not be used for total usage or cost calculations" |
| `gen_ai.client.inference.operation.output_tokens` | Histogram | `{token}` | distribution only |
| `gen_ai.client.inference.duration` | Histogram | `s` | |
| `gen_ai.client.inference.time_to_first_chunk` | Histogram | `s` | |
| `gen_ai.client.inference.time_per_output_chunk` | Histogram | `s` | |
| `gen_ai.execute_tool.duration` | Histogram | `s` | |
| `gen_ai.invoke_agent.duration` | Histogram | `s` | attributes: `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.request.model`, `error.type` |
| `gen_ai.invoke_agent.inference_calls` | Histogram | `{inference_call}` | |
| `gen_ai.invoke_agent.tool_calls` | Histogram | `{tool_call}` | |
| `gen_ai.client.invoke_agent.duration` | Histogram | `s` | remote agent |
| `gen_ai.client.operation.duration` | Histogram | `s` | not used for inference, embeddings, tools, or agents |

- The usage counters have the attributes `gen_ai.operation.name`, `gen_ai.provider.name`,
  `gen_ai.token.modality` (Required; values `text`, `image`, `audio`, `unknown`),
  `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.response.service_tier`, `error.type`.
- `gen_ai.client.token.usage` (Histogram, attribute `gen_ai.token.type` with values `input` and
  `output`) is the metric in semantic-conventions v1.41.0. The v0.1.0 changelog says: "Replace
  the `gen_ai.client.token.usage` histogram and its `gen_ai.token.type` attribute with the
  `gen_ai.client.inference.operation.input_tokens` and
  `gen_ai.client.inference.operation.output_tokens` histograms for inference."
- Inference: backends and instrumentation libraries that were built before v0.1.0 still read or
  write `gen_ai.client.token.usage`. `UNVERIFIED` for each specific backend.

Events:

- `gen_ai.client.inference.operation.details` (inputs and outputs; content capture is Opt-In).
- `gen_ai.client.inference.exception`, `gen_ai.execute_tool.exception`,
  `gen_ai.invoke_agent.exception`.
- `gen_ai.evaluation.result` with `gen_ai.evaluation.name` (Required),
  `gen_ai.evaluation.score.value`, `gen_ai.evaluation.score.label`,
  `gen_ai.evaluation.explanation`, `gen_ai.response.id`. "This event SHOULD be parented to GenAI
  operation span being evaluated when possible".

Rules that affect the design:

- "Don't sum `gen_ai.usage.*` over all spans without filtering by operation name. The same tokens
  can be reported on multiple types of spans: agent and inference spans".
- A span "SHOULD cover the duration of the logical operation with all retries".
- For `gen_ai.conversation.id`: "a new UUID, a trace identifier, or a hash of request content
  SHOULD NOT be used as a fallback value."
- `gen_ai.agent.name` "MUST have low cardinality".

### 3.2 Claude Code: OpenTelemetry export

Configuration:

- `CLAUDE_CODE_ENABLE_TELEMETRY=1` enables export. `OTEL_METRICS_EXPORTER` accepts `otlp`,
  `prometheus`, `console`, `none`. `OTEL_LOGS_EXPORTER` accepts `otlp`, `console`, `none`.
- `OTEL_EXPORTER_OTLP_PROTOCOL` accepts `grpc`, `http/json`, `http/protobuf`.
  `OTEL_EXPORTER_OTLP_ENDPOINT` sets the collector.
- `OTEL_METRIC_EXPORT_INTERVAL` defaults to 60000 ms. `OTEL_LOGS_EXPORT_INTERVAL` defaults to
  5000 ms. `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` defaults to `delta`.
- Traces are beta. They need `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` and
  `OTEL_TRACES_EXPORTER`.
- Content is redacted by default. The gates are `OTEL_LOG_USER_PROMPTS`,
  `OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_TOOL_CONTENT`,
  `OTEL_LOG_RAW_API_BODIES`. `CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH` defaults to 61440.

Custom attributes (task id):

- `OTEL_RESOURCE_ATTRIBUTES="key1=value1,key2=value2"`. The documentation says: "Claude Code
  attaches these values as attributes on every metric datapoint and event record, in addition to
  sending them in the OTLP resource block."
- Values cannot contain spaces. Characters outside the allowed range must be percent-encoded.
- "Each custom key becomes a label on every metric series, so high-cardinality values increase
  storage cost". `OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES=false` keeps the keys in the resource
  block only.
- Custom keys do not override standard attributes such as `session.id`.
- The Agent SDK passes these through `options.env`.

Standard attributes: `session.id`, `app.version` (off by default), `organization.id`,
`user.account_uuid`, `user.id`, `user.email`, `terminal.type`. Events also have `prompt.id`,
`agent_id`, `parent_agent_id`, `workflow.run_id`.

Metrics:

| Metric | Unit | Extra attributes |
| --- | --- | --- |
| `claude_code.session.count` | none | |
| `claude_code.lines_of_code.count` | none | |
| `claude_code.pull_request.count` | none | |
| `claude_code.commit.count` | none | |
| `claude_code.cost.usage` | `USD` | `model`, `query_source` (`main`, `subagent`, `auxiliary`, ...), `speed`, `effort`, `agent.name`, `skill.name`, `plugin.name`, `mcp_server.name`, `mcp_tool.name` |
| `claude_code.token.usage` | `tokens` | `type` (`input`, `output`, `cacheRead`, `cacheCreation`), `model`, `query_source`, and the attribution attributes above |
| `claude_code.code_edit_tool.decision` | none | |
| `claude_code.active_time.total` | `s` | |

- The `input` type "excludes tokens read from or written to the prompt cache".
- "Cost metrics are approximations."
- "Claude Code doesn't set `gen_ai.usage.*` attributes." To get the OTel value, "add
  `input_tokens`, `cache_read_tokens`, and `cache_creation_tokens`".

Events (OTel logs), each named `claude_code.<name>`: `user_prompt`, `assistant_response`,
`tool_result`, `api_request`, `api_error`, `api_refusal`, `api_request_body`,
`api_response_body`, `tool_decision`, `api_retries_exhausted`, `compaction`,
`subagent_completed`, `permission_mode_changed`, and others.

- `api_request` has `model`, `cost_usd`, `cost_usd_micros`, `duration_ms`, `input_tokens`,
  `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `cache_creation_5m_tokens`,
  `cache_creation_1h_tokens`, `request_id`, `query_source`, `effort`.
- `tool_result` has `tool_name`, `tool_use_id`, `success`, `duration_ms`, `error_type`,
  `decision_type`, `decision_source`, `tool_input_size_bytes`, `tool_result_size_bytes`.
- `api_error` has `error`, `status_code`, `duration_ms`, `attempt`.
- `subagent_completed` has `agent_type`, `total_tool_uses`, `duration_ms`, `model`. Its
  `total_tokens` is "Not a sum across the run".

Traces (beta):

| Span | Parent span |
| --- | --- |
| `claude_code.interaction` | None. It is the root. |
| `claude_code.llm_request` | `claude_code.interaction` |
| `claude_code.hook` | `claude_code.interaction` |
| `claude_code.tool` | `claude_code.interaction` |
| `claude_code.tool.blocked_on_user` | `claude_code.tool` |
| `claude_code.tool.execution` | `claude_code.tool` |
| `claude_code.llm_request` and `claude_code.tool` of a subagent | The `claude_code.tool` span of the `Agent` tool |

- `claude_code.llm_request` has `model`, `gen_ai.system` ("Always `anthropic`"),
  `gen_ai.request.model`, `gen_ai.response.id`, `gen_ai.response.finish_reasons`, `agent_id`,
  `parent_agent_id`, `duration_ms`, `ttft_ms`, `input_tokens`, `output_tokens`,
  `cache_read_tokens`, `cache_creation_tokens`, `attempt`, `success`, `stop_reason`.
- `gen_ai.system` is not in the v0.1.0 attribute registry. The registry has
  `gen_ai.provider.name`.
- "In Agent SDK and non-interactive sessions started with `-p`, Claude Code also reads
  `TRACEPARENT` and `TRACESTATE` from its own environment when starting each interaction span."
- With `TRACEPARENT` set, each OTLP event log record carries `trace_id` and `span_id`, "even when
  the traces exporter isn't configured".

### 3.3 Claude Code: `stream-json` and the Agent SDK

- `claude -p --output-format stream-json` writes newline-delimited JSON. The `system/init` event
  reports the model, tools, MCP servers, and plugins. "It is the first event in the stream unless
  startup events precede it".
- `system/api_retry` has `attempt`, `max_retries`, `retry_delay_ms`, `error_status`, `error`
  (for example `rate_limit`, `overloaded`, `server_error`), `session_id`.
- The SDK message union includes `rate_limit_event` with `rate_limit_info.status` (`allowed`,
  `allowed_warning`, `rejected`), `resetsAt`, `utilization`.
- The last message is the `result` message (`SDKResultMessage`). Its fields include `subtype`
  (`success`, `error_max_turns`, `error_during_execution`, `error_max_budget_usd`,
  `error_max_structured_output_retries`), `session_id`, `duration_ms`, `duration_api_ms`,
  `is_error`, `num_turns`, `stop_reason`, `total_cost_usd`, `usage`, `modelUsage`,
  `permission_denials`.
- `modelUsage` maps a model name to `inputTokens`, `outputTokens`, `thinkingTokens`,
  `cacheReadInputTokens`, `cacheCreationInputTokens`, `webSearchRequests`, `costUSD`,
  `contextWindow`, `costBasis` (`list`, `managed`, `unknown`).

Scope rules from the cost tracking page:

| Field | Subagent activity | Scope after `--resume` |
| --- | --- | --- |
| `usage` | "Excluded. Counts only the top-level agent loop" | per turn in streaming input mode |
| `total_cost_usd` | "Included" | "A call that resumes a session also counts the session's earlier spend." |
| `modelUsage` | "Included ... broken down by model" | running total, as `total_cost_usd` |

- "`total_cost_usd` and `costUSD` fields are client-side estimates, not authoritative billing
  data."
- Assistant messages that share one message `id` carry the same usage: "deduplicate by ID to avoid
  double-counting."
- The `output_tokens` on an assistant message is a placeholder from `message_start`. "Read output
  tokens from the result's `usage`, or from `modelUsage`".
- After a process crash, the final `error_during_execution` result "may carry zeroed `usage`,
  `total_cost_usd`, and `modelUsage`".
- Subagent messages carry `parent_tool_use_id`. The `forwardSubagentText` option forwards subagent
  text and thinking blocks.

Transcripts:

- Claude Code stores transcripts as JSONL at `~/.claude/projects/<project>/<session-id>.jsonl`.
  `<project>` is the path of the working directory with `-` in place of each character that is
  not a letter or a digit.
- "The entry format is internal to Claude Code and changes between versions".
- Subagent transcripts are at `~/.claude/projects/{project}/{sessionId}/subagents/` as
  `agent-{agentId}.jsonl`.
- Retention is 30 days by default (`cleanupPeriodDays`).
- `--session-id` sets the session ID (a UUID). `CLAUDE_CONFIG_DIR` moves the storage.
  `CLAUDE_CODE_PROJECT_DIR_NAME` names the project directory.
- Hooks receive `transcript_path`. "A `SessionEnd` hook can archive the transcript when a session
  ends."
- `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC=1` removes history from before a compaction when the file is
  larger than 5 MB.
- `/insights` "analyzes your recent sessions on this machine and writes an HTML report covering
  what you work on, friction points such as misunderstood requests or buggy code, and suggestions".
  The report is at `~/.claude/usage-data/report.html`.

### 3.4 Codex

OTel configuration (`~/.codex/config.toml`, table `[otel]`):

- Keys: `otel.environment`, `otel.exporter` (`none`, `otlp-http`, `otlp-grpc`),
  `otel.trace_exporter`, `otel.metrics_exporter` (`none`, `statsig`, `otlp-http`, `otlp-grpc`),
  `otel.log_user_prompt`, `otel.log_agent_responses`, `otel.span_attributes`
  ("Add string attributes to every exported trace span."), `otel.tracestate`,
  `otel.tool_result.max_bytes`, `otel.headers_helper`.
- Log events: `codex.conversation_starts`, `codex.api_request`, `codex.sse_event` ("plus token
  counts on `response.completed`"), `codex.user_prompt`, `codex.agent_response`,
  `codex.tool_decision`, `codex.tool_result`.
- Metrics: `codex.api_request`, `codex.api_request.duration_ms`, `codex.tool.call`,
  `codex.tool.call.duration_ms`, `codex.turn.e2e_duration_ms`, `codex.turn.ttft.duration_ms`,
  `codex.turn.tool.call`, `codex.turn.token_usage` (histogram; `token_type` is `total`, `input`,
  `cached_input`, `output`, or `reasoning_output`), `codex.approval.requested`.
- Default metric tags: `auth_mode`, `originator`, `session_source`, `model`, `app.version`.
- The documentation does not describe an equivalent of `OTEL_RESOURCE_ATTRIBUTES` for metrics and
  logs. `otel.span_attributes` applies to trace spans only.
- The source file `codex-rs/otel/src/trace_context.rs` reads the `TRACEPARENT` environment
  variable. `UNVERIFIED`: that `codex exec` and `codex app-server` both attach their spans to it.

`codex exec --json`:

- Event types: `thread.started` (`thread_id`), `turn.started`, `turn.completed` (`usage`),
  `turn.failed` (`error`), `item.started`, `item.updated`, `item.completed`, `error`.
- Item types: agent message, reasoning, command execution, file change, MCP tool call, collab tool
  call, web search, todo list, error.
- `usage` has `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`,
  `reasoning_output_tokens`.
- The source builds `turn.completed.usage` from the `total` of the last
  `thread/tokenUsage/updated` notification (`usage_from_last_total` in
  `codex-rs/exec/src/event_processor_with_jsonl_output.rs`). The value is the cumulative thread
  total, not the usage of one turn.
- In Codex, `input_tokens` includes cached tokens. The source computes
  `non_cached_input = input_tokens - cached_input_tokens`.
- There is no cost field.

`codex app-server`:

- `thread/tokenUsage/updated` carries `tokenUsage` with `total` and `last`. Each has
  `total_tokens`, `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
  `output_tokens`, `reasoning_output_tokens`. There is also `model_context_window`.
- `account/rateLimits/updated` carries `rateLimits` with `limitId`, `primary`
  (`usedPercent`, `windowDurationMins`, `resetsAt`), and optional `secondary`, `credits`,
  `planType`.
- History: `thread/read`, `thread/turns/list`, `thread/items/list`.

Rollout files:

- The layout is `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-id>.jsonl` (source:
  `codex-rs/rollout/src/list.rs` and `metadata.rs`).
- `codex exec --ephemeral` does not persist rollout files.

### 3.5 Agent Client Protocol (ACP)

- Stable v1 schema: the `session/update` notification with `sessionUpdate: "usage_update"`. It has
  `used` ("Tokens currently in context"), `size` ("Total context window size in tokens"), and an
  optional `cost` with `amount` and `currency`. The cost is "Cumulative session cost". The RFD
  moved to Completed on 2026-06-05.
- Draft only: per-turn token usage. The strawman adds `usage` to `PromptResponse` with
  `totalTokens`, `inputTokens`, `outputTokens`, `thoughtTokens`, `cachedReadTokens`,
  `cachedWriteTokens`. The RFD says: "This shape is not ready for Preview." One open question is
  "Per-turn vs cumulative". The field is behind `unstable_end_turn_token_usage`.
- Other `session/update` kinds: `agent_message_chunk`, `agent_thought_chunk`, `tool_call`,
  `tool_call_update`, `plan`, `current_mode_update`, `compaction_update`.
- `session/request_permission` carries each permission decision (`allow_once`, `allow_always`,
  `reject_once`, `reject_always`).
- `session/load` needs the `loadSession` capability. "The Agent **MUST** replay the entire
  conversation to the Client in the form of `session/update` notifications".

### 3.6 Symphony

Data model fields (SPEC.md section 4.1):

- Run attempt: `issue_id`, `issue_identifier`, `attempt`, `workspace_path`, `started_at`,
  `status`, `error`.
- Live session: `session_id` (`<thread_id>-<turn_id>`), `thread_id`, `turn_id`,
  `codex_app_server_pid`, `last_codex_event`, `last_codex_timestamp`, `last_codex_message`,
  `codex_input_tokens`, `codex_output_tokens`, `codex_total_tokens`,
  `last_reported_input_tokens`, `last_reported_output_tokens`, `last_reported_total_tokens`,
  `turn_count`.
- Retry entry: `issue_id`, `identifier`, `attempt`, `due_at_ms`, `timer_handle`, `error`.
- Runtime state: `codex_totals` ("aggregate tokens + runtime seconds"), `codex_rate_limits`
  ("latest rate-limit snapshot from agent events").
- Run attempt terminal phases: `Succeeded`, `Failed`, `TimedOut`, `Stalled`,
  `CanceledByReconciliation`.

Token accounting (section 13.5):

- "Prefer absolute thread totals when available, such as: `thread/tokenUsage/updated` payloads,
  `total_token_usage` within token-count wrapper events".
- "Ignore delta-style payloads such as `last_token_usage` for dashboard/API totals."
- "For absolute totals, track deltas relative to last reported totals to avoid double-counting."
- "Do not treat generic `usage` maps as cumulative totals unless the event type defines them that
  way."

Runtime and rate limits (section 13.5):

- "Add run duration seconds to the cumulative ended-session runtime when a session ends".
- "Track the latest rate-limit payload seen in any agent update."

Logging (section 13.1): required context fields are `issue_id`, `issue_identifier`, and
`session_id`. "Use stable `key=value` phrasing."

Runner events (section 10.4): `event`, `timestamp`, `codex_app_server_pid`, optional `usage`.
Names include `session_started`, `startup_failed`, `turn_completed`, `turn_failed`,
`turn_cancelled`, `turn_input_required`, `approval_auto_approved`, `unsupported_tool_call`.

Snapshot (section 13.3 and 13.7.2): `GET /api/v1/state` returns `running`, `retrying`,
`codex_totals` (`input_tokens`, `output_tokens`, `total_tokens`, `seconds_running`), and
`rate_limits`. `GET /api/v1/<issue_identifier>` returns `attempts.restart_count`,
`attempts.current_retry_attempt`, `running.tokens`, `recent_events`, `last_error`, and
`logs.codex_session_logs`.

Limits of the Symphony model:

- Section 14.3: "Current design is intentionally in-memory for scheduler state." Totals do not
  survive a restart.
- The spec has no cost, no cache tokens, no reasoning tokens, no per-agent attribution, no queue
  time, and no history of finished runs.
- The reference `WORKFLOW.md` has the tracker states `Human Review`, `Merging`, and `Rework`
  ("reviewer requested changes; planning + implementation required").

### 3.7 Storage and sinks for one devbox

| Sink | What it gives | Cost on one devbox |
| --- | --- | --- |
| JSONL event log | Append-only record. `grep` and `jq` work. No dependency. | One file writer. |
| SQLite | Queries for each task, each run, each config version. Survives a restart. | One file. Inference: one writer process is sufficient. |
| Prometheus scrape endpoint | Aggregated counters and histograms for external dashboards. | One HTTP route. No history without a Prometheus server. |
| OTLP export to a collector | Traces and metrics in any OTel backend. | Needs a collector or a backend. |
| Arize Phoenix | Trace UI and span annotations. Ingests OTLP traces only, at `/v1/traces` on port `6006` and gRPC on port `4317`. SQLite by default. `PHOENIX_WORKING_DIR` defaults to `~/.phoenix/`. | One process or one container (`arizephoenix/phoenix`). |
| Langfuse | Trace UI, scores, annotation queues, cost tables. OTLP at `/api/public/otel` (HTTP only; "`gRPC` is not supported yet"). | Web, worker, PostgreSQL, Redis or Valkey, ClickHouse, and S3-compatible blob storage. |

- OTel to Prometheus name rules: "Discouraged characters in the metric name SHOULD be replaced
  with the `_` character". A unit suffix is added. Monotonic sums get `_total`. Units in
  brackets such as `{token}` are dropped.
- Langfuse reads `gen_ai.usage.*` for usage and `gen_ai.usage.cost` for cost. It maps
  `gen_ai.conversation.id` or `session.id` to its session ID.

### 3.8 Price sources

- Anthropic: cache multipliers are "5-minute cache write 1.25x base input price", "1-hour cache
  write 2x base input price", "Cache read (hit) 0.1x base input price on most models". Some models
  use 0.05x or 0.025x for cache hits. US-only inference has a 1.1x multiplier. Fast mode has a
  separate price list. The Batch API has a 50 percent discount.
- OpenAI: the price table has a separate cached-input column. For the GPT-5 family the cached
  price is 10 percent of the input price. `UNVERIFIED`: that reasoning tokens are billed at the
  output price. The pricing page that was read does not say it.
- LiteLLM publishes `model_prices_and_context_window.json`. Keys include `input_cost_per_token`,
  `output_cost_per_token`, `cache_read_input_token_cost`, `cache_creation_input_token_cost`,
  `output_cost_per_reasoning_token`, and tier variants.
- Claude Code computes its figure "locally from token counts at list price, unless a
  `modelPricing` table is in effect."
- Subscription plans: "Claude Pro, Max, and Ultra subscribers have usage included in their
  subscription, so the session cost figure isn't relevant for billing purposes."
- Codex with ChatGPT sign-in is metered by rate-limit windows (`usedPercent`,
  `windowDurationMins`, `resetsAt`), not by a per-token bill.

### 3.9 Feedback models in LLM observability tools

| Tool | Record | Target | Fields |
| --- | --- | --- | --- |
| Langfuse | Score | exactly one of `traceId`, `observationId`, `sessionId`, `datasetRunId` | `id`, `name`, `value`, `stringValue`, `dataType` (`NUMERIC`, `CATEGORICAL`, `BOOLEAN`, `TEXT`), `source` (`API`, `EVAL`, `ANNOTATION`), `comment`, `configId` |
| Phoenix | Span annotation, `POST /v1/span_annotations` | `span_id` | `name`, `annotator_kind` (`HUMAN`, `LLM`, `CODE`, `DECISION`, `AGENT`), `result.label`, `result.score`, `result.explanation`, `metadata`, `identifier` |
| LangSmith | Feedback | `run_id` | `key`, `score`, `value`, `comment`, `correction`, `feedback_source.type` (`api`, `app`, `evaluator`), `feedback_source.user_id` |
| Braintrust | `logFeedback()` / `log_feedback` | span `id` | `scores`, `comment`, `metadata` |
| OTel GenAI | event `gen_ai.evaluation.result` | parent span or `gen_ai.response.id` | `gen_ai.evaluation.name`, `gen_ai.evaluation.score.value`, `gen_ai.evaluation.score.label`, `gen_ai.evaluation.explanation` |

Inference: the common shape is (target ID, name, numeric or categorical value, comment, source).

## 4. Comparison matrix

Columns: CC-stream = `claude -p --output-format stream-json` and the Agent SDK. CC-OTel = Claude
Code OTel export. CX-exec = `codex exec --json`. CX-app = `codex app-server`. CX-OTel = Codex OTel
export. ACP = Agent Client Protocol v1 stable.

| Capability | CC-stream | CC-OTel | CX-exec | CX-app | CX-OTel | ACP |
| --- | --- | --- | --- | --- | --- | --- |
| Session ID | `session_id` | `session.id` | `thread_id` | `threadId` | `conversation.id` | `sessionId` |
| Input tokens | `usage.input_tokens` (no cache) | `type=input` (no cache) | `input_tokens` (with cache) | `input_tokens` (with cache) | `token_type=input` | no (draft `inputTokens`) |
| Cache read | `cache_read_input_tokens` | `type=cacheRead` | `cached_input_tokens` | `cached_input_tokens` | `cached_input` | no (draft) |
| Cache write | `cache_creation_input_tokens` | `type=cacheCreation` | `cache_write_input_tokens` | `cache_write_input_tokens` | no | no (draft) |
| Reasoning tokens | `modelUsage.*.thinkingTokens` | no | `reasoning_output_tokens` | `reasoning_output_tokens` | `reasoning_output` | no (draft `thoughtTokens`) |
| Cumulative or delta | result: cumulative for the call; resumed call includes earlier spend | delta counters | cumulative thread total on each `turn.completed` | both: `total` and `last` | per-turn histogram | `used` is context size, not spend |
| Per-model split | `modelUsage` | `model` attribute | no | no | `model` tag | no |
| Subagent usage | in `modelUsage` and `total_cost_usd`; not in `usage` | `query_source=subagent`, `agent.name` | `UNVERIFIED` | `UNVERIFIED` | `agent.type` on `codex.agent_response` only | no |
| Cost | `total_cost_usd`, `costUSD` (estimate) | `claude_code.cost.usage`, `cost_usd` (estimate) | no | no | no | optional `cost.amount`, `cost.currency` |
| Rate-limit state | `rate_limit_event` | no | no | `account/rateLimits/updated` | no | no |
| API retries | `system/api_retry` | `api_error.attempt`, `api_retries_exhausted` | no | no | `codex.api_request` (`attempt`) | no |
| Tool calls | assistant and user messages | `tool_result`, `tool_decision` | `item.*` | `item/*` | `codex.tool_result`, `codex.tool_decision` | `tool_call`, `tool_call_update` |
| Turn latency | `duration_ms`, `duration_api_ms`, `ttft_ms` | `interaction.duration_ms` | timestamps of receipt | timestamps of receipt | `codex.turn.e2e_duration_ms` | timestamps of receipt |
| Custom task attribute | not needed (orchestrator owns the stream) | `OTEL_RESOURCE_ATTRIBUTES` | not needed | not needed | `otel.span_attributes` (spans only) | not needed |
| Trace parent | `TRACEPARENT` env | `TRACEPARENT` env | `TRACEPARENT` env (`UNVERIFIED` end to end) | same | same | `_meta` (`UNVERIFIED`) |
| Native transcript file | `~/.claude/projects/<project>/<session-id>.jsonl` | n/a | `~/.codex/sessions/.../rollout-*.jsonl` | same; `thread/turns/list` | n/a | agent-specific; `session/load` replays |

Common denominator: a session ID, a stream of tool-call events, a turn boundary, and wall-clock
timestamps that the orchestrator records at receipt.

Needed by the core but present in only some sources: token counts (not in stable ACP), cost
(Claude Code and optional ACP only), cache split, per-model split, subagent attribution, rate
limits.

## 5. Existing standards

| Standard | What it covers | Who implements it | Sufficient? |
| --- | --- | --- | --- |
| OpenTelemetry GenAI conventions v0.1.0 | Span names and attributes for model calls, agents, tools; token and duration metrics; evaluation event | Claude Code sets `gen_ai.system`, `gen_ai.request.model`, `gen_ai.response.id`, `gen_ai.response.finish_reasons`, and `gen_ai.tool.call.id` on its spans, and no `gen_ai.usage.*`. Codex uses its own `codex.*` names. Langfuse reads `gen_ai.*` span attributes. `UNVERIFIED` for Phoenix. | No. All in `Development`. No cost attribute. No concept of task, run attempt, retry, queue, or human verdict. Names changed in v0.1.0. |
| OTLP | Transport for traces, metrics, logs | Claude Code, Codex, collectors, Phoenix (traces), Langfuse (traces over HTTP) | Yes, as a transport. |
| W3C Trace Context (`TRACEPARENT`) | Parent-child links across processes | Claude Code in `-p` and SDK sessions. Codex source reads it. | Yes, for joining harness spans to an orchestrator trace. |
| Prometheus exposition format | Scrape of counters, gauges, histograms | Claude Code (`OTEL_METRICS_EXPORTER=prometheus`), most dashboards | Yes, for aggregate metrics. Not for per-task data. |
| Symphony SPEC.md sections 13.x | Snapshot fields, token accounting rules, log context fields | Symphony reference implementation | Partly. It covers live totals only. |
| ACP `usage_update` | Context window use and cumulative cost | ACP agents, `UNVERIFIED` which ones | No. No token breakdown in the stable schema. |

Conclusion: no standard covers the orchestrator layer. Use OTel names where they exist and are
unlikely to change (`gen_ai.usage.*`, `gen_ai.request.model`, `gen_ai.provider.name`,
`gen_ai.agent.name`, `gen_ai.conversation.id`, `gen_ai.tool.name`, `error.type`). Define the rest
in one orchestrator namespace.

## 6. Task history and the prompt-improvement loop

Requirement: the owner examines the history of the agents of one task, decides which
instructions failed, changes the workflow config, and sees later tasks improve.

### 6.1 Transcript capture

What one session record must contain:

| Item | Source | Who records it |
| --- | --- | --- |
| Rendered task prompt (after template substitution) | Orchestrator prompt builder | Orchestrator, before launch |
| Persona or role prompt | Persona file | Orchestrator (content hash plus a copy) |
| System prompt additions (`--append-system-prompt`, Codex instructions) | Launch arguments | Orchestrator |
| Launch arguments, model, effort, permission mode | Launch contract | Orchestrator |
| Each turn: messages, tool calls with inputs and results, plans | Harness stream | Orchestrator writes the raw stream as received |
| Permission decisions | Claude Code `permission_denials` and `tool_decision`; Codex `codex.tool_decision` and approval requests; ACP `session/request_permission` | Orchestrator, from the stream |
| Subagent transcripts | Claude Code `subagents/agent-{agentId}.jsonl`; Codex spawned threads | Copy of the native files |
| Final diff or PR link | Git and the tracker | Orchestrator, at run end |
| Verdicts and critique | Section 6.3 | Orchestrator |

Where each harness keeps the transcript:

- Claude Code: `~/.claude/projects/<project>/<session-id>.jsonl`. Find it from the `session_id`
  of the `system/init` or `result` message, or set the ID with `--session-id`. A `SessionEnd`
  hook receives `transcript_path`. The format "is internal to Claude Code and changes between
  versions". Default retention is 30 days.
- Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-id>.jsonl`. The app-server
  reads history with `thread/turns/list` and `thread/items/list`.
- ACP: the `session/update` stream is the transcript. `session/load` replays it if the agent
  declares `loadSession`.

Copy, link, or re-record:

- Inference: do all three, each for a different part.
  1. Re-record what the orchestrator creates: the rendered prompt, persona, system prompt
     additions, and launch arguments. No harness stores these in one place.
  2. Record the raw harness stream line by line. The orchestrator already reads it. This file is
     the harness-neutral transcript.
  3. Copy the native transcript directory at session end. A link is not sufficient, because the
     harness deletes old transcripts and the orchestrator deletes workspaces. The copy keeps
     subagent transcripts and permits `claude --resume <transcript-path>`.
- Inference: treat the native copy as an opaque archive. Parse only the raw stream, because the
  native format has no stability contract.

Size, retention, redaction:

- `UNVERIFIED`: typical transcript sizes. Claude Code documents a 5 MB threshold for
  `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC`. Inference: long sessions exceed several megabytes.
- Inference: compress archives (gzip or zstd). Keep events and run rows without limit. Apply a
  retention period to transcripts (for example 90 days) with a "pin" flag for runs that have a
  negative verdict.
- Transcripts contain tool output. Tool output can contain secrets. Claude Code redacts prompts
  and tool content from its OTel export by default for this reason.
- Inference: keep transcripts on the devbox with owner-only file permissions. Do not put message
  content in OTel spans or metrics. Follow the GenAI convention, where `gen_ai.input.messages`
  and `gen_ai.tool.call.arguments` are `Opt-In`. Run a secret scan before a transcript leaves the
  devbox or goes to a reviewing agent with network access.

### 6.2 Provenance

Stamp each run with one provenance record:

| Field | Purpose |
| --- | --- |
| `workflow_sha256` and `workflow_git_sha` (plus a dirty flag) | Identify the workflow config that produced the run |
| `persona_sha256` for each role | Identify the role instructions |
| `rendered_prompt_sha256` | Detect a change in the template output |
| `harness_name`, `harness_version` | Separate a harness change from a prompt change |
| `model`, `effort` | Separate a model change from a prompt change |
| `environment_type` (for example worktree, container) | Separate an environment change |
| `orchestrator_version` | Separate an orchestrator change |
| `repo_base_sha` | Permit a replay from the same code state |
| `attempt` | Separate first attempts from retries |

- Derive `config_version` as a short prefix of `workflow_sha256`. Use it as a label on the
  history queries.
- Comparison: group runs by `config_version`. Compare rework rate, human-intervention rate,
  success rate, and tokens for each merged PR before and after a prompt change. A run whose only
  difference is `config_version` isolates the prompt change. A run with a different `model` or
  `harness_version` does not.
- Existing practice: Langfuse traces have `release` and `version` fields. The GenAI conventions
  have `gen_ai.prompt.name` and `gen_ai.prompt.version`.

### 6.3 Human verdict capture

Three channels attach a judgement to a run:

1. Tracker state. A transition to a rework state is a negative verdict on the last run of the
   task. Symphony's reference workflow uses `Rework` for this.
2. PR review. A review that requests changes, and each review comment, is a verdict with a
   comment. `UNVERIFIED`: the exact review-state names of each code host.
3. Status API. The owner posts a rating and a note for a task, a run, a session, or one tool
   call.

Data model: one `verdict.recorded` event. It follows the common shape of section 3.9:
target, `name`, `label`, optional `score`, `comment`, `source`, `author`.

- A verdict targets the smallest unit that the human can name. The store resolves it up to the
  run and the task.
- Inference: a comment that points at one turn or one tool call is worth more to a reviewing
  agent than a task-level rating. The status UI must permit a note on a transcript line.

### 6.4 Reflection

Published practice:

- OpenAI harness engineering: "When something failed, the fix was almost never 'try harder.'" The
  team asks "what capability is missing, and how do we make it both legible and enforceable for
  the agent?" "Review comments, refactoring pull requests, and user-facing bugs are captured as
  documentation updates or encoded directly into tooling." For custom lints, "we write the error
  messages to inject remediation instructions into agent context."
- Claude Code `/insights` reads up to 200 recent sessions and reports "friction points such as
  misunderstood requests or buggy code, and suggestions".
- GEPA "samples execution trajectories" and reflects on them in natural language to propose
  prompt updates. In DSPy, `dspy.GEPA` needs a `trainset` and a `metric` that returns
  `dspy.Prediction(score=..., feedback=...)`. It rolls out candidate programs on minibatches.
- TextGrad propagates LLM-written feedback back to "prompts or code" from an objective function.

Assessment:

- Inference: GEPA, DSPy optimisers, and TextGrad are not practical here as automatic loops. Each
  needs a programmatic metric and many rollouts. One rollout of a coding task takes minutes to
  hours and has no automatic quality metric. The number of tasks for each config version is small.
- Inference: the reflective step of GEPA is practical when a human supplies the feedback and
  approves the change.

## 7. Open questions

1. Which harnesses are in scope for the first version? ACP alone gives no token counts.
2. Is JSONL the source of truth with SQLite as an index, or is SQLite the only store?
3. One trace for each run attempt, or one trace for each task?
4. Is the billing metered or a subscription? This decides if cost or rate-limit utilisation is
   the primary number in the UI.
5. Who maintains the price table, and how does it get updates?
6. How long do transcripts stay, and who can read them? Do reviewing agents get network access
   when they read a transcript?
7. Is per-subagent token attribution needed in the first version? It needs the native OTel
   export of Claude Code.
8. Which tracker states and which PR events count as a negative verdict?
9. What is the minimum sample count before the UI shows a rate for a `config_version`?
10. Does the orchestrator enable the harness's own OTel export, and to which backend?
11. Which product metric namespace takes the place of `orchestrator.`?

## 8. Sources

All accessed on 2026-11-30.

OpenTelemetry:

- https://github.com/open-telemetry/semantic-conventions-genai (commit `81b5d43`, 2026-11-25;
  tag `v0.1.0`). Files: `README.md`, `CHANGELOG.md`, `changelog.d/`, `docs/gen-ai/README.md`,
  `docs/gen-ai/client-inference.md`, `docs/gen-ai/gen-ai-agent-spans.md`,
  `docs/gen-ai/execute-tool.md`, `docs/gen-ai/gen-ai-metrics.md`,
  `docs/gen-ai/gen-ai-token-metrics.md`, `docs/gen-ai/gen-ai-events.md`,
  `docs/gen-ai/gen-ai-spans.md`, `docs/gen-ai/anthropic.md`,
  `docs/registry/attributes/gen-ai.md`
- https://github.com/open-telemetry/semantic-conventions (commit `ec8e79a`, 2026-11-27).
  Files: `docs/gen-ai/README.md`, `CHANGELOG.md`
- https://raw.githubusercontent.com/open-telemetry/semantic-conventions/v1.41.0/docs/gen-ai/gen-ai-metrics.md
- https://opentelemetry.io/docs/specs/semconv/gen-ai/
- https://opentelemetry.io/docs/specs/otel/compatibility/prometheus_and_openmetrics/

Claude Code and Claude Agent SDK:

- https://code.claude.com/docs/en/monitoring-usage.md
- https://code.claude.com/docs/en/headless.md
- https://code.claude.com/docs/en/costs.md
- https://code.claude.com/docs/en/sessions.md
- https://code.claude.com/docs/en/sub-agents.md
- https://code.claude.com/docs/en/hooks.md
- https://code.claude.com/docs/en/cli-reference.md
- https://code.claude.com/docs/en/env-vars.md
- https://code.claude.com/docs/en/agent-sdk/cost-tracking.md
- https://code.claude.com/docs/en/agent-sdk/observability.md
- https://code.claude.com/docs/en/agent-sdk/typescript.md
- https://platform.claude.com/docs/en/about-claude/pricing

Codex:

- https://github.com/openai/codex (commit `ae78265`, 2026-11-30). Files:
  `codex-rs/otel/README.md`, `codex-rs/otel/src/trace_context.rs`,
  `codex-rs/exec/src/exec_events.rs`,
  `codex-rs/exec/src/event_processor_with_jsonl_output.rs`,
  `codex-rs/app-server-protocol/src/protocol/v2/thread.rs`, `codex-rs/protocol/src/protocol.rs`,
  `codex-rs/rollout/src/list.rs`, `codex-rs/rollout/src/metadata.rs`
- https://developers.openai.com/codex/config-advanced.md
- https://developers.openai.com/codex/config-reference.md
- https://developers.openai.com/codex/noninteractive.md
- https://developers.openai.com/codex/app-server.md
- https://developers.openai.com/api/docs/pricing

Agent Client Protocol:

- https://github.com/agentclientprotocol/agent-client-protocol (commit `927e318`, 2026-11-26).
  Files: `docs/rfds/session-usage.mdx`, `docs/rfds/end-turn-token-usage.mdx`,
  `docs/protocol/v1/session-setup.mdx`, `docs/protocol/v1/tool-calls.mdx`,
  `schema/v1/schema.json`, `schema/v1/schema.unstable.json`

Symphony:

- https://github.com/openai/symphony (commit `be10a1b`, 2026-09-15). Files: `SPEC.md` sections
  4.1.5 to 4.1.8, 7.2, 8.4, 10.4, 13.1 to 13.7, 14.3, 17.6; `README.md`; `elixir/WORKFLOW.md`;
  `elixir/lib/symphony_elixir/status_dashboard.ex`
- https://openai.com/index/harness-engineering/

Backends, feedback models, price tables, prompt optimisation:

- https://langfuse.com/docs/evaluation/evaluation-methods/data-model
- https://langfuse.com/integrations/native/opentelemetry
- https://langfuse.com/self-hosting
- https://arize.com/docs/phoenix/self-hosting
- https://arize.com/docs/phoenix/self-hosting/configuration
- https://arize.com/docs/phoenix/tracing/how-to-tracing/feedback-and-annotations/capture-feedback
- https://docs.langchain.com/langsmith/feedback-data-format
- https://docs.braintrust.dev/instrument/user-feedback
- https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json
- https://arxiv.org/abs/2507.19457 (GEPA)
- https://dspy.ai/current/api/optimizers/GEPA/overview/
- https://arxiv.org/abs/2406.07496 (TextGrad)
