/**
 * The fields of each event that a component emits. The component of an event
 * is the first part of its name. `task` of a `workspace.` event and of a
 * `session.` event is the task id, or the name of a scheduled job. An `agent.`
 * event is for a subagent.
 */
export interface Events {
  "factory.started": { pid: number; project: string; logger: string; url: string };
  "factory.stopped": { pid: number; durationMs: number };
  "factory.stop.failed": { error: string };
  "loop.changed": { action: "start" | "stop" | "pause" | "resume" };
  "loop.beat": { state: string; outcome: "ok" | "failed"; durationMs: number };
  "loop.beat.failed": { error: string };
  "task.claimed": { task: string; freeSlots: number };
  "task.blocked": { task: string; reason: string };
  "task.claim.failed": { task: string; error: string };
  "task.launch.failed": { task: string; reason: string; error: string; retries: number };
  "task.retry.scheduled": { task: string; reason: string; retries: number; nextAttempt: string };
  "task.retry.started": { task: string; retries: number };
  "task.closed": { task: string; status: string | null; reason: string };
  "task.failed": { task: string; error: string };
  "task.check.failed": { task: string; error: string };
  "task.lost": { task: string };
  "tracker.read.failed": { error: string };
  "tracker.file.skipped": { file: string; error: string };
  "schedule.started": { job: string };
  "schedule.failed": { job: string; error: string };
  "api.listening": { url: string };
  "api.request": { route: string; status: number; durationMs: number };
  "api.command": { action: string };
  "api.request.refused": { route: string; status: number; kind: string };
  "api.request.failed": { route: string; error: string };
  "tools.call.failed": { tool: string; task: string | null; job: string | null; error: string };

  "workspace.created": { task: string; workspace: string; type: string; branch: string; durationMs: number };
  "workspace.reused": { task: string; workspace: string; type: string };
  "workspace.create.failed": { task: string; type: string; error: string; durationMs: number };
  "workspace.command.finished": { task: string; workspace: string; name: CommandName; exitCode: number; durationMs: number };
  "workspace.command.failed": {
    task: string;
    workspace: string;
    name: CommandName;
    exitCode: number | null;
    signal: string | null;
    outputTail: string;
    durationMs: number;
  };
  "workspace.files.copied": { task: string; workspace: string; blueprints: number; agents: number; skills: number; durationMs: number };
  "workspace.files.copy.failed": { task: string; workspace: string; error: string };
  "workspace.removed": { workspace: string; type: string; durationMs: number };
  "workspace.remove.failed": { task: string; workspace: string; error: string };
  "workspace.devbox.warning": { workspace: string; message: string };

  "session.started": { task: string; session: string; workspace: string; harness: string; model: string; durationMs: number };
  "session.start.failed": { task: string; harness: string; reason: string; error: string };
  "session.turn.completed": {
    task: string;
    session: string;
    harness: string;
    model: string;
    stopReason: string;
    tokensIn: number;
    tokensOut: number;
    costUsd: number | null;
    durationMs: number;
  };
  "session.ended": {
    task: string;
    session: string;
    harness: string;
    outcome: "finished" | "errored" | "stopped";
    error: string | null;
    turns: number;
    tokensIn: number;
    tokensOut: number;
    costUsd: number | null;
    durationMs: number;
  };
  "session.stop.failed": { task: string; session: string; error: string };
  "agent.started": { task: string; session: string; agent: string };
  "agent.finished": { task: string; session: string; agent: string };
  "agent.errored": { task: string; session: string; agent: string; error: string };
  "harness.exited": {
    task: string;
    session: string | null;
    harness: string;
    exitCode: number | null;
    signal: string | null;
    exit: "ok" | "error" | "signal";
  };
  "harness.stderr": { task: string; session: string | null; harness: string; line: string };
  "harness.stderr.lost": { task: string; session: string | null; harness: string; error: string };
  "harness.request.unserved": { task: string; method: string };
  "harness.cleanup.failed": { task: string; session: string; error: string };
}

export type EventName = keyof Events;

/** An event with the level `metric` writes no line. It only feeds its metrics. */
export type Level = "info" | "warn" | "error" | "metric";

/**
 * A `counter` adds 1 for each event, or the number in the field `value`. A
 * `duration` records the number in the field `value`. `attributes` are fields
 * of the event, and `fixed` are attributes with the same value for each event.
 */
export interface MetricRow<Field extends string> {
  name: string;
  kind: "counter" | "duration";
  unit: string;
  value?: Field;
  attributes: readonly Field[];
  fixed?: Readonly<Record<string, string>>;
}

export interface EventRow<Field extends string> {
  level: Level;
  metrics: readonly MetricRow<Field>[];
}

export const EVENTS: { readonly [E in EventName]: EventRow<keyof Events[E] & string> } = {
  "factory.started": { level: "info", metrics: [] },
  "factory.stopped": { level: "info", metrics: [] },
  "factory.stop.failed": { level: "error", metrics: [] },
  "loop.changed": { level: "info", metrics: [] },
  "loop.beat": {
    level: "metric",
    metrics: [
      { name: "factory.loop.beats", kind: "counter", unit: "1", attributes: ["state", "outcome"] },
      { name: "factory.loop.beat.duration", kind: "duration", unit: "ms", value: "durationMs", attributes: [] },
    ],
  },
  "loop.beat.failed": { level: "warn", metrics: [] },
  "task.claimed": { level: "info", metrics: [{ name: "factory.tasks.claimed", kind: "counter", unit: "1", attributes: [] }] },
  "task.blocked": { level: "info", metrics: [] },
  "task.claim.failed": { level: "warn", metrics: [] },
  "task.launch.failed": {
    level: "warn",
    metrics: [{ name: "factory.tasks.launch.failures", kind: "counter", unit: "1", attributes: ["reason"] }],
  },
  "task.retry.scheduled": { level: "info", metrics: [{ name: "factory.tasks.retries", kind: "counter", unit: "1", attributes: ["reason"] }] },
  "task.retry.started": { level: "info", metrics: [] },
  "task.closed": { level: "info", metrics: [{ name: "factory.tasks.closed", kind: "counter", unit: "1", attributes: ["status"] }] },
  "task.failed": { level: "error", metrics: [] },
  "task.check.failed": { level: "warn", metrics: [] },
  "task.lost": { level: "warn", metrics: [] },
  "tracker.read.failed": { level: "warn", metrics: [] },
  "tracker.file.skipped": { level: "warn", metrics: [] },
  "schedule.started": {
    level: "info",
    metrics: [{ name: "factory.schedule.runs", kind: "counter", unit: "1", attributes: [], fixed: { outcome: "started" } }],
  },
  "schedule.failed": {
    level: "warn",
    metrics: [{ name: "factory.schedule.runs", kind: "counter", unit: "1", attributes: [], fixed: { outcome: "failed" } }],
  },
  "api.listening": { level: "info", metrics: [] },
  "api.request": {
    level: "metric",
    metrics: [
      { name: "factory.api.requests", kind: "counter", unit: "1", attributes: ["route", "status"] },
      { name: "factory.api.request.duration", kind: "duration", unit: "ms", value: "durationMs", attributes: ["route"] },
    ],
  },
  "api.command": { level: "info", metrics: [] },
  "api.request.refused": { level: "warn", metrics: [] },
  "api.request.failed": { level: "error", metrics: [] },
  "tools.call.failed": { level: "error", metrics: [] },

  "workspace.created": {
    level: "info",
    metrics: [
      { name: "factory.workspace.created", kind: "counter", unit: "1", attributes: ["type"] },
      { name: "factory.workspace.create.duration", kind: "duration", unit: "ms", value: "durationMs", attributes: ["type"] },
    ],
  },
  "workspace.reused": { level: "info", metrics: [] },
  "workspace.create.failed": { level: "error", metrics: [] },
  "workspace.command.finished": {
    level: "info",
    metrics: [{ name: "factory.workspace.command.duration", kind: "duration", unit: "ms", value: "durationMs", attributes: ["name"] }],
  },
  "workspace.command.failed": {
    level: "error",
    metrics: [{ name: "factory.workspace.commands.failed", kind: "counter", unit: "1", attributes: ["name"] }],
  },
  "workspace.files.copied": {
    level: "info",
    metrics: [{ name: "factory.workspace.files.copy.duration", kind: "duration", unit: "ms", value: "durationMs", attributes: [] }],
  },
  "workspace.files.copy.failed": { level: "error", metrics: [] },
  "workspace.removed": { level: "info", metrics: [{ name: "factory.workspace.removed", kind: "counter", unit: "1", attributes: ["type"] }] },
  "workspace.remove.failed": {
    level: "warn",
    metrics: [{ name: "factory.workspace.remove.failures", kind: "counter", unit: "1", attributes: [] }],
  },
  "workspace.devbox.warning": { level: "warn", metrics: [] },

  "session.started": {
    level: "info",
    metrics: [{ name: "factory.sessions.started", kind: "counter", unit: "1", attributes: ["harness", "model"] }],
  },
  "session.start.failed": { level: "error", metrics: [] },
  "session.turn.completed": {
    level: "info",
    metrics: [
      { name: "factory.turns", kind: "counter", unit: "1", attributes: ["harness", "stopReason"] },
      { name: "factory.tokens.input", kind: "counter", unit: "token", value: "tokensIn", attributes: ["harness", "model"] },
      { name: "factory.tokens.output", kind: "counter", unit: "token", value: "tokensOut", attributes: ["harness", "model"] },
      { name: "factory.cost.usd", kind: "counter", unit: "USD", value: "costUsd", attributes: ["harness", "model"] },
    ],
  },
  "session.ended": {
    level: "info",
    metrics: [
      { name: "factory.sessions.ended", kind: "counter", unit: "1", attributes: ["harness", "outcome"] },
      { name: "factory.session.duration", kind: "duration", unit: "ms", value: "durationMs", attributes: ["harness"] },
    ],
  },
  "session.stop.failed": { level: "warn", metrics: [] },
  "agent.started": { level: "info", metrics: [{ name: "factory.agents.started", kind: "counter", unit: "1", attributes: [] }] },
  "agent.finished": { level: "info", metrics: [] },
  "agent.errored": { level: "warn", metrics: [{ name: "factory.agents.errored", kind: "counter", unit: "1", attributes: [] }] },
  "harness.exited": {
    level: "info",
    metrics: [{ name: "factory.harness.exits", kind: "counter", unit: "1", attributes: ["harness", "exit"] }],
  },
  "harness.stderr": { level: "warn", metrics: [] },
  "harness.stderr.lost": { level: "warn", metrics: [] },
  "harness.request.unserved": { level: "warn", metrics: [] },
  "harness.cleanup.failed": { level: "warn", metrics: [] },
};

type CommandName = "health" | "setup";
