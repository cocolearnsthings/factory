import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, LOG_FILES, memoryLogger } from "./index.ts";
import type { LoggerSpec } from "./types.ts";

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const stateDirs: string[] = [];

afterEach(() => {
  for (const dir of stateDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("the file logger writes one text line for each event, in a file with the mode 0600", async () => {
  const { logger, stateDir } = _makeLogger({ type: "file" });

  logger.emit("task.claimed", { task: "FAC-1", freeSlots: 2 });
  logger.emit("task.failed", { task: "FAC-1", error: "the setup command failed: exit 3" });
  await logger.close();

  const path = join(stateDir, LOG_FILES.file);
  const [claimed, failed] = readFileSync(path, "utf8").split("\n");
  const [time, ...rest] = (claimed ?? "").split(" ");
  expect(time).toMatch(ISO_TIME);
  expect(rest.join(" ")).toBe("info task.claimed task=FAC-1 freeSlots=2");
  expect(failed).toEndWith('error task.failed task=FAC-1 error="the setup command failed: exit 3"');
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("a text line leaves out a field with the value null", async () => {
  const { logger, stderr } = _makeLogger({ type: "stderr" });

  logger.emit("task.closed", { task: "FAC-1", status: null, reason: "the tracker does not have the task" });
  await logger.close();

  expect(stderr.text()).toContain('info task.closed task=FAC-1 reason="the tracker does not have the task"\n');
});

test("the stderr logger writes the lines to the standard error and no file", async () => {
  const { logger, stateDir, stderr } = _makeLogger({ type: "stderr" });

  logger.emit("api.listening", { url: "http://127.0.0.1:4000" });
  await logger.close();

  expect(stderr.text()).toEndWith("info api.listening url=http://127.0.0.1:4000\n");
  expect(() => statSync(join(stateDir, LOG_FILES.file))).toThrow();
});

test("the jsonl logger writes one JSON object for each event, in a file with the mode 0600", async () => {
  const { logger, stateDir } = _makeLogger({ type: "jsonl" });

  logger.emit("task.closed", { task: "FAC-1", status: null, reason: "done" });
  await logger.close();

  const path = join(stateDir, LOG_FILES.jsonl);
  const [record] = _jsonLines(path);
  expect(record).toMatchObject({ level: "info", component: "task", event: "task.closed", task: "FAC-1", status: null, reason: "done" });
  expect(record?.time).toMatch(ISO_TIME);
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("an event with the level metric writes no line, and close writes the metrics", async () => {
  const { logger, stateDir } = _makeLogger({ type: "jsonl" });

  logger.emit("api.request", { route: "GET /tasks", status: 200, durationMs: 4 });
  logger.emit("api.request", { route: "GET /tasks", status: 200, durationMs: 10 });
  logger.emit("api.request", { route: "GET /tasks", status: 401, durationMs: 1 });
  await logger.close();

  const records = _jsonLines(join(stateDir, LOG_FILES.jsonl));
  expect(records.map((record) => record.event)).toEqual(["metrics"]);
  expect(records[0]).toMatchObject({ level: "metric", component: "logger" });
  expect(records[0]?.metrics).toEqual([
    { name: "factory.api.requests", unit: "1", attributes: { route: "GET /tasks", status: "200" }, kind: "counter", value: 2 },
    { name: "factory.api.request.duration", unit: "ms", attributes: { route: "GET /tasks" }, kind: "duration", count: 3, sum: 15, min: 1, max: 10 },
    { name: "factory.api.requests", unit: "1", attributes: { route: "GET /tasks", status: "401" }, kind: "counter", value: 1 },
  ]);
});

test("a counter adds the number of its value field, and skips a value that is null", async () => {
  const { logger, stateDir } = _makeLogger({ type: "jsonl" });
  const turn = { task: "FAC-1", session: "s1", harness: "claude", model: "opus", stopReason: "end_turn", durationMs: 5 };

  logger.emit("session.turn.completed", { ...turn, tokensIn: 100, tokensOut: 7, costUsd: null });
  logger.emit("session.turn.completed", { ...turn, tokensIn: 50, tokensOut: 3, costUsd: 0.25 });
  await logger.close();

  const metrics = _jsonLines(join(stateDir, LOG_FILES.jsonl)).at(-1)?.metrics as { name: string; value: number }[];
  expect(Object.fromEntries(metrics.map(({ name, value }) => [name, value]))).toEqual({
    "factory.turns": 2,
    "factory.tokens.input": 150,
    "factory.tokens.output": 10,
    "factory.cost.usd": 0.25,
  });
});

test("the text metrics line has one pair for a counter and four pairs for a duration", async () => {
  const { logger, stateDir } = _makeLogger({ type: "file" });

  logger.emit("schedule.started", { job: "nightly" });
  logger.emit("workspace.created", { task: "FAC-1", workspace: "/w/FAC-1", type: "worktree", branch: "factory/FAC-1", durationMs: 120 });
  await logger.close();

  const last = readFileSync(join(stateDir, LOG_FILES.file), "utf8").trimEnd().split("\n").at(-1) ?? "";
  expect(last.split(" ").slice(1)).toEqual([
    "metric",
    "metrics",
    "factory.schedule.runs{outcome=started}=1",
    "factory.workspace.created{type=worktree}=1",
    "factory.workspace.create.duration.count{type=worktree}=1",
    "factory.workspace.create.duration.sum{type=worktree}=120",
    "factory.workspace.create.duration.min{type=worktree}=120",
    "factory.workspace.create.duration.max{type=worktree}=120",
  ]);
});

test("the logger writes the metrics at each interval when a value changed", async () => {
  const { logger, stateDir } = _makeLogger({ type: "jsonl" }, 20);
  const metricsRecords = () => _jsonLines(join(stateDir, LOG_FILES.jsonl)).filter((record) => record.event === "metrics");

  logger.emit("task.claimed", { task: "FAC-1", freeSlots: 0 });
  await Bun.sleep(100);
  const afterTheChange = metricsRecords().length;
  await Bun.sleep(100);

  expect(afterTheChange).toBe(1);
  expect(metricsRecords().length).toBe(1);
  await logger.close();
});

test("a sink that fails does not make emit throw, and the standard error gets one line", async () => {
  const { logger, stateDir, stderr } = _makeLogger({ type: "file" });
  rmSync(stateDir, { recursive: true });
  writeFileSync(stateDir, "a file is where the state directory must be");

  logger.emit("task.lost", { task: "FAC-1" });
  logger.emit("task.lost", { task: "FAC-2" });
  await logger.close();

  expect(stderr.text()).toBe("factory: the logger 'file' failed. Log records are lost until it works again.\n");
});

test("a file logger makes the state directory when it is absent", async () => {
  const { logger, stateDir } = _makeLogger({ type: "file" });
  rmSync(stateDir, { recursive: true });

  logger.emit("task.lost", { task: "FAC-1" });
  await logger.close();

  expect(readFileSync(join(stateDir, LOG_FILES.file), "utf8")).toEndWith("warn task.lost task=FAC-1\n");
});

test("the memory logger keeps each event with its fields", () => {
  const logger = memoryLogger();

  logger.emit("task.lost", { task: "FAC-9" });

  expect(logger.records).toEqual([{ event: "task.lost", fields: { task: "FAC-9" } }]);
});

function _makeLogger(spec: LoggerSpec, metricsIntervalMs = 60_000) {
  const stateDir = mkdtempSync(join(tmpdir(), "factory-logger-"));
  stateDirs.push(stateDir);
  const written: string[] = [];
  const stderr = { write: (text: string) => written.push(text), text: () => written.join("") };
  return { logger: createLogger(spec, { stateDir, project: "demo", stderr, metricsIntervalMs }), stateDir, stderr };
}

function _jsonLines(path: string): Record<string, unknown>[] {
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
