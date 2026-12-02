import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../factory/src/config/load.ts";
import type { Config } from "../factory/src/config/types.ts";
import { EVENTS, type EventName } from "../factory/src/logger/events.ts";
import { LOG_FILES } from "../factory/src/logger/index.ts";
import { connectProject } from "../factory/src/server/client.ts";
import { envWithoutGitVariables, FACTORY_EXECUTABLE, REPO_ROOT, setUpDemo, WORKING_DIR, WORKSPACE_ROOT } from "./setup.ts";

/**
 * Runs the demo project one time with each logger type, until one task is
 * `done`. Prints, for each event and each metric of `EVENTS`, if the log of
 * each run holds it. The exit status is 0 only when each run holds each entry
 * that a run with one completed task gives.
 */
async function main(): Promise<number> {
  for (const program of [FACTORY_EXECUTABLE, COLLECTOR]) {
    if (!existsSync(program)) {
      console.error(`demo:logs: ${program} does not exist. The run needs the built executable (${join(REPO_ROOT, "dev")} build) and the OpenTelemetry collector.`);
      return 1;
    }
  }
  const entries = entriesOfTheEventTable();
  const results: { logger: LoggerType; found: Found | null }[] = [];
  for (const logger of LOGGER_TYPES) {
    const started = performance.now();
    try {
      const found = await runWithLogger(logger);
      const absent = entries.filter((entry) => entry.expected && !has(found, entry));
      console.log(`run  ${logger}  ${TASK} done  ${absent.length} absent  ${secondsSince(started)} s`);
      results.push({ logger, found });
    } catch (error) {
      console.log(`run  ${logger}  failed  ${error instanceof Error ? error.message : String(error)}`);
      results.push({ logger, found: null });
    }
  }

  const cell = (found: Found | null, entry: Entry): string => {
    if (found === null) return "no run";
    if (has(found, entry)) return "present";
    return entry.expected ? "absent" : "not expected";
  };
  const width = Math.max(...entries.map((entry) => entry.name.length));
  console.log(["kind  ", "name".padEnd(width), ...LOGGER_TYPES.map((logger) => logger.padEnd(12))].join("  "));
  for (const entry of entries) {
    console.log([entry.kind.padEnd(6), entry.name.padEnd(width), ...results.map(({ found }) => cell(found, entry).padEnd(12))].join("  ").trimEnd());
  }

  let absentCount = 0;
  let loggersWithEachEntry = 0;
  for (const { logger, found } of results) {
    if (found === null) {
      console.log(`demo:logs: ${logger}: the run did not complete`);
      continue;
    }
    const absent = entries.filter((entry) => entry.expected && !has(found, entry));
    const present = entries.filter((entry) => has(found, entry));
    console.log(`demo:logs: ${logger}: 1 task done, ${present.length} present, ${absent.length} absent, ${entries.length - present.length - absent.length} not expected`);
    absentCount += absent.length;
    if (absent.length === 0) loggersWithEachEntry += 1;
  }
  console.log(`demo:logs: ${loggersWithEachEntry} of ${LOGGER_TYPES.length} loggers, ${absentCount} absent`);
  return loggersWithEachEntry === LOGGER_TYPES.length ? 0 : 1;
}

const LOGGER_TYPES = ["file", "stderr", "jsonl", "otlp"] as const;
type LoggerType = (typeof LOGGER_TYPES)[number];

const COLLECTOR = "/usr/bin/otelcol-contrib";

const TASK = "DEMO-6";

const LIMIT_MS = { factoryStart: 30_000, sessionFromClaimToEnd: 5 * 60_000, workspaceRemoval: 30_000, processEnd: 30_000 };

interface Entry {
  kind: "event" | "metric";
  name: string;
  expected: boolean;
}

interface Found {
  events: Set<string>;
  metrics: Set<string>;
}

function has(found: Found, entry: Entry): boolean {
  return (entry.kind === "event" ? found.events : found.metrics).has(entry.name);
}

function entriesOfTheEventTable(): Entry[] {
  const noCauseInARunWithOneCompletedTask: readonly EventName[] = [
    "task.retry.scheduled",
    "task.retry.started",
    "schedule.started",
    "workspace.reused",
    "agent.started",
    "agent.finished",
  ];
  const rows = Object.entries(EVENTS).map(([name, row]) => {
    const isFailure = row.level === "warn" || row.level === "error";
    return { name, row, expected: !isFailure && !noCauseInARunWithOneCompletedTask.includes(name as EventName) };
  });
  const events = rows.flatMap(({ name, row, expected }): Entry[] => (row.level === "metric" ? [] : [{ kind: "event", name, expected }]));
  const metricNames = [...new Set(rows.flatMap(({ row }) => row.metrics.map((metric) => metric.name)))];
  const metrics = metricNames.map((name): Entry => {
    const expected = rows.some((source) => source.expected && source.row.metrics.some((metric) => metric.name === name));
    return { kind: "metric", name, expected };
  });
  return [...events, ...metrics];
}

async function runWithLogger(logger: LoggerType): Promise<Found> {
  await setUpDemo();
  const collector = logger === "otlp" ? await startCollector() : null;
  try {
    const spec = collector === null ? `{ type: ${logger} }` : `{ type: otlp, endpoint: "${collector.endpoint}" }`;
    appendFileSync(join(WORKING_DIR, "factory.yaml"), `logger: ${spec}\n`);
    const config = await loadConfig(WORKING_DIR);
    const standardError = await runFactoryUntilTheTaskIsDone(config);
    if (collector !== null) return foundInOtlp(await collector.stopAndRead());
    if (logger === "stderr") return foundInText(standardError);
    if (logger === "jsonl") return foundInJsonLines(readFileSync(join(config.stateDir, LOG_FILES.jsonl), "utf8"));
    return foundInText(readFileSync(join(config.stateDir, LOG_FILES.file), "utf8"));
  } finally {
    await collector?.stopAndRead();
  }
}

/** Answers the text that the factory process wrote to the standard error. */
async function runFactoryUntilTheTaskIsDone(config: Config): Promise<string> {
  const factory = Bun.spawn([FACTORY_EXECUTABLE, "run", "--project", WORKING_DIR], {
    cwd: REPO_ROOT,
    env: envWithoutGitVariables(),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const standardError = new Response(factory.stderr).text();
  try {
    const client = connectProject(config.stateDir);
    await eventually(LIMIT_MS.factoryStart, async () => {
      if (factory.exitCode !== null) throw new Error(`'factory run' ended with the status ${factory.exitCode} before the start:\n${await standardError}`);
      return existsSync(join(config.stateDir, "endpoint.json")) ? undefined : "the state directory has no endpoint.json";
    });
    await client.pauseProject();
    await client.resumeProject();
    await eventually(LIMIT_MS.sessionFromClaimToEnd, async () => {
      if (factory.exitCode !== null) throw new Error(`'factory run' ended with the status ${factory.exitCode} during the session:\n${await standardError}`);
      const status = (await client.listTasks()).find((info) => info.task.id === TASK)?.task.status;
      return status === "done" ? undefined : `${TASK} has the status '${status}'`;
    });
    await eventually(LIMIT_MS.workspaceRemoval, () =>
      existsSync(join(WORKSPACE_ROOT, TASK)) ? `the worktree of ${TASK} is not removed` : undefined,
    );
  } finally {
    factory.kill("SIGTERM");
    const ended = await Promise.race([factory.exited, Bun.sleep(LIMIT_MS.processEnd).then(() => null)]);
    if (ended === null) {
      factory.kill("SIGKILL");
      throw new Error(`'factory run' (process ${factory.pid}) did not end ${LIMIT_MS.processEnd / 1000} s after SIGTERM`);
    }
  }
  if (factory.exitCode !== 0) throw new Error(`'factory run' ended with the status ${factory.exitCode} after SIGTERM:\n${await standardError}`);
  return standardError;
}

function foundInText(log: string): Found {
  const found: Found = { events: new Set(), metrics: new Set() };
  for (const line of log.split("\n")) {
    const [_time, level, event, ...pairs] = line.split(" ");
    if (level !== "metric") {
      if (event !== undefined) found.events.add(event);
      continue;
    }
    for (const pair of pairs) {
      const series = /^[^{=]+/.exec(pair)?.[0] ?? "";
      found.metrics.add(series);
      found.metrics.add(series.replace(/\.count$/, ""));
    }
  }
  return found;
}

function foundInJsonLines(log: string): Found {
  const found: Found = { events: new Set(), metrics: new Set() };
  for (const record of jsonLinesOf(log) as { event: string; metrics?: { name: string }[] }[]) {
    if (record.event === "metrics") for (const metric of record.metrics ?? []) found.metrics.add(metric.name);
    else found.events.add(record.event);
  }
  return found;
}

function foundInOtlp(exported: string): Found {
  interface Export {
    resourceLogs?: { scopeLogs: { logRecords: { eventName?: string; body: { stringValue: string } }[] }[] }[];
    resourceMetrics?: { scopeMetrics: { metrics: { name: string }[] }[] }[];
  }
  const found: Found = { events: new Set(), metrics: new Set() };
  for (const body of jsonLinesOf(exported) as Export[]) {
    for (const resource of body.resourceLogs ?? []) {
      for (const record of resource.scopeLogs.flatMap((scope) => scope.logRecords)) found.events.add(record.eventName ?? record.body.stringValue);
    }
    for (const resource of body.resourceMetrics ?? []) {
      for (const metric of resource.scopeMetrics.flatMap((scope) => scope.metrics)) found.metrics.add(metric.name);
    }
  }
  return found;
}

function jsonLinesOf(text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

interface Collector {
  endpoint: string;
  /** Answers the text of the file of the exporter. A second call answers the same text. */
  stopAndRead(): Promise<string>;
}

async function startCollector(): Promise<Collector> {
  const dir = mkdtempSync(join(tmpdir(), "demo-logs-collector-"));
  const freePort = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = freePort.port;
  await freePort.stop(true);
  const endpoint = `http://127.0.0.1:${port}`;
  const exported = join(dir, "exported.jsonl");
  const config = join(dir, "collector.yaml");
  writeFileSync(
    config,
    [
      "receivers:",
      `  otlp: { protocols: { http: { endpoint: "127.0.0.1:${port}" } } }`,
      "exporters:",
      `  file: { path: "${exported}" }`,
      "service:",
      "  telemetry: { metrics: { level: none } }",
      "  pipelines:",
      "    logs: { receivers: [otlp], exporters: [file] }",
      "    metrics: { receivers: [otlp], exporters: [file] }",
      "",
    ].join("\n"),
  );
  const collector = Bun.spawn([COLLECTOR, "--config", config], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const standardError = new Response(collector.stderr).text();
  let text: string | undefined;
  const stopAndRead = async (): Promise<string> => {
    if (text !== undefined) return text;
    collector.kill("SIGTERM");
    await collector.exited;
    text = existsSync(exported) ? readFileSync(exported, "utf8") : "";
    rmSync(dir, { recursive: true, force: true });
    return text;
  };
  try {
    await eventually(LIMIT_MS.processEnd, async () => {
      if (collector.exitCode !== null) throw new Error(`'${COLLECTOR} --config ${config}' ended with the status ${collector.exitCode}:\n${await standardError}`);
      const answer = await fetch(`${endpoint}/v1/logs`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null);
      return answer?.ok ? undefined : `the collector does not answer on ${endpoint}`;
    });
  } catch (error) {
    await stopAndRead();
    throw error;
  }
  return { endpoint, stopAndRead };
}

async function eventually(limitMs: number, problem: () => Promise<string | undefined> | string | undefined): Promise<void> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const read = await problem();
    if (read === undefined) return;
    if (performance.now() > deadline) throw new Error(`${read} (after a wait of ${limitMs / 1000} s)`);
    await Bun.sleep(200);
  }
}

function secondsSince(start: number): string {
  return ((performance.now() - start) / 1000).toFixed(1);
}

process.exit(await main());
