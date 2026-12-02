import { join } from "node:path";
import { makeFakeAgentRuntime, type FakeAgentRuntime, type FixtureScript } from "../../../tests/fixtures/fake-agent-runtime.ts";
import { type FactoryYamlKey, makeProject, type Project } from "../../../tests/support/project.ts";
import { editTask } from "../../../tests/support/tasks.ts";
import { startTrackerToolServer } from "../../agent-tools/index.ts";
import { loadConfig } from "../../config/load.ts";
import type { Config } from "../../config/types.ts";
import { EVENTS } from "../../logger/events.ts";
import { type EmittedRecord, memoryLogger } from "../../logger/index.ts";
import type { FactoryEventDto, SessionEventDto } from "../../storage/dto.ts";
import { createFileStore } from "../../storage/file-store.ts";
import type { TaskHistoryStore } from "../../storage/store.ts";
import { createFileTracker } from "../../tracker/obsidian/index.ts";
import type { Status, TrackerClient } from "../../tracker/types.ts";
import { createOrchestrator } from "../orchestrator.ts";
import { createTaskDriver } from "../task-driver.ts";
import type { LiveStatus, Orchestrator, TaskDriver, TaskInfo } from "../types.ts";

export async function makeRig(options: RigOptions): Promise<Rig> {
  const project = await makeProject({
    name: options.name,
    tasks: options.tasks,
    config: { pollIntervalMs: 20, retryDelayMs: 20, ...options.config },
  });
  for (const [file, text] of Object.entries(options.files ?? {})) await Bun.write(join(project.projectDir, file), text);
  const config = await loadConfig(project.projectDir, project.env);
  const logger = memoryLogger();
  const tracker = createFileTracker(config.tracker, logger);
  const store = createFileStore(config.stateDir);
  const fixture = makeFakeAgentRuntime({ ...options.script, root: join(project.root, "fixture-workspaces") });
  const trackerTools = options.trackerTools === "real" ? await startTrackerToolServer(tracker, logger) : null;
  const runtime = trackerTools === null ? fixture.runtime : { ...fixture.runtime, trackerTools };
  const taskDriver = createTaskDriver({ config, tracker, runtime, store, logger });
  const orchestrator = createOrchestrator({ taskDriver, store, logger });
  project.onClose(async () => {
    await orchestrator.stop();
    await taskDriver.shutdown();
    await trackerTools?.stop();
  });

  const taskInfo = async (id: string): Promise<TaskInfo> => {
    const infos = await taskDriver.listTasks();
    const info = infos.find(({ task }) => task.id === id);
    if (info === undefined) throw new Error(`the tracker has no task ${id}. It has: ${infos.map(({ task }) => task.id).join(", ")}`);
    return info;
  };
  return {
    project,
    config,
    tracker,
    store,
    logger,
    warnings: () => logger.records.filter(({ event }) => EVENTS[event].level === "warn" || EVENTS[event].level === "error"),
    fixture,
    taskDriver,
    orchestrator,
    taskInfo,
    statusOf: async (id) => (await taskInfo(id)).task.status,
    liveStatusOf: (id) => taskDriver.liveTasks.get(id)?.status,
    move: (id, status) => editTask(project, id, (text) => text.replace(/^status: .*$/m, `status: ${status}`)),
    opsOf: (key) => fixture.calls.filter((call) => call.key === key).map((call) => call.op),
    async factoryEvents() {
      const events: FactoryEventDto[] = [];
      for await (const event of store.readFactory({ follow: false })) events.push(event);
      return events;
    },
    async sessionEvents(taskId) {
      const events: SessionEventDto[] = [];
      for await (const event of store.readTask(taskId, { follow: false })) events.push(event);
      return events;
    },
  };
}

export interface RigOptions {
  name: string;
  tasks: readonly string[];
  config?: Readonly<Partial<Record<FactoryYamlKey, unknown>>>;
  files?: Readonly<Record<string, string>>;
  script?: Pick<FixtureScript, "plan" | "events">;
  trackerTools?: "real";
}

export interface Rig {
  project: Project;
  config: Config;
  tracker: TrackerClient;
  store: TaskHistoryStore;
  logger: ReturnType<typeof memoryLogger>;
  /** Each record with the level `warn` or `error`, in the sequence of the calls. */
  warnings(): EmittedRecord[];
  fixture: FakeAgentRuntime;
  taskDriver: TaskDriver;
  orchestrator: Orchestrator;
  taskInfo(id: string): Promise<TaskInfo>;
  statusOf(id: string): Promise<Status>;
  liveStatusOf(id: string): LiveStatus | undefined;
  move(id: string, status: Status): void;
  opsOf(key: string): string[];
  factoryEvents(): Promise<FactoryEventDto[]>;
  sessionEvents(taskId: string): Promise<SessionEventDto[]>;
}
