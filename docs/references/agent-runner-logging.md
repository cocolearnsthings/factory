# Agent runner logging: destinations, formats, metrics, and fields

Date of research: 2026-12-02. Each statement comes from a primary source in `Sources`, unless the
statement has the mark `UNVERIFIED` or starts with "Inference:". Each statement names its page or
its file.

## 1. Question

How does an agent runner select the destination of its logs? Which formats does it write? Which
metrics does it keep? Which fields does each log line or record carry? The runners are OpenAI
Codex CLI, Claude Code, OpenAI Symphony, the OpenHands SDK, and Aider.
[observability.md](observability.md) has the OTel export of Claude Code and of Codex, and the
Symphony snapshot API. This document adds the log destination, the log format, and the fields.

## 2. Summary

- No runner has one selector for all of its log output. Codex has config keys. Claude Code and
  OpenHands have environment variables. Symphony and Aider have flags.
- Two runners have a text format and a JSON format for the same events: the Codex app-server
  (`LOG_FORMAT=json`) and OpenHands (`LOG_JSON`). Aider writes JSON lines for analytics only.
- Symphony is the only runner that requires `key=value` pairs in the message text.
- Only Codex and Claude Code export logs and metrics through OTLP.
- Symphony, Codex, and Claude Code put a session identifier on each record that has one.
- Claude Code keeps `prompt.id` off its metrics "because they would cause unbounded cardinality".

## 3. Systems

### 3.1 OpenAI Codex CLI

Destination selection:

- The config key `log_dir` sets the "Directory where Codex writes log files; defaults to
  `$CODEX_HOME/log`. Setting this explicitly also enables the opt-in plaintext TUI log,
  `codex-tui.log`, in that directory."
- The app-server writes its log to stderr. The source comment says: "Users can control the log
  level with `RUST_LOG` and switch to JSON logs with `LOG_FORMAT=json`."
- The TUI and the app-server also send log events to a SQLite database. `log_db.rs` calls it
  "the dedicated `logs` SQLite database". `UNVERIFIED`: the file name of this database, and that
  `sqlite_home` sets its directory.
- The config key `otel.exporter` selects the OTLP log export: `none` (default), `otlp-http`, or
  `otlp-grpc`. `otel.metrics_exporter` selects the metrics export. Its default, `statsig`,
  "follows `analytics.enabled`". See [observability.md](observability.md) section 3.4 for the
  other `[otel]` keys.

Formats: text lines on stderr of the app-server, or one JSON object for each line with
`LOG_FORMAT=json`. Plain text in `codex-tui.log` (`UNVERIFIED`: the layout of one line). Rows in
the SQLite database. OTLP over HTTP (`protocol` is `binary` or `json`) or over gRPC.

Metrics: the documentation gives the kind of each metric. Counters: `codex.api_request`,
`codex.sse_event`, `codex.websocket.request`, `codex.websocket.event`, `codex.tool.call`.
Histograms: the same names with the suffix `.duration_ms`. The attributes are `status`,
`success`, `kind`, and `tool`, plus the default tags `auth_mode`, `originator`,
`session_source`, `model`, and `app.version`. No documented metric has a conversation identifier.

Fields:

- A JSON line on stderr has `timestamp`, `level`, `target`, and the object `fields`.
- A SQLite log record (`LogEntry`) has `ts`, `ts_nanos`, `level`, `target`, `message`,
  `feedback_log_body`, `thread_id`, `process_uuid`, `module_path`, `file`, `line`. The fields
  `thread_id` and `process_uuid` are optional.
- An OTLP log event has "service name, CLI version, env tag, conversation id, model,
  sandbox/approval settings, and per-event fields". The `codex.agent_response` event adds
  `agent.type`, `turn.id`, `item.id`, and `parent.conversation.id`.

### 3.2 Claude Code

Destination selection:

- Debug log: `--debug`, `/debug`, or `DEBUG=1` starts it. The default path is
  `~/.claude/debug/<session-id>.txt`. "The `--debug` flag doesn't print to the terminal."
- `--debug-file <path>` sets the path and starts debug mode. It "Takes precedence over
  `CLAUDE_CODE_DEBUG_LOGS_DIR`", which sets the path only and does not start debug mode.
  "Despite the name, this is a file path, not a directory."
- `CLAUDE_CODE_DEBUG_LOG_LEVEL` sets the minimum level: `verbose`, `debug` (default), `info`,
  `warn`, `error`. `--debug='mcp,startup'` filters by category.
- Telemetry: `OTEL_LOGS_EXPORTER` accepts a comma-separated list of `console`, `otlp`, `none`.
  `OTEL_METRICS_EXPORTER` accepts `console`, `otlp`, `prometheus`, `none`. See
  [observability.md](observability.md) section 3.2 for the endpoint and protocol variables.

Formats: text lines in the debug log. The example in `hooks.md` is
`2026-07-19T02:03:24.382Z [DEBUG] Hook output does not start with {, treating as plain text`.
`UNVERIFIED`: that each line has this layout. Telemetry goes out as OTLP, as a Prometheus scrape,
or through the `console` exporter. `UNVERIFIED`: the layout of the `console` exporter output.

Metrics: [observability.md](observability.md) section 3.2 lists the eight names. The
documentation calls six of them a counter: session, lines of code, pull request, commit, cost,
and token.

Fields:

- Each OTLP event has `event.name`, `event.timestamp` ("ISO 8601 timestamp"), and
  `event.sequence` ("0-based counter for ordering events, counted per Claude Code process").
- Events have `prompt.id`, `workflow.run_id`, `agent_id`, and `parent_agent_id`. "These are
  never attached to metrics because they would cause unbounded cardinality".
- Metrics and events share the standard attributes, which include `session.id`. The section
  "Metrics cardinality control" has one switch for each optional attribute:
  `OTEL_METRICS_INCLUDE_SESSION_ID` (default `true`), `OTEL_METRICS_INCLUDE_VERSION` (default
  `false`), `OTEL_METRICS_INCLUDE_ACCOUNT_UUID`, `OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES`.

### 3.3 OpenAI Symphony

Destination selection:

- The specification leaves the destination open: "The spec does not prescribe where logs are
  written (stderr, file, remote sink, etc.)." "Implementations MAY write to one or more sinks."
- A failure of one destination must not stop the service: "the service SHOULD continue running
  when possible and emit an operator-visible warning through any remaining sink."
- The implementation has one destination, a file. The flag `--logs-root <path>` moves it. The
  default is `log/symphony.log` below the current directory. `WORKFLOW.md` has no log key.
- When the file handler starts, the implementation removes the console handler.

Formats: text lines only. The handler uses `logger_formatter` with `single_line: true`, and it
rotates the file at 10 MB with 5 files. `UNVERIFIED`: the layout of the line prefix. The message
uses "stable `key=value` phrasing". There is no JSON format and no OTLP export.

Metrics: none in the log. [observability.md](observability.md) section 3.6 has the totals.

Fields:

- Required: `issue_id` and `issue_identifier` on each line about an issue, and `session_id` on
  each line about a session.
- The message must "Include action outcome (`completed`, `failed`, `retrying`, etc.)" and a
  "concise failure reason when present".
- The implementation adds `workspace` and `worker_host` on the lines of a component that has
  them. Example from `agent_runner.ex`:
  `Completed agent run for ... session_id=... workspace=... turn=.../...`. Other keys in the
  source are `hook`, `state`, `reason`, `error`, `elapsed_ms`, `timeout_ms`, and `attempt`.

### 3.4 OpenHands SDK

Scope: the repository `OpenHands/software-agent-sdk`. `UNVERIFIED`: that the OpenHands CLI and
the OpenHands application use this logger without a change.

Destination selection (`logger/logger.py`), by environment variables that the module reads at
import:

- The module adds a console handler when the root logger has no stream handler. Without
  `LOG_JSON`, it is a Rich handler on stderr.
- `LOG_TO_FILE=true` adds a file handler. The file is `app.log` in `LOG_DIR` (default `logs`).
  `LOG_ROTATE_WHEN` (default `midnight`) and `LOG_BACKUP_COUNT` (default `7`) set the rotation.
- `LOG_LEVEL` (default `INFO`) sets the level. `DEBUG=true` sets the level to `DEBUG`.
- `LOG_JSON=true` changes the console and the file to JSON. The variables `CI` and
  `GITHUB_ACTIONS` change only the console to JSON.
- Traces start when one of `LMNR_PROJECT_API_KEY`, `OTEL_ENDPOINT`,
  `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, or `OTEL_EXPORTER_OTLP_ENDPOINT` has a value.

Formats: Rich text on the console, text lines in the file, or JSON lines in the two places. The
module docstring says: "Rich for humans and JSON for machines." Traces go out through OTLP.
`UNVERIFIED`: an OTLP export of logs or metrics.

Metrics: the `Metrics` object is in memory. It has `accumulated_cost`, `max_budget_per_task`,
`accumulated_token_usage`, and three lists: `costs`, `response_latencies`, `token_usages`. One
`TokenUsage` has the counts of prompt, completion, cache read, cache write, and reasoning tokens.

Fields:

- A JSON line has `asctime`, `levelname`, `name`, `filename`, `lineno`, `message`. A text line
  in the file has the same values with ` - ` between them.
- An access log line of the agent server adds `http.client_ip`, `http.method`, `http.url`,
  `http.version`, `http.status_code`.
- No log line has a conversation identifier or a workspace field in the format string.

### 3.5 Aider

Destination selection: one flag and one environment variable for each file.

| File | Flag | Environment variable | Default |
| --- | --- | --- | --- |
| Chat transcript | `--chat-history-file` | `AIDER_CHAT_HISTORY_FILE` | `.aider.chat.history.md` |
| User input history | `--input-history-file` | `AIDER_INPUT_HISTORY_FILE` | `.aider.input.history` |
| Messages to and from the model | `--llm-history-file` | `AIDER_LLM_HISTORY_FILE` | none (off) |
| Analytics events | `--analytics-log` | `AIDER_ANALYTICS_LOG` | none (off) |

`aider --analytics-log filename.jsonl --no-analytics` writes the events to the file and sends
nothing to PostHog. The options page lists no OTLP option.

Formats: Markdown for the chat transcript. Text for the model history: one line
`{ROLE} {timestamp}`, then the content. JSON lines for the analytics events.

Metrics: Aider has no metric instrument. The `message_send` event carries `prompt_tokens`,
`completion_tokens`, `total_tokens`, `cost`, and `total_cost`.

Fields: an analytics line has `event`, `properties`, `user_id` (a random UUID), and `time` (Unix
seconds). `properties` has `main_model`, `weak_model`, and `editor_model` when the event has a
model. No line has a session identifier or a directory.

## 4. Comparison matrix

| Runner | Destination selection | Formats | Metrics | Fields |
| --- | --- | --- | --- | --- |
| Codex CLI | Config keys `log_dir`, `otel.exporter`, `otel.metrics_exporter`. Environment `RUST_LOG`, `LOG_FORMAT`. Default `$CODEX_HOME/log`. | Text lines, JSON lines, SQLite rows, OTLP | Counters and `.duration_ms` histograms, exported by OTLP | JSON line: `timestamp`, `level`, `target`, `fields`. SQLite: adds `thread_id`, `process_uuid`. OTLP: conversation id, model |
| Claude Code | Flags `--debug`, `--debug-file`. Environment `DEBUG`, `CLAUDE_CODE_DEBUG_LOGS_DIR`, `OTEL_LOGS_EXPORTER`, `OTEL_METRICS_EXPORTER`. Default `~/.claude/debug/<session-id>.txt`. | Text lines, OTLP, Prometheus scrape, console | Eight `claude_code.*` metrics, exported by OTLP or Prometheus | Debug line: timestamp, level, message. OTLP event: `event.name`, `event.timestamp`, `event.sequence`, `session.id`, `prompt.id` |
| Symphony | Flag `--logs-root`. Default `./log/symphony.log`. No config key. | Text lines with `key=value` pairs | None in the log. Totals in memory | `issue_id`, `issue_identifier`, `session_id`, plus `workspace` and `worker_host` where known |
| OpenHands SDK | Environment `LOG_TO_FILE`, `LOG_DIR`, `LOG_JSON`, `LOG_LEVEL`, `DEBUG`. Default: stderr only. | Rich text, text lines, JSON lines, OTLP traces | `Metrics` object in memory: cost, latency, token usage | `asctime`, `levelname`, `name`, `filename`, `lineno`, `message` |
| Aider | One flag and one `AIDER_*` variable for each file. Defaults in the working directory. | Markdown, text, JSON lines | None. Token counts and cost in the `message_send` event | `event`, `properties`, `user_id`, `time` |

## 5. What Factory takes from this

Factory has one logger with four sinks: `file`, `stderr`, `jsonl`, `otlp`. The key `logger.type`
of `factory.yaml` selects the sink.

1. One config key selects the destination, and Factory reads it at start. Finding: Claude Code
   needs a flag for the debug log and two exporter variables for telemetry. Codex needs
   `log_dir`, `LOG_FORMAT`, and `otel.exporter`. The shape to copy is `otel.exporter`: one key
   with a closed list of values. OpenHands reads its selectors one time, at module load.
2. The `file` sink and the `stderr` sink write text lines with `key=value` pairs for a human.
   The `jsonl` sink writes one JSON object for each line for a program. Finding: Symphony
   requires "stable `key=value` phrasing". The Codex app-server and OpenHands each have a text
   format and a JSON format for the same events: "Rich for humans and JSON for machines."
3. The `otlp` sink exports to a collector, so that one collector holds the records of Factory,
   Claude Code, and Codex. Finding: Claude Code (`OTEL_LOGS_EXPORTER=otlp`) and Codex
   (`otel.exporter`) both export log events and metrics through OTLP over HTTP or gRPC.
4. Each line carries the task id, the session id, and the workspace when the component has
   them. Finding: Symphony requires `issue_id`, `issue_identifier`, and `session_id`, and its
   implementation adds `workspace` on the lines of the runner and of the hooks. Codex stores an
   optional `thread_id` on each log record. The OpenHands and Aider lines have no such field.
5. Metric attributes have low cardinality: no task id and no session id. Finding: Claude Code
   keeps `prompt.id` and `agent_id` off its metrics "because they would cause unbounded
   cardinality", and it has `OTEL_METRICS_INCLUDE_SESSION_ID=false` to remove `session.id`. The
   documented Codex metrics have no conversation identifier.

## 6. Sources

All accessed on 2026-12-02. Each file was read at
`https://raw.githubusercontent.com/<owner>/<repository>/main/<path>`.

- https://github.com/openai/codex (commit `badc482`, 2026-12-02). Files in `codex-rs/`:
  `app-server/src/lib.rs`, `app-server/tests/common/json_logging.rs`, `state/src/log_db.rs`,
  `state/src/model/log.rs`, `tui/src/lib.rs`, `otel/README.md`
- https://developers.openai.com/codex/config-reference.md
- https://developers.openai.com/codex/config-advanced.md
- https://code.claude.com/docs/en/cli-reference.md
- https://code.claude.com/docs/en/env-vars.md
- https://code.claude.com/docs/en/hooks.md
- https://code.claude.com/docs/en/claude-directory.md
- https://code.claude.com/docs/en/monitoring-usage.md
- https://github.com/openai/symphony (commit `be10a1b`, 2026-09-15). Files: `SPEC.md` sections
  13.1 and 13.2, `elixir/docs/logging.md`, and in `elixir/lib/symphony_elixir/`: `log_file.ex`,
  `cli.ex`, `orchestrator.ex`, `agent_runner.ex`, `workspace.ex`
- https://github.com/OpenHands/software-agent-sdk (commit `1f18b1e`, 2026-12-02). Files in
  `openhands-sdk/openhands/sdk/`: `logger/logger.py`, `llm/utils/metrics.py`,
  `llm/utils/telemetry.py`, `observability/laminar.py`. Also
  `openhands-agent-server/openhands/agent_server/logging_config.py`
- https://github.com/Aider-AI/aider (commit `5dc9490`, 2026-05-22). Files in `aider/`:
  `analytics.py`, `io.py`, `coders/base_coder.py`, `website/docs/config/options.md`,
  `website/docs/more/analytics.md`, `website/assets/sample-analytics.jsonl`

Not read: the `codex exec` log setup and the Rich handler of OpenHands.
