import type { Sink } from "./types.ts";

/**
 * One JSON object for each line. A record has `time`, `level`, `component`,
 * `event`, and each field of the event. The metrics are one object with the
 * level `metric` and the event `metrics`.
 */
export function jsonlSink(write: (line: string) => void): Sink {
  return {
    event({ fields, ...record }) {
      write(`${JSON.stringify({ ...record, ...fields })}\n`);
      return true;
    },
    flush(snapshot) {
      if (snapshot === null) return false;
      const { time, startTime, metrics } = snapshot;
      write(`${JSON.stringify({ time, level: "metric", component: "logger", event: "metrics", startTime, metrics })}\n`);
      return true;
    },
    close() {},
  };
}
