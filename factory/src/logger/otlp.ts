import type { FieldValue, LogRecord, Metric, MetricsSnapshot, Sink } from "./types.ts";

/**
 * OTLP over HTTP with JSON, for an OpenTelemetry collector. The sink keeps
 * the records and posts them at each `flush`, to `<endpoint>/v1/logs`. It
 * posts the metrics to `<endpoint>/v1/metrics`. A post that fails loses its
 * records.
 */
export function otlpSink(options: { endpoint: string; project: string }): Sink {
  const kept: LogRecord[] = [];
  const resource = { attributes: attributesOf({ "service.name": "factory", "factory.project": options.project }) };
  const scope = { name: "factory" };
  const post = async (path: string, body: object): Promise<void> => {
    const answerLimitMsSoThatCloseEnds = 10_000;
    const url = `${options.endpoint.replace(/\/+$/, "")}${path}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(answerLimitMsSoThatCloseEnds),
    });
    if (!response.ok) throw new Error(`POST ${url} gave the status ${response.status}`);
  };

  return {
    event(record) {
      kept.push(record);
      return false;
    },
    async flush(snapshot) {
      const records = kept.splice(0);
      if (records.length === 0 && snapshot === null) return false;
      await Promise.all([
        records.length === 0 ? null : post("/v1/logs", { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: records.map(logRecordOf) }] }] }),
        snapshot === null ? null : post("/v1/metrics", { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: metricsOf(snapshot) }] }] }),
      ]);
      return true;
    },
    close() {},
  };
}

function logRecordOf({ time, level, event, fields }: LogRecord): object {
  const severityNumber = { info: 9, warn: 13, error: 17 }[level];
  return {
    timeUnixNano: nanosOf(time),
    severityNumber,
    severityText: level.toUpperCase(),
    eventName: event,
    body: { stringValue: event },
    attributes: attributesOf(fields),
  };
}

function metricsOf({ time, startTime, metrics }: MetricsSnapshot): object[] {
  const CUMULATIVE = 2;
  const times = { startTimeUnixNano: nanosOf(startTime), timeUnixNano: nanosOf(time) };
  const pointsOfName = Map.groupBy(metrics, (metric) => metric.name);
  return [...pointsOfName].map(([name, points]) => {
    const { unit, kind } = points[0] as Metric;
    const dataPoints = points.map((point) => {
      const attributes = attributesOf(point.attributes);
      if (point.kind === "duration") return { ...times, attributes, count: String(point.count), sum: point.sum, min: point.min, max: point.max };
      const value = Number.isInteger(point.value) ? { asInt: String(point.value) } : { asDouble: point.value };
      return { ...times, attributes, ...value };
    });
    return kind === "counter"
      ? { name, unit, sum: { aggregationTemporality: CUMULATIVE, isMonotonic: true, dataPoints } }
      : { name, unit, histogram: { aggregationTemporality: CUMULATIVE, dataPoints } };
  });
}

function attributesOf(fields: Readonly<Record<string, FieldValue>>): object[] {
  return Object.entries(fields).flatMap(([key, value]): object[] => {
    if (value === null) return [];
    if (typeof value === "string") return [{ key, value: { stringValue: value } }];
    if (typeof value === "boolean") return [{ key, value: { boolValue: value } }];
    return [{ key, value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value } }];
  });
}

function nanosOf(isoTime: string): string {
  return `${Date.parse(isoTime)}000000`;
}
