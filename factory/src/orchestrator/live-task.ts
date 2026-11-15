import type { LaunchFailure } from "../agent-runner/types.ts";
import type { Config } from "../config/types.ts";
import type { Task } from "../tracker/types.ts";
import type { LiveStatus, LiveTask } from "./types.ts";

export function next(liveTask: LiveTask, event: LiveTaskEvent, limits: RetryLimits): LiveTask | null {
  const transition = TRANSITIONS[liveTask.status][event.type] as Transition<LiveTaskEvent["type"]> | undefined;
  if (transition === undefined) {
    throw new Error(
      `the live task ${liveTask.task.id} has the status '${liveTask.status}', and the event '${event.type}' is not valid ` +
        `in this status. The valid events are: ${Object.keys(TRANSITIONS[liveTask.status]).join(", ")}.`,
    );
  }
  return transition(liveTask, event, limits);
}

export type LiveTaskEvent =
  | { type: "launched" }
  | { type: "launchFailed"; reason: LaunchFailure; error: string; nowMs: number }
  | { type: "sessionFinished" }
  | { type: "sessionErrored"; error: string; nowMs: number }
  | { type: "timePassed"; nowMs: number }
  | { type: "failureReported" }
  | { type: "taskTaken" };

export type RetryLimits = Pick<Config, "maxRetries" | "retryDelayMs">;

export function shouldRetry(liveTask: LiveTask, nowMs: number): boolean {
  if (liveTask.status !== "awaitingRetry") return false;
  if (liveTask.nextAttempt === undefined) {
    throw new Error(`the live task ${liveTask.task.id} waits for a retry and has no \`nextAttempt\``);
  }
  return nowMs >= Date.parse(liveTask.nextAttempt);
}

export function claimed(task: Task): LiveTask {
  return { task, status: "claimed", retries: 0 };
}

export function retryDelay(retries: number, retryDelayMs: number): number {
  const maxDelayMs = 300_000;
  return Math.min(retryDelayMs * 2 ** retries, maxDelayMs);
}

const TRANSITIONS: { readonly [Status in LiveStatus]: { readonly [Type in LiveTaskEvent["type"]]?: Transition<Type> } } = {
  claimed: {
    launched: (liveTask) => ({ ...liveTask, status: "running" }),
    launchFailed(liveTask, { reason, error, nowMs }, limits) {
      if (reason === "workspaceCapacity") return liveTask;
      const aRetryCannotInstallTheHarness = reason === "harnessMissing";
      if (aRetryCannotInstallTheHarness) return failed(liveTask, error);
      return afterFailure(liveTask, error, nowMs, limits);
    },
    taskTaken: () => null,
  },
  running: {
    sessionFinished: () => null,
    sessionErrored: (liveTask, { error, nowMs }, limits) => afterFailure(liveTask, error, nowMs, limits),
    taskTaken: () => null,
  },
  awaitingRetry: {
    timePassed(liveTask, { nowMs }) {
      if (!shouldRetry(liveTask, nowMs)) return liveTask;
      const { nextAttempt, ...rest } = liveTask;
      return { ...rest, status: "claimed", retries: rest.retries + 1 };
    },
    taskTaken: () => null,
  },
  failed: {
    failureReported: () => null,
    taskTaken: () => null,
  },
};

type Transition<Type extends LiveTaskEvent["type"]> = (
  liveTask: LiveTask,
  event: Extract<LiveTaskEvent, { type: Type }>,
  limits: RetryLimits,
) => LiveTask | null;

function afterFailure(liveTask: LiveTask, error: string, nowMs: number, limits: RetryLimits): LiveTask {
  if (liveTask.retries >= limits.maxRetries) return failed(liveTask, error);
  const nextAttempt = new Date(nowMs + retryDelay(liveTask.retries, limits.retryDelayMs)).toISOString();
  return { task: liveTask.task, status: "awaitingRetry", retries: liveTask.retries, error, nextAttempt };
}

function failed({ task, retries }: LiveTask, error: string): LiveTask {
  return { task, status: "failed", retries, error };
}
