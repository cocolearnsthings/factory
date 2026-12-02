import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type EventName, type EventRow, EVENTS, type MetricRow } from "./events.ts";
import { jsonlSink } from "./jsonl.ts";
import { otlpSink } from "./otlp.ts";
import { textSink } from "./text.ts";
import type { FieldValue, Logger, LoggerSpec, Metric, MetricsSnapshot, OwnedLogger, Sink } from "./types.ts";

/** The names of the files that a logger writes in the state directory. */
export const LOG_FILES = { file: "factory.log", jsonl: "factory.log.jsonl" } as const;

/**
 * `stderr` gets the lines of the type `stderr`, and one line when the sink
 * fails and one when it works again. Only a test passes `metricsIntervalMs`.
 */
export function createLogger(
  spec: LoggerSpec,
  options: { stateDir: string; project: string; stderr: TextStream; metricsIntervalMs?: number },
): OwnedLogger {
  return loggerOver(sinkOf(spec, options), {
    reportFailure: (state) => {
      const consequence = state === "fails" ? "Log records are lost until it works again." : "";
      options.stderr.write(`factory: the logger '${spec.type}' ${state === "fails" ? "failed" : "works again"}. ${consequence}\n`);
    },
    metricsIntervalMs: options.metricsIntervalMs ?? 60_000,
  });
}

/** For a test that does not read the log. */
export const nullLogger: Logger = { emit() {} };

/** For a test that reads what a component emitted. */
export function memoryLogger(): Logger & { readonly records: EmittedRecord[] } {
  const records: EmittedRecord[] = [];
  return { records, emit: (event, fields) => void records.push({ event, fields }) };
}

export interface EmittedRecord {
  event: EventName;
  fields: Readonly<Record<string, FieldValue>>;
}

export interface TextStream {
  write(text: string): unknown;
}

function sinkOf(spec: LoggerSpec, options: { stateDir: string; project: string; stderr: TextStream }): Sink {
  const appendTo = (file: string) => (line: string) => {
    mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });
    appendFileSync(join(options.stateDir, file), line, { mode: 0o600 });
  };
  switch (spec.type) {
    case "file":
      return textSink(appendTo(LOG_FILES.file));
    case "stderr":
      return textSink((line) => void options.stderr.write(line));
    case "jsonl":
      return jsonlSink(appendTo(LOG_FILES.jsonl));
    case "otlp":
      return otlpSink({ endpoint: spec.endpoint, project: options.project });
  }
}

function loggerOver(
  sink: Sink,
  options: { reportFailure(state: "fails" | "works"): void; metricsIntervalMs: number },
): OwnedLogger {
  const startTime = new Date().toISOString();
  const metrics = new Map<string, Metric>();
  let changedSinceFlush = false;
  let sinkFails = false;

  const neverThrows = async (work: () => boolean | void | Promise<boolean | void>): Promise<void> => {
    try {
      const wrote = await work();
      if (wrote !== true) return;
      if (sinkFails) report("works");
      sinkFails = false;
    } catch {
      if (!sinkFails) report("fails");
      sinkFails = true;
    }
  };
  const report = (state: "fails" | "works"): void => {
    try {
      options.reportFailure(state);
    } catch {
      // `emit` must not throw, and no other place can take the line when the standard error is closed.
    }
  };
  const snapshot = (): MetricsSnapshot => ({ time: new Date().toISOString(), startTime, metrics: [...metrics.values()].map((metric) => ({ ...metric })) });
  const flush = (always: boolean): Promise<void> => {
    const hasNews = always ? metrics.size > 0 : changedSinceFlush;
    changedSinceFlush = false;
    return neverThrows(() => sink.flush(hasNews ? snapshot() : null));
  };
  const timer = setInterval(() => void flush(false), options.metricsIntervalMs);
  timer.unref();

  return {
    emit(event, fields) {
      const row: EventRow<string> = EVENTS[event];
      const values = fields as Readonly<Record<string, FieldValue>>;
      for (const metric of row.metrics) changedSinceFlush = add(metrics, metric, values) || changedSinceFlush;
      if (row.level === "metric") return;
      const record = { time: new Date().toISOString(), level: row.level, component: event.slice(0, event.indexOf(".")), event, fields: values };
      void neverThrows(() => sink.event(record));
    },

    async close() {
      clearInterval(timer);
      await flush(true);
      await neverThrows(() => sink.close());
    },
  };
}

function add(metrics: Map<string, Metric>, row: MetricRow<string>, fields: Readonly<Record<string, FieldValue>>): boolean {
  const amount = row.value === undefined ? 1 : fields[row.value];
  if (typeof amount !== "number") return false;
  const attributes = { ...Object.fromEntries(row.attributes.map((field) => [field, String(fields[field] ?? "none")])), ...row.fixed };
  const key = JSON.stringify([row.name, attributes]);
  const before = metrics.get(key);
  if (row.kind === "counter") {
    const value = (before?.kind === "counter" ? before.value : 0) + amount;
    metrics.set(key, { name: row.name, unit: row.unit, attributes, kind: "counter", value });
  } else {
    const { count, sum, min, max } = before?.kind === "duration" ? before : { count: 0, sum: 0, min: amount, max: amount };
    metrics.set(key, {
      name: row.name,
      unit: row.unit,
      attributes,
      kind: "duration",
      count: count + 1,
      sum: sum + amount,
      min: Math.min(min, amount),
      max: Math.max(max, amount),
    });
  }
  return true;
}
