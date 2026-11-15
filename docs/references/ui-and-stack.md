# UI and stack: languages, terminal UI frameworks, API shapes, and extension points

Date of research: 2026-11-30. All versions and dates below were read on that date. Section 4 holds facts from tests on this machine on the same date.

## 1. Question

Which languages and terminal UI frameworks can build an orchestrator for coding agents and its status UI? Which API shapes carry status to a client? Which extension points do Claude Code and Codex have? How does a terminal show Markdown?

## 2. Summary

1. A terminal UI is a client of an API. The language of the UI does not depend on the language of the orchestrator.
2. TypeScript has an official SDK for ACP, Claude, Codex, and MCP. Go has an official SDK for MCP only.
3. `bun build --compile` makes one executable from a TypeScript program. With OpenTUI, the executable holds the native library.
4. OpenTUI 0.9.10 is pre-1.0. It needs Bun 1.3.14 or later. It has a `Markdown` component with a streaming mode and a test renderer that draws in memory.
5. Bubble Tea v2, Ink, Ratatui, and Textual are the other terminal UI frameworks in this document.
6. Symphony serves its status as HTTP with JSON at `/api/v1/*`.
7. Claude Code and Codex both take an MCP server on stdio. Both load skills from a plugin.

## 3. Options

### 3.1 What Symphony does (baseline)

- Repository: `openai/symphony`, Apache-2.0. Latest release v0.0.3, 2026-09-15. Commit read: `be10a1b` (2026-09-15).
- The README tells the reader to implement `SPEC.md` "in a programming language of your choice". The Elixir
  code is an "experimental reference implementation" and "prototype software intended for evaluation only".
- Why Elixir (FAQ in `elixir/README.md`): "Elixir is built on Erlang/BEAM/OTP, which is great for supervising
  long-running processes. It has an active ecosystem of tools and libraries. It also supports hot code reloading
  without stopping actively running subagents, which is very useful during development."
- OTP use in the code: one `Supervisor` (`AgentRuntimeSupervisor`, strategy `:one_for_all`) owns a
  `Task.Supervisor` for agent runs. The orchestrator is a `GenServer`. SSH workers run through `Port.open`.
- `SPEC.md` section 13.7 defines an OPTIONAL HTTP server. `server.port` or `--port` enables it. It SHOULD bind
  loopback. The endpoints are:
  - `GET /`: a human-readable dashboard.
  - `GET /api/v1/state`: running rows, retry rows, `codex_totals` (input, output, total tokens, seconds), rate limits.
  - `GET /api/v1/<issue_identifier>`: detail for one issue (workspace, attempts, session, recent events, last error).
  - `POST /api/v1/refresh`: queues a poll and reconcile cycle. It returns `202`.
  - Errors use `{"error":{"code":"...","message":"..."}}`.
- The Elixir dashboard uses Phoenix 1.8, Phoenix LiveView 1.1, and Bandit. Phoenix PubSub pushes updates.
- The Elixir terminal status view is hand-written ANSI output (`status_dashboard.ex`, 1,941 lines). It uses no
  TUI framework.
- Symphony has no endpoint to pause pickup, to resume pickup, or to send feedback to a running task. A search
  of `SPEC.md` and `elixir/lib` found none. The project must add these endpoints.
- Distribution: Burrito builds self-contained executables for four targets. They embed Erlang/OTP.

### 3.2 Orchestrator language

**Go** (go1.27.4)

- Deployment: `go build` makes one static binary. This is not verified in this session; it is standard Go behaviour. UNVERIFIED.
- ACP: no official SDK. The ACP site lists seven community Go libraries. `coder/acp-go-sdk` is v0.20.0
  (2026-11-18). Its README says v0.20.0 "makes every planned API break at once". It has examples that bridge
  to Claude Code and Gemini CLI.
- Claude: no Agent SDK. The Agent SDK page says: "To drive the same agent loop from a language other than
  Python or TypeScript, run the CLI as a subprocess with the `-p` flag". The CLI has
  `--input-format stream-json` and `--output-format stream-json`.
- Codex: `codex app-server` speaks JSON-RPC 2.0 over stdio as newline-delimited JSON. `turn/steer` adds input to
  a running turn. `thread/tokenUsage/updated` reports tokens. The docs show raw protocol examples in Go.
- MCP: `modelcontextprotocol/go-sdk` is official and Tier 1. Stable release v1.8.0 (September 2026).
- OpenTelemetry: traces Stable, metrics Stable, logs Release candidate. `go.opentelemetry.io/otel` v1.47.0.
- Supervision: no built-in supervision tree. `thejerf/suture` v4.0.6 (2024-11-29) gives supervisor trees.
- Production programs for a similar job: Crush v0.104.0 (2026-11-27), a coding agent CLI in Go;
  `awslabs/eks-node-viewer` and `gh-dash`, live dashboards listed in the Bubble Tea README.
- Inference: goroutines, `context` cancellation, and `os/exec` control child processes without a framework. The team must write
  the restart and backoff logic that OTP gives for free.

**TypeScript on Bun or Node** (Bun 1.4.5, 2026-11-19; Node LTS v26.13.1, 2026-11-10)

- ACP: official SDK `@agentclientprotocol/sdk` 2.12.0 (2026-11-24).
- Claude: official `@anthropic-ai/claude-agent-sdk` 0.3.332 (2026-11-24). The SDK "runs the Claude Code binary".
- Codex: official `@openai/codex-sdk` 0.172.0 (2026-11-24). It needs Node.js 18 or later.
- MCP: official Tier 1 SDK, `@modelcontextprotocol/sdk` 1.32.2 (2026-10-23).
- OpenTelemetry: traces Stable, metrics Stable, logs Development.
- Deployment: `bun build --compile` makes one executable (OpenTUI's deployment docs use it).
- Production programs: OpenCode v2.4.3 (2026-11-29) and Gemini CLI v0.71.1 (2026-11-24). The Ink README also
  lists Claude Code.
- Inference: the event loop handles many stdio pipes well. Process supervision is manual, as in Go.

**Elixir** (1.20.5, 2026-10-29)

- OTP gives supervisors, restart strategies, process links, and hot code reload. Symphony uses them.
- ACP: one community package (`raxol_agent_client_protocol`). No official SDK.
- Claude and Codex: no SDK. Symphony drives `codex app-server` with its own JSON-RPC client (1,071 lines).
- MCP: no official SDK in the official list.
- OpenTelemetry: traces Stable, metrics Development, logs Development.
- Deployment: Burrito executables embed the runtime. Otherwise the devbox needs Erlang and Elixir (`mise`).
- Production program: Symphony's reference implementation, which its README calls prototype software.

**Rust** (1.100.1, 2026-11-25)

- ACP: official crate `agent-client-protocol` 5.6.1 (2026-11-25). The ACP reference repository is in Rust.
- Claude: no Agent SDK. Codex: the Codex CLI is Rust, but the documented SDKs are TypeScript and Python.
- MCP: official Tier 1 SDK, `rmcp` 3.12.0 (2026-11-26).
- OpenTelemetry: traces Beta, metrics Stable, logs Stable. Codex pins `opentelemetry` 0.31.0.
- Deployment: one static binary. UNVERIFIED in this session; standard Rust behaviour.
- Production program: Codex CLI (tokio, ratatui).
- Inference: compile times and ownership rules slow the edit-test loop for a small daemon.

No primary source measures how well coding agents write each of the four languages.

### 3.3 Terminal UI frameworks

**Bubble Tea v2** (Go; Charm; MIT)

- Versions: Bubble Tea v2.2.0 (2026-11-26); v2.0.0 shipped 2026-02-24. Lip Gloss v2.1.1 (2026-11-15).
  Bubbles v2.2.2 (2026-11-20). Glamour v2.0.1 (2026-06-12). Import path: `charm.land/bubbletea/v2`.
- v2 changes: a new "Cursed Renderer"; `View()` returns a `tea.View` struct; mouse input is split into click,
  release, wheel, and motion messages; synchronized output (terminal mode 2026) is on by default to reduce tearing.
- Components (Bubbles): viewport, table, list, text input, text area, spinner, progress, paginator, help.
- Markdown: Glamour renders Markdown to ANSI with style sheets. Its source passes HTML blocks through
  `SanitizeHTML` and prints them as text. It has no Mermaid support in `ansi/elements.go`.
- Tests: `charmbracelet/x/exp/teatest/v2` exists. It is in the experimental module and its `go.mod` pins
  `bubbletea/v2 v2.0.0-rc.1`.
- Users: Crush pins bubbletea v2.2.0, bubbles v2.2.1, glamour v2.0.1, lipgloss v2.0.6. Glow (Markdown reader),
  `gh-dash`, `eks-node-viewer`, CockroachDB, and Trufflehog are in the README list.
- Distribution: compiles into the Go binary.

**Ink** (TypeScript; Vadim Demedes; MIT)

- Version: v8.0.0 (2026-10-03). It needs Node 22 or later and React 19.3 or later.
- Model: React components with Yoga flexbox layout. `<Static>` writes permanent output above the live region.
  `incrementalRendering` and `maxFps` options limit redraw cost.
- Mouse: none in the core. In v8, `useInput` does not receive mouse reports.
- Scroll: v8 added `contentOffsetX` and `contentOffsetY`. The application writes its own scroll view.
- Markdown: the README has no Markdown component. A community package is necessary. UNVERIFIED which one is current.
- Tests: `ink-testing-library` 4.0.0. Its last release was 2024-05-22.
- Users: the README lists Claude Code, Gemini CLI, GitHub Copilot CLI, Wrangler, and Shopify CLI. Gemini CLI
  depends on a fork (`npm:@jrichman/ink@6.6.9`), not on upstream Ink. UNVERIFIED: whether the current Claude Code
  release uses upstream Ink or its own renderer.
- Distribution: Node runtime plus packages, or a bundle.

**OpenTUI** (Zig core with TypeScript, React, Solid, and Rust bindings; Anomaly, the OpenCode company; MIT)

- Version: v0.9.10 (2026-11-30). Three releases in the week before (0.9.8, 0.9.9, 0.9.10). It is pre-1.0.
  v0.9.0 replaced the Markdown parser and changed several APIs.
- Repository: `anomalyco/opentui` (redirect from `sst/opentui`).
- Runtime: Bun 1.3.14 or later. Or Node.js 26.4.0 or later with ESM and `--experimental-ffi`. npm ships
  prebuilt native packages for eight targets. End users do not need Zig. Zig 0.17.1 is only for building OpenTUI.
- Features: flexbox layout, selects, inputs, `ScrollBox`, keyboard and mouse controls.
- Markdown: a `Markdown` component renders CommonMark plus GitHub tables, strikethrough, task lists, and
  autolinks. It highlights code with Tree-sitter. It has a streaming mode. It bundles a limited parser set.
- Tests: the docs have a Testing page that "renders apps in memory for assertions and snapshots".
- Users: the README says "OpenCode uses OpenTUI in production for millions of users". OpenCode's `package.json`
  files depend on `@opentui/core` and `@opentui/solid`. A second production user is UNVERIFIED.
- Distribution: `bun build --compile` embeds the native library and assets in one executable.

**Ratatui** (Rust; Ratatui organization; MIT)

- Version: 0.30.2 (2026-06-19). It is pre-1.0.
- Model: immediate-mode widgets. The application owns the event loop. UNVERIFIED in this session: details of
  buffer diffing and mouse handling.
- Markdown: no core widget. `tui-markdown` 0.3.13 (2026-11-01) exists. Codex renders Markdown with
  `pulldown-cmark` 0.10 and its own code.
- Tests: Codex's TUI crate depends on `insta` 1.46.3 for snapshot tests.
- Users: Codex CLI (pins ratatui 0.30.2 and a fork of crossterm), `gitui`, `bottom`, `atuin`, `yazi`.
- Distribution: compiles into a Rust binary.

**Textual** (Python; Textualize; MIT)

- Version: 8.2.8 (2026-06-30). Last push to the repository: 2026-11-09. No release in five months.
- Features: CSS-like layout, widgets, and `textual serve`, which runs the same app in a web browser.
- Markdown: it depends on `markdown-it-py`. UNVERIFIED in this session: the feature set of its Markdown widget.
- Tests: the README names "an advanced testing framework". UNVERIFIED: details.
- Users: UNVERIFIED in this session. No production coding-agent TUI was confirmed.
- Distribution: Python 3.9 or later plus a virtual environment.

### 3.4 Status API shapes

- **HTTP + JSON snapshot + Server-Sent Events (SSE).** Symphony uses HTTP + JSON. A browser reads SSE with
  `EventSource`. `curl -N` reads SSE. Claude Code's own channel example streams outbound messages on `GET /events`
  with SSE. MCP's remote transport is "Streamable HTTP".
- **WebSocket.** Codex app-server offers it with `--listen ws://IP:PORT`. Its docs mark it "experimental and
  unsupported". A Claude Code mod cannot hold a WebSocket: `$.http.fetch` "resolves ... once the body is read".
- **JSON-RPC over a Unix socket.** Codex app-server offers `--listen unix://`. Claude Code's background-session
  supervisor uses a socket directory. A browser cannot connect to a Unix socket.
- **gRPC.** No tool in this study uses gRPC for its status API. A browser needs a gRPC-Web proxy.
  UNVERIFIED: no primary source was read for gRPC in this session.

### 3.5 Extension points in Claude Code and Codex

**Claude Code**

- **Plugin.** A directory with a manifest at `.claude-plugin/plugin.json`. It can hold skills, subagents, hooks,
  a hooks module (a "mod"), and MCP servers (`.mcp.json`). Plugins install in local and SSH desktop sessions.
- **MCP server.** stdio, HTTP, SSE, and WebSocket transports. In a desktop SSH session, servers in
  `~/.claude.json` or `.mcp.json` on the remote machine start on the remote machine. A standard MCP server is
  pull only: "Claude queries it during a task; nothing is pushed to the session".
- **Skill.** A `SKILL.md` that Claude loads when relevant. The operator can also run it as a command.
- **Status line.** A shell command prints one or more lines. `refreshInterval` re-runs it every N seconds
  (minimum 1). It supports ANSI colours and OSC 8 links. It is text only.
- **Settings hooks.** A shell command, HTTP request, or prompt on lifecycle events.
- **Mods.** JavaScript or TypeScript handlers that run inside Claude Code. A mod can draw a pane beside the
  transcript or a band above the prompt, with `Text`, `Button`, `Input`, `Select`, and `Markdown` elements.
  It can add a `/command` that runs with no model turn. `$.clock.every` runs work on a timer. `$.http.fetch`
  calls HTTP. `$.mcp.call` calls a tool on a connected MCP server. Mods need Claude Code v2.1.287 or later
  (v2.1.286 in the desktop app). Limits: a fetch response is 4 MiB at most and one call is 30 seconds at most.
  A mod runs with the user's permissions and is not sandboxed. The docs say that a mod "installed only on your
  computer" does not run in a desktop SSH session. UNVERIFIED: whether a mod installed on the remote machine
  runs and draws in a desktop SSH session.
- **Channels.** An MCP server declares `claude/channel` and sends `notifications/claude/channel`. The event
  arrives in the session as a `<channel>` tag and can start a turn. Channels are a research preview. `--channels`
  accepts only allowlisted plugins. A custom channel needs `--dangerously-load-development-channels`. Channels need
  claude.ai or Console authentication. They are not available on Amazon Bedrock, Google Cloud, or Microsoft
  Foundry. Team and Enterprise organizations must enable them.
- **MCP Apps.** The MCP Apps page lists Claude, Claude Desktop, VS Code GitHub Copilot, Microsoft 365 Copilot,
  Goose, Postman, MCPJam, and Archestra.AI as hosts. Claude Code is not in that list. The Claude Code MCP page
  calls UI resources "pages for a host application to render rather than content for Claude to read".
  UNVERIFIED: whether the desktop app's Code tab renders MCP Apps.
- **Artifacts.** Claude publishes a page to claude.ai. An artifact is "one self-contained page with no backend".
  It cannot read a daemon on the devbox's loopback port.
- **Desktop preview.** In a local session, the Browser pane opens dev servers and HTML files. In an SSH session,
  Claude has no Browser pane tools and the Dev servers menu is not available. The operator can click an HTML file
  path in the chat to preview it. Inline scripts run (Desktop v4.23118.0 or later). A library that loads from the
  web stays empty. To see a server on the remote machine, the operator runs `ssh -L` on the laptop.
- **Agent view.** `claude agents` lists Claude Code's own background sessions. The docs give no API to add
  external rows.

**Codex**

- **MCP.** stdio and Streamable HTTP servers. Configuration is `[mcp_servers.<name>]` in `~/.codex/config.toml`
  or a project `.codex/config.toml`. The ChatGPT desktop app, the Codex CLI, and the IDE extension share it.
- **Plugins.** A plugin can bundle skills, MCP servers, browser extensions, and hooks. The CLI has `/plugins`.
  "The IDE extension doesn't support plugins."
- **Hooks.** Scripts or MCP tools on events such as `PreToolUse`, `Stop`, and `SessionStart`.
- **Not available.** `codex mcp-server` was removed. The docs read show no pane API and no status-line API.
  UNVERIFIED: whether the Codex CLI renders MCP Apps UI.

### 3.6 Document rendering

- **Serve from the daemon.** The daemon serves `/docs/` on its HTTP port. It serves HTML files as they are.
  It converts Markdown to HTML (`goldmark` v1.8.7) and adds a Mermaid script. The operator opens the page in a
  browser through `ssh -L`, or clicks an HTML file path in a desktop SSH session.
- **Convert HTML to Markdown for the TUI.** `JohannesKaufmann/html-to-markdown` v2.5.2 (2026-06-07) converts
  HTML to Markdown. Inference: the conversion loses CSS layout, SVG, and scripts.
- **Markdown only, with Mermaid.** All documents are Markdown. The TUI renders them. Glamour shows a Mermaid
  block as source text. OpenTUI's `Markdown` has a `renderBlock` hook for a fenced-code language; a terminal
  Mermaid renderer for it is UNVERIFIED.

## 4. Bun 1.4.5 and OpenTUI 0.9.10: tested facts

Tested on 2026-11-30 on linux x64 with glibc 2.35.

| Item | Value | Source |
| --- | --- | --- |
| Bun | 1.4.5, the latest release | `github.com/oven-sh/bun/releases/latest` |
| `@opentui/core`, `@opentui/react` | 0.9.10 | `npm view` |
| Minimum Bun for OpenTUI 0.9.10 | 1.3.14 | `engines.bun` of `@opentui/core` |
| React for `@opentui/react` | 19.2.0 or later, a peer dependency | `npm view` |
| `@modelcontextprotocol/sdk` | 1.32.2, with `zod` 4.6.7 | Compiled and called in the test |
| `yaml` | 2.8.1 | Used in the test |
| `typescript` | 5.9.3 | `tsc --noEmit` passed in the test |

### 4.1 Install Bun into the repository

The step puts Bun in `.tools/bun/` of the repository. It changes no file outside the repository. It needs `curl`, `unzip`, and `sha256sum`.

```sh
mkdir -p .tools
curl -fsSL -o .tools/bun.zip \
  https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64.zip
curl -fsSL https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/SHASUMS256.txt \
  | grep ' bun-linux-x64.zip$' | sed 's# bun-linux-x64.zip# .tools/bun.zip#' | sha256sum -c -
unzip -q -o .tools/bun.zip -d .tools && rm .tools/bun.zip
mv .tools/bun-linux-x64 .tools/bun
.tools/bun/bun --version        # 1.4.5
```

Each line was tested as written. The archive for arm64 is `bun-linux-aarch64.zip`.

The SHA-256 sums of release 1.4.5, from `SHASUMS256.txt`:

| Archive | SHA-256 |
| --- | --- |
| `bun-linux-x64.zip` | `94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb` |
| `bun-linux-aarch64.zip` | `18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84` |

The official installer, `curl -fsSL https://bun.sh/install | bash`, installs below `~/.bun` and edits the shell profile. The test did not use it.

### 4.2 Compile one executable

`bun build --compile` fails on OpenTUI without one more step. `@opentui/core` imports one native package for each platform. Only the package of the build platform is installed. Each other package must be `--external`:

```sh
bun build --compile --outfile dist/factory src/main.ts \
  --external @opentui/core-linux-x64-musl --external @opentui/core-linux-arm64 \
  --external @opentui/core-linux-arm64-musl --external @opentui/core-darwin-x64 \
  --external @opentui/core-darwin-arm64 --external @opentui/core-win32-x64 \
  --external @opentui/core-win32-arm64
```

Results of the test:

- The executable has a size of 127 MB. The compile takes less than 1 second.
- The executable ran with `env -i PATH=/usr/bin:/bin` in a directory with no `node_modules` and with no Bun on the path.
- A subcommand without a terminal worked. It used `Bun.serve` on `127.0.0.1` with port 0, and `fetch`.
- A subcommand that loads `./tui.tsx` with a dynamic `import()` showed an OpenTUI React component in a pseudo-terminal. The command was `script -qec "./probe tui" out.txt`. The native library `libopentui.so` is inside the executable.
- An MCP stdio server with `McpServer` and `StdioServerTransport` compiled and answered `initialize`, `tools/list`, and `tools/call`.
- The SDK has `server/webStandardStreamableHttp.js` for MCP over HTTP with `Request` and `Response`. `UNVERIFIED`: a call through it.

### 4.3 TypeScript settings and the OpenTUI entry

This `tsconfig.json` passed `tsc --noEmit`:

```json
{
  "compilerOptions": {
    "target": "ESNext", "module": "Preserve", "moduleResolution": "bundler",
    "moduleDetection": "force", "allowImportingTsExtensions": true,
    "lib": ["ESNext"], "types": ["bun"],
    "jsx": "react-jsx", "jsxImportSource": "@opentui/react",
    "strict": true, "noUncheckedIndexedAccess": true,
    "skipLibCheck": true, "noEmit": true
  },
  "include": ["src", "tests", "scripts"]
}
```

The OpenTUI React entry is:

```tsx
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(<App />);
```

The package documents these components: `<box>`, `<text>`, `<scrollbox>`, `<select>`, `<code>`, and `<markdown>` with a `streaming` property. It documents the hook `useKeyboard`. Renderables have `onMouseDown` and `onMouseUp`.

## 5. Open questions

1. Does a mod that is installed on the devbox run and draw in a desktop app SSH session? Test with a sample
   mod before the team plans a pane.
2. Which authentication does the owner's Claude Code use? Channels need claude.ai or Console authentication
   and an organization setting.
3. Which transport does each agent use: `codex app-server`, ACP through an adapter, or Claude `stream-json`?
   This decides how much the team needs an ACP SDK.
4. Is Node acceptable on the devbox for the Claude ACP adapter? If not, the Claude path is `stream-json` only.
5. Does the daemon bind a TCP loopback port, a Unix socket, or both? How does it issue the token?
6. Which port does each project's daemon use, when several projects run on one devbox?
7. Does the daemon keep events for reconnect (ring buffer size), or does a client always re-read the snapshot?
8. Does feedback go to the agent at once (`turn/steer`) or at the next turn boundary?
9. Are HTML architecture documents self-contained? The desktop SSH preview does not load libraries from the web.
10. Does the desktop app's Code tab render MCP Apps or another inline widget type for third-party servers?
    This session's tool list contains a host tool that renders inline HTML and SVG. The pages read do not
    document it. UNVERIFIED as an extension point.

## 6. Sources

All sources were accessed on 2026-11-30.

Symphony

- https://github.com/openai/symphony (clone at commit `be10a1b`; `README.md`, `SPEC.md` sections 13.3 to 13.7, `elixir/README.md`, `elixir/mix.exs`, `elixir/lib/symphony_elixir_web/router.ex`, `elixir/lib/symphony_elixir/status_dashboard.ex`)
- https://api.github.com/repos/openai/symphony/releases

TUI frameworks

- https://github.com/charmbracelet/bubbletea (README) and https://github.com/charmbracelet/bubbletea/releases/tag/v2.0.0
- https://api.github.com/repos/charmbracelet/bubbletea/releases , `.../lipgloss/releases` , `.../bubbles/releases` , `.../glamour/releases`
- https://github.com/charmbracelet/bubbles (README)
- https://github.com/charmbracelet/glamour (README, `ansi/elements.go`)
- https://raw.githubusercontent.com/charmbracelet/x/main/exp/teatest/v2/go.mod
- https://raw.githubusercontent.com/charmbracelet/crush/main/go.mod
- https://github.com/vadimdemedes/ink (readme, `package.json`) and https://github.com/vadimdemedes/ink/releases/tag/v8.0.0
- https://raw.githubusercontent.com/google-gemini/gemini-cli/main/packages/cli/package.json
- https://github.com/anomalyco/opentui (README)
- https://opentui.com/docs
- https://opentui.com/docs/getting-started/runtime-support
- https://opentui.com/docs/reference/standalone-executables
- https://opentui.com/docs/components/markdown
- https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/tui/package.json and `packages/cli/package.json`
- https://github.com/ratatui/ratatui (README) and `https://ratatui.rs/showcase/apps/`
- https://raw.githubusercontent.com/openai/codex/main/codex-rs/Cargo.toml and `codex-rs/tui/Cargo.toml`
- https://github.com/Textualize/textual (README, `pyproject.toml`)

Languages, SDKs, and registries

- https://go.dev/VERSION?m=text
- https://nodejs.org/dist/index.json
- https://registry.npmjs.org/ (packages: `bun`, `ink`, `@opentui/core`, `@agentclientprotocol/sdk`, `@anthropic-ai/claude-agent-sdk`, `@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`, `@openai/codex-sdk`, `@agentclientprotocol/claude-agent-acp`, `ink-testing-library`)
- https://crates.io/api/v1/crates/ (crates: `ratatui`, `agent-client-protocol`, `rmcp`, `tui-markdown`)
- https://pypi.org/pypi/ (packages: `claude-agent-sdk`, `agent-client-protocol`, `textual`)
- https://proxy.golang.org/ (modules: `charm.land/bubbletea/v2`, `charm.land/glamour/v2`, `github.com/coder/acp-go-sdk`, `github.com/modelcontextprotocol/go-sdk`, `go.opentelemetry.io/otel`, `github.com/thejerf/suture/v4`, `github.com/yuin/goldmark`, `github.com/JohannesKaufmann/html-to-markdown/v2`)
- https://static.rust-lang.org/dist/channel-rust-stable.toml
- https://builds.hex.pm/builds/elixir/builds.txt
- https://opentelemetry.io/docs/languages/

Agent Client Protocol and MCP

- https://agentclientprotocol.com/llms.txt
- https://agentclientprotocol.com/libraries/community
- https://agentclientprotocol.com/libraries/typescript
- https://agentclientprotocol.com/libraries/rust
- https://agentclientprotocol.com/get-started/agents
- https://github.com/coder/acp-go-sdk (README)
- https://modelcontextprotocol.io/docs/sdk.md
- https://modelcontextprotocol.io/extensions/apps/overview
- https://modelcontextprotocol.io/extensions/client-matrix.md

Claude Code

- https://code.claude.com/docs/llms.txt
- https://code.claude.com/docs/en/agent-sdk/overview
- https://code.claude.com/docs/en/cli-reference.md
- https://code.claude.com/docs/en/headless.md
- https://code.claude.com/docs/en/plugins/overview.md
- https://code.claude.com/docs/en/plugins/install.md
- https://code.claude.com/docs/en/plugins/mods/overview.md
- https://code.claude.com/docs/en/plugins/mods/interface.md
- https://code.claude.com/docs/en/plugins/mods/api.md
- https://code.claude.com/docs/en/plugins/mods/reference.md
- https://code.claude.com/docs/en/channels.md
- https://code.claude.com/docs/en/channels-reference.md
- https://code.claude.com/docs/en/mcp.md
- https://code.claude.com/docs/en/statusline.md
- https://code.claude.com/docs/en/artifacts.md
- https://code.claude.com/docs/en/desktop.md
- https://code.claude.com/docs/en/agent-view.md

Codex

- https://learn.chatgpt.com/llms.txt
- https://learn.chatgpt.com/docs/extend/mcp.md (redirect target of https://developers.openai.com/codex/mcp)
- https://learn.chatgpt.com/docs/plugins (redirect target of https://developers.openai.com/codex/plugins)
- https://learn.chatgpt.com/docs/app-server (redirect target of https://developers.openai.com/codex/app-server)
- https://learn.chatgpt.com/docs/hooks.md
- https://learn.chatgpt.com/docs/codex-sdk.md
- https://learn.chatgpt.com/docs/build-plugins.md

Other

- https://opencode.ai/docs/server/
