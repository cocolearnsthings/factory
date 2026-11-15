import { useEffect, useState } from "react";
import type { FactoryEventDto, ProjectServer, SessionEventDto, TaskInfo } from "../../server/types.ts";

export function useFactory(server: ProjectServer): Factory {
  const [factory, setFactory] = useState(START);

  useEffect(() => {
    const ending = new AbortController();
    let current = START;
    const change = (part: Partial<Factory>) => {
      if (ending.signal.aborted) return;
      current = { ...current, ...part };
      setFactory(current);
    };

    const readTasks = oneAtATime(async () => {
      if (ending.signal.aborted) return;
      try {
        change({ tasks: await server.listTasks(), readProblem: null });
      } catch (error) {
        change({ readProblem: `Cannot read the tasks: ${messageOf(error)}` });
      }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readThenWaitThenReadAgain = async () => {
      await readTasks();
      if (!ending.signal.aborted) timer = setTimeout(() => void readThenWaitThenReadAgain(), TURNS_AND_TOKENS_READ_INTERVAL_MS);
    };

    void readThenWaitThenReadAgain();
    void follow((signal) => server.getFactoryFeed({ signal }), ending.signal, {
      onEvent(event, isFirstStoredEventOfANewFeed) {
        const stateBeforeThisEvent = isFirstStoredEventOfANewFeed ? START : current;
        change({
          connection: "live",
          feedProblem: null,
          loop: loopAfter(stateBeforeThisEvent.loop, event),
          lastEvents: lastEventsAfter(stateBeforeThisEvent.lastEvents, event),
        });
        void readTasks();
      },
      onLost: (message) => change({ connection: "lost", feedProblem: `The factory feed stopped: ${message}` }),
    });

    return () => {
      ending.abort();
      clearTimeout(timer);
    };
  }, [server]);

  return factory;
}

export interface Factory {
  tasks: readonly TaskInfo[];
  loop: Loop;
  lastEvents: ReadonlyMap<string, string>;
  connection: "live" | "lost";
  feedProblem: string | null;
  readProblem: string | null;
}

export type Loop = "stopped" | "running" | "paused";

export function useTaskFeed(server: ProjectServer, taskId: string): TaskEvents {
  const [feed, setFeed] = useState<TaskEvents>({ events: [], problem: null });

  useEffect(() => {
    const ending = new AbortController();
    let eventsSharedByEachState: SessionEventDto[] = [];
    setFeed({ events: eventsSharedByEachState, problem: null });
    void follow((signal) => server.getTaskFeed(taskId, { signal }), ending.signal, {
      onEvent(event, isFirstStoredEventOfANewFeed) {
        if (isFirstStoredEventOfANewFeed) eventsSharedByEachState = [];
        eventsSharedByEachState.push(event);
        setFeed({ events: eventsSharedByEachState, problem: null });
      },
      onLost: (message) => setFeed({ events: eventsSharedByEachState, problem: `The feed of the task ${taskId} stopped: ${message}` }),
    });
    return () => ending.abort();
  }, [server, taskId]);

  return feed;
}

export interface TaskEvents {
  events: readonly SessionEventDto[];
  problem: string | null;
}

const TURNS_AND_TOKENS_READ_INTERVAL_MS = 1000;

const RECONNECT_MS = 1000;

const START: Factory = {
  tasks: [],
  loop: "stopped",
  lastEvents: new Map(),
  connection: "live",
  feedProblem: null,
  readProblem: null,
};

async function follow<Event>(
  open: (signal: AbortSignal) => AsyncIterable<Event>,
  signal: AbortSignal,
  handlers: { onEvent(event: Event, isFirstStoredEventOfANewFeed: boolean): void; onLost(message: string): void },
): Promise<void> {
  while (!signal.aborted) {
    let message = "the server ended the feed";
    try {
      let isFirstStoredEventOfANewFeed = true;
      for await (const event of open(signal)) {
        if (signal.aborted) return;
        handlers.onEvent(event, isFirstStoredEventOfANewFeed);
        isFirstStoredEventOfANewFeed = false;
      }
    } catch (error) {
      message = messageOf(error);
    }
    if (signal.aborted) return;
    handlers.onLost(message);
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, RECONNECT_MS);
      signal.addEventListener("abort", done);
    });
  }
}

function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let runsInProgress: Promise<void> | undefined;
  let isOneMoreRunWanted = false;
  return () => {
    isOneMoreRunWanted = true;
    runsInProgress ??= (async () => {
      try {
        while (isOneMoreRunWanted) {
          isOneMoreRunWanted = false;
          await run();
        }
      } finally {
        runsInProgress = undefined;
      }
    })();
    return runsInProgress;
  };
}

function loopAfter(loop: Loop, event: FactoryEventDto): Loop {
  if (event.kind !== "orchestrator") return loop;
  const states: Record<typeof event.action, Loop> = { started: "running", resumed: "running", paused: "paused", stopped: "stopped" };
  return states[event.action];
}

function lastEventsAfter(lastEvents: ReadonlyMap<string, string>, event: FactoryEventDto): ReadonlyMap<string, string> {
  if (event.kind === "orchestrator") return lastEvents;
  const after = new Map(lastEvents);
  for (const taskIdOrScheduleEntryName of event.kind === "task" ? event.taskIds : [event.taskId]) {
    after.set(taskIdOrScheduleEntryName, event.currentTime);
  }
  return after;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
