# Backlog

Each file here is one piece of planned work that nobody has started. An item
states the need, the plan, the open questions, and what done looks like. When
the work starts, create tracker tasks from the item. When the work is done,
move its decisions to the design doc of the component and delete the item.

| Item | Need |
| --- | --- |
| [CI merge gate](ci-merge-gate.md) | A branch merges into `main` only after the checks pass on GitHub. |
| [Shadow rollout](shadow-rollout.md) | A new version of factory takes over from the running one in steps, with a health gate at each step. |
| [Claude mod for the factory UI](claude-mod-remote-ui.md) | The factory UI shows inside Claude and reads a factory server on another machine. |

## Order

The CI merge gate comes first. The shadow rollout starts from a `main` that
the gate keeps green.
