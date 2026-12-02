import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { makeFakeAgentRuntime } from "../../tests/fixtures/fake-agent-runtime.ts";
import { makeProject, type Project } from "../../tests/support/project.ts";
import { until } from "../../tests/support/wait.ts";
import { createWorktreeEnvironment } from "../agent-runner/workspace/worktree.ts";
import { loadConfig } from "../config/load.ts";
import { nullLogger } from "../logger/index.ts";
import { createOrchestrator } from "../orchestrator/orchestrator.ts";
import { createTaskDriver } from "../orchestrator/task-driver.ts";
import type { FactoryEventDto } from "../storage/dto.ts";
import { createFileStore } from "../storage/file-store.ts";
import { createFileTracker } from "../tracker/obsidian/index.ts";
import { connectProject } from "./client.ts";
import { serveProject } from "./http.ts";
import { createProjectServer } from "./project-server.ts";
import type { TaskInfo } from "./types.ts";

const TASK_COUNT = 30;
const SLOTS = 3;
const CLIENTS = 4;

let project: Project | undefined;
afterEach(async () => {
  await project?.close();
  project = undefined;
});

test(
  `with ${TASK_COUNT} ready tasks, ${SLOTS} slots, and pause and resume in a loop from ${CLIENTS} clients at the same time, ` +
    "each task ends done after one session, no launch fails, and a feed that connects again and again gives each event one time",
  async () => {
    const factory = await _makeFactory("server-load");
    const taskIds: string[] = [];
    for (let number = 1; number <= TASK_COUNT; number += 1) {
      taskIds.push((await factory.tracker.createTask(`Load task ${number}. Create \`hello.txt\`.`, true, [])).id);
    }
    const feed = _followFactoryFeed(factory.stateDir);
    await connectProject(factory.stateDir).startProject();

    let allDone = false;
    const refused: string[] = [];
    const clients = Array.from({ length: CLIENTS }, async (_, number) => {
      const client = connectProject(factory.stateDir);
      const commands = [
        ["pause", client.pauseProject],
        ["resume", client.resumeProject],
      ] as const;
      for (let step = number; !allDone; step += 1) {
        const [name, command] = commands[step % 2] ?? commands[0];
        await command().catch((error: unknown) => refused.push(`client ${number}, ${name}: ${String(error)}`));
      }
    });
    const finished = new Set<string>();
    try {
      await until(
        async () => {
          const infos = await factory.server.listTasks();
          const notDone = infos.filter(({ task }) => task.status !== "done");
          _finishSessionsWhenEachSlotWaits(factory, notDone, finished);
          return notDone.length === 0;
        },
        { ms: 120_000, what: `each of the ${TASK_COUNT} tasks has the status done` },
      );
    } finally {
      allDone = true;
      await Promise.all(clients);
    }
    expect(refused).toEqual([]);

    const stored = await factory.factoryEvents();
    const agentEvents = stored.filter((event) => event.kind === "agent");
    const countOf = (action: string, taskId: string): number =>
      agentEvents.filter((event) => event.action === action && event.taskId === taskId).length;
    for (const taskId of taskIds) {
      expect([taskId, countOf("started", taskId), countOf("finished", taskId), factory.launchesOf(taskId)]).toEqual([taskId, 1, 1, 1]);
    }
    expect(agentEvents.map((event) => event.action).filter((action) => action === "errored")).toEqual([]);
    const retries = stored.flatMap((event) => (event.kind === "task" ? event.emitted : [])).filter(({ status }) => status === "awaitingRetry");
    expect(retries).toEqual([]);
    expect(_mostSessionsAtOneTime(stored)).toBe(SLOTS);
    expect(stored.filter((event) => event.kind === "orchestrator" && event.action === "paused").length).toBeGreaterThan(2);

    const followed = await feed.upTo(stored.at(-1)?.eventId);
    expect(followed.connections).toBeGreaterThan(10);
    expect(followed.events.map((event) => event.eventId)).toEqual(stored.map((event) => event.eventId));
    expect(followed.events).toEqual(stored);
    factory.project.pass();
  },
  180_000,
);

async function _makeFactory(name: string) {
  const made = await makeProject({ name, tasks: [], config: { slots: SLOTS, pollIntervalMs: 20, retryDelayMs: 20 } });
  project = made;
  const config = await loadConfig(made.projectDir, made.env);
  const tracker = createFileTracker(config.tracker, nullLogger);
  const store = createFileStore(config.stateDir);
  const fixture = makeFakeAgentRuntime({ root: join(made.root, "fixture-workspaces"), plan: () => "hang" });
  const environment = createWorktreeEnvironment({ env: made.env, logger: nullLogger });
  await environment.setup({ workspace: config.workspace, harness: config.harness, agent: config.agent });
  const taskDriver = createTaskDriver({ config, tracker, runtime: { ...fixture.runtime, environment }, store, logger: nullLogger });
  const orchestrator = createOrchestrator({ taskDriver, store, logger: nullLogger });
  const server = createProjectServer({ orchestrator, taskDriver, store, config });
  made.onClose(async () => {
    await orchestrator.stop();
    await taskDriver.shutdown();
  });
  const listener = await serveProject(server, { stateDir: config.stateDir, logger: nullLogger });
  made.onClose(() => listener.close());

  return {
    project: made,
    stateDir: config.stateDir,
    tracker,
    server,
    finishSession: (taskId: string): void => fixture.finish(taskId),
    launchesOf: (taskId: string): number => fixture.calls.filter((call) => call.op === "launch" && call.key === taskId).length,
    async factoryEvents(): Promise<FactoryEventDto[]> {
      const events: FactoryEventDto[] = [];
      for await (const event of store.readFactory({ follow: false })) events.push(event);
      return events;
    },
  };
}

function _finishSessionsWhenEachSlotWaits(factory: Awaited<ReturnType<typeof _makeFactory>>, notDone: TaskInfo[], finished: Set<string>): void {
  const waiting = notDone.filter(({ task, live, session }) => live?.status === "running" && session?.turns === 1 && !finished.has(task.id));
  const eachSlotWaits = waiting.length === Math.min(SLOTS, notDone.length);
  if (!eachSlotWaits) return;
  for (const { task } of waiting) {
    factory.finishSession(task.id);
    finished.add(task.id);
  }
}

function _followFactoryFeed(stateDir: string): { upTo(eventId: string | undefined): Promise<{ events: FactoryEventDto[]; connections: number }> } {
  const eventsOfConnection = 5;
  const client = connectProject(stateDir);
  const events: FactoryEventDto[] = [];
  let connections = 0;
  let target: string | undefined;
  let connection = new AbortController();
  const hasTarget = (): boolean => target !== undefined && events.some((event) => event.eventId === target);

  const reader = (async () => {
    while (!hasTarget()) {
      connection = new AbortController();
      connections += 1;
      let read = 0;
      for await (const event of client.getFactoryFeed({ afterEventId: events.at(-1)?.eventId, signal: connection.signal })) {
        events.push(event);
        read += 1;
        if (read === eventsOfConnection || hasTarget()) break;
      }
    }
  })();
  _handledLater(reader);

  return {
    async upTo(eventId) {
      if (eventId === undefined) throw new Error("the store has no event, so the feed has no last event to read up to");
      target = eventId;
      connection.abort();
      await reader;
      return { events, connections };
    },
  };
}

function _handledLater<Value>(promise: Promise<Value>): Promise<Value> {
  promise.catch(() => {});
  return promise;
}

function _mostSessionsAtOneTime(events: FactoryEventDto[]): number {
  let open = 0;
  let most = 0;
  for (const event of events) {
    if (event.kind !== "agent") continue;
    open += event.action === "started" ? 1 : -1;
    most = Math.max(most, open);
  }
  return most;
}
