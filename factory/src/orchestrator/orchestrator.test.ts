import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../tests/support/wait.ts";
import { makeRig, type Rig, type RigOptions } from "./test-programs/rig.ts";

let openRig: Rig | undefined;
afterEach(async () => {
  mock.restore();
  await openRig?.project.close();
  openRig = undefined;
});

describe("the polling loop", () => {
  test("runs a beat at each `pollIntervalMs`", async () => {
    const rig = await _makeRig({ name: "loop-interval", tasks: [], script: { plan: () => "hang" } });

    await rig.orchestrator.start(rig.config);
    const first = await rig.tracker.createTask("Create hello.txt", true, []);
    await until(() => rig.liveStatusOf(first.id) === "running", _limit("a beat of the timer starts the first task"));
    const second = await rig.tracker.createTask("Create bye.txt", true, []);
    await until(() => rig.liveStatusOf(second.id) === "running", _limit("a later beat of the timer starts the second task"));

    expect(rig.orchestrator.state).toBe("running");
    rig.project.pass();
  });

  test("start takes each inProgress task of the project and runs one beat before it returns", async () => {
    const rig = await _makeRig({ name: "loop-start", tasks: ["FAC-1", "FAC-3"], script: { plan: () => "hang" } });
    await rig.tracker.updateTask("FAC-1", "inProgress", undefined, { ownerName: rig.config.project });

    await rig.orchestrator.start(rig.config);

    expect([...rig.taskDriver.liveTasks.keys()]).toEqual(["FAC-1", "FAC-3"]);
    expect(await rig.statusOf("FAC-3")).toBe("inProgress");
    rig.project.pass();
  });

  test("one beat runs at a time, with the timer and with `beat` calls during a beat", async () => {
    const rig = await _makeRig({ name: "loop-one-beat", tasks: ["FAC-1"], config: { pollIntervalMs: 1 }, script: { plan: () => "hang" } });
    let open = 0;
    let mostOpen = 0;
    let passes = 0;
    const run = rig.taskDriver.run.bind(rig.taskDriver);
    spyOn(rig.taskDriver, "run").mockImplementation(async () => {
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      try {
        return await run();
      } finally {
        open -= 1;
        passes += 1;
      }
    });

    await rig.orchestrator.start(rig.config);
    const passesBefore = passes;
    await Promise.all([1, 2, 3, 4, 5].map(() => rig.orchestrator.beat()));
    expect(passes - passesBefore).toBeGreaterThanOrEqual(5);
    await until(() => passes >= 30, _limit("the timer ran 30 beats"));

    expect(mostOpen).toBe(1);
    rig.project.pass();
  });
});

describe("pause and resume", () => {
  test("pause starts no session: no first dispatch, no retry that is due. It stops no session.", async () => {
    const rig = await _makeRig({
      name: "loop-pause",
      tasks: ["FAC-1", "FAC-3"],
      config: { retryDelayMs: 500 },
      script: { plan: (key, attempt) => (key === "FAC-3" && attempt === 1 ? "failRun" : "hang") },
    });
    await rig.orchestrator.start(rig.config);
    await until(
      () => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf("FAC-3") === "awaitingRetry",
      _limit("the task FAC-1 is running and the task FAC-3 waits for a retry"),
    );

    await rig.orchestrator.pause();
    const nextAttempt = Date.parse(rig.taskDriver.liveTasks.get("FAC-3")?.nextAttempt ?? "");
    const created = await rig.tracker.createTask("Create bye.txt", true, []);
    await until(() => Date.now() > nextAttempt, _limit("the retry of the task FAC-3 is due"));
    await rig.orchestrator.beat();
    await rig.orchestrator.beat();

    expect(rig.orchestrator.state).toBe("paused");
    expect(rig.liveStatusOf("FAC-3")).toBe("awaitingRetry");
    expect(await rig.taskInfo(created.id)).toEqual({ task: expect.objectContaining({ status: "ready" }) });
    expect(rig.liveStatusOf("FAC-1")).toBe("running");
    expect(rig.opsOf("FAC-1")).not.toContain("cancel");

    await rig.orchestrator.resume();
    await until(
      () => rig.liveStatusOf("FAC-3") === "running" && rig.liveStatusOf(created.id) === "running",
      _limit("the retry and the new task run after the resume"),
    );
    rig.project.pass();
  });

  test("a session that ends during the pause still closes its task", async () => {
    const rig = await _makeRig({ name: "loop-pause-close", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await rig.orchestrator.start(rig.config);
    await until(() => rig.liveStatusOf("FAC-1") === "running", _limit("the task FAC-1 is running"));

    await rig.orchestrator.pause();
    rig.fixture.finish("FAC-1");
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));

    expect(rig.liveStatusOf("FAC-1")).toBeUndefined();
    expect(rig.opsOf("FAC-1")).toContain("teardown");
    rig.project.pass();
  });

  test("a human move during the pause still cancels the session of the task", async () => {
    const rig = await _makeRig({ name: "loop-pause-move", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await rig.orchestrator.start(rig.config);
    await until(() => rig.liveStatusOf("FAC-1") === "running", _limit("the task FAC-1 is running"));

    await rig.orchestrator.pause();
    rig.move("FAC-1", "backlog");
    await until(() => rig.liveStatusOf("FAC-1") === undefined, _limit("the task FAC-1 is not live"));

    expect(rig.opsOf("FAC-1").slice(5)).toEqual(["cancel", "close", "toolsClose"]);
    rig.project.pass();
  });

  test("a schedule entry that is due during the pause starts no session", async () => {
    const everyMs = 300;
    const rig = await _makeRig({
      name: "loop-pause-schedule",
      tasks: [],
      config: { schedule: [{ name: "documentation-clean-up", everyMs, promptFile: ".factory/documentation-clean-up.md" }] },
      files: { ".factory/documentation-clean-up.md": "Compare each document with the code.\n" },
    });
    const created = Date.now();
    await rig.orchestrator.start(rig.config);
    await rig.orchestrator.pause();
    expect(rig.fixture.calls).toEqual([]);

    await until(() => Date.now() - created > everyMs, _limit("the schedule entry is due"));
    await rig.orchestrator.beat();
    await rig.orchestrator.beat();
    expect(rig.fixture.calls).toEqual([]);

    await rig.orchestrator.resume();
    await until(() => rig.opsOf("schedule-documentation-clean-up").includes("start"), _limit("the scheduled job starts after the resume"));
    rig.project.pass();
  });
});

describe("stop", () => {
  test("stop cancels each session, and no timer starts a session after it", async () => {
    const rig = await _makeRig({ name: "loop-stop", tasks: ["FAC-1", "FAC-3"], script: { plan: () => "hang" } });
    await rig.orchestrator.start(rig.config);
    await until(
      () => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf("FAC-3") === "running",
      _limit("the tasks FAC-1 and FAC-3 are running"),
    );

    await rig.orchestrator.stop();

    expect(rig.orchestrator.state).toBe("stopped");
    for (const id of ["FAC-1", "FAC-3"]) expect(rig.opsOf(id).slice(5)).toEqual(["cancel", "close", "toolsClose"]);
    expect(rig.taskDriver.sessions.size).toBe(0);
    expect(await Promise.all(["FAC-1", "FAC-3"].map(rig.statusOf))).toEqual(["inProgress", "inProgress"]);

    const created = await rig.tracker.createTask("Create bye.txt", true, []);
    const calls = rig.fixture.calls.length;
    await _waitTheTimeOfBeats(rig, 10);
    expect(rig.fixture.calls).toHaveLength(calls);
    expect(await rig.statusOf(created.id)).toBe("ready");
    rig.project.pass();
  });

  test("stop with a `prepare` that does not end completes in a limited time", async () => {
    const rig = await _makeRig({ name: "loop-stop-hang-prepare", tasks: ["FAC-1"], script: { plan: () => "hangPrepare" } });
    await rig.orchestrator.start(rig.config);
    await until(() => rig.opsOf("FAC-1").includes("prepare"), _limit("the preparation of the workspace started"));

    let hasStopped = false;
    void rig.orchestrator.stop().then(() => {
      hasStopped = true;
    });
    await until(() => hasStopped, { ms: 2000, what: "stop completes while `prepare` does not end" });

    expect(rig.orchestrator.state).toBe("stopped");
    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(await rig.statusOf("FAC-1")).toBe("inProgress");
    rig.project.pass();
  });

  test("stop then start takes the stopped tasks again", async () => {
    const rig = await _makeRig({ name: "loop-stop-start", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await rig.orchestrator.start(rig.config);
    await until(() => rig.liveStatusOf("FAC-1") === "running", _limit("the task FAC-1 is running"));

    await rig.orchestrator.stop();
    await rig.orchestrator.start(rig.config);
    await until(() => rig.liveStatusOf("FAC-1") === "running", _limit("the task FAC-1 is running again"));

    expect(rig.opsOf("FAC-1").filter((op) => op === "prepare" || op === "start")).toEqual(["prepare", "start", "prepare", "start"]);
    const statuses = (await rig.factoryEvents()).flatMap((event) => (event.kind === "task" ? event.emitted.map(({ status }) => status) : []));
    expect(statuses).toEqual(["claimed", "running", "claimed", "running"]);
    expect(new Set((await rig.sessionEvents("FAC-1")).map((event) => event.sessionId)).size).toBe(2);
    rig.project.pass();
  });
});

describe("the events and the errors of the loop", () => {
  test("start, pause, resume, and stop each store one event, also when a caller calls each one two times", async () => {
    const rig = await _makeRig({ name: "loop-events", tasks: [] });

    const { orchestrator } = rig;
    const commands = [() => orchestrator.start(rig.config), () => orchestrator.pause(), () => orchestrator.resume(), () => orchestrator.stop()];
    for (const command of commands) await Promise.all([command(), command()]);

    expect(await rig.factoryEvents()).toEqual<unknown>(
      ["started", "paused", "resumed", "stopped"].map((action) => ({
        kind: "orchestrator",
        action,
        factoryId: "loop-events",
        eventId: expect.any(String),
        currentTime: expect.any(String),
      })),
    );
    expect(rig.logger.records.filter(({ event }) => event === "loop.changed")).toEqual(
      ["start", "pause", "resume", "stop"].map((action) => ({ event: "loop.changed", fields: { action } })),
    );
    rig.project.pass();
  });

  test("pause, resume, and beat of a stopped loop fail, and the error says to call `start`", async () => {
    const rig = await _makeRig({ name: "loop-stopped", tasks: [] });

    for (const command of ["pause", "resume", "beat"] as const) {
      await expect(rig.orchestrator[command]()).rejects.toThrow(
        `cannot ${command} the polling loop: the loop is stopped. Call \`start\` first.`,
      );
    }
    expect(await rig.factoryEvents()).toEqual([]);
    rig.project.pass();
  });

  test("start fails and the loop stays stopped when the tracker cannot give the inProgress tasks", async () => {
    _refuseRoot();
    const rig = await _makeRig({ name: "loop-start-fails", tasks: ["FAC-1"] });

    chmodSync(rig.project.trackerDir, 0o000);
    try {
      await expect(rig.orchestrator.start(rig.config)).rejects.toThrow(rig.project.trackerDir);
    } finally {
      chmodSync(rig.project.trackerDir, 0o755);
    }

    expect(rig.orchestrator.state).toBe("stopped");
    expect(await rig.factoryEvents()).toEqual([]);
    rig.project.pass();
  });

  test("a beat of the timer that fails gives a warning, and the next beat runs", async () => {
    _refuseRoot();
    const rig = await _makeRig({ name: "loop-beat-fails", tasks: [], script: { plan: () => "hang" } });
    await rig.orchestrator.start(rig.config);

    const allowWrites = _refuseWritesToTheEventsFile(rig);
    const created = await rig.tracker.createTask("Create hello.txt", true, []);
    try {
      await until(() => rig.warnings().some(({ event }) => event === "loop.beat.failed"), _limit("the orchestrator gives a warning"));
    } finally {
      allowWrites();
    }
    await until(() => rig.liveStatusOf(created.id) === "running", _limit("a later beat runs the task"));

    expect(rig.warnings().find(({ event }) => event === "loop.beat.failed")).toEqual({
      event: "loop.beat.failed",
      fields: { error: expect.stringContaining("events.jsonl") },
    });
    const beats = rig.logger.records.filter(({ event }) => event === "loop.beat");
    expect(beats).toContainEqual({ event: "loop.beat", fields: { state: "running", outcome: "failed", durationMs: expect.any(Number) } });
    expect(beats.at(-1)).toEqual({ event: "loop.beat", fields: { state: "running", outcome: "ok", durationMs: expect.any(Number) } });
    rig.project.pass();
  });
});

async function _makeRig(options: RigOptions): Promise<Rig> {
  openRig = await makeRig(options);
  return openRig;
}

function _limit(what: string): { ms: number; what: string } {
  return { ms: 10_000, what };
}

async function _waitTheTimeOfBeats(rig: Rig, beats: number): Promise<void> {
  const from = performance.now();
  await until(() => performance.now() - from > beats * rig.config.pollIntervalMs, _limit(`the time of ${beats} beats passed`));
}

function _refuseWritesToTheEventsFile(rig: Rig): () => void {
  const eventsFile = join(rig.config.stateDir, "events.jsonl");
  const readOnly = 0o400;
  const readAndWrite = 0o600;
  chmodSync(eventsFile, readOnly);
  return () => chmodSync(eventsFile, readAndWrite);
}

function _refuseRoot(): void {
  if (process.getuid?.() === 0) throw new Error("this test changes the permission of a file. Run it as a user that is not root.");
}
