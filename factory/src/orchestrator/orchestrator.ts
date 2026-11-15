import type { OrchestratorActionDto } from "../storage/dto.ts";
import type { TaskHistoryStore } from "../storage/store.ts";
import { orchestratorEventDto } from "./dto.ts";
import type { LoopState, Orchestrator, TaskDriver } from "./types.ts";

/** The loop does not run until `start`. */
export function createOrchestrator(deps: { taskDriver: TaskDriver; store: TaskHistoryStore }): Orchestrator {
  const { taskDriver, store } = deps;
  let state: LoopState = "stopped";
  let timer: ReturnType<typeof setInterval> | null = null;
  let beatsInProgress: Promise<void> = Promise.resolve();
  let openBeats = 0;
  let lastCommand: Promise<void> = Promise.resolve();

  const beat = (): Promise<void> => {
    openBeats += 1;
    const result = beatsInProgress.then(async () => {
      try {
        if (state === "running") {
          await taskDriver.run();
          await taskDriver.runSchedule();
        } else if (state === "paused") {
          await taskDriver.check();
        }
      } finally {
        openBeats -= 1;
      }
    });
    beatsInProgress = result.catch(() => undefined);
    return result;
  };
  const beatInBackground = (): void => {
    beat().catch((error: unknown) => {
      const cause = error instanceof Error ? error.message : String(error);
      console.warn(`orchestrator: a beat failed. The loop continues, and the next beat tries again. Cause: ${cause}`);
    });
  };
  const command = (change: () => Promise<void>): Promise<void> => {
    const result = lastCommand.then(change);
    lastCommand = result.catch(() => undefined);
    return result;
  };
  const record = (action: OrchestratorActionDto): Promise<void> =>
    store.append(orchestratorEventDto(taskDriver.config.project, action));
  const refuseStopped = (action: string): void => {
    if (state === "stopped") throw new Error(`cannot ${action} the polling loop: the loop is stopped. Call \`start\` first.`);
  };

  return {
    get state() {
      return state;
    },
    taskDriver,

    start: (config) =>
      command(async () => {
        if (state !== "stopped") return;
        await taskDriver.recover();
        await record("started");
        state = "running";
        beatInBackground();
        await beatsInProgress;
        timer = setInterval(() => {
          if (openBeats === 0) beatInBackground();
        }, config.pollIntervalMs);
      }),

    stop: () =>
      command(async () => {
        if (state === "stopped") return;
        state = "stopped";
        if (timer !== null) clearInterval(timer);
        timer = null;
        await beatsInProgress;
        await taskDriver.shutdown();
        await record("stopped");
      }),

    pause: () =>
      command(async () => {
        refuseStopped("pause");
        if (state === "paused") return;
        state = "paused";
        await beatsInProgress;
        await record("paused");
      }),

    resume: () =>
      command(async () => {
        refuseStopped("resume");
        if (state === "running") return;
        state = "running";
        await record("resumed");
        beatInBackground();
      }),

    async beat() {
      refuseStopped("beat");
      await beat();
    },
  };
}
