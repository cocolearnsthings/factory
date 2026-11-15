import { afterEach, describe, expect, test } from "bun:test";
import { until } from "../../tests/support/wait.ts";
import { makeRig, type Rig, type RigOptions } from "../orchestrator/test-programs/rig.ts";
import { createProjectServer } from "./project-server.ts";
import type { ProjectServer } from "./types.ts";

let openRig: Rig | undefined;
afterEach(async () => {
  await openRig?.project.close();
  openRig = undefined;
});

describe("the project commands", () => {
  test("startProject starts the polling loop with the config of the project, and stopProject stops it", async () => {
    const { rig, server } = await _makeServer({ name: "server-start-stop", tasks: ["FAC-1"], script: { plan: () => "hang" } });

    await server.startProject();
    expect(rig.orchestrator.state).toBe("running");
    const created = await rig.tracker.createTask("Create bye.txt", true, []);
    await until(() => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf(created.id) === "running", _limit("each task is running"));

    await server.stopProject();
    expect(rig.orchestrator.state).toBe("stopped");
    expect(rig.taskDriver.sessions.size).toBe(0);
    expect(await rig.statusOf("FAC-1")).toBe("inProgress");
    rig.project.pass();
  });

  test("pauseProject starts no session, and resumeProject starts each task that waited", async () => {
    const { rig, server } = await _makeServer({ name: "server-pause-resume", tasks: [], script: { plan: () => "hang" } });
    await server.startProject();

    await server.pauseProject();
    expect(rig.orchestrator.state).toBe("paused");
    const created = await rig.tracker.createTask("Create bye.txt", true, []);
    await rig.orchestrator.beat();
    expect(rig.liveStatusOf(created.id)).toBeUndefined();

    await server.resumeProject();
    expect(rig.orchestrator.state).toBe("running");
    await until(() => rig.liveStatusOf(created.id) === "running", _limit("the task is running"));
    rig.project.pass();
  });

  test("getLoopState gives `stopped` before the start, and the state after each command", async () => {
    const { rig, server } = await _makeServer({ name: "server-loop-state", tasks: [] });

    const states = [await server.getLoopState()];
    for (const command of [server.startProject, server.pauseProject, server.resumeProject, server.stopProject]) {
      await command();
      states.push(await server.getLoopState());
    }

    expect(states).toEqual(["stopped", "running", "paused", "running", "stopped"]);
    rig.project.pass();
  });
});

describe("listTasks", () => {
  test("gives each task of the tracker, with the live part, the blocked reason, the session, and the workspace", async () => {
    const { rig, server } = await _makeServer({
      name: "server-list-tasks",
      tasks: ["FAC-1", "FAC-2", "FAC-3"],
      config: { slots: 1 },
      script: { plan: () => "hang" },
    });
    rig.move("FAC-3", "backlog");
    await server.startProject();
    await until(async () => (await server.listTasks()).some(({ session }) => session?.turns === 1), _limit("the session of FAC-1 had one turn"));

    expect(await server.listTasks()).toEqual<unknown>([
      { task: expect.objectContaining({ id: "FAC-3", status: "backlog" }) },
      { task: expect.objectContaining({ id: "FAC-2", status: "ready" }), blockedReason: "dependsOn" },
      {
        task: expect.objectContaining({ id: "FAC-1", status: "inProgress", owner: { ownerName: "server-list-tasks" } }),
        live: { status: "running", retries: 0 },
        session: {
          sessionId: rig.taskDriver.sessions.get("FAC-1")?.sessionId,
          harness: "claude",
          model: "haiku",
          turns: 1,
          tokensIn: 10,
          tokensOut: 5,
          lastEvent: "turnCompleted",
        },
        workspace: { type: "worktree", key: "FAC-1" },
      },
    ]);
    rig.project.pass();
  });

  test("on a stopped project gives each task with no live part", async () => {
    const { rig, server } = await _makeServer({ name: "server-list-stopped", tasks: ["FAC-1", "FAC-3"], script: { plan: () => "hang" } });
    expect((await server.listTasks()).map(({ task, ...live }) => [task.id, task.status, live])).toEqual([
      ["FAC-1", "ready", {}],
      ["FAC-3", "ready", {}],
    ]);

    await server.startProject();
    await until(() => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf("FAC-3") === "running", _limit("each task is running"));
    await server.stopProject();

    const infos = await server.listTasks();
    expect(infos.map(({ task, live, workspace, blockedReason }) => [task.id, task.status, live, workspace, blockedReason])).toEqual([
      ["FAC-1", "inProgress", undefined, undefined, undefined],
      ["FAC-3", "inProgress", undefined, undefined, undefined],
    ]);
    rig.project.pass();
  });
});

describe("the feeds", () => {
  test("getTaskFeed gives the stored events of a finished task and then each new event", async () => {
    const { rig, server } = await _makeServer({ name: "server-task-feed", tasks: ["FAC-1"] });
    await server.startProject();
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));
    const abort = new AbortController();
    const feed = server.getTaskFeed("FAC-1", { signal: abort.signal })[Symbol.asyncIterator]();

    const stored = await _take(feed, 4);
    expect(stored.map((event) => event.type)).toEqual(["agentStarted", "turnStarted", "turnCompleted", "agentFinished"]);

    await rig.tracker.updateTask("FAC-1", "ready", undefined, null);
    const next = await _take(feed, 4);
    expect(next.map((event) => event.type)).toEqual(["agentStarted", "turnStarted", "turnCompleted", "agentFinished"]);
    expect(next[0]?.sessionId).not.toBe(stored[0]?.sessionId);

    abort.abort();
    expect(await feed.next()).toEqual({ done: true, value: undefined });
    rig.project.pass();
  });

  test("getTaskFeed with `afterEventId` starts after that event", async () => {
    const { rig, server } = await _makeServer({ name: "server-task-feed-after", tasks: ["FAC-1"] });
    await server.startProject();
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));
    const stored = await rig.sessionEvents("FAC-1");
    const abort = new AbortController();

    const feed = server.getTaskFeed("FAC-1", { afterEventId: stored[1]?.eventId, signal: abort.signal })[Symbol.asyncIterator]();

    expect(await _take(feed, 2)).toEqual(stored.slice(2));
    abort.abort();
    rig.project.pass();
  });

  test("getFactoryFeed gives the stored events of the factory and then each new event, and `afterEventId` starts after an event", async () => {
    const { rig, server } = await _makeServer({ name: "server-factory-feed", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();
    await until(() => rig.liveStatusOf("FAC-1") === "running", _limit("the task FAC-1 is running"));
    const abort = new AbortController();
    const feed = server.getFactoryFeed({ signal: abort.signal })[Symbol.asyncIterator]();

    const stored = await _take(feed, 4);
    expect(stored.map((event) => [event.kind, "action" in event ? event.action : event.emitted])).toEqual([
      ["orchestrator", "started"],
      ["task", [{ status: "claimed", taskId: "FAC-1" }]],
      ["agent", "started"],
      ["task", [{ status: "running", taskId: "FAC-1" }]],
    ]);

    await server.pauseProject();
    expect(await _take(feed, 1)).toEqual([expect.objectContaining({ kind: "orchestrator", action: "paused" })]);

    const later = server.getFactoryFeed({ afterEventId: stored[2]?.eventId, signal: abort.signal })[Symbol.asyncIterator]();
    expect((await _take(later, 2)).map((event) => event.kind)).toEqual(["task", "orchestrator"]);
    abort.abort();
    rig.project.pass();
  });

  test("a feed ends when its signal aborts", async () => {
    const { rig, server } = await _makeServer({ name: "server-feed-abort", tasks: [] });
    await server.startProject();
    const abort = new AbortController();
    const kinds: string[] = [];
    const read = (async () => {
      for await (const event of server.getFactoryFeed({ signal: abort.signal })) kinds.push(event.kind);
    })();
    await until(() => kinds.length === 1, _limit("the feed gave the stored event"));

    abort.abort();
    await read;

    expect(kinds).toEqual(["orchestrator"]);
    rig.project.pass();
  });
});

async function _makeServer(options: RigOptions): Promise<{ rig: Rig; server: ProjectServer }> {
  const rig = await makeRig(options);
  openRig = rig;
  const { orchestrator, taskDriver, store, config } = rig;
  return { rig, server: createProjectServer({ orchestrator, taskDriver, store, config }) };
}

function _limit(what: string): { ms: number; what: string } {
  return { ms: 10_000, what };
}

async function _take<Event>(feed: AsyncIterator<Event>, count: number): Promise<Event[]> {
  const events: Event[] = [];
  while (events.length < count) {
    const next = await feed.next();
    if (next.done) throw new Error(`the feed ended after ${events.length} event(s). The test waits for ${count}.`);
    events.push(next.value);
  }
  return events;
}
