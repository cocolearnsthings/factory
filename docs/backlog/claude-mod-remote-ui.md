# Claude mod for the factory UI

## Need

The human lead wants to see and steer factory from inside Claude, with no
terminal open on the machine that runs factory. A Claude mod is a plugin that
changes the interface of Claude, for example with a panel beside the chat.
The mod shows the factory UI, and a factory server on another machine gives
it the data.

## Facts today

- `factory ui` is a terminal UI. It finds the server through `endpoint.json`
  in the state directory on the same machine.
- The server has an HTTP API with a token: the project state, the tasks, and
  two event feeds.
- The plugin in `plugin/` gives Claude four tools through `factory mcp`. It
  has no panel.

## Plan

Not planned yet. The first step is to answer the open questions.

## Open questions

- How does the mod reach a server on another machine? The server address and
  the token are in a file on that machine today.
- Which views does the panel show first: the task list, one task with its
  event feed, or the controls for pause and resume?
- Does the mod talk to the HTTP API directly, or through `factory mcp`?
- During a shadow rollout two instances run. Which one does the panel show?
  See [Shadow rollout](shadow-rollout.md).

## Done when

The human lead opens Claude on a laptop and sees the live tasks of a factory
that runs on a devbox.
