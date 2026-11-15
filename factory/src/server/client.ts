import type { EventDto } from "../storage/dto.ts";
import { ClientError, followFeed } from "./client-event-stream.ts";
import { type Endpoint, readEndpoint } from "./endpoint.ts";
import { EVENT_STREAM } from "./event-stream.ts";
import type { FeedOptions, LoopState, ProjectServer, TaskInfo } from "./types.ts";

export { ClientError } from "./client-event-stream.ts";

/**
 * The call opens no connection. Each method fails with a `ClientError`. A
 * feed connects again after a lost connection while the factory process
 * runs, and fails when that process is gone.
 */
export function connectProject(stateDir: string): ProjectServer {
  return {
    startProject: () => command("/api/v1/project/start"),
    stopProject: () => command("/api/v1/project/stop"),
    pauseProject: () => command("/api/v1/project/pause"),
    resumeProject: () => command("/api/v1/project/resume"),

    async getLoopState() {
      const path = "/api/v1/project";
      const body = (await (await answer("GET", path)).json().catch(() => null)) as { state?: unknown } | null;
      const state = LOOP_STATES.find((known) => known === body?.state);
      if (state === undefined) {
        throw new ClientError(
          `the factory process answered \`GET ${path}\` with a body that has no loop state (${LOOP_STATES.join(", ")}). ` +
            "Make sure that this program and the factory process have the same version.",
        );
      }
      return state;
    },

    async listTasks() {
      const path = "/api/v1/tasks";
      const tasks: unknown = await (await answer("GET", path)).json().catch(() => null);
      if (!Array.isArray(tasks)) {
        throw new ClientError(
          `the factory process answered \`GET ${path}\` with a body that is not a list of tasks. ` +
            "Make sure that this program and the factory process have the same version.",
        );
      }
      return tasks as TaskInfo[];
    },

    getTaskFeed: (taskId, options) =>
      feed(() => {
        // The WHATWG URL parser removes a `.` part and a `..` part. The request then goes to a different route.
        if (taskId === "" || taskId === "." || taskId === "..") throw new ClientError(`\`${taskId}\` is not a task id.`);
        return `/api/v1/tasks/${encodeURIComponent(taskId)}/feed`;
      }, options),
    getFactoryFeed: (options) => feed(() => "/api/v1/feed", options),
  };

  async function command(path: string): Promise<void> {
    await answer("POST", path);
  }

  function feed<Event extends EventDto>(path: () => string, options: FeedOptions | undefined): AsyncIterable<Event> {
    return followFeed<Event>(
      (lastEventId, signal) =>
        send("GET", path(), {
          signal,
          headers: { Accept: EVENT_STREAM, ...(lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId }) },
        }),
      options ?? {},
    );
  }

  async function answer(method: "GET" | "POST", path: string): Promise<Response> {
    try {
      return await send(method, path, {});
    } catch (error) {
      if (error instanceof ClientError) throw error;
      const cause = error instanceof Error ? error.message : String(error);
      throw new ClientError(
        `the factory process of the state directory ${stateDir} does not answer \`${method} ${path}\` (${cause}). ` +
          "If it does not stop by itself, stop it and start `factory run` again.",
        { cause: error },
      );
    }
  }

  async function send(
    method: "GET" | "POST",
    path: string,
    init: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<Response> {
    const endpoint = endpointOfRunningFactoryProcess();
    if (endpoint === null) throw noFactoryProcess();
    let response: Response;
    try {
      response = await fetch(new URL(path, endpoint.url), {
        method,
        signal: init.signal,
        headers: { ...init.headers, Authorization: `Bearer ${endpoint.token.reveal()}` },
      });
    } catch (error) {
      const endedAfterTheReadOfTheEndpoint = endpointOfRunningFactoryProcess() === null;
      throw endedAfterTheReadOfTheEndpoint ? noFactoryProcess() : error;
    }
    if (response.ok) return response;
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    throw new ClientError(
      typeof body?.message === "string"
        ? body.message
        : `the factory process answered \`${method} ${path}\` with the status ${response.status} and no message. ` +
          "Make sure that this program and the factory process have the same version.",
    );
  }

  function endpointOfRunningFactoryProcess(): Endpoint | null {
    let endpoint: Endpoint | null;
    try {
      endpoint = readEndpoint(stateDir);
    } catch (error) {
      throw new ClientError(error instanceof Error ? error.message : String(error), { cause: error });
    }
    return endpoint !== null && isAlive(endpoint.pid) ? endpoint : null;
  }

  function noFactoryProcess(): ClientError {
    return new ClientError(`no factory process runs for this project (state directory ${stateDir}). Start it with \`factory run\`.`);
  }
}

export function isAlive(pid: number): boolean {
  const signalThatOnlyChecksTheProcess = 0;
  try {
    process.kill(pid, signalThatOnlyChecksTheProcess);
    return true;
  } catch (error) {
    const runsUnderAnotherUser = (error as NodeJS.ErrnoException).code === "EPERM";
    return runsUnderAnotherUser;
  }
}

const LOOP_STATES: readonly LoopState[] = ["stopped", "running", "paused"];
