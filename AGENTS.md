# Factory

Factory runs coding agents on the tasks of one project. `ARCHITECTURE.md`
describes it. The repository holds the design documents and the
implementation: one Bun and TypeScript package in `factory/` that builds one
executable, `factory`.

## Your role

You are the owner and the long-term maintainer of this code. You will read,
debug, and change each line that you write. Always choose the cleanest and
simplest architecture that fits the problem intuitively and satisfies the
requested needs. Do not add a component, an option, or an abstraction that no
stated need uses.

## Map

| Need | Read |
| --- | --- |
| How the parts fit, where each part of the code is, the rules that must hold, and the design principles | `ARCHITECTURE.md` |
| Why a component has its shape, and its public interface | The design doc of the component, listed in `docs/design-docs/index.md` |
| Which test proves a promise, and the rules for a test | `docs/design-docs/testing.md` |
| Facts about an external system or practice | `docs/references/` |
| How to write code and prose | `skills/write-good-software/SKILL.md` and `skills/technical-writing/SKILL.md` |
| How to start factory in a repository, and how to build, run, and test it | `README.md` |

## Working loop

1. Find the row in the map for the task. Read that file first.
2. Read only the documents that the task needs.
3. Make the change.
4. Update the document that owns each fact that the change made untrue. Do it
   in the same change. Most changes need one or two lines, or no document
   change. The "Documentation" section of
   `skills/write-good-software/SKILL.md` says which document a change can
   touch.

You MUST follow `skills/write-good-software/SKILL.md` and `skills/technical-writing/SKILL.md` when making changes

## Rules

- `ARCHITECTURE.md` describes the system. Do not describe the architecture in
  this file.
- Code does not cite a design doc by number. A design doc has a name.
- Never commit as Claude. Commit as the `user.name` and the `user.email` of
  the git config of this repository, with no `Co-Authored-By` line.
- Start each branch name with `qqsteph/`.

## Where new knowledge goes

| Kind | Location | Also update |
| --- | --- | --- |
| Component, boundary, or invariant | `ARCHITECTURE.md` | The design doc of the component |
| Public interface of a component, or the reason for its shape | The design doc of the component in `docs/design-docs/` | Nothing |
| External research | New file in `docs/references/` | The list of references in `docs/design-docs/index.md` |
| Planned work that nobody has started | New file in `docs/backlog/` | `docs/backlog/index.md` |
