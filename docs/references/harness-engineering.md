# Harness engineering: repository practices

Research report. Date of access for all sources: 2026-11-30.

## Question

Which repository practices does the OpenAI article "Harness engineering:
leveraging Codex in an agent-first world" describe? This report records the
knowledge layout that the article shows, the principles behind it, and the
practices that keep architecture documents current. It also records the rules
of related primary sources for `AGENTS.md` and `ARCHITECTURE.md`.

## Summary

- `docs/` is the system of record. `AGENTS.md` ("roughly 100 lines") is a map into it, not a manual.
- `ARCHITECTURE.md` is "a top-level map of domains and package layering", on the model of matklad's essay.
- Design docs have an index with a verification status. Plans have progress and decision logs. All are in git.
- Linters and CI jobs check the docs. Custom lints and structural tests enforce the architecture.
- A recurring "doc-gardening" agent opens fix-up pull requests. The article gives no interval.
- The article describes no agent that updates `ARCHITECTURE.md` after merges.
- matklad says to keep only slow-changing facts in `ARCHITECTURE.md`, and not to synchronize the file with code.

## Findings

### 1. Sources and verification status

| ID | Source | Status |
| --- | --- | --- |
| A | The OpenAI article (2026-02-11, by Ryan Lopopolo) | Verified. Full HTML downloaded and read. Diagrams read through their alt text only. |
| B | matklad, "ARCHITECTURE.md" (2021-02-06) | Verified. Full text read. |
| C | agents.md site and `agentsmd/agents.md` README | Verified. Full text read. |
| D | OpenAI cookbook, "Using PLANS.md for multi-hour problem solving" | Verified. Full text read. The page says: "This recipe is archived". |
| E | `lopopolo/harness-engineering` (GitHub, branch `trunk`, commit `226c8d35fb6e`) | Verified for the files named in this report. The repository is the article author's "anthology, field guide, and agent context bundle". It is not the product repository from the article. |
| F | Claude Code docs: memory and best practices | Verified. Markdown pages read. |
| G | Anthropic engineering posts (2025-09-29, 2025-11-26, 2026-03-24) | Verified. Full text read. |
| H | Codex docs, "Custom instructions with AGENTS.md" | Verified. Markdown page read. |
| I | rust-analyzer `architecture.md` | Verified for structure (headings and callouts). |

Statements that source E attributes to X posts, podcasts, or interviews are
marked `UNVERIFIED`, because this research did not open those posts. The
product repository of the article is not public. `UNVERIFIED`: no public copy
of that repository exists.

### 2. The knowledge layout (source A)

The article shows this layout as a tree with the caption "In-repository knowledge store
layout." (section "We made repository knowledge the system of record"):

| Directory | Entries that the article shows |
| --- | --- |
| The repository root | `AGENTS.md`, `ARCHITECTURE.md`, `docs/` |
| `docs/` | `DESIGN.md`, `FRONTEND.md`, `PLANS.md`, `PRODUCT_SENSE.md`, `QUALITY_SCORE.md`, `RELIABILITY.md`, `SECURITY.md`, and the five directories below |
| `docs/design-docs/` | `index.md`, `core-beliefs.md`, and more files |
| `docs/exec-plans/` | `active/`, `completed/`, `tech-debt-tracker.md` |
| `docs/generated/` | `db-schema.md` |
| `docs/product-specs/` | `index.md`, `new-user-onboarding.md`, and more files |
| `docs/references/` | `design-system-reference-llms.txt`, `nixpacks-llms.txt`, `uv-llms.txt`, and more files |

Component list. "Stated" means the article says it. Each inference is in its
own sentence.

| Path | Responsibility (stated) | Inputs | Outputs | State that it owns |
| --- | --- | --- | --- | --- |
| `AGENTS.md` | "serves primarily as a map, with pointers to deeper sources of truth elsewhere". It is "injected into context". | Not stated. | The first context of each agent run. | The list of routes into `docs/`. |
| `ARCHITECTURE.md` | "provides a top-level map of domains and package layering". | Not stated. | Orientation for agents. | The domain map and the layer rule. |
| `docs/design-docs/index.md` | Design documentation is "catalogued and indexed, including verification status". | Design docs. | A catalogue. | The verification status of each design doc. |
| `docs/design-docs/core-beliefs.md` | "a set of core beliefs that define agent-first operating principles". | Not stated. | Principles. | The core beliefs. |
| `docs/exec-plans/active/`, `completed/` | "complex work is captured in execution plans with progress and decision logs that are checked into the repository". | A task. | A plan file. | Progress and decisions for each plan. |
| `docs/exec-plans/tech-debt-tracker.md` | "known technical debt" is "versioned and co-located". | Not stated. | A debt list. | Known technical debt. |
| `docs/QUALITY_SCORE.md` | "A quality document grades each product domain and architectural layer, tracking gaps over time." | Background agent scans. | Grades. | The grade of each domain and layer. |
| `docs/generated/db-schema.md` | Not stated. | Not stated. | Not stated. | Not stated. |
| `docs/product-specs/` | Not stated. | Not stated. | Not stated. | Not stated. |
| `docs/references/*-llms.txt` | Not stated. | Not stated. | Not stated. | Not stated. |
| `docs/DESIGN.md`, `FRONTEND.md`, `PLANS.md`, `PRODUCT_SENSE.md`, `RELIABILITY.md`, `SECURITY.md` | Not stated. | Not stated. | Not stated. | Not stated. |

Inference: `docs/QUALITY_SCORE.md` is the "quality document". The article does
not name the file in that sentence.
Inference: a tool writes `docs/generated/db-schema.md` from the database
schema, and agents do not edit it by hand.
Inference: `docs/references/` holds copies of the documentation of external
dependencies in the llms.txt format, so that an agent can read them without
network access. The article supports this with: "We favored dependencies and
abstractions that could be fully internalized and reasoned about in-repo."
Inference: `docs/PLANS.md` is the plan specification that source D describes.
Source D puts that file at `.agent/PLANS.md`.

### 3. Size and style rules

| Rule | Quote | Source |
| --- | --- | --- |
| Map, not manual | "give Codex a map, not a 1,000-page instruction manual" | A |
| Table of contents | "instead of treating AGENTS.md as the encyclopedia, we treat it as the table of contents" | A |
| Size of `AGENTS.md` | "A short AGENTS.md (roughly 100 lines)" | A |
| Stable entry point | "agents start with a small, stable entry point and are taught where to look next" | A |
| Indexed design docs | "catalogued and indexed, including verification status" | A |
| Plans by size | "Ephemeral lightweight plans are used for small changes, while complex work is captured in execution plans" | A |
| Lint messages teach | "we write the error messages to inject remediation instructions into agent context" | A |

The article gives four reasons against one large `AGENTS.md`:

1. "Context is a scarce resource."
2. "Too much guidance becomes non-guidance."
3. "It rots instantly."
4. "It's hard to verify." A single file "doesn't lend itself to mechanical
   checks (coverage, freshness, ownership, cross-links)".

The root `AGENTS.md` of source E has 103 lines. Its `ARCHITECTURE.md` has 61
lines. Its `CLAUDE.md` has 11 lines and starts with the import `@AGENTS.md`.

### 4. Principles (source A)

| Principle | What the article says |
| --- | --- |
| Repository as system of record | "The repository's knowledge base lives in a structured docs/ directory treated as the system of record." |
| Agent legibility | "anything it can't access in-context while running effectively doesn't exist." Knowledge in "Google Docs, chat threads, or people's heads" is not accessible. "Repository-local, versioned artifacts (e.g., code, markdown, schemas, executable plans) are all it can see." |
| Progressive disclosure | "agents start with a small, stable entry point and are taught where to look next, rather than being overwhelmed up front." |
| Mechanical enforcement of docs | "Dedicated linters and CI jobs validate that the knowledge base is up to date, cross-linked, and structured correctly." |
| Mechanical enforcement of architecture | "These constraints are enforced mechanically via custom linters (Codex-generated, of course!) and structural tests." |
| Invariants, not implementations | "By enforcing invariants, not micromanaging implementations, we let agents ship fast without undermining the foundation." |
| Central boundaries, local freedom | "enforce boundaries centrally, allow autonomy locally." |
| Promotion of rules | "Review comments, refactoring pull requests, and user-facing bugs are captured as documentation updates or encoded directly into tooling. When documentation falls short, we promote the rule into code". |
| Doc-gardening | "A recurring 'doc-gardening' agent scans for stale or obsolete documentation that does not reflect the real code behavior and opens fix-up pull requests." |
| Garbage collection | "On a regular cadence, we have a set of background Codex tasks that scan for deviations, update quality grades, and open targeted refactoring pull requests. Most of these can be reviewed in under a minute and automerged." |
| Golden principles | "opinionated, mechanical rules that keep the codebase legible and consistent for future agent runs". |
| Versioned plans and decisions | "Active plans, completed plans, and known technical debt are all versioned and co-located, allowing agents to operate without relying on external context." |
| Missing capability, not more effort | "what capability is missing, and how do we make it both legible and enforceable for the agent?" |

The architecture rule that the article enforces: "within each business domain
(e.g. App Settings), code can only depend 'forward' through a fixed set of
layers (Types → Config → Repo → Service → Runtime → UI). Cross-cutting concerns
(auth, connectors, telemetry, feature flags) enter through a single explicit
interface: Providers. Anything else is disallowed and enforced mechanically."

The "taste invariants" that the article enforces with custom lints:
"structured logging, naming conventions for schemas and types, file size
limits, and platform-specific reliability requirements".

### 5. State tables

The article does not give state names. The state names below are labels for
this report. Each transition that the article does not state is marked.

**Plan lifecycle** (sources A and D)

| State | Event | Next state | Side effect | Basis |
| --- | --- | --- | --- | --- |
| none | Small change starts | ephemeral plan | Nothing is checked in. | A: "Ephemeral lightweight plans are used for small changes". |
| none | Complex work starts | active | The agent writes a plan file in `docs/exec-plans/active/`. | A states the directory. Inference: new plans start there. |
| active | A stopping point | active | The agent updates `Progress` with a time stamp. | D: "Every stopping point must be documented here". |
| active | A design decision | active | The agent adds an entry to `Decision Log`. | D: "Record all decisions in the `Decision Log` section." |
| active | The plan changes | active | The agent writes a note at the bottom of the plan with the change and the reason. | D. |
| active | The work completes | completed | The agent writes `Outcomes & Retrospective`. The file moves to `docs/exec-plans/completed/`. | D states the section. Inference: the file moves. |

**Rule promotion** (source A; the rungs are from source E, `docs/feedback/README.md` lines 105-112)

| State | Event | Next state | Side effect |
| --- | --- | --- | --- |
| not recorded | A review comment, a refactoring pull request, or a user-facing bug shows a rule | documented | The rule goes into a doc. |
| documented | "documentation falls short" | enforced | The rule becomes a lint, a structural test, or a type. The lint message carries the repair instruction. |
| enforced | A better upstream owner makes the check redundant | removed | "Remove downstream defenses when a better upstream owner makes them redundant." (E) |

**Documentation freshness** (source A)

| State | Event | Next state | Side effect | Basis |
| --- | --- | --- | --- | --- |
| current | A code change makes a doc untrue | stale | None. | Inference. |
| stale | A CI job or linter detects it | stale, change blocked | The CI job fails. | A: linters and CI jobs "validate that the knowledge base is up to date". Inference: the job runs on each pull request. |
| stale | The recurring doc-gardening agent scans | fix proposed | The agent "opens fix-up pull requests". | A. |
| fix proposed | Review passes | current | The pull request merges. Many such pull requests are "reviewed in under a minute and automerged". | A says this about the background refactoring tasks. Inference: it also applies to doc fix-ups. |

**End states of one maintenance run** (source E, `docs/continuous-maintenance/README.md` lines 200-203)

"A maintenance loop should finish in one of a small number of durable states:
nothing needed, candidate proposed, change proved, approval requested, recovery
required, or policy obsolete. Quiet no-op runs are healthy. Repeated
rediscovery of the same facts signals missing state."

### 6. Schemas

**ExecPlan skeleton** (source D, section "Skeleton of a Good ExecPlan"). The
section names, in order:

```text
Purpose / Big Picture
Progress
Surprises & Discoveries
Decision Log
Outcomes & Retrospective
Context and Orientation
Plan of Work
Concrete Steps
Validation and Acceptance
Idempotence and Recovery
Artifacts and Notes
Interfaces and Dependencies
```

`Progress` entry format: `- [x] (2025-10-01 13:00Z) Example completed step.`

`Decision Log` entry format:

```text
- Decision: …
  Rationale: …
  Date/Author: …
```

Source D requires that `Progress`, `Surprises & Discoveries`, `Decision Log`,
and `Outcomes & Retrospective` exist in each plan: "These are not optional."
Source D also requires that each plan is "fully self-contained".

**Instruction file limits**

| Setting | Value | Source |
| --- | --- | --- |
| `project_doc_max_bytes` (Codex) | "32 KiB by default". Codex stops adding files when the combined size reaches it. | H |
| Codex merge order | "Codex concatenates files from the root down". Closer files "appear later in the combined prompt". | H |
| `CLAUDE.md` size (Claude Code) | "target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence." | F, memory |
| `@path` imports (Claude Code) | Imports "help you organize a long file but don't reduce its context cost". | F, memory |
| `AGENTS.md` required fields | "No. AGENTS.md is just standard Markdown." | C |
| `AGENTS.md` precedence | "The closest AGENTS.md to the edited file wins; explicit user chat prompts override everything." | C |

**How Claude Code loads `AGENTS.md`** (source F, memory, section "AGENTS.md")

- Claude Code v2.1.277 or later reads `AGENTS.md` directly.
- By default it reads `AGENTS.md` "only when you have no `CLAUDE.md` in your
  working directory or above it". A `CLAUDE.md`, a `.claude/CLAUDE.md`, or a
  `CLAUDE.local.md` there stops the load.
- `~/.claude/CLAUDE.md` and `.claude/rules/` files do not stop the load.
- "subagents that start without project instructions start without these
  files too".
- Not read: "`AGENTS.local.md`, `AGENTS.override.md`, or anything under a
  `.agents/` directory".

### 7. How the team keeps architecture documents current

What source A states:

1. Linters and CI jobs validate that the knowledge base is "up to date,
   cross-linked, and structured correctly".
2. A recurring doc-gardening agent compares docs with "the real code behavior"
   and opens fix-up pull requests.
3. Background tasks run "On a regular cadence". They "scan for deviations,
   update quality grades, and open targeted refactoring pull requests".
4. Review comments, refactoring pull requests, and user-facing bugs cause
   documentation updates.
5. Agents write "Documentation and design history" as part of normal work.
6. The architecture itself is held by lints and structural tests, not by the
   document: "Documentation alone doesn't keep a fully agent-generated codebase
   coherent."

What source A does not state:

- It does not state the interval of the doc-gardening agent.
- It does not state that a merge triggers a doc update.
- It does not name an agent that owns `ARCHITECTURE.md`.
- It does not state who reviews doc fix-up pull requests.

Inference: in the article, a code change and its doc change go in the same
pull request, the CI doc checks catch misses at that time, and the recurring
agent catches the remainder. The trigger for the recurring agent is a
schedule, not a merge.

Practices from the other sources that apply to a steward agent:

| # | Practice | Quote or fact | Source |
| --- | --- | --- | --- |
| S1 | Put only slow-changing facts in the document. | "only specify things that are unlikely to frequently change. Don't try to keep it synchronized with code. Instead, revisit it a couple of times a year." | B |
| S2 | Name things. Do not link them. | "Do name important files, modules, and types. Do not directly link them (links go stale)." | B |
| S3 | Triggers are schedule, event, or chained run. | Cron, event triggers, and tail calls wake the worker. A tail call is a completed run that invokes or schedules its successor. | E, continuous-maintenance, line 78 |
| S4 | The job contract is a checked-in runbook. | "A checked-in runbook supplies the job: intent, current source of truth, candidate-selection rules, scope, proof, authority, escalation, rollback, and state for the next run." | E, same file, lines 79-81 |
| S5 | A loop must answer five questions. | "What condition should remain true? What signal shows that the current system has departed from it? What evidence proves that a proposed change restores it? Which operations may proceed autonomously, and where is approval required? Which durable state records the result for the next iteration?" | E, same file, lines 24-28 |
| S6 | A no-op is a correct result. | "Quiet no-op runs are healthy." | E, same file, line 202 |
| S7 | A finding has a fixed shape. | "Each finding names the stale or missing page, the source configuration that contradicts or supplements it, a concrete correction, and any uncertainty requiring human judgment." | E, `docs/domain-modeling/homelab.md`, lines 72-74 |
| S8 | Report-only by default. | "The role is report-only by default. It cannot edit files, create a branch, or open a pull request without an explicit follow-up." | E, same file, lines 76-77 |
| S9 | Ignore style churn. | The role "leaves style-only churn alone". "Local repository evidence takes precedence over inference". | E, same file, lines 77-81 |
| S10 | Mark automation output. | "Automation-authored comments carry a stable marker so the role does not mistake its own output for human supervision." | E, same file, lines 85-86 |
| S11 | Record the revision. | Maintained guidance "records the repository revision where guidance is current". `UNVERIFIED` (source E cites an interview). | E, just-in-time-context, lines 123-125 |
| S12 | Tombstone old routes. | "replace obsolete routes with a canonical successor or an explicit tombstone." | E, same file, lines 324-326 |
| S13 | Version the agent itself. | "Version its selected model and agent, prompts, tools, and permissions." | E, same file, lines 175-178 |
| S14 | Do not let the author grade its own work. | "agents reliably skew positive when grading their own work." "Separating the agent doing the work from the agent judging it proves to be a strong lever". | G, 2026-03-24 |
| S15 | Each harness part is an assumption. | "every component in a harness encodes an assumption about what the model can't do on its own, and those assumptions are worth stress testing". | G, 2026-03-24 |
| S16 | Small review cost. | Background pull requests "can be reviewed in under a minute and automerged". | A |
| S17 | Agents overwrite Markdown more freely than JSON. | "the model is less likely to inappropriately change or overwrite JSON files compared to Markdown files." | G, 2025-11-26 |
| S18 | Generated docs live apart from written docs. | The layout has `docs/generated/db-schema.md`. | A |

Source A and source E differ on S8. In source A, the doc-gardening agent opens
pull requests. In source E, the homelab role only reports until a person
authorizes a change.

Markdown or HTML: source A names Markdown only. The alt text of its diagram
says that unseen knowledge "must be encoded into the codebase as markdown".
Source E says: "Use Mermaid for diagrams. Do not use ASCII art."
(`docs/AGENTS.md`, line 40). No source in this report covers an HTML source of
truth.

### 8. Differences between the article and its sources

| # | Article (A) | Linked or related source | Effect on us |
| --- | --- | --- | --- |
| 1 | CI validates that docs are "up to date". A recurring agent repairs stale docs. | B: "Don't try to keep it synchronized with code." | Keep `ARCHITECTURE.md` at the level that B permits. Then the two rules agree: there is little to synchronize. |
| 2 | Plans are in `docs/exec-plans/`. The spec file is `docs/PLANS.md`. | D: the spec file is `.agent/PLANS.md`. D does not define `active/` or `completed/`. | The directory names are a choice of the article's team. |
| 3 | `AGENTS.md` is "roughly 100 lines". | C: no size rule. H: 32 KiB limit. F: under 200 lines. | 100 lines is a team convention. It is stricter than each tool limit. |
| 4 | The doc-gardening agent opens pull requests. | E: the homelab role is report-only by default. | The authority of the steward is a decision for us. |
| 5 | Only `AGENTS.md` appears in the layout. | E: each directory has `AGENTS.md` and a short `CLAUDE.md` that imports it. | Claude Code v2.1.277 or later reads `AGENTS.md` directly. The import file is necessary only for older versions or when a `CLAUDE.md` exists above the repository. |
| 6 | `ARCHITECTURE.md` is "a top-level map of domains and package layering". | E: its own `ARCHITECTURE.md` has three sections: `Retrieval boundary`, `Ownership` (a path table), `Invariants` (a numbered list). | Both shapes agree with B. The `Ownership` table is a good model for a repository that is mostly documents. |
| 7 | The article describes architecture in a root file. | F, best practices: "Describe your architecture and file layout in `CLAUDE.md`" is old advice. "Claude reads the repo itself. Only write down what isn't in there." | Write invariants, boundaries, and absences. Do not write a file listing. |

### 9. Stated non-goals (source A)

| Non-goal | Reason that the article gives |
| --- | --- |
| No manually written code. | "We intentionally chose this constraint so we would build what was necessary to increase engineering velocity by orders of magnitude." |
| No required human review of pull requests. | "Humans may review pull requests, but aren't required to." Human time is the scarce resource. |
| No prescription of implementations. | "enforcing invariants, not micromanaging implementations". |
| No match with human style. | "As long as the output is correct, maintainable, and legible to future agent runs, it meets the bar." |
| Few blocking merge gates. | "corrections are cheap, and waiting is expensive." The article adds: "This would be irresponsible in a low-throughput environment." |
| No claim that the result generalizes. | The autonomy "depends heavily on the specific structure and tooling of this repository and should not be assumed to generalize without similar investment". |
| No claim about long-term coherence. | "What we don't yet know is how architectural coherence evolves over years in a fully agent-generated system." |

### 10. Rules from related primary sources

**`AGENTS.md`**

| Rule | Source |
| --- | --- |
| Put the file at the repository root. It is "a README for agents". | C |
| Popular sections: "Project overview", "Build and test commands", "Code style guidelines", "Testing instructions", "Security considerations". | C |
| List the test commands. "The agent will attempt to execute relevant programmatic checks and fix failures before finishing the task." | C |
| Use a nested `AGENTS.md` for a subproject. "the closest one takes precedence". | C |
| A root guide contains: "what the repository is and which compatibility surfaces matter; the operating loop expected for all work; a small set of task classes or golden paths; and links to the domain documents, commands, and proof appropriate to each class." | E, just-in-time-context, lines 188-193 |
| Write instructions that a reader can verify: "Use 2-space indentation" instead of "Format code properly". | F, memory |
| Hold only "what Claude couldn't work out from the code itself": check commands, misleading code, decisions that are not in the repository, and "Anything you've had to correct twice already". | F, best practices |
| Do not add emphasis. If a rule cannot have exceptions, make it a hook or a check. "`CLAUDE.md` is for guidelines, and Claude is allowed to decide a guideline doesn't apply." | F, best practices |
| Move a procedure with many steps to a skill. Move a rule for one directory to a scoped file. | F, memory |
| Remove contradictions. "if two instructions contradict each other, Claude may pick one arbitrarily." `/doctor prompt-audit` finds them. | F, memory |

**`ARCHITECTURE.md`**

| Rule | Source |
| --- | --- |
| "Keep it short: every recurring contributor will have to read it." | B |
| "Start with a bird's eye overview of the problem being solved." | B |
| Write a codemap. It answers "where's the thing that does X?" and "what does the thing that I am looking at do?" | B |
| "A codemap is a map of a country, not an atlas of maps of its states." Put the detail of each module in other docs or inline. | B |
| "Explicitly call-out architectural invariants." Important ones are "expressed as an absence of something". | B |
| "Point out boundaries between layers and systems". | B |
| "After finishing the codemap, add a separate section on cross-cutting concerns." | B |
| Section order of the model document: `Bird's Eye View`, `Entry Points`, `Code Map`, `Cross-Cutting Concerns`. It marks rules with `**Architecture Invariant:**` and boundaries with `**API Boundary**`. | I |

**Harnesses for long-running agents**

| Rule | Source |
| --- | --- |
| Find "the smallest possible set of high-signal tokens". | G, 2025-09-29 |
| Keep "lightweight identifiers (file paths, stored queries, web links, etc.)" and load the data at run time. | G, 2025-09-29 |
| A subagent returns "a condensed, distilled summary of its work (often 1,000-2,000 tokens)". | G, 2025-09-29 |
| A session starts with the progress file and the git log. A session ends with a commit and a progress update. | G, 2025-11-26 |
| Work on one feature at a time. Leave the repository in a state that can merge. | G, 2025-11-26 |
| Agents talk through files: "one agent would write a file, another agent would read it and respond". | G, 2026-03-24 |
| Agree what "done" means before the work starts (the "sprint contract"). | G, 2026-03-24 |
| When a new model arrives, remove each harness part that the new model does not need. | G, 2026-03-24 |

## Fit to our requirements

| Requirement | Result | Note |
| --- | --- | --- |
| `AGENTS.md` as a short map, under 100 lines | Covered | A: "roughly 100 lines". E shows a 103-line example. |
| `ARCHITECTURE.md` at the root | Covered | A and B. |
| `docs/design-docs/` with an index | Covered | A: `index.md` with verification status, and `core-beliefs.md`. A does not give the columns of the index. |
| `docs/references/` | Partly covered | A shows the directory and three file names. A does not describe it. Our use (research reports) is wider than the llms.txt copies that A shows. |
| Top-level `agents/` directory of personas | Not covered | A mentions "repository-embedded skills" only. No source in this report defines a persona directory. |
| Versioned plans and decisions | Partly covered | A puts them in `docs/exec-plans/`. We do not keep that directory. The decision log needs another home. |
| Mechanical enforcement | Partly covered | A states the practice. This repository has no code and no checks yet. |
| Docs kept current after merges | Partly covered | A gives CI checks and a recurring agent. A gives no merge trigger. |
| Optional per-project architecture steward | Not covered | No source describes an agent that owns `ARCHITECTURE.md`. S1 to S18 inform its design. |
| Steward triggers on particular merges | Not covered | E permits event triggers (S3). No source gives a rule for which merges. |
| Architecture source of truth in Markdown or HTML | Partly covered | Markdown is covered. HTML is not covered. |
| Steward for more than one project | Not covered | A describes one repository. |

## Open questions

1. Where does a plan for multi-session work live? The options are a section in
   a design doc, or a `docs/exec-plans/` directory that we add later.
2. Does the steward open pull requests (source A), or does it only report
   until a person approves (source E)?
3. Who reviews a steward pull request: a reviewer persona, a person, or
   automerge for mechanical changes?
4. Is the source of truth one `ARCHITECTURE.md` for each managed project, in
   that project's repository, or does the factory hold a copy? The principle
   "repository as system of record" points to the project's repository.
5. Is HTML a requirement for a reader, or only an option? If it is a
   requirement, which tool generates it, and where does the output live?
6. What signal tells the steward which merge is "particular": the
   `Architecture impact` field, a label on the pull request, or a path rule?
7. What is the line budget for `ARCHITECTURE.md`, and which check enforces it?
8. Does `docs/references/` need an index when it has more than a few files?
9. Do agents other than Claude Code and Codex run in this repository? If so,
   confirm that each one reads `AGENTS.md`.
10. Do personas in `agents/` need a version field, so that an output can record
    the persona version that produced it (S13)?

## Sources

All sources: date of access 2026-11-30.

| ID | URL or path |
| --- | --- |
| A | https://openai.com/index/harness-engineering/ |
| B | https://matklad.github.io/2021/02/06/ARCHITECTURE.md.html |
| C | https://agents.md/ and https://raw.githubusercontent.com/agentsmd/agents.md/main/README.md |
| D | https://cookbook.openai.com/articles/codex_exec_plans (redirects to https://developers.openai.com/cookbook/articles/codex_exec_plans) |
| E | https://github.com/lopopolo/harness-engineering at commit `226c8d35fb6e`: `AGENTS.md`, `ARCHITECTURE.md`, `CLAUDE.md`, `docs/AGENTS.md`, `docs/CLAUDE.md`, `playbooks/AGENTS.md`, `docs/continuous-maintenance/README.md`, `docs/just-in-time-context/README.md`, `docs/feedback/README.md`, `docs/domain-modeling/homelab.md` |
| F | https://code.claude.com/docs/en/memory.md and https://code.claude.com/docs/en/best-practices.md |
| G | https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents (2025-09-29), https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents (2025-11-26), https://www.anthropic.com/engineering/harness-design-long-running-apps (2026-03-24). Each one redirects to the same path under `/research/`. |
| H | https://developers.openai.com/codex/guides/agents-md (redirects to https://learn.chatgpt.com/docs/agent-configuration/agents-md) |
| I | https://raw.githubusercontent.com/rust-lang/rust-analyzer/master/docs/book/src/contributing/architecture.md |

Not opened: the X posts, podcasts, and interviews that source E cites. Not
available: the product repository that source A describes.
