import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../tests/support/wait.ts";
import { makeRig, type Rig, type RigOptions } from "../orchestrator/test-programs/rig.ts";
import type { EventDto, SessionEventDto } from "../storage/dto.ts";
import { ClientError, connectProject } from "./client.ts";
import { Secret, writeEndpoint } from "./endpoint.ts";
import { serveProject } from "./http.ts";
import { createProjectServer } from "./project-server.ts";
import type { ProjectServer } from "./types.ts";

let openRig: Rig | undefined;
afterEach(async () => {
  await openRig?.project.close();
  openRig = undefined;
});

describe("a client of a factory process that runs", () => {
  test("each of the four commands changes the polling loop of the factory process", async () => {
    const { rig, client } = await _serve({ name: "client-commands", tasks: [] });

    const states: string[] = [];
    for (const command of [client.startProject, client.pauseProject, client.resumeProject, client.stopProject]) {
      expect(await command()).toBeUndefined();
      states.push(rig.orchestrator.state);
    }

    expect(states).toEqual(["running", "paused", "running", "stopped"]);
    rig.project.pass();
  });

  test("`getLoopState` gives the state of the polling loop of the factory process after each command", async () => {
    const { rig, client } = await _serve({ name: "client-loop-state", tasks: [] });

    const states = [await client.getLoopState()];
    for (const command of [client.startProject, client.pauseProject, client.resumeProject, client.stopProject]) {
      await command();
      states.push(await client.getLoopState());
    }

    expect(states).toEqual(["stopped", "running", "paused", "running", "stopped"]);
    rig.project.pass();
  });

  test("`listTasks` gives the `TaskInfo` list of the method in the factory process", async () => {
    const { rig, server, client } = await _serve({ name: "client-tasks", tasks: ["FAC-1", "FAC-2"], script: { plan: () => "hang" } });
    await client.startProject();
    await until(async () => (await server.listTasks()).some(({ session }) => session?.turns === 1), _limit("the session of FAC-1 had one turn"));

    const infos = await client.listTasks();

    expect(infos).toEqual(JSON.parse(JSON.stringify(await server.listTasks())));
    const summary = infos.map(({ task, live, blockedReason, workspace }) => [task.id, live?.status, blockedReason, workspace?.key]);
    expect(summary.sort()).toEqual([
      ["FAC-1", "running", undefined, "FAC-1"],
      ["FAC-2", undefined, "dependsOn", undefined],
    ]);
    rig.project.pass();
  });

  test("the factory feed gives each stored event, and then each new event", async () => {
    const { rig, client } = await _serve({ name: "client-factory-feed", tasks: [] });
    await client.startProject();
    await client.pauseProject();

    const reader = _read(rig, (signal) => client.getFactoryFeed({ signal }));
    await until(() => reader.events.length === 2, _limit("the client has the two stored events"));
    await client.resumeProject();
    await until(() => reader.events.length === 3, _limit("the client has the new event"));
    await reader.stop();

    expect(reader.events.map((event) => "action" in event && event.action)).toEqual(["started", "paused", "resumed"]);
    expect(reader.events).toEqual(await rig.factoryEvents());
    rig.project.pass();
  });

  test("the task feed gives each stored event of the task, also for a task id with characters that a URL uses", async () => {
    const { rig, client } = await _serve({ name: "client-task-feed", tasks: ["FAC-1"] });
    await client.startProject();
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));
    const taskId = "a task/with?each#mark%2F";
    const event: SessionEventDto = {
      factoryId: "client-task-feed",
      eventId: "event-1",
      currentTime: "2026-12-01T09:00:00.000Z",
      kind: "session",
      taskId,
      sessionId: "session-1",
      type: "turnStarted",
    };
    await rig.store.append(event);

    const ofTask = _read(rig, (signal) => client.getTaskFeed("FAC-1", { signal }));
    const ofOther = _read(rig, (signal) => client.getTaskFeed(taskId, { signal }));
    await until(() => ofTask.events.length === 4 && ofOther.events.length === 1, _limit("the client has the events of the two tasks"));
    await ofTask.stop();
    await ofOther.stop();

    expect(ofTask.events.map((stored) => stored.type)).toEqual(["agentStarted", "turnStarted", "turnCompleted", "agentFinished"]);
    expect(ofTask.events).toEqual(await rig.sessionEvents("FAC-1"));
    expect(ofOther.events).toEqual([event]);
    rig.project.pass();
  });

  test("a feed with `afterEventId` starts after that event", async () => {
    const { rig, client } = await _serve({ name: "client-feed-after", tasks: ["FAC-1"] });
    await client.startProject();
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));
    const storedOfTask = await rig.sessionEvents("FAC-1");
    const storedOfFactory = await rig.factoryEvents();

    const ofTask = _read(rig, (signal) => client.getTaskFeed("FAC-1", { signal, afterEventId: storedOfTask[1]?.eventId }));
    const ofFactory = _read(rig, (signal) => client.getFactoryFeed({ signal, afterEventId: storedOfFactory[0]?.eventId }));
    await until(
      () => ofTask.events.length === 2 && ofFactory.events.length === storedOfFactory.length - 1,
      _limit("the client has the later events of the two feeds"),
    );
    await ofTask.stop();
    await ofFactory.stop();

    expect(ofTask.events).toEqual(storedOfTask.slice(2));
    expect(ofFactory.events).toEqual(storedOfFactory.slice(1));
    rig.project.pass();
  });

  test("an error of a method in the factory process is a ClientError with the message of that error", async () => {
    const { rig, server, client } = await _serve({ name: "client-method-error", tasks: [] });
    const inProcess = (await server.pauseProject().catch((error: unknown) => error)) as Error;

    const failure = await client.pauseProject().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClientError);
    expect((failure as ClientError).message).toBe(inProcess.message);
    expect(inProcess.message).toBe("cannot pause the polling loop: the loop is stopped. Call `start` first.");
    rig.project.pass();
  });

  test("a feed with an `afterEventId` that the store does not hold fails with a ClientError that has the message of the store", async () => {
    const { rig, stateDir, client } = await _serve({ name: "client-feed-unknown", tasks: [] });
    await client.startProject();

    const reader = _read(rig, (signal) => client.getFactoryFeed({ signal, afterEventId: "no-such-event" }));
    const failure = await reader.done.catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClientError);
    expect((failure as ClientError).message).toBe(`${join(stateDir, "events.jsonl")} holds no event with the eventId 'no-such-event'`);
    expect(reader.events).toEqual([]);
    rig.project.pass();
  });

  test.each(["", ".", ".."])("`getTaskFeed` refuses the task id %j, which a URL cannot hold as one part of a path", async (taskId) => {
    const { rig, client } = await _serve({ name: "client-task-id", tasks: [] });

    const reader = _read(rig, (signal) => client.getTaskFeed(taskId, { signal }));
    const failure = await reader.done.catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClientError);
    expect((failure as ClientError).message).toBe(`\`${taskId}\` is not a task id.`);
    rig.project.pass();
  });
});

describe("a client with no factory process", () => {
  test("`connectProject` opens no connection, and each method fails with a ClientError that names the state directory and the command to start", async () => {
    const rig = await _makeRig({ name: "client-no-process", tasks: [] });
    const { stateDir } = rig.config;

    const client = connectProject(stateDir);
    const calls: [string, Promise<unknown>][] = [
      ["startProject", client.startProject()],
      ["stopProject", client.stopProject()],
      ["pauseProject", client.pauseProject()],
      ["resumeProject", client.resumeProject()],
      ["getLoopState", client.getLoopState()],
      ["listTasks", client.listTasks()],
      ["getTaskFeed", _read(rig, (signal) => client.getTaskFeed("FAC-1", { signal })).done],
      ["getFactoryFeed", _read(rig, (signal) => client.getFactoryFeed({ signal })).done],
    ];

    for (const [method, call] of calls) {
      const failure = await call.catch((error: unknown) => error);
      expect(failure, method).toBeInstanceOf(ClientError);
      expect((failure as ClientError).message, method).toBe(
        `no factory process runs for this project (state directory ${stateDir}). Start it with \`factory run\`.`,
      );
    }
    rig.project.pass();
  });

  test("an endpoint.json of a process that is gone is no factory process", async () => {
    const rig = await _makeRig({ name: "client-gone-process", tasks: [] });
    const { stateDir } = rig.config;
    const gone = Bun.spawn([process.execPath, "-e", ""], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    await gone.exited;
    writeEndpoint(stateDir, { url: "http://127.0.0.1:1", token: new Secret("a-token-of-the-test"), pid: gone.pid });

    const failure = await connectProject(stateDir)
      .listTasks()
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClientError);
    expect((failure as ClientError).message).toStartWith("no factory process runs for this project");
    rig.project.pass();
  });

  test("an endpoint.json that is not an endpoint is a ClientError that names the file", async () => {
    const rig = await _makeRig({ name: "client-bad-endpoint", tasks: [] });
    const { stateDir } = rig.config;
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "endpoint.json"), '{"url":"http://127.0.0.1:1"}');

    const failure = await connectProject(stateDir)
      .listTasks()
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClientError);
    expect((failure as ClientError).message).toContain(join(stateDir, "endpoint.json"));
    rig.project.pass();
  });

  test("a feed fails with a ClientError when the factory process stops", async () => {
    const { rig, stateDir, client, listener } = await _serve({ name: "client-feed-stop", tasks: [] });
    await client.startProject();
    const reader = _read(rig, (signal) => client.getFactoryFeed({ signal }));
    await until(() => reader.events.length === 1, _limit("the client has the stored event"));

    await listener.close();
    const failure = await reader.done.catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClientError);
    expect((failure as ClientError).message).toStartWith(`no factory process runs for this project (state directory ${stateDir}).`);
    expect(reader.events.length).toBe(1);
    rig.project.pass();
  });
});

describe("a client of a factory process that starts again", () => {
  test("a client that exists finds the new address and the new token", async () => {
    const { rig, server, stateDir, client, listener } = await _serve({ name: "client-new-endpoint", tasks: ["FAC-1"] });
    expect((await client.listTasks()).length).toBe(1);
    await listener.close();

    const second = await _listen(rig, server);

    expect(second.url).not.toBe(listener.url);
    expect((await client.listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);
    await client.startProject();
    expect(rig.orchestrator.state).toBe("running");
    expect(stateDir).toBe(rig.config.stateDir);
    rig.project.pass();
  });

  test("a feed whose listener closes continues at the new listener, and gives each event one time, in order", async () => {
    const { rig, server, client, listener } = await _serve({ name: "client-feed-continues", tasks: [] });
    await server.startProject();
    await server.pauseProject();
    const reader = _read(rig, (signal) => client.getFactoryFeed({ signal }));
    await until(() => reader.events.length === 2, _limit("the client has the two stored events"));

    await _listen(rig, server);
    await listener.close();
    await server.resumeProject();
    await server.pauseProject();
    await until(() => reader.events.length === 4, _limit("the client has the events that came after the first listener closed"));
    await server.resumeProject();
    await until(() => reader.events.length === 5, _limit("the client has the event that came after it connected again"));
    await reader.stop();

    expect(reader.events.map((event) => "action" in event && event.action)).toEqual(["started", "paused", "resumed", "paused", "resumed"]);
    expect(reader.events).toEqual(await rig.factoryEvents());
    rig.project.pass();
  });
});

async function _makeRig(options: RigOptions): Promise<Rig> {
  const rig = await makeRig(options);
  openRig = rig;
  return rig;
}

async function _serve(options: RigOptions) {
  const rig = await _makeRig(options);
  const { orchestrator, taskDriver, store, config } = rig;
  const server = createProjectServer({ orchestrator, taskDriver, store, config });
  const listener = await _listen(rig, server);
  return { rig, server, stateDir: config.stateDir, listener, client: connectProject(config.stateDir) };
}

async function _listen(rig: Rig, server: ProjectServer): Promise<{ url: string; close(): Promise<void> }> {
  const listener = await serveProject(server, { stateDir: rig.config.stateDir, logger: rig.logger });
  rig.project.onClose(() => listener.close());
  return listener;
}

function _read<Event extends EventDto>(rig: Rig, open: (signal: AbortSignal) => AsyncIterable<Event>) {
  const abort = new AbortController();
  const events: Event[] = [];
  const done = _handledLater(
    (async () => {
      for await (const event of open(abort.signal)) events.push(event);
    })(),
  );
  const stop = async (): Promise<void> => {
    abort.abort();
    await done.catch(() => {});
  };
  rig.project.onClose(stop);
  return { events, done, stop };
}

function _handledLater<Value>(promise: Promise<Value>): Promise<Value> {
  promise.catch(() => {});
  return promise;
}

function _limit(what: string): { ms: number; what: string } {
  return { ms: 10_000, what };
}
