# Task trackers: APIs and file conventions

Date of research: 2026-11-30. Sections 3.3 and 3.5 each end with facts that were checked again against the OpenAPI document of Jira and the help pages of Obsidian.

Conventions in this file:

- `UNVERIFIED` marks a statement that was not confirmed in a primary source on the date of research.
- A sentence that starts with "Inference:" is a conclusion of the researcher. All other sentences are facts from the sources in section 6.

## 1. Question

Which API does each task tracker give to a program that lists tasks by state, reads tasks by ID, changes a state, adds a comment, and creates a task? The trackers are Linear, Jira Cloud, GitHub Issues, Obsidian notes, and plain local files. Does a common API or an open standard exist for them?

## 2. Summary

1. No practical common API or open standard exists. OSLC Change Management and CalDAV `VTODO` are real standards, but Linear, Jira Cloud, and GitHub do not serve them.
2. MCP standardises transport and tool discovery. MCP does not standardise the task schema.
3. The nearest de facto contract is Symphony `SPEC.md` section 4.1.1 (`Issue`) and section 11 (two read operations).
4. Polling is the only change-detection method that all systems support.
5. No tracker has a native `human_review` state.
6. Only Beads has an atomic claim with a lease. Each other system needs a write and then a read that checks it.
7. Backlog.md, TaskNotes, and the generic file convention share one shape: one Markdown file for each task, with YAML frontmatter.

## 3. Systems

### 3.1 Symphony (the reference contract)

Source: `openai/symphony`, commit `be10a1b` (2026-09-15), `SPEC.md` "Draft v1 (language-agnostic)".

Normalised issue model (`SPEC.md` section 4.1.1), quoted field list:

- `id` (string): "REQUIRED stable dispatch identity within the configured tracker scope." "Opaque to the orchestrator. It MAY be a project-item or board-entry ID instead of the provider's underlying ticket ID."
- `native_ref` (object or null): "OPTIONAL non-secret provider identifiers needed by provider-native tools."
- `identifier` (string): "REQUIRED human-readable ticket key (example: `ABC-123`)." It "MUST be unique within the configured tracker scope because it names workspaces and operator-facing routes."
- `title` (string)
- `description` (string or null)
- `priority` (integer or null): "Lower numbers are higher priority in dispatch sorting."
- `state` (string): "REQUIRED current provider-native state name."
- `branch_name` (string or null)
- `url` (string or null)
- `assignee_id` (string or null)
- `labels` (list of strings): "Normalized to lowercase."
- `blocked_by` (list of blocker refs): "Best-effort provider metadata." Each ref has `id`, `identifier`, `state`, all nullable.
- `dispatchable` (boolean): "REQUIRED adapter-derived eligibility for provider-specific rules that the generic scheduler cannot infer safely, such as assignment, board membership, or blocker semantics."
- `created_at`, `updated_at` (timestamp or null)

Tracker contract (`SPEC.md` section 11):

- "The issue tracker boundary is deliberately small: a portable read kernel for scheduling plus OPTIONAL provider-native agent tools. Do not add generic comment/state/attachment CRUD merely to make providers look alike; those operations lose useful provider semantics and are not needed by the orchestrator."
- Required operation 1: `fetch_issues_by_states(state_names)`. The orchestrator uses it for candidate polling (active states) and for startup cleanup (terminal states). The adapter does scope selection and pagination.
- Required operation 2: `fetch_issues_by_ids(issue_ids)`. The orchestrator uses it for reconciliation and for retry revalidation. The result omits an ID that is not visible in the configured scope. It returns full snapshots, "because label, assignment, routing, and provider-specific dispatchability can change while a run is active."
- Optional hooks (section 10.5): `agent_tool_specs() -> list<ToolSpec>`, `secret_environment_names() -> list<string>`, `execute_agent_tool(name, arguments, context={issue}) -> ToolResult`.
- Recommended error categories (section 11.4): `unsupported_tracker_kind`, `invalid_tracker_config`, `missing_tracker_secret`, `tracker_request`, `tracker_status`, `tracker_response`, `tracker_pagination`, `tracker_rate_limited`.

State handling:

- The spec has no normalised state set. The workflow file gives `tracker.active_states` and `tracker.terminal_states` as provider-native names. The scheduler compares them after trim and lowercase.
- A state that is in neither list stops the run and keeps the workspace (section 8.5: "If tracker state is neither active nor terminal: terminate worker without workspace cleanup").
- `tracker.required_labels`: "An issue MUST contain every configured label to dispatch or continue."
- The reference `WORKFLOW.md` uses the Linear states `Backlog`, `Todo`, `In Progress`, `Human Review`, `Merging`, `Rework`, `Done`. Active states are `Todo`, `In Progress`, `Merging`, `Rework`.

Position on writes (sections 1 and 11.5):

- "Symphony is a scheduler/runner and tracker reader."
- "Ticket mutations (state transitions, comments, attachments, PR metadata) are typically handled by the coding agent through the selected adapter's provider-native tools."
- "Tools execute in Symphony with the configured adapter credential; the child receives tool results, not a raw token."
- "Tool names, schemas, and result payloads are adapter-owned. Symphony does not standardize a lowest-common-denominator CRUD API."

Claim and change detection:

- The claim is in memory only: `claimed` is a "set of issue IDs reserved/running/retrying" in the orchestrator runtime state. "The orchestrator serializes state mutations through one authority to avoid duplicate dispatch."
- The spec does not define a tracker-side claim. The spec does not mention webhooks. The only change-detection method is the poll tick (`polling.interval_ms`, default `30000`; the reference workflow uses `5000`).
- Dispatch sort order (section 8.2): `priority` ascending for values `1..4`, then `created_at` oldest first, then `identifier`.

Reference adapters (Elixir, `elixir/lib/symphony_elixir/tracker.ex`): `asana`, `github`, `gitlab`, `jira`, `linear`, `memory`. Tools: `linear_graphql`, `github_api`, `jira_rest`, `asana_api`, `gitlab_api`. Each tool is a raw pass-through to the provider API with host-side authentication.

### 3.2 Linear

- Data model: `Issue` in a `Team`, optional `Project`. `Issue.identifier` (for example `ENG-123`) "changes when the issue moves to another team; use id when you need a stable identifier." `Issue.branchName` exists.
- States: each team defines `WorkflowState` records. `WorkflowState.type` is "One of "triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"."
- Priority: "0 = No priority, 1 = Urgent, 2 = High, 3 = Medium, 4 = Low."
- Relations: `enum IssueRelationType { blocks duplicate related similar }`. `Issue.inverseRelations`: "For a blocks relation, the source issue blocks this issue."
- Read: GraphQL at `https://api.linear.app/graphql`. `issues(filter: {...}, first, after)`. `WorkflowStateFilter` has `name: StringComparator` and `type: StringComparator`. The Symphony adapter filters with `project: {slugId: {eq: $projectSlug}}, state: {name: {in: $stateNames}}` and reads pages of 50.
- Write: `issueCreate`, `issueUpdate(id, input)` with `stateId`, `assigneeId`, `delegateId`, `labelIds`, `addedLabelIds`. `commentCreate` with `issueId`, `body`, `parentId`. `attachmentCreate` "Creates an attachment, or updates the existing attachment with the same URL on the same issue." `attachmentLinkURL` and `attachmentLinkGitHubPR` also exist.
- `issueUpdate` has no version or precondition argument in the schema. Inference: concurrent updates are last-write-wins.
- Change notification: webhooks for "Issues, issue attachments, issue comments, issue labels" and more. Payload fields: `action` (`create`, `update`, `remove`), `type`, `data`, `updatedFrom`, `webhookTimestamp`. Headers: `Linear-Signature` (hex HMAC-SHA256 of the raw body), `Linear-Delivery`, `Linear-Event`. Linear retries "a maximum of 3 times" ("after 1 minute, 1 hour, and finally after 6 hours"). "Only workspace admins, or OAuth applications with the `admin` scope, can create or read webhooks." Mutation: `webhookCreate`.
- Authentication: personal API key in `Authorization: <API_KEY>`. OAuth token in `Authorization: Bearer <ACCESS_TOKEN>`.
- Rate limits: API key "2,500 requests per hour" and "3,000,000 points per hour". OAuth app 5,000 requests and 2,000,000 points per hour. Maximum 10,000 points for one query. Error code `RATELIMITED` with HTTP 429. Linear states: "One thing that we especially discourage is polling the API to fetch updates."
- Agent features: an OAuth app that installs with `actor=app` becomes an app user. The scope `app:assignable` lets the app "be assigned as a delegate on issues". Delegation sets `Issue.delegate`, not `assignee`. Linear creates an `AgentSession` when a user mentions the agent or delegates an issue to it. Linear sends an `AgentSessionEvent` webhook. The agent must emit a `thought` activity within 10 seconds. Activity types that an agent can emit: `thought`, `elicitation`, `action`, `response`, `error`. `enum AgentSessionStatus { active awaitingInput complete error pending stale stopping }`. `enum AgentActivitySignal { auth continue select stop }`. `agentSessionUpdate` sets `externalUrls` (for example the pull request URL).
- Inference: `Issue.delegate` is the cleanest tracker-side claim marker in Linear, because it leaves the human `assignee` unchanged. It requires an OAuth app, not a personal API key.

### 3.3 Jira Cloud

- Data model: issue (work item) in a project. Immutable numeric `id` and a `key` (for example `ABC-123`). Status belongs to a workflow. Each status has a `statusCategory` with `id`, `key`, `name`, `colorName`.
- Status category keys: the Symphony Jira adapter compares `fields.status.statusCategory.key` with `new`. The other keys are `indeterminate`, `done`, and `undefined` (UNVERIFIED). The status search API uses the enum `TODO`, `IN_PROGRESS`, `DONE`.
- Resolutions on default projects: `Done`, `Won't do`, `Duplicate`, `Cannot reproduce`. Default priorities: `Highest`, `High`, `Medium`, `Low`, `Lowest`.
- Read: `POST /rest/api/3/search/jql` with `jql`, `fields`, `maxResults`, `nextPageToken`. The response has `issues`, `isLast`, `nextPageToken`. The JQL must be bounded. "Recent updates might not be immediately visible in the returned search results." The `reconcileIssues` parameter gives read-after-write consistency and "Accepts max 50 ids". `GET /rest/api/3/search` and `POST /rest/api/3/search` are marked "Currently being removed".
- Batch read: `POST /rest/api/3/issue/bulkfetch` with `issueIdsOrKeys` and `fields`. "By default you can request up to 100 issues in a single call."
- Blockers: the `issuelinks` field. The Symphony adapter reads inward `Blocks` links.
- Write: `POST /rest/api/3/issue` (create). `PUT /rest/api/3/issue/{issueIdOrKey}` (edit). `PUT /rest/api/3/issue/{issueIdOrKey}/assignee`. `POST /rest/api/3/issue/{issueIdOrKey}/comment` (the body is Atlassian Document Format: `{"type": "doc", "version": 1, "content": [...]}`). `POST /rest/api/3/issue/{issueIdOrKey}/remotelink` (upsert by `globalId`). `POST /rest/api/3/issueLink`. `PUT /rest/api/3/issue/{issueIdOrKey}/properties/{propertyKey}` (issue properties: free JSON on the issue).
- Transitions: a client cannot set a status directly. `GET /rest/api/3/issue/{issueIdOrKey}/transitions` "Returns either all transitions or a transition that can be performed by the user on an issue, based on the issue's status." `POST /rest/api/3/issue/{issueIdOrKey}/transitions` takes `{"transition": {"id": "5"}, "fields": {...}, "update": {...}}`. Response 409: "Returned if the issue could not be updated due to a conflicting update."
- Change notification: webhooks from Jira administration or `/rest/webhooks/1.0/webhook`; dynamic webhooks through `POST /rest/api/3/webhook` ("Only Connect and OAuth 2.0 apps can use this operation"). Dynamic webhooks "expire after 30 days"; `PUT /rest/api/3/webhook/refresh` extends them. Events: `jira:issue_created`, `jira:issue_updated`, `jira:issue_deleted`, `comment_created`, `issuelink_created`. Issue events support a JQL filter. Jira retries "up to five times". Duplicates are possible; the header `X-Atlassian-Webhook-Identifier` identifies a delivery.
- Authentication: Basic authentication with email and API token (the Symphony `jira_rest` tool uses "configured Basic auth"). OAuth 2.0 (3LO), Forge, and Connect for apps.
- Rate limits: a points-based hourly quota applies to Forge, Connect, and OAuth 2.0 (3LO) apps from 2026-03-02 (global pool of 65,000 points each hour). "API token-based traffic is not affected by this change" and stays under burst limits. Default burst limits for each endpoint and tenant: GET 100, POST 100, PUT 50, DELETE 50 requests each second. Write limit for one issue: 20 writes in 2 seconds and 100 writes in 30 seconds. HTTP 429 with `Retry-After` and `RateLimit-Reason`.

Jira Cloud REST v3, from the OpenAPI document `developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json`. No Jira site was called.

| Need | Call | Notes |
| --- | --- | --- |
| Search | `POST /rest/api/3/search/jql` | Body: `jql`, `fields`, `maxResults`, `nextPageToken`, `properties`. The default of `fields` is `id` only. `properties` takes 5 keys at most. Response: `issues`, `nextPageToken`, `isLast`. No `total`. Recent changes can be absent. |
| Bulk fetch | `POST /rest/api/3/issue/bulkfetch` | Body: `issueIdsOrKeys`, `fields`, `properties`. 100 issues in one call. It omits an issue that does not exist. |
| Transitions | `GET` and `POST /rest/api/3/issue/{id}/transitions` | `GET` gives the transitions of the issue in its current status. `POST` takes `{"transition":{"id":"..."}}` and returns 204. |
| Statuses of a project | `GET /rest/api/3/project/{key}/statuses` | An array of issue types, each with `statuses[]` |
| Issue property | `PUT` and `GET /rest/api/3/issue/{id}/properties/{key}` | The value is JSON. Search and bulk fetch return it through `properties`. |
| Comments | `GET` and `POST /rest/api/3/issue/{id}/comment` | `orderBy=created`. The `body` is ADF. |
| Create | `POST /rest/api/3/issue` | `fields.project`, `fields.issuetype`, `fields.summary`, `fields.description` in ADF, `fields.labels`. The example uses `project.id` and `issuetype.id`. `UNVERIFIED`: `project.key`. |
| Remote link | `POST /rest/api/3/issue/{id}/remotelink` | `object.url`, `object.title` |
| Issue links | `fields.issuelinks[]` | Each entry has `type` with `name`, `inward`, and `outward`, and `inwardIssue` or `outwardIssue`. For an issue that B blocks, the entry has `inwardIssue` = B. The names of a link type are a setting of the site. |
| `updated` | `fields.updated` | Example: `2023-10-14T05:25:20.000+0000` |
| Authentication | `Authorization: Basic base64(email:token)` | |

### 3.4 GitHub Issues and Projects v2

- Data model: an issue in a repository has `number`, `state` (`open`, `closed`), `state_reason` (`completed`, `not_planned`, `duplicate`, `reopened`), `labels`, `assignees`, optional issue `type`, `sub_issues_summary`, and `issue_dependencies_summary` (`blocked_by`, `blocking`, `total_blocked_by`, `total_blocking`).
- An issue has no priority field and no workflow states. A finer state needs labels or a Projects v2 single-select field (`Status`, with options such as `Todo`, `In Progress`, `Done`).
- Read: `GET /repos/{owner}/{repo}/issues` with `state`, `labels`, `assignee`, `type`, `since`, `sort`, `direction`, `per_page` (maximum 100). "GitHub's REST API considers every pull request an issue"; such a result has a `pull_request` key.
- Dependencies: `GET /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by`, `POST` on the same path with `{"issue_id": 1}`, `DELETE .../dependencies/blocked_by/{issue_id}`, `GET .../dependencies/blocking`.
- Sub-issues: `GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues`, `POST` on the same path with `sub_issue_id` and `replace_parent`, `GET .../parent`, `DELETE .../sub_issue`, `PATCH .../sub_issues/priority`.
- Write: `POST /repos/{owner}/{repo}/issues` (`title`, `body`, `labels`, `assignees`, `type`, `parent_issue_id`). `PATCH /repos/{owner}/{repo}/issues/{issue_number}` (`state`, `state_reason`, `labels`, `assignees`). `POST /repos/{owner}/{repo}/issues/{issue_number}/assignees` "Adds up to 10 assignees"; without push access, "Assignees are silently ignored". Comments: `/repos/{owner}/{repo}/issues/{issue_number}/comments`.
- Projects v2, REST: `GET /orgs/{org}/projectsV2/{project_number}/items` (with a filter parameter `q`), `POST` on the same path, `PATCH /orgs/{org}/projectsV2/{project_number}/items/{item_id}` with `{"fields": [{"id": 789, "value": "47fc9ee4"}]}`. The same list and add endpoints exist under `/users/{username}/projectsV2/...`.
- Projects v2, GraphQL: `ProjectV2`, `ProjectV2SingleSelectField` with `options`, `addProjectV2ItemById(input: {projectId, contentId})`, `updateProjectV2ItemFieldValue(input: {projectId, itemId, fieldId, value: {singleSelectOptionId}})`. "You cannot add and update an item in the same call." Token scopes: `read:project` or `project`.
- Change notification: webhooks. `issues` actions include `opened`, `edited`, `closed`, `reopened`, `assigned`, `unassigned`, `labeled`, `unlabeled`, `typed`. `issue_comment`: `created`, `edited`, `deleted`. `issue_dependencies`: `blocked_by_added`, `blocked_by_removed`, `blocking_added`, `blocking_removed`. `sub_issues`: `parent_issue_added`, `sub_issue_added` and the two removals. `projects_v2_item` (`created`, `edited`, `archived`, `deleted`, and more) is available for organization webhooks only.
- Authentication: `Authorization: Bearer <token>` with a personal access token or a GitHub App installation token. The docs show `X-GitHub-Api-Version: 2026-03-10`.
- Rate limits: "5,000 requests per hour" for a user token and as the minimum for an installation. `GITHUB_TOKEN` in Actions: "1,000 requests per hour per repository". Secondary limits: 100 concurrent requests, 900 points each minute for REST, "no more than 80 content-generating requests per minute" and 500 each hour.
- The Symphony GitHub adapter uses only `open` and `closed`, sets `blocked_by: []` and no priority, and marks pull requests as not dispatchable.

### 3.5 Obsidian

A vault is a folder of Markdown files. Obsidian has no task data model of its own. Four conventions exist.

Convention A: one note for each task, with properties.

- "Properties are stored in YAML format at the top of the file." Types: Text, List, Number, Checkbox, Date, Date & time, Tags. Default properties: `tags`, `cssclasses`, `aliases`. Nested properties are not supported in the properties UI. "Once a property type is assigned to a property name, all properties with that name across your vault will use the same type."
- The TaskNotes plugin uses this convention: "Each task is a Markdown note. Its status, dates, projects and other properties are stored in YAML frontmatter." It has "an optional HTTP API, and webhooks". It registers the Bases view types `tasknotesTaskList`, `tasknotesKanban`, `tasknotesCalendar`, `tasknotesMiniCalendar`. Its priority values include `none`, `low`, `normal`, `high`.

Convention B: Tasks plugin checkbox lines.

- A task is one list line: `- [ ] text` plus emoji fields. Signifiers: created `➕ 2023-04-13`, scheduled `⏳`, start `🛫`, due `📅`, done `✅`, cancelled `❌`, recurrence `🔁`, priority `🔺` (highest) `⏫` (high) `🔼` (medium) `🔽` (low) `⏬` (lowest), identifier `🆔 dcf64c`, depends on `⛔ dcf64c,0h17ye`, on completion `🏁`.
- Example from the plugin documentation:

  ```md
  - [ ] #task do this first 🆔 dcf64c
  - [ ] #task do this after first and some other task ⛔ dcf64c,0h17ye
  ```

- The status is "the single character in the `[]`". Status types: `TODO`, `IN_PROGRESS`, `ON_HOLD`, `DONE`, `CANCELLED`, `NON_TASK`. Core statuses: `[ ]` and `[x]`. Common custom statuses: `[/]` (in progress) and `[-]` (cancelled).

Convention C: Kanban plugin board file (`mgmeyers/obsidian-kanban`).

- One file is one board. The format, from the plugin serialiser (`boardToMd`, `laneToMd`, `archiveToMd`, `settingsToCodeblock`):

  ````md
  ---

  kanban-plugin: board

  ---

  ## Todo

  - [ ] Card text


  ## Done

  **Complete**
  - [x] Finished card



  ***

  ## Archive

  - [x] Old card

  %% kanban:settings
  ```
  {"kanban-plugin":"board"}
  ```
  %%
  ````

- A lane is a `## ` heading. A card is a `- [ ]` list item. A lane that marks its cards complete has the line `**Complete**`. The plugin writes the full file from its in-memory board on each save. The README states that the plugin "is looking for new maintainers."

Convention D: Bases.

- A `.base` file is YAML with the top-level keys `filters`, `formulas`, `properties`, `summaries`, `views`. Property namespaces: `note.`, `file.`, `formula.`. A base is a view on notes and their properties. It is not a store.

Programmatic access:

- Direct file reads and writes always work.
- Official CLI: it needs the Obsidian 1.12 installer (1.12.7 or later). "Obsidian CLI requires the Obsidian app to be running." Commands: `read`, `create`, `append`, `prepend`, `property:set name=<name> value=<value>`, `property:read`, `tasks` (`format=json|tsv|csv`), `task ref=<path:line>` with `toggle`, `done`, `todo`, `base:query` (`format=json|csv|tsv|md|paths`), `search`.
- Local REST API plugin (`coddingtonbear/obsidian-local-rest-api`): HTTPS on port 27124, HTTP on 27123 (off by default). `Authorization: Bearer <your-api-key>`. `/vault/{path}` with GET, PUT, PATCH, POST, DELETE. PATCH targets a `heading`, a `block`, or a `frontmatter` field. `/events/` gives Server-Sent Events for vault changes. `/mcp/` is a built-in MCP server.
- Change notification: file watch, or `/events/` from the Local REST API plugin, or TaskNotes webhooks.
- Authentication and rate limits: none for files.

Concurrent editing: when a file changes on disk while the note is open, Obsidian shows the notice "has been modified externally, merging changes automatically". Forum users report this notice when a plugin changes a note during typing. Other forum threads report lost or replaced text after such merges. No statement from Obsidian staff on the merge algorithm was found.

Obsidian Bases, from the `Bases` pages of `obsidianmd/obsidian-help` and the Obsidian changelog. No vault was opened.

- Bases is a core plugin. The public release is Obsidian 1.9.10.
- A filter is one expression string, or an object with `and`, `or`, or `not`. Each key holds a list.
- `file.inFolder("<vault path>")` is true for the folder and its sub-folders. `file.ext == "md"` selects notes. Without it, the `.base` file can be in its own list.
- A view has `type`, `name`, `filters`, `order`, `groupBy`, `limit`, and `summaries`. `groupBy` has `property` and `direction`. The documentation has no `sort` key.
- The documentation writes a front matter property as `note.<name>` in `order` and in `groupBy`. A file property is `file.name` or `file.folder`.

A file that uses only documented syntax, except the marked line:

```yaml
filters:
  and:
    - file.inFolder(this.file.folder)  # UNVERIFIED: the combination. Each part is documented.
    - file.ext == "md"
views:
  - type: table
    name: Tasks
    groupBy:
      property: note.status
      direction: ASC
    order:
      - file.name
      - note.status
      - note.owner
```

### 3.6 Backlog.md

Source: `MrLesk/Backlog.md`, commit `92be610` (2026-11-25), version 1.57.4.

- Storage: one Markdown file for each task in `backlog/tasks/`. File name pattern: `back-200 - Add-Claude-Code-integration-with-workflow-commands-during-init.md` (prefix, ID, ` - `, title with hyphens). Other folders: `backlog/drafts/`, `backlog/archive/`, `backlog/completed/` (legacy), `backlog/milestones/`, `backlog/decisions/`, `backlog/docs/`. Project settings are in `backlog/config.yml`.
- Config keys include `statuses: ["To Do", "In Progress", "Done"]`, `default_status: "To Do"`, `task_prefix: "back"`, `auto_commit: false`, `check_active_branches: true`, `active_branch_days: 10`, `filesystem_only: false`.
- Exact task file format (shortened from `BACK-837`):

  ```md
  ---
  id: BACK-837
  title: Move the pages without a redesign slice onto the shared colors
  status: To Do
  assignee: []
  created_date: '2026-11-23T21:24:00Z'
  labels:
    - web
  dependencies:
    - BACK-828
  references:
    - src/web/components/MilestonesPage.tsx
  priority: medium
  type: enhancement
  ordinal: 436000
  ---

  ## Description

  <!-- SECTION:DESCRIPTION:BEGIN -->
  ...
  <!-- SECTION:DESCRIPTION:END -->

  ## Acceptance Criteria
  <!-- AC:BEGIN -->
  - [ ] #1 First criterion
  <!-- AC:END -->

  ## Definition of Done
  <!-- DOD:BEGIN -->
  - [ ] #1 bun test (or scoped test) passes
  <!-- DOD:END -->
  ```

- Comments are in a `## Comments` section between `<!-- COMMENTS:BEGIN -->` and `<!-- COMMENTS:END -->`. Each comment is between `<!-- COMMENT:BEGIN -->` and `<!-- COMMENT:END -->`.
- Other frontmatter keys that the serialiser writes (`src/markdown/serializer.ts`): `updated_date`, `reporter`, `milestone`, `parent_task_id`, `subtasks`. Priority labels default to High, Medium, Low.
- Read: `backlog task list -s "To Do" --json`, `backlog task view <id>`, `backlog task list --ready`. The JSON has `isReady`, which "is `true` when the task is unfinished and every dependency it names resolved to a completed task". Unknown or ambiguous dependencies block.
- Write: `backlog task create "Title"`, `backlog task edit BACK-1 -s "In Progress" -a @name`, `backlog task edit BACK-1 --comment "..." --comment-author @sara`, `backlog task archive`.
- Change notification: `backlog task list --json --watch` emits "an initial full list followed by changed full replacements".
- Concurrency: the core takes locks for each file. A `revision` (SHA-256 of the file content) supports conditional edits; a mismatch raises `TaskChangedError`. The tool has no claim operation.
- Git: with `check_active_branches`, the tool reads task state across branches. Two records with one ID are "ambiguous"; `backlog doctor` reports them.
- It also ships an MCP server (`backlog mcp start`) and a web UI (`backlog browser`).
- The README advises: "prefer Backlog.md commands (CLI/MCP/Web) over hand-editing task files, so field types and metadata stay consistent."

### 3.7 Beads (`bd`)

Source: `steveyegge/beads` (the README badges point to `gastownhall/beads`), commit `3b9e971` (2026-11-28).

- Storage: a Dolt database ("Version-controlled SQL database with cell-level merge"). Embedded mode is in the `bd` binary. Server mode permits concurrent writers. `.beads/issues.jsonl` "is an export. It exists for viewers, interchange"; it is not the source of truth.
- Exact JSONL export record (one line for each issue):

  ```json
  {"id":"bd-main-idj","title":"...","description":"...","status":"in_progress","priority":2,"issue_type":"chore","owner":"...","created_at":"2026-04-18T16:19:12Z","created_by":"...","updated_at":"2026-04-18T16:30:16Z","started_at":"2026-04-18T16:30:16Z","dependency_count":0,"dependent_count":0,"comment_count":0}
  ```

- IDs: hash-based (`bd-a1b2`), hierarchical for epics (`bd-a3f8.1`, `bd-a3f8.1.1`).
- Statuses (`internal/types/types.go`): `open`, `in_progress`, `blocked`, `deferred`, `closed`, `pinned`, `hooked`.
- Priority: integer `0` (Critical) to `4` (Backlog). Types: `bug`, `feature`, `task`, `epic`, `chore`.
- Dependencies: blocking types `blocks`, `parent-child`, `conditional-blocks`, `waits-for`. Non-blocking types `related`, `tracks`, `discovered-from`, `caused-by`, `validates`, `supersedes`.
- Read: `bd ready --json` ("open issues with no active blockers", default sort `priority`), `bd show <id> --json`, `bd list`, `bd blocked`.
- Write: `bd create "Title" -t bug -p 1`, `bd update <id> --status open`, `bd close <id>`, `bd comment`, `bd dep add <child> <parent>`.
- Claim: `bd update <id> --claim` "Atomically claim a task (sets assignee + in_progress)". `bd ready --claim --json` claims the first ready issue. A claim has a lease: `--ttl 2h`, `bd heartbeat <id> --ttl 2h`, `bd reclaim`. A failed claim returns `ErrAlreadyClaimed` with the current assignee or `ErrNotClaimable` with the current status.
- Change notification: the events journal ("One workspace-wide, sequence-ordered stream of committed mutations, replayable from a checkpoint"; off by default), and script hooks `on_create`, `on_update`, `on_close` in `.beads/hooks/`.
- Sync commands to other trackers exist: `bd linear`, `bd jira sync`, `bd github sync`, `bd gitlab`, `bd ado`, `bd notion`. The sync is bidirectional by default, with `--prefer-local`, `--prefer-newer`, and provider-preference flags.
- An MCP server exists (`beads-mcp` on PyPI).

### 3.8 todo.txt

- Storage: one text file. "A single line in your todo.txt text file represents a single task."
- Format rules: priority first, "an uppercase character from A-Z enclosed in parentheses and followed by a space". Optional creation date `YYYY-MM-DD` after the priority. Context ` @phone`. Project ` +GarageSale`. A completed task starts with a lowercase `x` and a space; a completion date can follow. Extra metadata uses `key:value` (for example `pri:A`).
- Examples:

  ```
  (A) 2011-03-02 Call Mom +Family @phone
  x 2011-03-02 2011-03-01 Review Tim's pull request +TodoTxtTouch @github
  ```

- The format has no task ID, no in-progress state, no dependencies, and no comments. The line number is the only identity.

### 3.9 Taskwarrior

- Storage: Taskwarrior 3 stores tasks in a SQLite file, `taskchampion.sqlite3`, in the task directory. Version 2.x used `.data` files and the `taskd` server. Taskwarrior 3 uses neither.
- Interchange format: JSON, one task object for each line, the same format as the `export` command.
- Required fields: `status`, `uuid`, `entry`, `description`. Status values: `pending`, `deleted`, `completed`, `waiting`, `recurring`. A task with a `start` field "is then considered Active."
- Priority: `"H"`, `"M"`, `"L"`, or absent. `depends`: "a string containing a comma-separated unique set of UUIDs." Other fields: `project`, `tags`, `annotation` entries, `due`, `wait`, `scheduled`, `modified`, and user-defined attributes.
- Change notification: hook scripts `on-launch`, `on-exit`, `on-add`, `on-modify` in `~/.task/hooks`. `on-modify` receives two JSON lines: the original task and the changed task.
- It is a single-user tool. It has no claim operation.

### 3.10 Other "tasks in the repo" conventions

- GitHub Spec Kit: a `tasks.md` file with lines such as `- [ ] T012 [P] [US1] Create [Entity1] model in src/models/[entity1].py`. `[P]` means "Can run in parallel (different files, no dependencies)". Phases give the dependency order.
- Task Master: one JSON file with the task fields `id`, `title`, `description`, `status`, `dependencies`, `priority`, `details`, `testStrategy`, `subtasks`. Status values: `"pending"`, `"in-progress"`, `"done"`, `"review"`, `"deferred"`, `"cancelled"`. Priority values: `"high"`, `"medium"`, `"low"`. The file path `.taskmaster/tasks/tasks.json` is UNVERIFIED.
- Inference: the common pattern in Backlog.md, TaskNotes, and the generic convention is "one Markdown file for each task, YAML frontmatter with `id`, `title`, `status`, `priority`, `labels`, `dependencies`, and a free Markdown body".

## 4. Comparison matrix

| Capability | Linear | Jira Cloud | GitHub Issues (+ Projects v2) | Obsidian vault | Backlog.md | Beads | todo.txt | Taskwarrior |
|---|---|---|---|---|---|---|---|---|
| Unit of work | `Issue` | issue (work item) | issue; project item | note, checkbox line, or Kanban card | Markdown file | Dolt row | text line | SQLite row |
| Stable ID | `id` (UUID) | `id` | `number` in repo; item ID in project | file path (not stable on rename); Tasks `🆔` | `id` in frontmatter | hash ID `bd-a1b2` | none | `uuid` |
| Human identifier | `identifier` (changes on team move) | `key` | `#number` | file name | `BACK-837` | same as ID | none | working-set number |
| Native states | team-defined `WorkflowState` | workflow statuses | `open`, `closed` + `state_reason`; labels; project `Status` | free `status` property; checkbox character; lane heading | `statuses` in `config.yml` | 7 fixed | open, `x` | 5 fixed + `start` |
| State category | `type` (7 values) | `statusCategory` (3 + undefined) | none | Tasks status type (6 values) | none (position in `statuses`) | fixed | none | fixed |
| Priority | 0..4, 1 = Urgent | named, default 5 levels | none (labels or project field) | Tasks emoji; free property | `high`/`medium`/`low` + `ordinal` | 0..4, 0 = Critical | `(A)`..`(Z)` | `H`/`M`/`L` |
| Labels | yes | yes | yes | `tags` | `labels` | yes | `+project`, `@context` | `tags` |
| Blockers | relation `blocks` | issue link `Blocks` | `dependencies/blocked_by` | Tasks `⛔`; else convention | `dependencies` | `blocks` and 3 more blocking types | none | `depends` |
| Hierarchy | `parent`, `children` | parent, subtasks | sub-issues | folders, links | `parent_task_id`, `BACK-100.1` | `bd-a3f8.1` | none | none |
| List by state | GraphQL filter on state name or type | JQL `status IN (...)` | `state=`, `labels=`; project `q` | scan files; CLI `tasks`, `base:query` | `task list -s ... --json` | `bd ready --json`, `bd list` | scan file | `export` with filter |
| Fetch by IDs | `issues(filter: {id: {in}})` | `issue/bulkfetch` (100) | one GET for each number | read files | `task view` | `bd show --json` | no IDs | `export` by UUID |
| Create | `issueCreate` | `POST /rest/api/3/issue` | `POST .../issues` | write file; CLI `create` | `task create` | `bd create` | append line | `add`, `import` |
| Transition | `issueUpdate` `stateId` | transitions only | `PATCH` `state`; labels; project field | edit property or character | `task edit -s` | `bd update --status`, `bd close` | prefix `x ` | `start`, `done` |
| Comment | `commentCreate` | comment (ADF body) | issue comments | none; body section | `--comment` section | `bd comment` | none | annotation |
| PR or branch link | attachment; `branchName` | remote link | cross-reference in PR body (UNVERIFIED) | property or body | `references` | comment | none | annotation, UDA |
| Atomic claim | no | no (409 on conflict only) | no | no | no (`revision` check only) | yes, with lease | no | no |
| Change notification | webhooks | webhooks (dynamic ones expire in 30 days) | webhooks (`projects_v2_item` org only) | file watch; plugin SSE | `--watch`; file watch | events journal; hooks | file watch | hooks |
| Authentication | API key; OAuth | API token (Basic); OAuth | PAT; App token | none | none | none | none | none |
| Rate limit | 2,500 req/h (API key) | burst limits; points quota for apps | 5,000 req/h | none | none | none | none | none |
| Polling works | yes (discouraged by Linear) | yes | yes | yes | yes | yes | yes | yes |

Common denominator: a task has an ID, a title, a state, and a text body. A client can list tasks, read one task, and poll. Nothing else is universal.

Capabilities that the core needs and that only some systems have: stable ID (not todo.txt), in-progress state (not todo.txt, not plain GitHub), priority (not GitHub), blockers (not todo.txt), comments (not Obsidian, not todo.txt), atomic claim (only Beads), push notification (not uniform).

## 5. Existing standards

| Candidate | What it is | Who implements it | Sufficient? |
|---|---|---|---|
| MCP tracker servers | Tool servers for LLM clients. Linear: `https://mcp.linear.app/mcp` (Streamable HTTP), read-only at `/mcp/readonly`. Atlassian Rovo: `https://mcp.atlassian.com/v2/mcp`. GitHub: `https://api.githubcopilot.com/mcp/` or the local `github-mcp-server`. | Linear, Atlassian, GitHub (official). Backlog.md (`backlog mcp start`), Beads (`beads-mcp`), Obsidian Local REST API (`/mcp/`). | No, not as the daemon abstraction. See below. |
| CalDAV / iCalendar `VTODO` (RFC 5545, RFC 9253) | A to-do component with `STATUS` (`NEEDS-ACTION`, `COMPLETED`, `IN-PROCESS`, `CANCELLED`), `PRIORITY` (integer 0..9), `RELATED-TO` with `RELTYPE` (`PARENT`, `CHILD`, `SIBLING`; RFC 9253 adds `DEPENDS-ON`, `FINISHTOSTART` and more). | Calendar and personal to-do servers. Linear, Jira Cloud, and GitHub do not serve CalDAV (UNVERIFIED). | No. No comments, no claim, no tracker support. |
| OSLC Change Management 3.0 | OASIS Standard (2021-05-26; Errata 01 on 2023-07-06). "RESTful web services interface" on RDF. Servers "MUST provide a Turtle representation", JSON-LD, LDP creation factories, and delegated dialogs. State is a set of Boolean predicates because "different CM servers may use different properties". | IBM published a statement of use. No native support in Linear or GitHub was found. Jira support needs third-party products (UNVERIFIED). | No. Heavy, and absent from the target systems. |
| Commercial unified ticketing APIs (for example Merge) | One hosted REST schema over many trackers. Merge `Ticket` has `status` (`OPEN`, `CLOSED`, `IN_PROGRESS`, `ON_HOLD`), `priority` (`URGENT`, `HIGH`, `NORMAL`, `LOW`), `status_native`, `parent_ticket`. | Hosted vendors. | No. A paid third party in the data path; four states only; no local files. |
| Sync tools (Beads `bd linear`, `bd jira sync`, `bd github sync`) | Two-way copy between one local store and a hosted tracker. | Beads. | No. It is a copy between two stores, not a standard. |
| Symphony `SPEC.md` | A language-agnostic service specification with a tracker adapter contract and five reference adapters. The README tells users to "Implement Symphony according to the following spec". | OpenAI reference implementation (Elixir). Independent implementations exist (UNVERIFIED). | It covers the read side only: two read operations and the `Issue` model. |

MCP assessment:

- Authentication for a daemon is possible. Linear accepts "OAuth token and API keys directly in the `Authorization: Bearer <yourtoken>` header". Atlassian supports API tokens "for non-interactive or machine-to-machine scenarios" when an organization admin enables them; "Some tools are unavailable" in that mode. GitHub accepts a personal access token and has a `--read-only` flag.
- Tool names differ for each server. GitHub: `issue_read`, `issue_write`, `list_issues`, `search_issues`, `sub_issue_write`, `add_issue_comment`. Atlassian: Jira search, get, create, edit, and transition tools with Atlassian-specific names (exact names UNVERIFIED).
- Inference: MCP gives a common transport, common authentication flow, and tool discovery. MCP gives no common task schema, no common tool names, and no stable typed result format.

## 6. Sources

All sources were accessed on 2026-11-30.

Symphony:

- https://github.com/openai/symphony (clone at commit `be10a1b79df723d6d7612b5651c8522704dafb2e`): `SPEC.md`, `README.md`, `elixir/README.md`, `elixir/WORKFLOW.md`, `elixir/lib/symphony_elixir/tracker.ex`, `elixir/lib/symphony_elixir/tracker/issue.ex`, `elixir/lib/symphony_elixir/{linear,jira,github}/client.ex`

Linear:

- https://linear.app/developers/graphql
- https://linear.app/developers/rate-limiting
- https://linear.app/developers/webhooks
- https://linear.app/developers/filtering
- https://linear.app/developers/agents
- https://linear.app/developers/agent-interaction
- https://linear.app/docs/mcp
- https://raw.githubusercontent.com/linear/linear/master/packages/sdk/src/schema.graphql (repository HEAD `2440c73`)

Jira Cloud and Atlassian:

- https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json (OpenAPI document for REST v3)
- https://developer.atlassian.com/cloud/jira/platform/rate-limiting/
- https://developer.atlassian.com/cloud/jira/platform/webhooks/
- https://support.atlassian.com/jira-cloud-administration/docs/what-are-issue-statuses-priorities-and-resolutions/
- https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/
- https://developer.atlassian.com/cloud/rovo-mcp/guides/configuring-authentication-via-api-token/

GitHub:

- https://docs.github.com/en/rest/issues/issues
- https://docs.github.com/en/rest/issues/issue-dependencies
- https://docs.github.com/en/rest/issues/sub-issues
- https://docs.github.com/en/rest/issues/assignees
- https://docs.github.com/en/rest/projects/items
- https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects
- https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- https://docs.github.com/en/webhooks/webhook-events-and-payloads
- https://github.com/github/github-mcp-server

Obsidian:

- https://obsidian.md/help/properties
- https://obsidian.md/help/bases/syntax
- https://obsidian.md/help/cli
- https://publish.obsidian.md/tasks/Reference/Task+Formats/Tasks+Emoji+Format
- https://publish.obsidian.md/tasks/Getting+Started/Statuses
- https://github.com/mgmeyers/obsidian-kanban (`src/parsers/common.ts`, `src/parsers/formats/list.ts`, `README.md`, branch `main`)
- https://github.com/coddingtonbear/obsidian-local-rest-api
- https://github.com/callumalpass/tasknotes
- https://forum.obsidian.md/t/has-been-modified-externally-merging-changes-automatically/111594
- https://forum.obsidian.md/t/editor-add-a-toggle-to-disable-automatic-merging-of-changes-non-obsidian-sync/14874 (search result summary only)
- https://forum.obsidian.md/t/notes-self-deleting-aka-modified-externally-merged-automatically-pop-up/87814 (search result summary only)

Local-file trackers:

- https://github.com/MrLesk/Backlog.md (clone at commit `92be610a15999140ce34ca5d584aa4e78f73a9f3`): `README.md`, `CLI-INSTRUCTIONS.md`, `backlog/config.yml`, `backlog/tasks/`, `src/types/index.ts`, `src/utils/task-revision.ts`, `src/markdown/structured-sections.ts`
- https://github.com/steveyegge/beads (clone at commit `3b9e9716641a3bae730c436c1f7114cd63376694`): `README.md`, `issues.jsonl`, `internal/types/types.go`, `docs/core-concepts/issues.md`, `docs/core-concepts/dependencies.md`, `docs/core-concepts/sync-concepts.md`, `docs/architecture/dolt.md`, `docs/multi-agent/coordination.md`, `docs/reference/events-journal.md`, `docs/cli-reference/{ready,linear,jira,github}.md`
- https://raw.githubusercontent.com/todotxt/todo.txt/master/README.md
- https://raw.githubusercontent.com/GothenburgBitFactory/taskwarrior/develop/doc/devel/rfcs/task.md
- https://taskwarrior.org/docs/hooks/
- https://taskwarrior.org/docs/upgrade-3/
- https://raw.githubusercontent.com/github/spec-kit/main/templates/tasks-template.md
- https://raw.githubusercontent.com/eyaltoledano/claude-task-master/main/docs/task-structure.md

Standards and common layers:

- https://www.rfc-editor.org/rfc/rfc5545.txt (iCalendar, `VTODO`, `STATUS`, `PRIORITY`, `RELTYPE`)
- https://www.rfc-editor.org/rfc/rfc9253.txt (iCalendar relationships, `DEPENDS-ON`)
- https://docs.oasis-open.org/oslc-domains/cm/v3.0/cs02/part1-change-mgt/cm-v3.0-cs02-part1-change-mgt.html
- https://www.oasis-open.org/?p=7129 (OSLC Change Management 3.0 OASIS Standard announcement; search result summary only)
- https://docs.merge.dev/ticketing/tickets/
