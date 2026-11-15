# Coder workspaces as an execution environment

Date of research: 2026-11-30. All sources were read on that date.

Statements marked `UNVERIFIED` were not confirmed in a primary source during this research.
Sentences that start with "Inference:" are conclusions of the researcher, not facts from a source.

The research was read-only. No workspace, template, or token was created, started, stopped, or deleted. Only `GET` requests were sent.

## Question

How does a program create a Coder workspace, run a process in it with stdin and stdout attached, and remove it? Can a used devbox go back to a pool for the next task?

## Summary

1. `coder ssh <workspace> -- <command>` carries stdio. It requests no terminal for a command. It keeps stdout and stderr on different streams. It returns the remote exit status, and 255 when the connection is lost.
2. A program needs a user session: `CODER_URL` and `CODER_SESSION_TOKEN`. The token of a workspace agent gets HTTP 401 on user endpoints.
3. `coder create --template --preset --parameter --stop-after --yes` creates a workspace without a prompt. `coder delete --yes` removes it. `coder stop --yes` stops it and keeps its volumes. `coder ssh` starts a stopped workspace again by default.
4. Workspace names allow only `[a-zA-Z0-9]` and single hyphens, with a maximum of 32 characters.
5. The remote process is not stopped when the connection drops. The agent only closes its stdin. Reattach is not available.
6. Coder external auth gives `git` a token of the user in each workspace, with no login for each workspace. The programs of a workspace come from the image of its template. A login of Claude Code or of Codex is a file in the home volume, so a new workspace does not have it.
7. Coder Tasks and its API are removed (deprecated in v2.34). Coder Agents runs its own agent loop in the control plane. Neither gives the raw stdio of an agent process.
8. Coder prebuilt workspaces are a pool that Coder keeps at a declared size. `create` claims one, and `delete` makes Coder build a new one. Prebuilds need a Premium licence and a template preset with `prebuilds { instances = N }`.
9. A stop and a start keep each persistent volume. With a persistent home volume, the session files, the history, and the credentials of the previous task stay in a reused workspace.

## Findings

### Components

| Component | Responsibility | Inputs | Outputs | State that it owns |
|---|---|---|---|---|
| Coder server (`coderd`) | Control plane. Stores workspaces, runs builds through provisioners, relays connections. | REST calls with a user session token; agent connections. | Workspace records, build jobs, connection routes. | Workspaces, builds, templates, presets, quotas, user secrets, external auth tokens. |
| Template | Terraform that defines the resources of a workspace, its parameters, its presets, and its schedule defaults. | Parameters, preset, owner, workspace name. | Compute and volumes, one or more agents. | Which resources persist when the workspace stops. |
| Workspace | One instance of a template for one owner. | `start`, `stop`, `delete` builds. | A running agent. | `name`, `owner`, `ttl_ms`, `latest_build`, `last_used_at`, `is_prebuild`. |
| Workspace agent (`coder agent`) | Runs inside the workspace. Serves SSH, runs startup scripts, reports lifecycle and stats. | Agent token; SSH sessions over the tunnel. | Processes with stdio, lifecycle state. | The environment for each command, the tracked processes. |
| `coder` CLI | Client for the REST API and the tunnel. | `CODER_URL`, `CODER_SESSION_TOKEN`, or a login session in `~/.config/coderv2`. | Exit codes, table or JSON output, stdio of remote commands. | The login session file. |
| Prebuilds reconciler | Keeps the declared number of prebuilt workspaces for each preset. | Preset `prebuilds` block. | Workspaces owned by the system user `prebuilds`. | Pool size against the desired size. |
| External auth | Stores and refreshes OAuth tokens for Git providers for each user. | One browser login for each user and provider. | Tokens to `git` through `GIT_ASKPASS` and `coder external-auth access-token`. | Tokens. |
| User secrets | Stores secret values for each user and injects them into each workspace of that user. | `coder secret create <name> --env <VAR> --file <path>`. | Environment variables and files in the workspace. | Values (in the database). |

### The agent token

A workspace agent has a token in `CODER_AGENT_TOKEN`. The agent puts it in the environment of each command (`agent/agent.go`, `updateCommandEnv`: "Specific Coder subcommands require the agent token exposed!"). Measured on one workspace of a Coder server at `v2.38.10`, with `GET` requests and the agent token as `Coder-Session-Token`:

| Request | Status |
|---|---|
| `GET /api/v2/users/me` | 401 |
| `GET /api/v2/workspaces` | 401 |
| `GET /api/v2/templates` | 401 |
| `GET /api/v2/workspaceagents/me/gitsshkey` | 200 |
| `GET /api/v2/workspaceagents/me/external-auth?id=<provider>` | 200 |

The agent token cannot create a workspace. A user session token is necessary.

`coder external-auth access-token <external-auth-id>` is the documented call "from inside a running workspace". A template can inject the session token of the owner with `data.coder_workspace_owner.me.session_token` (AI Gateway client pages). The registry module `coder-login` "Automatically logs the user into Coder when creating their workspace". A `coder` CLI in a workspace whose template uses neither is not logged in.

### Coder platform

Source for this part: `coder/coder` at tag `v2.38.5` (commit `97b58bce`) and `coder/registry` at commit `c6ebd0b5`.

#### Create a workspace without a prompt

`coder create [flags] [workspace]`. Flags (from `coder create --help`):

| Flag | Environment variable | Default | Meaning |
|---|---|---|---|
| `-t`, `--template` | `CODER_TEMPLATE_NAME` | | Template name. |
| `--template-version` | `CODER_TEMPLATE_VERSION` | | Template version name. |
| `--preset` | `CODER_PRESET_NAME` | | Preset name. `none` means no preset. |
| `--parameter` | `CODER_RICH_PARAMETER` | | `name=value`, repeatable. |
| `--rich-parameter-file` | `CODER_RICH_PARAMETER_FILE` | | YAML file of key-value pairs. |
| `--parameter-default` | `CODER_RICH_PARAMETER_DEFAULT` | | Default values, `name=value`. |
| `--use-parameter-defaults` | `CODER_WORKSPACE_USE_PARAMETER_DEFAULTS` | | Accept defaults when no value is given. |
| `--ephemeral-parameter` | `CODER_EPHEMERAL_PARAMETER` | | One-time build parameter. |
| `--copy-parameters-from` | `CODER_WORKSPACE_COPY_PARAMETERS_FROM` | | Copy parameters from another workspace. |
| `--stop-after` | `CODER_WORKSPACE_STOP_AFTER` | | Duration after which the workspace stops (`ttl_ms`). |
| `--start-at` | `CODER_WORKSPACE_START_AT` | | Autostart schedule. |
| `--automatic-updates` | `CODER_WORKSPACE_AUTOMATIC_UPDATES` | `never` | `always` or `never`. |
| `--no-wait` | `CODER_CREATE_NO_WAIT` | | Return before the build ends. |
| `-O`, `--org` | `CODER_ORGANIZATION` | | Organisation. |
| `-y`, `--yes` | | | No confirmation prompt. |

Behaviour from `cli/create.go`:

- If the name exists, the command fails: `a workspace already exists named %q`. `prepare` must look first.
- If the template has presets, no `--preset` is given, and no preset is the default, the CLI shows a selection prompt. An unattended caller must pass `--preset <name>` or `--preset none`.
- Without `--no-wait` the command returns when the build job ends (`cliui.WorkspaceBuild`). It does not wait for the agent.
- `UNVERIFIED`: what the CLI does when a required parameter has no value and stdin is not a terminal.

REST (from `docs/reference/api/workspaces.md` and `codersdk`):

- `POST /api/v2/users/{user}/workspaces` and `POST /api/v2/organizations/{organization}/members/{user}/workspaces`. `{user}` can be `me`.
- Body `CreateWorkspaceRequest`: `template_id` or `template_version_id` (exactly one), `name` (required), `autostart_schedule`, `ttl_ms`, `rich_parameter_values[]` (`name`, `value`), `automatic_updates`, `template_version_preset_id`.
- Stop, start, delete: `POST /api/v2/workspaces/{workspace}/builds` with `transition` in `start`, `stop`, `delete`; optional `orphan`, `rich_parameter_values`, `template_version_preset_id`.
- Read: `GET /api/v2/users/{user}/workspace/{workspacename}`, `GET /api/v2/workspaces?q=<search>`, `GET /api/v2/workspaces/{workspace}/watch-ws`.
- Other: `PUT /api/v2/workspaces/{workspace}/ttl`, `PUT /api/v2/workspaces/{workspace}/extend`, `POST /api/v2/workspaces/{workspace}/usage`.
- Header: `Coder-Session-Token`.

**Names** (`codersdk/name.go`, `CreateWorkspaceRequest`): the regular expression is `^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$`. Maximum 32 characters. Not `new` and not `create`. "Must be unique within your workspaces"; the database index is on `(owner_id, lower(name))` for workspaces that are not deleted. Coder rejects `.` and `_`. Coder also rejects two hyphens in sequence and a hyphen at the start or the end.

**Readiness.** Workspace status values: `pending`, `starting`, `running`, `stopping`, `stopped`, `failed`, `canceling`, `canceled`, `deleting`, `deleted`. Agent status values: `connecting`, `connected`, `disconnected`, `timeout`. Agent lifecycle values: `created`, `starting`, `start_timeout`, `start_error`, `ready`, `shutting_down`, `shutdown_timeout`, `shutdown_error`, `off`. `coder ssh --wait yes|no|auto` (default `auto`): "Specifies whether or not to wait for the startup script to finish executing. Auto means that the agent startup script behavior configured in the workspace template is used." `coder ssh --wait=yes <workspace> -- true` is thus a blocking readiness probe. `coder exp sync` ("Manage unit dependencies for coordinated startup", early access) is for scripts inside the workspace, not for a client.

**State table (orchestrator view).**

| State | Event | Next state | Side effect |
|---|---|---|---|
| (none) | `coder create` | `pending`, then `starting` | A provisioner runs `terraform apply`. With a matching eligible prebuilt workspace, Coder transfers that workspace and applies again with the new owner and name. |
| `starting` | build succeeds | `running`, agent `connecting` | The compute starts the agent. |
| `starting` | build fails (also on a quota violation) | `failed` | "quota violation fails builds as opposed to failing the build-triggering operation". |
| `running`, agent `starting` | startup scripts end | agent `ready` | |
| `running` | `coder stop`, autostop deadline, autostop requirement, dormancy | `stopping`, then `stopped` | Ephemeral resources are destroyed. Persistent resources stay. Open `coder ssh` sessions close. |
| `stopped` | `coder start`, or `coder ssh` without `--disable-autostart` | `starting` | Ephemeral resources are created again. |
| `stopped` | dormancy threshold (Premium) | dormant | Not eligible for autostart. Deleted later if auto-deletion is set. |
| any except `deleting` | `coder delete` | `deleting`, then `deleted` | "runs `terraform destroy`, destroying both persistent and ephemeral resources. This action can not be reverted." The name becomes free. |

#### Run a process with stdio

**Three ways.**

| Way | What it is | Use for the adapter |
|---|---|---|
| `coder ssh <workspace> -- <command>` | The CLI opens an SSH session through the Coder tunnel and runs the command. | Yes. One local child process with three pipes. |
| `coder ssh --stdio <workspace>` | "Specifies whether to emit SSH output over stdin/stdout." The CLI copies the raw SSH protocol bytes between its stdio and the agent. It is the `ProxyCommand` for OpenSSH. In this mode the CLI replaces its own stdin with a reader that logs "reading from stdin in stdio mode is not allowed". | Not directly. It carries SSH, not the stdio of the command. |
| `ssh <host>` after `coder config-ssh` | `config-ssh` writes host entries with `ProxyCommand <coder> ssh --stdio ... %h`. Then OpenSSH is the client. "This command does not have full parity with the standard SSH command. For users who need the full functionality of SSH, create an ssh configuration with `coder config-ssh`." | Possible. Gives `-T`, `SendEnv`, `ServerAliveInterval`. Needs a change to `~/.ssh/config` of the orchestrator user (`--ssh-config-file` can select another file). |

**Facts for `coder ssh <workspace> -- <command>`** (`cli/ssh.go`, `agent/agentssh/agentssh.go`):

- **Command string.** `command := strings.Join(inv.Args[1:], " ")`. The CLI joins the arguments with spaces and does not quote them. The agent runs `<login shell of the user> -c <command>` ("OpenSSH executes all commands with the users current shell. We replicate that behavior"). It is not a login shell (`-l` is added only when no command is given). The adapter must build one quoted string.
- **Terminal.** "Command mode must not request a PTY by default. A PTY interposes line discipline on the remote stdin which would prevent EOF from propagating". A terminal is requested only with `-t`/`--tty` or for an interactive shell. The global `--force-tty` (`CODER_FORCE_TTY`) must stay unset.
- **Streams.** Without a terminal the agent sets `cmd.Stdout = session`, `cmd.Stderr = session.Stderr()`, and copies the session into a stdin pipe. The CLI sets `sshSession.Stdin`, `Stdout`, `Stderr` to its own three streams. Inference: the path is 8-bit clean, because no terminal and no text conversion is on it. The OpenSSH manual says for the same case: "If no pseudo-terminal has been allocated, the session is transparent and can be used to reliably transfer binary data."
- **Other output.** The CLI writes connection progress and warnings to stderr, not to stdout. A login shell (`bash -lc`) can print from profile files to stdout. That would break the JSON framing.
- **Environment.** `-e`, `--env` (`CODER_SSH_ENV`): "Set environment variable(s) for session (key1=value1,key2=value2,...)". The CLI sends each pair with `Setenv` before the command. The agent adds the session environment to the command environment. The code has no allow list. The command environment is: the environment of the agent process, then `CODER`, `CODER_WORKSPACE_NAME`, `CODER_WORKSPACE_AGENT_NAME`, `CODER_WORKSPACE_OWNER_NAME`, `CODER_WORKSPACE_ID`, `CODER_AGENT_TOKEN`, `GIT_SSH_COMMAND`, then template variables (`coder_env`), then user secrets, then `USER`, `LOGNAME`, `SHELL`, `SSH_CLIENT`, `SSH_CONNECTION`. A value in `--env` is visible in the argument list of the local process. `UNVERIFIED`: how a value that contains a comma must be quoted in `--env` or `CODER_SSH_ENV`.
- **Working directory.** The directory that the template sets for the agent, if it exists, else the home directory (`usershell.ResolveWorkingDirectory`). SSH has no working directory field. The adapter must run `cd`.
- **Exit status.** "Preserve the remote command's exit status as the CLI exit code". If the connection ends without an exit status the CLI returns 255: "SSH connection ended unexpectedly". Inference: an error of the CLI itself (not logged in, workspace not found) returns 1, the same as a remote command that exits with 1.
- **Connection loss.** "to match OpenSSH, we don't actually tear a non-TTY command down, even if the session ends. OpenSSH closes the pipes to the process when the session ends". The remote process gets end-of-file on stdin and a closed stdout. It is not signalled. Each command is a session leader (`Setsid: true`). The agent sends `SIGHUP` to the process group only when the SSH server of the agent closes (workspace stop, agent restart).
- **Signals.** The agent forwards SSH signal requests to the process (`handleSignal`). `UNVERIFIED`: whether the `coder ssh` client sends a signal request when it receives `SIGINT` or `SIGTERM`.
- **Keep-alive.** `CODER_AGENT_SSH_MAX_TIMEOUT` (default `72h`). For values of 3 seconds or more the server sets `ClientAliveCountMax = 3` and `ClientAliveInterval = MaxTimeout / 3` and no hard limit. Inference: a live session is not cut at the timeout; a dead peer is detected after at most that time. The CLI catches interrupt signals to close the TCP session, because otherwise "the TCP session can persist for up to 72 hours".
- **Autostart.** `coder ssh` starts a stopped workspace unless `--disable-autostart` (`CODER_SSH_DISABLE_AUTOSTART`) is set.
- **Activity.** While `coder ssh` runs, the CLI posts workspace usage one time and then each minute (`UpdateWorkspaceUsageWithBodyContext`, app name `ssh`). This also applies in `--stdio` mode. The user guide lists "SSH sessions: Connecting via `coder ssh` or SSH config integration" as activity. "An open session will keep your workspace marked as active and prevent automatic shutdown." Each activity extends the deadline by the activity bump of the template (default 1 hour).
- **Forced stop.** The Premium setting "Autostop requirement" stops workspaces at the quiet hours of the user and "ignores any active connections". `coder ssh` watches the workspace and closes the session when the workspace stops.
- **Reattach.** Not available. The agent has a process API (`StartProcess`, `ProcessOutput`, `SignalProcess`, `ListProcesses` in `codersdk/workspacesdk`), but it has no call that writes stdin, and it is a Go SDK on the tunnel, not a CLI command. `coder exp rpty` is a terminal session ("the same mechanism as the Web Terminal"). `agent/immortalstreams` exists in the source but no CLI flag uses it at this tag.

#### Removal and lifecycle

- `coder stop <workspace> [-y]`: "Stop a workspace". "Stopped: Ephemeral resources destroyed, persistent resources idle". Which resources persist is a template decision: a resource with `count = data.coder_workspace.me.start_count` is ephemeral.
- `coder delete <workspace> [-y] [--orphan]`: alias `rm`. Destroys all resources. `--orphan` deletes the record and leaves the resources; it is for broken workspaces and needs the Template Admin role.
- Autostop: a workspace stops when its deadline passes without activity. The template gives the default and the activity bump. `coder create --stop-after` sets `ttl_ms`. `coder schedule extend <workspace> <duration>` moves the deadline; the minimum is 30 minutes from now.
- Dormancy (Premium): after the dormancy threshold without access, the workspace becomes dormant and is stopped; a second setting deletes dormant workspaces. Failure cleanup (Premium) stops workspaces that stay `failed`.

| Factory event | Coder operation | Reason |
|---|---|---|
| Task waits for human review, workspace must stay | `coder stop --yes <name>` | Keeps the home volume, so the checkout and the harness session files stay. Ends compute cost. |
| Human asks for rework | `coder start --yes <name>`, or the first `coder ssh` | Returns the same home volume. |
| Task done or cancelled | `coder delete --yes <name>` | Removes all resources. Frees the name and the quota. |
| Workspace broken, delete fails | Report to a human | `--orphan` leaves cloud resources and needs an admin role. |

#### Code in and out

- A template can clone at start with the registry module `git-clone` (version 2.0.5): variables `url`, `base_dir`, `branch_name`, `folder_name`, `extra_args`, `pre_clone_script`, `post_clone_script`, `git_providers`. The URL and the branch can come from template parameters.
- External auth: "the coder agent will configure native `git` authentication via the `GIT_ASKPASS` environment variable". Coder stores and refreshes the token for each user. A template can require that the user has authenticated before a workspace is created. The first authentication is a browser step.
- Dotfiles: `coder dotfiles <repo>` clones the repository and runs the first script that exists of `install.sh`, `install`, `bootstrap.sh`, `bootstrap`, `script/bootstrap`, `setup.sh`, `setup`, `script/setup`.
- Push: `git push` over HTTPS with the external auth token. `gh pr create` needs a `gh` credential (`hosts.yml` or `GH_TOKEN`). Inference: `GH_TOKEN="$(coder external-auth access-token <provider>)"` gives `gh` the same token without a second login. `UNVERIFIED`: that the token has the scopes that `gh pr create` needs.

Inference: the factory should not depend on a template clone module, because the base ref is different for each task. The `after_create` hook should fetch and check out the base ref through `exec`.

#### Coder's own agent features

| Feature | What it is | Stability | Effect on a program that needs the stdio of an agent |
|---|---|---|---|
| Coder Tasks (`coder task`, `/api/v2/tasks`) | Ran an agent inside the workspace through AgentAPI. | "deprecated in Coder v2.34 and has been removed, including the Tasks API". The CLI at 2.38.5 has no `task` and no `exp task` subcommand. | Not available. |
| AgentAPI | The in-workspace wrapper that Tasks used ("Agent runs inside the workspace (via AgentAPI)"; chat state in an "AgentAPI state file"). | Went with Tasks. Registry modules `claude-code` 5.x and `codex` 5.x "drop support for Coder Tasks". | Not a fit. It wrapped the terminal UI of the agent in an HTTP chat API. |
| Coder Agents (Chats API, `/api/v2/chats`, `coder exp chat`) | "a standalone agent written in Go" whose loop "runs inside the control plane". "It is not a wrapper around third-party agent tools like Claude Code or Codex." It selects a template and creates a workspace by itself. | In the docs without a stage label; the CLI part is under `exp`. | Does not replace our runner: no Claude Code, no Codex, no ACP stdio. It is a different product for the same goal. |
| Registry module `claude-code` (5.5.3) | "Install and configure the Claude Code CLI in your workspace. Starting Claude is left to the caller". Auth options: `anthropic_api_key`, `api_key_helper`, `claude_code_oauth_token` (from `claude setup-token`), `enable_ai_gateway`, Bedrock, Vertex, Foundry, `anthropic_base_url`. | Verified module. | Helps. It is a way for a template to make `claude` authenticated without a human login. It does not start the agent. |
| Registry module `codex` (`coder-labs`, 5.5.2) | "Install and configure the Codex CLI in your workspace." Takes `openai_api_key`. Says that the image must have `bubblewrap` for the Codex sandbox. | Verified module. | Same as above for Codex. |
| AI Gateway | A proxy for model traffic in the Coder server. Claude Code uses it with `ANTHROPIC_BASE_URL=<deployment>/api/v2/ai-gateway/anthropic` and `ANTHROPIC_AUTH_TOKEN=<Coder API token>`. | Premium. | Optional credential path. |
| Agent Relay | Runs tool calls of cloud-hosted agent sessions (Cursor, Claude Code cloud sessions) in Coder workspaces. | Early access, "closed preview with select customers". | Not a fit. The agent loop stays in the vendor cloud. |
| Agent Firewall (`coder agent-firewall`) | Process-level network filter for agents. | Premium. | Optional hardening (`network_policy`). |
| `coder exp mcp server` | MCP server on stdio that uses the CLI login. Tools include `coder_create_workspace`, `coder_create_workspace_build`, `coder_list_workspaces`, `coder_workspace_bash`, `coder_workspace_read_file`, `coder_workspace_write_file`, `coder_create_chat`. A remote form exists at `/api/experimental/mcp/http`. | Beta. Under `exp`: "prone to breaking changes with no notice". | Does not replace the adapter. `coder_workspace_bash` runs a command and returns its output; it has no stdio stream. Do not give it to task agents: it can create and delete workspaces. |
| User secrets (`coder secret`) | "store secret values in Coder and make them available in every workspace you own", as environment variables and files. Applied "when your workspace starts". Limits: 50 secrets, 24 KiB of environment values. "Anyone with shell or file access to a workspace can read secrets injected into that workspace." | In the docs without a stage label. | Helps. It is the way to put `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, or `OPENAI_API_KEY` on each new devbox of the owner without a login and without a template change. |

#### Limits and cost

- "By default, there is no limit on the number of workspaces a user may create". Quotas are Premium: a template gives each resource a `daily_cost`; each group gives an allowance; "Users that exceed their budget will be blocked from launching more workspaces". Stopped workspaces still use quota for resources that persist. A quota violation fails the build, not the create request.
- Prebuilds can fill the provisioner queue: "Human-initiated jobs are prioritized above prebuild jobs".
- Provisioning time is a template property. The docs give no number.
- Session tokens: sessions last 24 hours and refresh. `coder tokens create --name <n> --lifetime <d>` makes a long-lived token; the server flag `CODER_MAX_TOKEN_LIFETIME` limits it. Tokens can have scopes (`--scope workspace:read`) and an allow list (`--allow workspace:<uuid>`). Service accounts are Premium and need the User Admin role.

#### The `coder` CLI 2.38.5, from its help text

Source: `coder <command> --help`. No command changed a workspace.

- `coder create [flags] [workspace]`: `--template`, `--preset`, `--parameter`, `--yes`, `--no-wait`.
- `coder start [flags] <workspace>`: `--yes`, `--no-wait`.
- `coder ssh [flags] <workspace> [command]`: `--env`, `--wait yes|no|auto`, `--remote-forward`. A command session gets no terminal unless `--tty` is set.
- `coder stop [flags] <workspace>` and `coder delete [flags] <workspace>`: `--yes`.
- `coder list`: `--output json`, `--search`. `UNVERIFIED`: the fields of the JSON.
- The CLI reads `CODER_URL` and `CODER_SESSION_TOKEN`.
- `UNVERIFIED`: each run-time behaviour of these commands. No command ran against a workspace.

### Pool and reuse

This section answers one question: can a used devbox go back to a pool for the next task?

#### 1. Prebuilt workspaces (prebuilds)

Source: `docs/admin/templates/extending-templates/prebuilt-workspaces.md`, `enterprise/coderd/prebuilds`, `coderd/database/queries/prebuilds.sql`.

- **What.** "Prebuilt workspaces (prebuilds) reduce workspace creation time with an automatically-maintained pool of ready-to-use workspaces for specific parameter presets."
- **Pool size.** A `prebuilds` block in a `coder_workspace_preset` of the template: `prebuilds { instances = 3 }`. Optional `expiration_policy { ttl = <seconds> }` for unclaimed workspaces. Optional `scheduling` block with cron ranges and an `instances` value for each range. The size belongs to the template preset, so it is the same for all users of that preset.
- **Owner.** "Each new prebuilt workspace is initially owned by an unprivileged system pseudo-user named `prebuilds`." It gets a random name. Dashboard search: `owner:prebuilds`. The API field is `is_prebuild`.
- **Eligible.** A prebuilt workspace can be claimed after its agent "reports `ready` status".
- **Claim.** "When a developer creates a new workspace that matches the definition, Coder assigns them an existing prebuilt workspace." The developer "selects a template and preset that has prebuilt workspaces configured"; "ownership transfers from the `prebuilds` user to the requesting user"; "The workspace name changes to the user's requested name"; "`terraform apply` is executed using the new ownership details". Without a preset, "Coder will automatically select the most specific matching preset" from the parameters. The claim sets `ttl`, `autostart_schedule`, and `last_used_at` of the workspace. The agent restarts itself with the reason `prebuild_claimed`. If no prebuilt workspace is eligible, `create` builds a normal workspace.
- **Fresh?** A claimed workspace has run only the template startup under the user `prebuilds`. No task has used it. Its content is as old as its build ("A monorepo cloned during the prebuild has fallen behind its origin" is a listed reason to invalidate prebuilds).
- **Refill.** A reconciliation loop "(similar to Kubernetes)" keeps the `instances` count. Interval: `CODER_WORKSPACE_PREBUILDS_RECONCILIATION_INTERVAL`, default 1 minute. After a claim the pool is below the count, and Coder builds a new one. Old template versions: "Prebuilt workspaces for old versions are automatically deleted."
- **No way back.** The source has a claim operation only. No API returns a used workspace to the `prebuilds` owner.
- **Requirements.** "Premium license". "`coder/coder` Terraform provider `>= 2.4.1`." The template must not use the owner or the name in fields that force a resource replacement, or the claim rebuilds the resource. The group `coderprebuiltworkspaces` "has a default quota allowance of 0" where quotas are in use.
- **Admin commands.** `coder prebuilds pause`, `coder prebuilds resume` (Owner role). `coder templates presets list <template>` shows the column `desired prebuild instances`.

**Can prebuilds be the pool with no pool logic in the orchestrator?** Yes, with conditions. `prepare` = `coder create --preset <preset>` claims a prebuilt workspace when one is eligible. `teardown` = `coder delete` removes the used one, and Coder refills the pool to `instances`. The pool keeps its desired size without an orchestrator action. The used workspace is never used again, so no reset is necessary. The conditions: the licence, a preset with `prebuilds` that a template admin publishes, and a pool size that the template owns and the project does not.

#### 2. Orchestrator-managed pool

The alternative: the orchestrator keeps N idle workspaces under a name prefix and gives one to the next task.

**Reset that is necessary between two tasks.**

| State of the previous task | Where | Reset |
|---|---|---|
| Checkout, branches, stashes, untracked and ignored files | Workspace directory | `git reset --hard`, `git clean -xfd`, delete local branches, fetch, check out the new base ref. Or delete the directory and clone again. |
| Harness session files | `~/.claude/projects/`, `~/.claude/history.jsonl`, `~/.claude.json`, `~/.codex/sessions`, `~/.codex/history.jsonl`, `~/.codex/*.sqlite` | Delete. Or set `CLAUDE_CONFIG_DIR` and `CODEX_HOME` to a directory of the task, so that the files go away with it. |
| Shell history | `~/.bash_history`, `~/.zsh_history` | Delete. |
| Caches | `~/.cache`, `~/.npm`, build caches, `/tmp` | Delete or accept. Some caches are the reason to reuse a workspace. |
| Processes | Background servers, `tmux`, `nohup` jobs | Kill all processes of the user except the agent. A stop does this. |
| Credentials that the task wrote | `~/.config/gh`, `~/.aws`, `~/.netrc`, `~/.git-credentials`, the git `cache` helper daemon, `~/.ssh` | Delete. |
| Changes to the user environment | `~/.bashrc`, `~/.profile`, `~/.gitconfig`, git hooks, cron entries, global npm or pip packages | No general reset. |
| Changes as root | Any path, where the template gives the user `sudo`. | A stop and a start reset only what the template makes ephemeral. Persistent volumes are not reset. |

**Can Coder give a clean workspace without a delete?**

- "Stop then start": "Ephemeral resources destroyed, persistent resources idle". It resets what the template makes ephemeral and stops all processes. A template with a persistent home volume keeps the checkout, the harness session files, the history, and the written credentials.
- `coder restart`: stop, then start. Same result.
- `coder update`: "Will update and start a given workspace if it is out of date. If the workspace is already running, it will be stopped first." It changes the template version. It keeps persistent resources.
- A fresh home volume without a delete: only if the template supports it, for example a home volume with `count = start_count`, or a one-time `--ephemeral-parameter` that makes the template replace the volume.
- Rename: "Workspace renaming is disabled by default on every template."

Inference: with a persistent home, isolation between two tasks in a reused workspace depends on a reset script. The agent runs with all permissions, so the script cannot be proved complete.

#### 3. Idle cost and start time

| Idle state | Cost while idle | Time to first `exec` |
|---|---|---|
| Running | Full compute and all volumes. Autostop stops it at the deadline unless something reports activity. | Seconds. |
| Stopped | Persistent volumes only. Quota for persistent resources where quotas are in use. | A start build, the agent, then the startup scripts of the template. |
| Not created | None. | A create build with new volumes, then the same start steps. `UNVERIFIED`: the time. |
| Prebuilt, unclaimed (owned by `prebuilds`) | Full compute and volumes, paid by the deployment, not from the quota of the user. | A claim: one `terraform apply`, an agent restart, then the startup scripts for the new owner. The docs give no number; the metric is `coderd_prebuilt_workspace_claim_duration_seconds`. |

Inference: for an orchestrator-managed pool, stopped is the only state that an idle member can hold for long, because autostop works against a running idle workspace. Then a pooled workspace saves only the creation of the volumes and of their content, not the start build or the startup scripts.

#### 4. Where pool membership can be recorded

| Place | Survives an orchestrator restart? | Notes |
|---|---|---|
| Workspace name prefix | Yes | `coder list --search "owner:me name:<prefix>"`. The `name` filter is a substring match (`workspaces.name ILIKE '%' || @name || '%'`). The orchestrator must filter the result by prefix. A name cannot change (rename is off by default), so the name can say "member of the pool" but not "idle" or "in use by task X". |
| Template parameter | Yes, if the template has one | The search filter `param:<name>[=<value>]` exists in `coderd/searchquery/search.go`. It is not in the user guide. A parameter change needs a new build. |
| Tags or labels on a workspace | Not available | The `Workspace` object has no field that a user can set freely, except `favorite`. `coder_workspace_tags` are provisioner tags. `coder_metadata` is set by the template. |
| Marker file in the home volume | Yes, while the volume exists | Readable only when the workspace runs. |
| Journal of the orchestrator | Yes, if the journal is not lost | It is a file on the machine of the orchestrator. |
| Prebuilds | Coder holds it | `is_prebuild`, owner `prebuilds`. The orchestrator records nothing. |

Inference: with the name prefix as the only durable mark, an orchestrator that lost its journal must treat each pool member as used and reset it before the next task.

## Open questions

1. Who gives the daemon its Coder token, with which scopes and lifetime, and where is it stored? Is a service account (Premium) better than the token of the owner?
2. Which template and preset does the factory use? Does that preset have prebuilds, and who can change `instances`?
3. If the preset has no prebuilds: is "no pool" acceptable for the first version, or does the lead want a template change?
4. Which model credential path: Coder user secrets, a template module with AI Gateway or a key helper, or `env` from the orchestrator?
5. Review wait: `stop` (cheap, slow to resume, keeps volumes) or `keep_running` (fast, full cost, needs activity)? How long can a stopped review workspace stay before the orchestrator deletes it?
6. Does a task devbox need the personal dotfiles of the owner? If not, how are they switched off for workspaces with the factory prefix?
7. Does the adapter call the `coder` CLI or the REST API? The CLI gives the tunnel for `exec` in both cases. The REST API gives typed errors and no prompts for `prepare` and `teardown`.
8. Where does the workspace directory live inside the devbox: a worktree of a checkout that the template makes, or a new clone?
9. Is session resume across attempts a requirement? With `on_done: delete` it works only until the delete.
10. What does the orchestrator do with a `failed` workspace: delete it without a human, or stop and report?
11. Should plain OpenSSH through `coder config-ssh` replace `coder ssh` for `exec`? It gives `SendEnv` and `ServerAliveInterval`, and it needs a managed SSH config file.

## Sources

All accessed 2026-11-30.

The `coder` CLI 2.38.5 and one Coder server at `v2.38.10` (read-only)

- `coder version` and `--help` for `coder`, `create`, `ssh`, `delete`, `stop`, `start`, `restart`, `update`, `rename`, `config-ssh`, `list`, `show`, `logs`, `schedule`, `schedule extend`, `tokens`, `tokens create`, `external-auth access-token`, `secret`, `prebuilds`, `templates presets list`, `exp`, `exp mcp`, `exp mcp server`, `exp mcp configure`, `exp chat`, `exp rpty`, `exp sync`, `external-workspaces`. `coder task`, `coder tasks`, and `coder exp task` return "unrecognized subcommand".
- `GET /api/v2/buildinfo`; `GET` status probes with an agent token (table in "The agent token").
- `man ssh` (OpenSSH 8.9p1).

Coder (`https://github.com/coder/coder` at tag `v2.38.5`, commit `97b58bceaed58769fcc046577384d584f09bad43`; the `docs/` tree is the source of `https://coder.com/docs`)

- `cli/create.go`, `cli/ssh.go`, `cli/configssh.go`, `cli/agent.go`, `cli/templatepresets.go`, `cli/cliui/agent.go`.
- `agent/agentssh/agentssh.go`, `agent/agentssh/exec_other.go`, `agent/agent.go` (`updateCommandEnv`), `agent/usershell/usershell.go`.
- `codersdk/name.go`, `codersdk/organizations.go` (`CreateWorkspaceRequest`), `codersdk/workspaces.go` (`Workspace`, `CreateWorkspaceBuildRequest`, `UpdateWorkspaceUsageWithBodyContext`), `codersdk/workspacebuilds.go`, `codersdk/workspaceagents.go`, `codersdk/workspacesdk/agentconn.go` (process API), `codersdk/agentsdk/agentsdk.go`, `codersdk/toolsdk/` (MCP tool names).
- `coderd/searchquery/search.go`, `coderd/database/queries/workspaces.sql`, `coderd/database/queries/prebuilds.sql`, `coderd/database/dump.sql` (index `workspaces_owner_id_lower_idx`), `enterprise/coderd/prebuilds/`.
- `docs/admin/templates/extending-templates/prebuilt-workspaces.md`, `parameters.md`, `resource-persistence.md`, `external-auth.md`.
- `docs/admin/templates/managing-templates/schedule.md`, `index.md` (workspace renaming).
- `docs/user-guides/workspace-lifecycle.md`, `workspace-scheduling.md`, `workspace-management.md`, `workspace-dotfiles.md`, `user-secrets.md`.
- `docs/admin/users/quotas.md`, `sessions-tokens.md`, `headless-auth.md`.
- `docs/reference/api/workspaces.md`, `builds.md`; `docs/reference/cli/server/index.md` (prebuild reconciliation interval).
- `docs/tutorials/cloning-git-repositories.md`.
- `docs/ai-coder/agents/index.md`, `agents/tasks-to-chats-migration.md`, `mcp-server.md`, `agent-relay/index.md`, `ai-gateway/clients/claude-code.md`.
- `docs/manifest.json` (feature stage of each page).

Coder registry (`https://github.com/coder/registry` at commit `c6ebd0b5ef5262eafb1e943c4ebc88f1c5412474`)

- `registry/coder/modules/claude-code/README.md`, `registry/coder-labs/modules/codex/README.md`, `registry/coder/modules/git-clone/README.md` and `main.tf`, `registry/coder/modules/coder-login/README.md`.

Factory

- `docs/references/agent-runner-acp.md`.
