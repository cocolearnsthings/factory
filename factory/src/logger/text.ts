import type { FieldValue, Metric, Sink } from "./types.ts";

/**
 * One line for each record: `<ISO time> <level> <event> key=value ...`. A
 * field with the value `null` is not in the line. The metrics are one line
 * with the level `metric` and the event `metrics`.
 */
export function textSink(write: (line: string) => void): Sink {
  return {
    event({ time, level, event, fields }) {
      const pairs = Object.entries(fields).flatMap(([key, value]) => (value === null ? [] : [`${key}=${textOf(value)}`]));
      write(`${[time, level, event, ...pairs].join(" ")}\n`);
      return true;
    },
    flush(snapshot) {
      if (snapshot === null) return false;
      write(`${[snapshot.time, "metric", "metrics", ...snapshot.metrics.flatMap(pairsOf)].join(" ")}\n`);
      return true;
    },
    close() {},
  };
}

function pairsOf(metric: Metric): string[] {
  const attributes = Object.entries(metric.attributes).map(([key, value]) => `${key}=${textOf(value)}`);
  const series = attributes.length === 0 ? "" : `{${attributes.join(",")}}`;
  if (metric.kind === "counter") return [`${metric.name}${series}=${metric.value}`];
  return (["count", "sum", "min", "max"] as const).map((part) => `${metric.name}.${part}${series}=${metric[part]}`);
}

function textOf(value: Exclude<FieldValue, null>): string {
  if (typeof value !== "string") return String(value);
  const needsNoQuotes = /^[^\s"=,{}]+$/.test(value);
  return needsNoQuotes ? value : JSON.stringify(value);
}
