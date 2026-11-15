import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentActionTypeDto,
  AgentEventDto,
  FactoryEventDto,
  LiveStatusDto,
  OrchestratorActionDto,
  OrchestratorEventDto,
  SessionEventDto,
  SessionEventTypeDto,
  TaskEventDto,
  WorkspaceTypeDto,
} from "./dto.ts";
import { createFileStore } from "./file-store.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("the files of the store", () => {
  test("append writes one JSON line for each factory event to events.jsonl, in the order of the calls", async () => {
    const stateDir = await _makeStateDir();
    const store = createFileStore(stateDir);
    const events = [_makeFactoryEvent("e1"), _makeFactoryEvent("e2"), _makeFactoryEvent("e3")];
    for (const event of events) await store.append(event);

    expect(await readdir(stateDir)).toEqual(["events.jsonl"]);
    expect(await readFile(join(stateDir, "events.jsonl"), "utf8")).toBe(
      events.map((event) => `${JSON.stringify(event)}\n`).join(""),
    );
  });

  test("append writes one JSON line for each session event to tasks/<task id>.jsonl", async () => {
    const stateDir = await _makeStateDir();
    const store = createFileStore(stateDir);
    const events = [_makeSessionEvent("s1", "FAC-1"), _makeSessionEvent("s2", "FAC-1")];
    for (const event of events) await store.append(event);

    expect(await readdir(stateDir)).toEqual(["tasks"]);
    expect(await readFile(join(stateDir, "tasks", "FAC-1.jsonl"), "utf8")).toBe(
      events.map((event) => `${JSON.stringify(event)}\n`).join(""),
    );
  });

  test("a task id '../a b' writes below <stateDir>/tasks/", async () => {
    const root = await _makeStateDir();
    const stateDir = join(root, "project");
    const store = createFileStore(stateDir);
    const event = _makeSessionEvent("s1", "../a b");

    await store.append(event);

    expect(await readdir(root)).toEqual(["project"]);
    expect(await readdir(stateDir)).toEqual(["tasks"]);
    expect(await readdir(join(stateDir, "tasks"))).toEqual(["..%2Fa%20b.jsonl"]);
    expect(await _all(store.readTask("../a b", { follow: false }))).toEqual([event]);
  });

  test("only the user can read a directory or a file that the store writes", async () => {
    const stateDir = join(await _makeStateDir(), "project");
    const store = createFileStore(stateDir);
    await store.append(_makeFactoryEvent("e1"));
    await store.append(_makeSessionEvent("s1", "FAC-1"));

    for (const directory of [stateDir, join(stateDir, "tasks")]) expect(await _mode(directory)).toBe(0o700);
    expect(await _mode(join(stateDir, "events.jsonl"))).toBe(0o600);
    expect(await _mode(join(stateDir, "tasks", "FAC-1.jsonl"))).toBe(0o600);
  });

  test("a new store on the same directory adds its events after the stored events and changes no stored line", async () => {
    const stateDir = await _makeStateDir();
    await createFileStore(stateDir).append(_makeFactoryEvent("e1"));
    const before = await readFile(join(stateDir, "events.jsonl"), "utf8");
    await createFileStore(stateDir).append(_makeFactoryEvent("e2"));

    expect(await readFile(join(stateDir, "events.jsonl"), "utf8")).toStartWith(before);
    expect(await _ids(createFileStore(stateDir).readFactory({ follow: false }))).toEqual(["e1", "e2"]);
  });

  test("append refuses an event that is not a DTO, names its eventId, and writes no line", async () => {
    const stateDir = await _makeStateDir();
    const store = createFileStore(stateDir);
    const notAnEvent = [
      { ..._makeFactoryEvent("bad-kind"), kind: "pause" },
      { ..._makeFactoryEvent("bad-action"), action: "ended" },
      { ..._makeFactoryEvent("more-keys"), seq: 1 },
      { ..._makeSessionEvent("bad-tokens", "FAC-1"), tokensIn: "12" },
    ];

    for (const event of notAnEvent) {
      const error = await _errorOf(store.append(event as unknown as FactoryEventDto));
      expect(error.message).toContain(`'${event.eventId}'`);
    }
    expect((await _errorOf(store.append(notAnEvent[1] as unknown as FactoryEventDto))).message).toContain(
      '"started"|"stopped"|"paused"|"resumed"',
    );
    expect(await readdir(stateDir)).toEqual([]);
  });
});

describe("a read of the stored events", () => {
  test("a state directory that does not exist gives no event and no error", async () => {
    const store = createFileStore(join(await _makeStateDir(), "absent"));

    expect(await _all(store.readFactory({ follow: false }))).toEqual([]);
    expect(await _all(store.readTask("FAC-1", { follow: false }))).toEqual([]);
  });

  test("readFactory gives each event in the order of the append calls, also with no await between the calls", async () => {
    const store = createFileStore(await _makeStateDir());
    const ids = Array.from({ length: 50 }, (_, index) => `e${index}`);

    await Promise.all(ids.map((id) => store.append(_makeFactoryEvent(id))));

    expect(await _ids(store.readFactory({ follow: false }))).toEqual(ids);
  });

  test("a FactoryEventDto of each kind, with each value of each of its fields, comes back equal from readFactory", async () => {
    const store = createFileStore(await _makeStateDir());
    const orchestratorActions: Record<OrchestratorActionDto, true> = {
      started: true,
      stopped: true,
      paused: true,
      resumed: true,
    };
    const liveStatuses: Record<LiveStatusDto, true> = { claimed: true, awaitingRetry: true, running: true, failed: true };
    const agentActions: Record<AgentActionTypeDto, true> = { started: true, errored: true, finished: true };
    const workspaceTypes: Record<WorkspaceTypeDto, true> = { worktree: true, coder: true };
    const agentEvent: Required<AgentEventDto> = {
      ...EVENT_FIELDS,
      eventId: "agent",
      kind: "agent",
      action: "errored",
      agent: "lead",
      taskId: "FAC-1",
      workspaceKey: "FAC-1",
      workspaceType: "worktree",
      sessionId: "session-1",
      error: "the harness ended with the status 1",
      model: "haiku",
      harness: "claude",
    };
    const { error: _error, ...agentEventWithNoError } = agentEvent;
    const events: FactoryEventDto[] = [
      ..._keys(orchestratorActions).map(
        (action): OrchestratorEventDto => ({ ...EVENT_FIELDS, eventId: `orchestrator-${action}`, kind: "orchestrator", action }),
      ),
      { ...EVENT_FIELDS, eventId: "task-empty", kind: "task", taskIds: [], emitted: [] } satisfies TaskEventDto,
      {
        ...EVENT_FIELDS,
        eventId: "task",
        kind: "task",
        taskIds: ["FAC-1", "FAC-2"],
        emitted: _keys(liveStatuses).map((status) => ({ status, taskId: "FAC-1" })),
      } satisfies TaskEventDto,
      agentEvent,
      ..._keys(agentActions).flatMap((action) =>
        _keys(workspaceTypes).map(
          (workspaceType): AgentEventDto => ({
            ...agentEventWithNoError,
            eventId: `agent-${action}-${workspaceType}`,
            action,
            workspaceType,
          }),
        ),
      ),
    ];
    for (const event of events) await store.append(event);

    expect(await _all(store.readFactory({ follow: false }))).toEqual(events);
  });

  test("a SessionEventDto of each type, with each of its fields, comes back equal from readTask", async () => {
    const store = createFileStore(await _makeStateDir());
    const types: Record<SessionEventTypeDto, true> = {
      agentStarted: true,
      agentErrored: true,
      agentFinished: true,
      turnStarted: true,
      turnCompleted: true,
    };
    const full: Required<SessionEventDto> = {
      ..._makeSessionEvent("full", "FAC-1"),
      type: "turnCompleted",
      agent: "lead",
      model: "haiku",
      error: "first second third\r\nfourth\u0085fifth",
      tokensIn: 1200,
      tokensOut: 340,
      costUsd: 0.0125,
    };
    const events: SessionEventDto[] = [
      full,
      { ...full, eventId: "no-cost", costUsd: null },
      ..._keys(types).map((type) => ({ ..._makeSessionEvent(`type-${type}`, "FAC-1"), type })),
    ];
    for (const event of events) await store.append(event);

    expect(await _all(store.readTask("FAC-1", { follow: false }))).toEqual(events);
  });

  test("the session events of two tasks stay apart, and the token sums of one task equal what the test stored", async () => {
    const store = createFileStore(await _makeStateDir());
    const turn = (eventId: string, taskId: string, tokensIn: number, tokensOut: number): SessionEventDto => ({
      ..._makeSessionEvent(eventId, taskId),
      type: "turnCompleted",
      tokensIn,
      tokensOut,
      costUsd: null,
    });
    const first = [turn("a1", "FAC-1", 100, 10), _makeSessionEvent("a2", "FAC-1"), turn("a3", "FAC-1", 250, 35)];
    const second = [turn("b1", "FAC-2", 7000, 900), turn("b2", "FAC-2", 1, 2)];
    for (const event of [first[0], second[0], first[1], second[1], first[2]]) {
      if (event) await store.append(event);
    }
    await store.append(_makeFactoryEvent("e1"));

    const ofFirst = await _all(store.readTask("FAC-1", { follow: false }));
    expect(ofFirst).toEqual(first);
    expect(await _all(store.readTask("FAC-2", { follow: false }))).toEqual(second);
    const turns = ofFirst.filter((event) => event.type === "turnCompleted");
    expect(turns.reduce((sum, event) => sum + (event.tokensIn ?? 0), 0)).toBe(350);
    expect(turns.reduce((sum, event) => sum + (event.tokensOut ?? 0), 0)).toBe(45);
    expect(await _ids(store.readFactory({ follow: false }))).toEqual(["e1"]);
  });

  test("a read gives each event of a file that is larger than one read of the file", async () => {
    const store = createFileStore(await _makeStateDir());
    const text = "é€𝄞".repeat(40_000);
    const events = ["s1", "s2", "s3"].map((id): SessionEventDto => ({ ..._makeSessionEvent(id, "FAC-1"), type: "agentErrored", agent: "lead", error: `${id}${text}` }));
    for (const event of events) await store.append(event);

    expect(await _all(store.readTask("FAC-1", { follow: false }))).toEqual(events);
  });

  test("after starts the stream after the named event", async () => {
    const store = createFileStore(await _makeStateDir());
    for (const id of ["e1", "e2", "e3"]) await store.append(_makeFactoryEvent(id));
    for (const id of ["s1", "s2", "s3"]) await store.append(_makeSessionEvent(id, "FAC-1"));

    expect(await _ids(store.readFactory({ follow: false, afterEventId: "e1" }))).toEqual(["e2", "e3"]);
    expect(await _ids(store.readFactory({ follow: false, afterEventId: "e3" }))).toEqual([]);
    expect(await _ids(store.readTask("FAC-1", { follow: false, afterEventId: "s2" }))).toEqual(["s3"]);
  });

  test("after with an eventId that the file does not hold fails, and the error names the eventId", async () => {
    const stateDir = await _makeStateDir();
    const store = createFileStore(stateDir);
    await store.append(_makeFactoryEvent("e1"));

    for (const follow of [false, true]) {
      const inFile = await _errorOf(_all(store.readFactory({ follow, afterEventId: "e9" })));
      expect(inFile.message).toContain("'e9'");
      expect(inFile.message).toContain(join(stateDir, "events.jsonl"));
      const noFile = await _errorOf(_all(store.readTask("FAC-1", { follow, afterEventId: "s9" })));
      expect(noFile.message).toContain("'s9'");
    }
  });

  test("a line that is not a DTO fails the read with the file and the line number", async () => {
    const lineOf = (event: object) => `${JSON.stringify(event)}\n`;
    const valid = lineOf(_makeFactoryEvent("e1"));
    const cases = [
      { content: `${valid}${valid}{"kind":"orch\n${valid}`, line: 3, reason: "is not JSON" },
      { content: `${valid}\n${valid}`, line: 2, reason: "is not JSON" },
      { content: `${valid}${lineOf({ ..._makeFactoryEvent("e2"), action: "ended" })}`, line: 2, reason: '"started"' },
      { content: `${valid}${lineOf({ ..._makeFactoryEvent("e2"), seq: 2 })}`, line: 2, reason: '"seq"' },
      { content: lineOf(_makeSessionEvent("s1", "FAC-1")), line: 1, reason: "is not a valid event" },
      { content: `${valid}${valid}{"kind":"orch`, line: 3, reason: "has no line end" },
    ];

    for (const { content, line, reason } of cases) {
      const stateDir = await _makeStateDir();
      const file = join(stateDir, "events.jsonl");
      await writeFile(file, content);
      const read: string[] = [];

      const error = await _errorOf(
        (async () => {
          for await (const event of createFileStore(stateDir).readFactory({ follow: false })) read.push(event.eventId);
        })(),
      );

      expect(error.message).toContain(`${file}: line ${line} `);
      expect(error.message).toContain(reason);
      expect(read).toEqual(Array.from({ length: line - 1 }, () => "e1"));
    }
  });

  test("a line of the task file that is not a SessionEventDto fails the read with the file and the line number", async () => {
    const stateDir = await _makeStateDir();
    const file = join(stateDir, "tasks", "FAC-1.jsonl");
    await mkdir(join(stateDir, "tasks"));
    await writeFile(file, `${JSON.stringify(_makeFactoryEvent("e1"))}\n`);

    const error = await _errorOf(_all(createFileStore(stateDir).readTask("FAC-1", { follow: false })));

    expect(error.message).toContain(`${file}: line 1 is not a valid event`);
  });
});

describe("a reader that follows", () => {
  test("gets each stored event, then each event that append adds after the read started", async () => {
    const store = createFileStore(await _makeStateDir());
    await store.append(_makeFactoryEvent("e1"));
    await store.append(_makeFactoryEvent("e2"));
    const feed = store.readFactory({ follow: true })[Symbol.asyncIterator]();

    expect((await feed.next()).value?.eventId).toBe("e1");
    expect((await feed.next()).value?.eventId).toBe("e2");
    const third = feed.next();
    await store.append(_makeSessionEvent("s1", "FAC-1"));
    await store.append(_makeFactoryEvent("e3"));
    await store.append(_makeFactoryEvent("e4"));

    expect(await third).toEqual({ done: false, value: _makeFactoryEvent("e3") });
    expect(await feed.next()).toEqual({ done: false, value: _makeFactoryEvent("e4") });
  });

  test("gets each event one time and in order when append adds events during the replay", async () => {
    const store = createFileStore(await _makeStateDir());
    const text = "x".repeat(40_000);
    const makeEvent = (index: number): SessionEventDto => ({ ..._makeSessionEvent(`s${index}`, "FAC-1"), type: "agentErrored", agent: "lead", error: text });
    for (let index = 0; index < 10; index += 1) await store.append(makeEvent(index));
    const stop = new AbortController();

    const read: string[] = [];
    for await (const event of store.readTask("FAC-1", { follow: true, signal: stop.signal })) {
      read.push(event.eventId);
      if (read.length <= 10) await store.append(makeEvent(read.length + 9));
      if (read.length === 20) stop.abort();
    }

    expect(read).toEqual(Array.from({ length: 20 }, (_, index) => `s${index}`));
  });

  test("two readers of one file each get each event one time", async () => {
    const store = createFileStore(await _makeStateDir());
    const readers = [0, 1].map(async () => {
      const read: string[] = [];
      for await (const event of store.readFactory({ follow: true })) {
        read.push(event.eventId);
        if (read.length === 30) break;
      }
      return read;
    });
    await _readersWait();
    const ids = Array.from({ length: 30 }, (_, index) => `e${index}`);
    for (const id of ids) await store.append(_makeFactoryEvent(id));

    expect(await Promise.all(readers)).toEqual([ids, ids]);
  });

  test("of a task with no file waits for the first event of the task", async () => {
    const store = createFileStore(await _makeStateDir());
    const feed = store.readTask("FAC-1", { follow: true })[Symbol.asyncIterator]();

    const first = feed.next();
    await _readersWait();
    await store.append(_makeSessionEvent("other", "FAC-2"));
    await store.append(_makeSessionEvent("s1", "FAC-1"));

    expect(await first).toEqual({ done: false, value: _makeSessionEvent("s1", "FAC-1") });
    const second = feed.next();
    await store.append(_makeSessionEvent("s2", "FAC-1"));
    expect(await second).toEqual({ done: false, value: _makeSessionEvent("s2", "FAC-1") });
  });

  test("after starts the stream after the named event, and the stream then follows", async () => {
    const store = createFileStore(await _makeStateDir());
    for (const id of ["e1", "e2", "e3"]) await store.append(_makeFactoryEvent(id));
    const feed = store.readFactory({ follow: true, afterEventId: "e2" })[Symbol.asyncIterator]();

    expect((await feed.next()).value?.eventId).toBe("e3");
    const next = feed.next();
    await store.append(_makeFactoryEvent("e4"));
    expect((await next).value?.eventId).toBe("e4");
  });

  test("an abort of signal ends a stream that waits for the next event", async () => {
    const store = createFileStore(await _makeStateDir());
    await store.append(_makeFactoryEvent("e1"));
    const stop = new AbortController();
    const feed = store.readFactory({ follow: true, signal: stop.signal })[Symbol.asyncIterator]();
    expect((await feed.next()).value?.eventId).toBe("e1");

    const next = feed.next();
    stop.abort();

    expect(await next).toEqual({ done: true, value: undefined });
    await store.append(_makeFactoryEvent("e2"));
    expect(await feed.next()).toEqual({ done: true, value: undefined });
  });

  test("an abort of signal ends a stream that waits for the first event of a task", async () => {
    const store = createFileStore(await _makeStateDir());
    const stop = new AbortController();
    const feed = store.readTask("FAC-1", { follow: true, signal: stop.signal })[Symbol.asyncIterator]();

    const first = feed.next();
    await _readersWait();
    stop.abort();

    expect(await first).toEqual({ done: true, value: undefined });
  });

  test("an abort of signal during the replay ends the stream before the next stored event", async () => {
    const store = createFileStore(await _makeStateDir());
    for (const id of ["e1", "e2", "e3"]) await store.append(_makeFactoryEvent(id));
    const stop = new AbortController();

    const read: string[] = [];
    for await (const event of store.readFactory({ follow: true, signal: stop.signal })) {
      read.push(event.eventId);
      stop.abort();
    }

    expect(read).toEqual(["e1"]);
    expect(await _all(store.readFactory({ follow: true, signal: stop.signal }))).toEqual([]);
  });

  test("fails when something other than the store makes the file shorter", async () => {
    const stateDir = await _makeStateDir();
    const store = createFileStore(stateDir);
    const file = join(stateDir, "events.jsonl");
    await store.append(_makeFactoryEvent("e1"));
    await store.append(_makeFactoryEvent("e2"));
    const feed = store.readFactory({ follow: true })[Symbol.asyncIterator]();
    await feed.next();
    await feed.next();

    const next = feed.next();
    await truncate(file, 0);
    await store.append(_makeFactoryEvent("e3"));

    expect((await _errorOf(next)).message).toContain(`${file} has `);
  });
});

describe("a symbolic link below the state directory", () => {
  test("a read and an append refuse a link at events.jsonl, and the file outside stays as it was", async () => {
    const outside = join(await _makeStateDir(), "events.jsonl");
    await writeFile(outside, `${JSON.stringify(_makeFactoryEvent("outside"))}\n`);
    const stateDir = await _makeStateDir();
    const link = join(stateDir, "events.jsonl");
    await symlink(outside, link);
    const store = createFileStore(stateDir);

    await _expectRefusal(_all(store.readFactory({ follow: false })), link);
    await _expectRefusal(store.append(_makeFactoryEvent("e1")), link);
    expect(await readFile(outside, "utf8")).toBe(`${JSON.stringify(_makeFactoryEvent("outside"))}\n`);
  });

  test("a read and an append refuse a link at a task file, and the file outside stays as it was", async () => {
    const outside = join(await _makeStateDir(), "secret.jsonl");
    await writeFile(outside, `${JSON.stringify(_makeSessionEvent("outside", "FAC-2"))}\n`);
    const stateDir = await _makeStateDir();
    const store = createFileStore(stateDir);
    await store.append(_makeSessionEvent("s1", "FAC-1"));
    const link = join(stateDir, "tasks", "FAC-2.jsonl");
    await symlink(outside, link);

    await _expectRefusal(_all(store.readTask("FAC-2", { follow: false })), link);
    await _expectRefusal(store.append(_makeSessionEvent("s2", "FAC-2")), link);
    expect(await readFile(outside, "utf8")).toBe(`${JSON.stringify(_makeSessionEvent("outside", "FAC-2"))}\n`);
    expect(await _ids(store.readTask("FAC-1", { follow: false }))).toEqual(["s1"]);
  });

  test("a read and an append refuse a link at the tasks directory, and the directory outside stays as it was", async () => {
    const outside = await _makeStateDir();
    await writeFile(join(outside, "FAC-1.jsonl"), `${JSON.stringify(_makeSessionEvent("outside", "FAC-1"))}\n`);
    const stateDir = await _makeStateDir();
    const link = join(stateDir, "tasks");
    await symlink(outside, link);
    const store = createFileStore(stateDir);

    await _expectRefusal(_all(store.readTask("FAC-1", { follow: false })), link);
    await _expectRefusal(store.append(_makeSessionEvent("s1", "FAC-1")), link);
    await _expectRefusal(store.append(_makeSessionEvent("s2", "FAC-2")), link);
    expect(await readdir(outside)).toEqual(["FAC-1.jsonl"]);
    expect(await readFile(join(outside, "FAC-1.jsonl"), "utf8")).toBe(
      `${JSON.stringify(_makeSessionEvent("outside", "FAC-1"))}\n`,
    );
  });

  test("a read and an append refuse a directory at the place of an event file", async () => {
    const stateDir = await _makeStateDir();
    const directory = join(stateDir, "events.jsonl");
    await mkdir(directory);
    const store = createFileStore(stateDir);

    await _expectRefusal(_all(store.readFactory({ follow: false })), directory);
    expect(await _errorOf(store.append(_makeFactoryEvent("e1")))).toBeInstanceOf(Error);
    expect(await readdir(directory)).toEqual([]);
  });

  test("a state directory that is reached through a symbolic link works", async () => {
    const real = await _makeStateDir();
    const stateDir = join(await _makeStateDir(), "project");
    await symlink(real, stateDir);
    const store = createFileStore(stateDir);

    await store.append(_makeFactoryEvent("e1"));
    await store.append(_makeFactoryEvent("e2"));
    await store.append(_makeSessionEvent("s1", "FAC-1"));

    expect(await _ids(createFileStore(stateDir).readFactory({ follow: false }))).toEqual(["e1", "e2"]);
    expect(await _ids(createFileStore(stateDir).readTask("FAC-1", { follow: false }))).toEqual(["s1"]);
    expect(await readFile(join(real, "tasks", "FAC-1.jsonl"), "utf8")).toBe(
      `${JSON.stringify(_makeSessionEvent("s1", "FAC-1"))}\n`,
    );
  });
});

const EVENT_FIELDS = { factoryId: "demo", eventId: "e0", currentTime: "2026-12-01T09:14:00.000Z" };

async function _makeStateDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "factory-storage-"));
  roots.push(root);
  return root;
}

function _makeFactoryEvent(eventId: string): OrchestratorEventDto {
  return { ...EVENT_FIELDS, eventId, kind: "orchestrator", action: "started" };
}

function _makeSessionEvent(eventId: string, taskId: string): SessionEventDto {
  return { ...EVENT_FIELDS, eventId, kind: "session", taskId, sessionId: "session-1", type: "turnStarted" };
}

function _readersWait(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function _keys<K extends string>(record: Record<K, true>): K[] {
  return Object.keys(record) as K[];
}

async function _all<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function _ids(stream: AsyncIterable<{ eventId: string }>): Promise<string[]> {
  return (await _all(stream)).map((event) => event.eventId);
}

async function _errorOf(call: Promise<unknown>): Promise<Error> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof Error)) throw new Error(`the call did not fail with an Error. It gave: ${String(error)}`);
  return error;
}

async function _expectRefusal(call: Promise<unknown>, path: string): Promise<void> {
  const error = await _errorOf(call);
  expect(error.message).toContain(`'${path}' is a symbolic link, or it is not a regular file`);
}

async function _mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}
