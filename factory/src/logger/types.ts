import type { EventName, Events, Level } from "./events.ts";

/** One call writes the log line of the event and adds to each metric of the event. It does not throw. */
export interface Logger {
  emit<E extends EventName>(event: E, fields: Events[E]): void;
}

/** `close` writes the last metrics and ends the sink. */
export interface OwnedLogger extends Logger {
  close(): Promise<void>;
}

export type LoggerSpec = { type: "file" } | { type: "stderr" } | { type: "jsonl" } | { type: "otlp"; endpoint: string };

export const LOGGER_TYPES = ["file", "stderr", "jsonl", "otlp"] as const satisfies readonly LoggerSpec["type"][];

export type FieldValue = string | number | boolean | null;

export interface LogRecord {
  time: string;
  level: Exclude<Level, "metric">;
  component: string;
  event: EventName;
  fields: Readonly<Record<string, FieldValue>>;
}

/** Each value is cumulative since the start of the process. */
export interface MetricsSnapshot {
  time: string;
  startTime: string;
  metrics: readonly Metric[];
}

export type Metric = { name: string; unit: string; attributes: Readonly<Record<string, string>> } & (
  | { kind: "counter"; value: number }
  | { kind: "duration"; count: number; sum: number; min: number; max: number }
);

/**
 * `event` gets each record with a level that is not `metric`. `flush` gets
 * the metrics when a value changed since the last call, and `null` when none
 * changed. `event` and `flush` answer `true` when the call wrote to the
 * destination, and `false` when it had nothing to write or only kept the
 * record. A method can throw or reject. The logger reports the failure.
 */
export interface Sink {
  event(record: LogRecord): boolean;
  flush(metrics: MetricsSnapshot | null): boolean | Promise<boolean>;
  close(): void | Promise<void>;
}
