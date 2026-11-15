import type { Config } from "../config/types.ts";
import type { Orchestrator, TaskDriver } from "../orchestrator/types.ts";
import type { TaskHistoryStore } from "../storage/store.ts";
import type { ProjectServer } from "./types.ts";

export function createProjectServer(deps: {
  orchestrator: Orchestrator;
  taskDriver: TaskDriver;
  store: TaskHistoryStore;
  config: Config;
}): ProjectServer {
  const { orchestrator, taskDriver, store, config } = deps;
  return {
    startProject: () => orchestrator.start(config),
    stopProject: () => orchestrator.stop(),
    pauseProject: () => orchestrator.pause(),
    resumeProject: () => orchestrator.resume(),
    getLoopState: async () => orchestrator.state,
    listTasks: () => taskDriver.listTasks(),
    getTaskFeed: (taskId, options) => store.readTask(taskId, { follow: true, afterEventId: options?.afterEventId, signal: options?.signal }),
    getFactoryFeed: (options) => store.readFactory({ follow: true, afterEventId: options?.afterEventId, signal: options?.signal }),
  };
}
