import { afterEach, expect, test } from "bun:test";
import { createLogger } from "./index.ts";

let receiver: ReturnType<typeof _makeReceiver> | null = null;

afterEach(async () => {
  await receiver?.stop();
  receiver = null;
});

test("the otlp logger posts the events to /v1/logs and the metrics to /v1/metrics at close", async () => {
  receiver = _makeReceiver(200);
  const { logger, stderr } = _makeLogger(receiver.endpoint);

  logger.emit("task.claimed", { task: "FAC-1", freeSlots: 2 });
  logger.emit("task.closed", { task: "FAC-1", status: null, reason: "sessionFinished" });
  logger.emit("loop.beat", { state: "running", outcome: "ok", durationMs: 12.5 });
  expect(receiver.bodies).toEqual([]);
  await logger.close();

  const resource = {
    attributes: [
      { key: "service.name", value: { stringValue: "factory" } },
      { key: "factory.project", value: { stringValue: "demo" } },
    ],
  };
  const time = expect.stringMatching(/^\d{19}$/);
  const times = { startTimeUnixNano: time, timeUnixNano: time };
  const cumulative = 2;
  expect(receiver.bodies.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
    {
      path: "/v1/logs",
      contentType: "application/json",
      body: {
        resourceLogs: [
          {
            resource,
            scopeLogs: [
              {
                scope: { name: "factory" },
                logRecords: [
                  {
                    timeUnixNano: time,
                    severityNumber: 9,
                    severityText: "INFO",
                    eventName: "task.claimed",
                    body: { stringValue: "task.claimed" },
                    attributes: [
                      { key: "task", value: { stringValue: "FAC-1" } },
                      { key: "freeSlots", value: { intValue: "2" } },
                    ],
                  },
                  {
                    timeUnixNano: time,
                    severityNumber: 9,
                    severityText: "INFO",
                    eventName: "task.closed",
                    body: { stringValue: "task.closed" },
                    attributes: [
                      { key: "task", value: { stringValue: "FAC-1" } },
                      { key: "reason", value: { stringValue: "sessionFinished" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      path: "/v1/metrics",
      contentType: "application/json",
      body: {
        resourceMetrics: [
          {
            resource,
            scopeMetrics: [
              {
                scope: { name: "factory" },
                metrics: [
                  {
                    name: "factory.tasks.claimed",
                    unit: "1",
                    sum: { aggregationTemporality: cumulative, isMonotonic: true, dataPoints: [{ ...times, attributes: [], asInt: "1" }] },
                  },
                  {
                    name: "factory.tasks.closed",
                    unit: "1",
                    sum: {
                      aggregationTemporality: cumulative,
                      isMonotonic: true,
                      dataPoints: [{ ...times, attributes: [{ key: "status", value: { stringValue: "none" } }], asInt: "1" }],
                    },
                  },
                  {
                    name: "factory.loop.beats",
                    unit: "1",
                    sum: {
                      aggregationTemporality: cumulative,
                      isMonotonic: true,
                      dataPoints: [
                        {
                          ...times,
                          attributes: [
                            { key: "state", value: { stringValue: "running" } },
                            { key: "outcome", value: { stringValue: "ok" } },
                          ],
                          asInt: "1",
                        },
                      ],
                    },
                  },
                  {
                    name: "factory.loop.beat.duration",
                    unit: "ms",
                    histogram: {
                      aggregationTemporality: cumulative,
                      dataPoints: [{ ...times, attributes: [], count: "1", sum: 12.5, min: 12.5, max: 12.5 }],
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  ]);
  expect(stderr.text()).toBe("");
});

test("the otlp logger posts the events of each interval, and one metric with two attribute values is one metric with two points", async () => {
  receiver = _makeReceiver(200);
  const { logger } = _makeLogger(receiver.endpoint, 20);

  logger.emit("task.closed", { task: "FAC-1", status: "done", reason: "sessionFinished" });
  logger.emit("task.closed", { task: "FAC-2", status: "cancelled", reason: "taskCancelled" });
  await _until(() => receiver?.bodies.length === 2);
  await logger.close();

  const metrics = receiver.bodies.find(({ path }) => path === "/v1/metrics")?.body as {
    resourceMetrics: { scopeMetrics: { metrics: { name: string; sum: { dataPoints: unknown[] } }[] }[] }[];
  };
  const closed = metrics.resourceMetrics[0]?.scopeMetrics[0]?.metrics.filter(({ name }) => name === "factory.tasks.closed");
  expect(closed).toHaveLength(1);
  expect(closed?.[0]?.sum.dataPoints).toHaveLength(2);
});

test("a collector that refuses a post gives one line on the standard error, and the factory process continues", async () => {
  receiver = _makeReceiver(503);
  const { logger, stderr } = _makeLogger(receiver.endpoint);

  logger.emit("task.lost", { task: "FAC-1" });
  await logger.close();

  expect(stderr.text()).toBe("factory: the logger 'otlp' failed. Log records are lost until it works again.\n");
});

function _makeLogger(endpoint: string, metricsIntervalMs = 60_000) {
  const written: string[] = [];
  const stderr = { write: (text: string) => written.push(text), text: () => written.join("") };
  return { logger: createLogger({ type: "otlp", endpoint }, { stateDir: "/no-state-directory", project: "demo", stderr, metricsIntervalMs }), stderr };
}

function _makeReceiver(status: number) {
  const bodies: { path: string; contentType: string | null; body: unknown }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push({ path: new URL(request.url).pathname, contentType: request.headers.get("content-type"), body: await request.json() });
      return new Response("{}", { status });
    },
  });
  return { bodies, endpoint: `http://127.0.0.1:${server.port}/`, stop: () => server.stop(true) };
}

async function _until(condition: () => boolean): Promise<void> {
  const limit = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > limit) throw new Error("the receiver did not get the two bodies in 5 seconds");
    await Bun.sleep(5);
  }
}
