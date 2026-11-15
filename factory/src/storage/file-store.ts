import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, read } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { EventDto } from "./dto.ts";
import type { ReadOptions, TaskHistoryStore } from "./store.ts";

export function createFileStore(stateDir: string): TaskHistoryStore {
  const factoryFile = join(stateDir, "events.jsonl");
  const taskFile = (taskId: string) => join(stateDir, "tasks", `${encodeURIComponent(taskId)}.jsonl`);

  let appendCount = 0;
  const waiting = new Map<string, Set<() => void>>();

  return {
    async append(event) {
      if (event.kind === "session") appendToFile(taskFile(event.taskId), SESSION_EVENT, event);
      else appendToFile(factoryFile, FACTORY_EVENT, event);
    },
    readFactory: (options) => stored(factoryFile, FACTORY_EVENT, options),
    readTask: (taskId, options) => stored(taskFile(taskId), SESSION_EVENT, options),
  };

  function appendToFile<T extends EventDto>(file: string, schema: z.ZodType<T>, event: NoInfer<T>): void {
    const checked = schema.safeParse(event);
    if (!checked.success) {
      throw new Error(
        `the event '${event.eventId}' is not a valid event for ${file}, and the store did not add it. ` +
          z.prettifyError(checked.error),
      );
    }
    refuseLinkedDirectory(stateDir, file);
    mkdirSync(dirname(file), { recursive: true, mode: USER_ONLY_DIRECTORY });
    const descriptor = openRegularFile(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
    try {
      appendWholeLineBeforeTheNextRead(descriptor, `${JSON.stringify(event)}\n`);
    } finally {
      closeSync(descriptor);
    }
    appendCount += 1;
    for (const wake of [...(waiting.get(file) ?? [])]) wake();
  }

  async function* stored<T extends EventDto>(
    file: string,
    schema: z.ZodType<T>,
    options: ReadOptions,
  ): AsyncGenerator<T, void> {
    const cursor: Cursor = { position: 0, lineNumber: 0, rest: Buffer.alloc(0) };
    let started = options.afterEventId === undefined;
    for (;;) {
      const countBeforeRead = appendCount;
      for await (const line of newLines(stateDir, file, cursor)) {
        if (options.signal?.aborted) return;
        const event = parseLine(schema, line, file, cursor.lineNumber);
        if (started) yield event;
        else started = event.eventId === options.afterEventId;
      }
      if (!started) throw new Error(`${file} holds no event with the eventId '${options.afterEventId}'`);
      if (!options.follow || options.signal?.aborted) return;
      const noAppendRanDuringRead = appendCount === countBeforeRead;
      if (noAppendRanDuringRead) await nextAppend(file, options.signal);
    }
  }

  function nextAppend(file: string, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
      const waitingForFile = waiting.get(file) ?? new Set();
      waiting.set(file, waitingForFile);
      const wake = () => {
        waitingForFile.delete(wake);
        if (waitingForFile.size === 0) waiting.delete(file);
        signal?.removeEventListener("abort", wake);
        resolve();
      };
      waitingForFile.add(wake);
      signal?.addEventListener("abort", wake);
    });
  }
}

const EVENT_FIELDS = { factoryId: z.string(), eventId: z.string(), currentTime: z.string() };

const FACTORY_EVENT = z.discriminatedUnion("kind", [
  z.strictObject({
    ...EVENT_FIELDS,
    kind: z.literal("orchestrator"),
    action: z.enum(["started", "stopped", "paused", "resumed"]),
  }),
  z.strictObject({
    ...EVENT_FIELDS,
    kind: z.literal("task"),
    taskIds: z.array(z.string()),
    emitted: z.array(
      z.strictObject({ status: z.enum(["claimed", "awaitingRetry", "running", "failed"]), taskId: z.string() }),
    ),
  }),
  z.strictObject({
    ...EVENT_FIELDS,
    kind: z.literal("agent"),
    action: z.enum(["started", "errored", "finished"]),
    agent: z.string(),
    taskId: z.string(),
    workspaceKey: z.string(),
    workspaceType: z.enum(["worktree", "coder"]),
    sessionId: z.string(),
    error: z.string().optional(),
    model: z.string(),
    harness: z.string(),
  }),
]);

const SESSION_EVENT = z.strictObject({
  ...EVENT_FIELDS,
  kind: z.literal("session"),
  taskId: z.string(),
  sessionId: z.string(),
  type: z.enum(["agentStarted", "agentErrored", "agentFinished", "turnStarted", "turnCompleted"]),
  agent: z.string().optional(),
  model: z.string().optional(),
  error: z.string().optional(),
  tokensIn: z.number().optional(),
  tokensOut: z.number().optional(),
  costUsd: z.number().nullable().optional(),
});

interface Cursor {
  position: number;
  lineNumber: number;
  rest: Buffer;
}

/**
 * Only `\n` ends a line. A string of an event can hold U+2028, U+2029, or
 * U+0085, and `JSON.stringify` writes them as they are. Do NOT read the
 * file with a line reader that also ends a line at one of them, for
 * example `node:readline`.
 */
async function* newLines(stateDir: string, file: string, cursor: Cursor): AsyncGenerator<string, void> {
  refuseLinkedDirectory(stateDir, file);
  let descriptor: number;
  try {
    descriptor = openRegularFile(file, constants.O_RDONLY);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT" && cursor.position === 0) return;
    throw error;
  }
  try {
    const size = fstatSync(descriptor).size;
    if (size < cursor.position) {
      throw new Error(
        `${file} has ${size} bytes, and a reader of the store already took ${cursor.position} bytes from it. ` +
          "Something other than the store made the file shorter. Start the read again.",
      );
    }
    const chunk = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await readAt(descriptor, chunk, 0, chunk.length, cursor.position);
      if (bytesRead === 0) break;
      cursor.position += bytesRead;
      cursor.rest = Buffer.concat([cursor.rest, chunk.subarray(0, bytesRead)]);
      for (let end = cursor.rest.indexOf(LINE_END); end !== -1; end = cursor.rest.indexOf(LINE_END)) {
        const line = cursor.rest.toString("utf8", 0, end);
        cursor.rest = cursor.rest.subarray(end + 1);
        cursor.lineNumber += 1;
        yield line;
      }
    }
  } finally {
    closeSync(descriptor);
  }
  if (cursor.rest.length > 0) {
    throw new Error(
      `${file}: line ${cursor.lineNumber + 1} has no line end. A write of the store did not complete. ` +
        "Remove the line from the file.",
    );
  }
}

function parseLine<T>(schema: z.ZodType<T>, line: string, file: string, lineNumber: number): T {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    throw new Error(`${file}: line ${lineNumber} is not JSON. ${error instanceof Error ? error.message : error}`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${file}: line ${lineNumber} is not a valid event. ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

function refuseLinkedDirectory(stateDir: string, file: string): void {
  let directory = stateDir;
  for (const part of relative(stateDir, file).split(sep).slice(0, -1)) {
    directory = join(directory, part);
    if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) throw notRegularFile(directory);
  }
}

function openRegularFile(file: string, flags: number): number {
  let descriptor: number;
  try {
    descriptor = openSync(file, flags | constants.O_NOFOLLOW | DO_NOT_WAIT_FOR_WRITER_OF_NAMED_PIPE, USER_ONLY_FILE);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ELOOP") throw notRegularFile(file);
    throw error;
  }
  if (!fstatSync(descriptor).isFile()) {
    closeSync(descriptor);
    throw notRegularFile(file);
  }
  return descriptor;
}

function appendWholeLineBeforeTheNextRead(descriptor: number, line: string): void {
  appendFileSync(descriptor, line);
}

function notRegularFile(path: string): Error {
  return new Error(
    `'${path}' is a symbolic link, or it is not a regular file. ` +
      "The store reads and writes only regular files below its state directory.",
  );
}

const readAt = promisify(read);
const LINE_END = "\n".charCodeAt(0);
const USER_ONLY_DIRECTORY = 0o700;
const USER_ONLY_FILE = 0o600;
const DO_NOT_WAIT_FOR_WRITER_OF_NAMED_PIPE = constants.O_NONBLOCK;
