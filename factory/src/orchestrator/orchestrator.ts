import type { Logger } from "../logger/types.ts";
import type { OrchestratorActionDto } from "../storage/dto.ts";
import type { TaskHistoryStore } from "../storage/store.ts";
import { orchestratorEventDto } from "./dto.ts";
import type { LoopState, Orchestrator, TaskDriver } from "./types.ts";

/** The loop does not run until `start`. */
export function createOrchestrator(deps: { taskDriver: TaskDriver; store: TaskHistoryStore; logger: Logger }): Orchestrator {
  const { taskDriver, store, logger } = deps;
  let state: LoopState = "stopped";
  let timer: ReturnType<typeof setInterval> | null = null;
  let beatsInProgress: Promise<void> = Promise.resolve();
  let openBeats = 0;
  let lastCommand: Promise<void> = Promise.resolve();

  const beat = (): Promise<void> => {
    openBeats += 1;
    const result = beatsInProgress.then(async () => {
      const stateOfTheBeat = state;
      const startMs = performance.now();
      let outcome: "ok" | "failed" = "failed";
      try {
        if (stateOfTheBeat === "running") {
          await taskDriver.run();
          await taskDriver.runSchedule();
        } else if (stateOfTheBeat === "paused") {
          await taskDriver.check();
        }
        outcome = "ok";
      } finally {
        openBeats -= 1;
        logger.emit("loop.beat", { state: stateOfTheBeat, outcome, durationMs: Math.round(performance.now() - startMs) });
      }
    });
    beatsInProgress = result.catch(() => undefined);
    return result;
  };
  const beatInBackground = (): void => {
    beat().catch((error: unknown) => {
      logger.emit("loop.beat.failed", { error: error instanceof Error ? error.message : String(error) });
    });
  };
  const command = (change: () => Promise<void>): Promise<void> => {
    const result = lastCommand.then(change);
    lastCommand = result.catch(() => undefined);
    return result;
  };
  const record = async (action: OrchestratorActionDto): Promise<void> => {
    await store.append(orchestratorEventDto(taskDriver.config.project, action));
    logger.emit("loop.changed", { action: ACTION_OF[action] });
  };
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

const ACTION_OF = { started: "start", stopped: "stop", paused: "pause", resumed: "resume" } as const satisfies Record<OrchestratorActionDto, string>;
