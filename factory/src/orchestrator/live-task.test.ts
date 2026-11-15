import { describe, expect, test } from "bun:test";
import type { Task } from "../tracker/types.ts";
import { claimed, type LiveTaskEvent, next, retryDelay, shouldRetry } from "./live-task.ts";
import type { LiveStatus, LiveTask } from "./types.ts";

const LIMITS = { maxRetries: 3, retryDelayMs: 10_000 };
const T0 = Date.parse("2026-12-01T09:00:00.000Z");

describe("the retry delay", () => {
  test("failed: the retry delays are 10000, 20000, 40000 ms, with a cap of 300000 ms", () => {
    expect([0, 1, 2].map((retries) => retryDelay(retries, 10_000))).toEqual([10_000, 20_000, 40_000]);
    expect([4, 5, 6, 30].map((retries) => retryDelay(retries, 10_000))).toEqual([160_000, 300_000, 300_000, 300_000]);
  });

  test("a failure sets `nextAttempt` to the time of the failure plus the delay of the retries so far", () => {
    const attempts: (string | undefined)[] = [];
    let liveTask = _running(claimed(_makeTask()));
    for (let failure = 0; failure < 3; failure += 1) {
      liveTask = _next(liveTask, { type: "sessionErrored", error: "error", nowMs: T0 });
      attempts.push(liveTask.nextAttempt);
      liveTask = _running(_next(liveTask, { type: "timePassed", nowMs: T0 + 300_000 }));
    }

    expect(attempts).toEqual(["2026-12-01T09:00:10.000Z", "2026-12-01T09:00:20.000Z", "2026-12-01T09:00:40.000Z"]);
  });
});

describe("the states of a live task", () => {
  test("a claim gives `claimed` with no retry, and a launch gives `running`", () => {
    const task = _makeTask();

    expect(claimed(task)).toEqual({ task, status: "claimed", retries: 0 });
    expect(_next(claimed(task), { type: "launched" })).toEqual({ task, status: "running", retries: 0 });
  });

  test("a launch that fails and a session that fails each give `awaitingRetry` with the error", () => {
    const task = _makeTask();
    const waiting: LiveTask = { task, status: "awaitingRetry", retries: 0, error: "no disk", nextAttempt: "2026-12-01T09:00:10.000Z" };

    expect(_next(claimed(task), { type: "launchFailed", reason: "failed", error: "no disk", nowMs: T0 })).toEqual(waiting);
    expect(_next(_running(claimed(task)), { type: "sessionErrored", error: "no disk", nowMs: T0 })).toEqual(waiting);
  });

  test("a retry starts at `nextAttempt` and not before, and it counts 1 retry", () => {
    const waiting = _next(claimed(_makeTask()), { type: "launchFailed", reason: "failed", error: "no disk", nowMs: T0 });

    expect(_next(waiting, { type: "timePassed", nowMs: T0 + 9_999 })).toBe(waiting);
    expect(_next(waiting, { type: "timePassed", nowMs: T0 + 10_000 })).toEqual({
      task: waiting.task,
      status: "claimed",
      retries: 1,
      error: "no disk",
    });
  });

  test("`shouldRetry` is true only for a task that waits for a retry, from `nextAttempt` on", () => {
    const task = _makeTask();
    const waiting = _next(claimed(task), { type: "launchFailed", reason: "failed", error: "no disk", nowMs: T0 });
    const failed: LiveTask = { task, status: "failed", retries: 3, error: "error" };

    expect([T0 + 9_999, T0 + 10_000, T0 + 10_001].map((nowMs) => shouldRetry(waiting, nowMs))).toEqual([false, true, true]);
    expect([claimed(task), _running(claimed(task)), failed].map((liveTask) => shouldRetry(liveTask, T0 + 300_000))).toEqual([false, false, false]);
  });

  test("a task that waits for a retry with no `nextAttempt` fails, and the error names the task", () => {
    const broken: LiveTask = { task: _makeTask(), status: "awaitingRetry", retries: 0, error: "no disk" };

    expect(() => shouldRetry(broken, T0)).toThrow("the live task FAC-1 waits for a retry and has no `nextAttempt`");
    expect(() => next(broken, { type: "timePassed", nowMs: T0 }, LIMITS)).toThrow("the live task FAC-1 waits for a retry and has no `nextAttempt`");
  });

  test("a task with `maxRetries` retries that fails again is `failed`, with the last error", () => {
    let liveTask = claimed(_makeTask());
    const statuses: LiveStatus[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      liveTask = _next(liveTask, { type: "launchFailed", reason: "failed", error: `error ${attempt}`, nowMs: T0 });
      statuses.push(liveTask.status);
      if (liveTask.status === "awaitingRetry") liveTask = _next(liveTask, { type: "timePassed", nowMs: T0 + 300_000 });
    }

    expect(statuses).toEqual(["awaitingRetry", "awaitingRetry", "awaitingRetry", "failed"]);
    expect(liveTask).toEqual({ task: liveTask.task, status: "failed", retries: 3, error: "error 4" });
  });

  test("a launch with no harness program gives `failed` at once, and a full workspace environment changes nothing", () => {
    const liveTask = claimed(_makeTask());

    expect(_next(liveTask, { type: "launchFailed", reason: "harnessMissing", error: "no program 'claude'", nowMs: T0 })).toEqual({
      task: liveTask.task,
      status: "failed",
      retries: 0,
      error: "no program 'claude'",
    });
    expect(_next(liveTask, { type: "launchFailed", reason: "workspaceCapacity", error: "full", nowMs: T0 })).toBe(liveTask);
  });

  test("a task is no longer live after its session finished, after its failure is in the tracker, and after the tracker took it", () => {
    const task = _makeTask();
    const failed: LiveTask = { task, status: "failed", retries: 3, error: "error" };
    const waiting: LiveTask = { task, status: "awaitingRetry", retries: 0, error: "error", nextAttempt: "2026-12-01T09:00:10.000Z" };

    expect(next(_running(claimed(task)), { type: "sessionFinished" }, LIMITS)).toBeNull();
    expect(next(failed, { type: "failureReported" }, LIMITS)).toBeNull();
    for (const liveTask of [claimed(task), _running(claimed(task)), waiting, failed]) {
      expect(next(liveTask, { type: "taskTaken" }, LIMITS)).toBeNull();
    }
  });

  test("an event that is not valid in a status fails, and the error names the status and the valid events", () => {
    expect(() => next(claimed(_makeTask()), { type: "sessionFinished" }, LIMITS)).toThrow(
      "the live task FAC-1 has the status 'claimed', and the event 'sessionFinished' is not valid in this status. " +
        "The valid events are: launched, launchFailed, taskTaken.",
    );
  });
});

function _makeTask(): Task {
  return { id: "FAC-1", desc: "Create hello.txt", status: "inProgress", owner: { ownerName: "demo" }, dependsOn: [], updates: [] };
}

function _next(liveTask: LiveTask, event: LiveTaskEvent): LiveTask {
  const after = next(liveTask, event, LIMITS);
  if (after === null) throw new Error(`the event '${event.type}' ended the live task`);
  return after;
}

function _running(liveTask: LiveTask): LiveTask {
  return _next(liveTask, { type: "launched" });
}
