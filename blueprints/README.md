# Bundled blueprints

This directory holds the blueprints and the agent roles that come with
factory. A task names a blueprint, and the lead agent of the task follows
it.

A blueprint is one lead agent with a set of subagent roles. The lead gets the
task as its prompt. It gives work to the roles, checks each report, and
writes the result to the task.

The blueprints, the roles, and the skills in `skills/` are plain files for
Claude Code. A project of Factory lists them in `workspaceFiles` of its
`factory.yaml`, and Factory copies them into each workspace. With no Factory
process, the same files run a small group of agents on one task in Claude
Code. See "Run a blueprint with Claude Code alone".

## Layout

| Path | Content |
| --- | --- |
| `implement.md` | The lead plans, implements, and reviews in cycles, and then merges the change. Roles: `planner`, `implementer`, `reviewer`, `merge`. |
| `plan.md` | The lead explores the problem from more than one point of view, writes a design document with a verification strategy, asks a human to approve it, and then creates the tasks. Roles: `explorer`, `prototyper`, `merge`. |
| `debug.md` | The lead gives each symptom to one investigator, finds the root cause, finds the other tasks with the same cause, and corrects the cause one time. Roles: `investigator`, `implementer`, `reviewer`, `merge`. |
| `hillclimb.md` | The lead makes one metric better in rounds: propose one change, run the benchmark, compare with the baseline, keep or discard. Roles: `planner`, `implementer`, `reviewer`, `benchmarker`, `merge`. |
| `lead.md` | The prompt file of a project whose tasks name a blueprint. The lead finds the blueprint file that the task names, or does the task directly when the task names none. It is also a valid subagent file of Claude Code. |
| `roles/planner.md` | Writes a plan of small steps with one proof for each step. Changes no file. |
| `roles/implementer.md` | Makes the change from a plan and commits each step on the task branch. |
| `roles/reviewer.md` | Compares a change with the task and the plan, runs the checks, and gives a verdict. Changes no code. |
| `roles/merge.md` | Opens a pull request from the task branch into the base branch on the remote `origin`, and squash-merges it. |
| `roles/explorer.md` | Answers one question from one point of view, with a source for each statement. |
| `roles/prototyper.md` | Builds one option as throwaway code in a scratch directory and reports what the run showed. |
| `roles/investigator.md` | Follows one symptom back to the first wrong place. Corrects nothing. |
| `roles/benchmarker.md` | Runs one benchmark several times on one commit and reports the median and the spread. |
| `example/factory.yaml` | A `factory.yaml` that `loadConfig` accepts. Its `agent.promptFile` is `lead.md`. Its `workspaceFiles` lists each blueprint, each role, and the two skills that the blueprints name. Its `agent.tools` has tool servers for the data stores of a company. |

## The format of a blueprint file

A blueprint file is Markdown with YAML front matter. The text below the
front matter tells the lead agent how to work.

```markdown
---
name: implement
description: A lead agent runs plan, implement, and review cycles for one task, and then merges the change into the base branch.
roles:
  - planner
  - implementer
skills:
  - write-good-software
---

# Implement lead
```

| Key | Meaning |
| --- | --- |
| `name` | The name that a task uses. It is the file name with no `.md`. |
| `description` | One sentence that says what the lead does |
| `roles` | The names of the roles that the lead starts. A project lists the file of each role in `workspaceFiles.agents`. |
| `skills` | The names of the skills that the lead and each role read. A project lists the directory of each skill in `workspaceFiles.skills`. |

No code reads `roles` and `skills`. They tell you which files a blueprint
needs.

A role file has the front matter `name` and `description`. The text below it
is the prompt of the subagent. It is a valid subagent file of Claude Code.
The lead starts a subagent by the `name` of its role.

Each of the four blueprints uses `write-good-software`. `plan.md` also uses
`technical-writing`. A blueprint names a skill by its path in the workspace,
`.claude/skills/<name>/SKILL.md`.

## Use a blueprint in a project

[example/factory.yaml](example/factory.yaml) is a complete spec.

1. List the files in `workspaceFiles` of the `factory.yaml` of the project.
   A path is relative to the project directory. The files can be the files
   of this directory, or your own.

```yaml
workspaceFiles:
  blueprints:
    - ../factory/blueprints/implement.md
    - ../factory/blueprints/plan.md
  agents:
    - ../factory/blueprints/roles/planner.md
    - ../factory/blueprints/roles/implementer.md
    - ../factory/blueprints/roles/reviewer.md
    - ../factory/blueprints/roles/merge.md
    - ../factory/blueprints/roles/explorer.md
    - ../factory/blueprints/roles/prototyper.md
  skills:
    - ../factory/skills/write-good-software
    - ../factory/skills/technical-writing
```

2. Set `agent.promptFile`.
   - For a workflow that depends on the task, give the path of `lead.md`.
   - For one workflow for each task, give the path of that blueprint file.
3. Name the blueprint in the text of a task. A task that names none gets no
   workflow, and the lead does the task directly. A name with no blueprint
   file moves the task to `needsInput`.

```markdown
---
id: FAC-12
status: ready
owner:
dependsOn: []
created: 2026-12-01T09:00:00.000Z
---
Design the retry behaviour of the upload client

Blueprint: plan
```

4. If `harness.command` has `--setting-sources`, keep `project` in its list.
   Claude Code loads no role from the workspace without it.

At each launch, Factory writes the files into the workspace of the task:

| Entry of `workspaceFiles` | Path in the workspace |
| --- | --- |
| `blueprints` | `.claude/blueprints/factory/<file>` |
| `agents` | `.claude/agents/factory/<file>` |
| `skills` | `.claude/skills/<directory>/` |

A `.gitignore` in each directory hides the copy from git. Each launch
removes these directories and writes them new. If the repository of the
project tracks a file at one of these paths, the launch fails and names the
file. Remove the entry from `workspaceFiles`, or remove the file from the
repository. `loadConfig` refuses an entry that does not exist, two entries
of one kind with the same file name, and an entry with `harness.type: codex`.

## Run a blueprint with Claude Code alone

The blueprints, the roles, and the skills need no Factory process. Claude
Code reads a role in `.claude/agents/` as a subagent and reads a skill in
`.claude/skills/`. Run these commands in the repository that the agents
change. `FACTORY` is the path of a checkout of this repository.

```bash
mkdir -p .claude/blueprints .claude/agents .claude/skills
```

```bash
cp "$FACTORY"/blueprints/{implement,plan,debug,hillclimb}.md .claude/blueprints/
```

```bash
cp "$FACTORY"/blueprints/roles/*.md "$FACTORY"/blueprints/lead.md .claude/agents/
```

```bash
cp -r "$FACTORY"/skills/write-good-software "$FACTORY"/skills/technical-writing .claude/skills/
```

```bash
claude --agent lead "Blueprint: implement

Add the option --farewell to greet.sh. With the option, the script prints goodbye.
The base branch is main."
```

The lead reads `.claude/blueprints/implement.md` and starts each role as a
subagent. Four things that Factory does are absent:

- No tracker. A blueprint tells the lead to call
  `mcp__tracker__update_task`. Claude Code has no such tool, so the lead
  writes its result in its reply.
- No workspace for each task. The agents change the directory in which you
  start `claude`. Use a worktree of your own for work that runs at the same
  time as other work.
- No queue, no retry, and no stored history. One command runs one task.
- No section "Branches" in the prompt. Name the base branch in the task or
  in the instruction files of the repository. The `merge` role needs the
  base branch on the remote `origin`.

## Change a blueprint

A blueprint has no options. To change what a lead does, copy the blueprint
file, edit the copy, and list the copy in `workspaceFiles.blueprints`. Do
the same for a role with `workspaceFiles.agents`. A blueprint in
`.claude/blueprints/` of the repository of the project wins over a copied
file with the same name. For example, a project that does not want the
approval of a human in `plan` removes step 5 of the workflow from its copy.

## Limits

- One session has one model and one set of tool servers, so a blueprint has
  none of its own.
- `debug` writes the list of tasks with the same cause into its own task,
  because an agent has no tool that lists tasks or adds a comment to a
  different task.
- The `codex` harness gets no copy.

[blueprints.md](../docs/design-docs/blueprints.md) gives the request flow
and the reason for each decision.
