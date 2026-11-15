import { describe, expect, test } from "bun:test";
import type { OrchestratorEventDto } from "../storage/dto.ts";
import { ClientError, followFeed, sseMessages } from "./client-event-stream.ts";

describe("followFeed", () => {
  test("gives each event one time, and connects again after each loss with the eventId of the last event", async () => {
    const events = _makeEvents(3);
    const rig = _makeRig([
      () => Promise.reject(new Error("the connection was refused")),
      () => _makeAnswer(events.slice(0, 2), "ends"),
      (signal) => _makeAnswer(events.slice(2), "stays open", signal),
    ]);

    const given: OrchestratorEventDto[] = [];
    for await (const event of followFeed<OrchestratorEventDto>(rig.open, {}, 1)) {
      given.push(event);
      if (given.length === 3) break;
    }

    expect(given).toEqual(events);
    expect(rig.lastEventIds).toEqual([undefined, undefined, "event-2"]);
  });

  test("starts after the eventId that the reader has", async () => {
    const abort = new AbortController();
    const rig = _makeRig([
      (signal) => {
        abort.abort();
        return _makeAnswer([], "stays open", signal);
      },
    ]);

    const given = await Array.fromAsync(followFeed(rig.open, { afterEventId: "event-41", signal: abort.signal }, 1));

    expect(given).toEqual([]);
    expect(rig.lastEventIds).toEqual(["event-41"]);
  });

  test("a reader that stops closes the connection; it is not a loss of the stream", async () => {
    let signalOfOpen: AbortSignal | undefined;
    const rig = _makeRig([
      (signal) => {
        signalOfOpen = signal;
        return _makeAnswer(_makeEvents(2), "stays open", signal);
      },
    ]);

    for await (const event of followFeed<OrchestratorEventDto>(rig.open, {}, 1)) {
      expect(event.eventId).toBe("event-1");
      break;
    }

    expect(rig.lastEventIds).toEqual([undefined]);
    expect(signalOfOpen?.aborted).toBe(true);
  });

  test("an event that is not JSON ends the feed with a ClientError", async () => {
    const rig = _makeRig([() => Promise.resolve(new Response("id: event-1\ndata: not JSON\n\n"))]);

    const error = await Array.fromAsync(followFeed(rig.open, {}, 1)).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).message).toStartWith("the factory process sent an event that is not JSON.");
    expect(rig.lastEventIds).toEqual([undefined]);
  });

  test("gives no event after the signal aborts", async () => {
    const abort = new AbortController();
    const rig = _makeRig([(signal) => _makeAnswer(_makeEvents(2), "stays open", signal)]);

    const given: string[] = [];
    for await (const event of followFeed<OrchestratorEventDto>(rig.open, { signal: abort.signal }, 1)) {
      given.push(event.eventId);
      abort.abort();
    }

    expect(given).toEqual(["event-1"]);
    expect(rig.lastEventIds).toEqual([undefined]);
  });

  test("a ClientError of `open` ends the feed with that error", async () => {
    const noFactoryProcess = new ClientError("no factory process runs for this project (state directory /state/demo).");
    const rig = _makeRig([() => _makeAnswer(_makeEvents(1), "ends"), () => Promise.reject(noFactoryProcess)]);

    const given: string[] = [];
    const error = await (async () => {
      for await (const event of followFeed<OrchestratorEventDto>(rig.open, {}, 1)) given.push(event.eventId);
    })().catch((caught: unknown) => caught);

    expect(error).toBe(noFactoryProcess);
    expect(given).toEqual(["event-1"]);
    expect(rig.lastEventIds).toEqual([undefined, "event-1"]);
  });

  test("a failure that the factory process sends in the stream ends the feed with a ClientError of its message", async () => {
    const [event] = _makeEvents(1);
    const body = `id: event-1\ndata: ${JSON.stringify(event)}\n\nevent: error\ndata: {"message":"the store holds no event with the eventId 'x'"}\n\n`;
    const rig = _makeRig([() => Promise.resolve(new Response(body))]);

    const given: string[] = [];
    const error = await (async () => {
      for await (const next of followFeed<OrchestratorEventDto>(rig.open, {}, 1)) given.push(next.eventId);
    })().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).message).toBe("the store holds no event with the eventId 'x'");
    expect(given).toEqual(["event-1"]);
    expect(rig.lastEventIds).toEqual([undefined]);
  });
});

describe("sseMessages", () => {
  test("gives the data of each message", async () => {
    expect(await _read(["id: 7\ndata: first\n\n", "id: 8\ndata: second\n\n"])).toEqual(["first", "second"]);
  });

  test("gives the `event` field of a message, and `message` for a message with no such field", async () => {
    const stream = new Response("event: error\ndata: a\n\ndata: b\n\n").body as ReadableStream<Uint8Array>;

    expect(await Array.fromAsync(sseMessages(stream))).toEqual([
      { event: "error", data: "a" },
      { event: "message", data: "b" },
    ]);
  });

  test("joins the data lines of one message with a line feed", async () => {
    expect(await _read(["data: YHOO\ndata: +2\ndata: 10\n\n"])).toEqual(["YHOO\n+2\n10"]);
  });

  test("removes only one space after the colon", async () => {
    expect(await _read(["data:test\n\ndata:  test\n\n"])).toEqual(["test", " test"]);
  });

  test("reads a data line with no colon as an empty line", async () => {
    expect(await _read(["data\ndata\n\n"])).toEqual(["\n"]);
  });

  test("ignores a comment line and a field that it does not use", async () => {
    expect(await _read([": keep-alive\n\nretry: 10\nid: 3\ndatabase: x\ndata: 73857293\n\n"])).toEqual(["73857293"]);
  });

  test("gives no message for a block with no data", async () => {
    expect(await _read(["id: 1\n\ndata: next\n\n"])).toEqual(["next"]);
  });

  test("reads the three line ends of the standard", async () => {
    expect(await _read(["data: a\r\n\r\ndata: b\r\rdata: c\n\n"])).toEqual(["a", "b", "c"]);
  });

  test("reads a message that comes in parts, also when a part ends between `\\r` and `\\n`", async () => {
    expect(await _read(["da", "ta: a ", "b\r", "\n\r", "\ndata: next\n\n"])).toEqual(["a b", "next"]);
  });

  test("reads a character that comes in two parts", async () => {
    const bytes = new TextEncoder().encode("data: é\n\n");

    expect(await _readBytes([bytes.slice(0, 7), bytes.slice(7)])).toEqual(["é"]);
  });

  test("drops a last message that has no empty line after it", async () => {
    expect(await _read(["data: complete\n\ndata: cut"])).toEqual(["complete"]);
  });
});

function _makeEvents(count: number): OrchestratorEventDto[] {
  return Array.from({ length: count }, (_, index) => ({
    factoryId: "demo",
    eventId: `event-${index + 1}`,
    currentTime: "2026-12-01T09:00:00.000Z",
    kind: "orchestrator",
    action: index % 2 === 0 ? "paused" : "resumed",
  }));
}

function _makeAnswer(events: OrchestratorEventDto[], end: "ends" | "stays open", signal?: AbortSignal): Promise<Response> {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(": open\n\n"));
      for (const event of events) controller.enqueue(encoder.encode(`id: ${event.eventId}\ndata: ${JSON.stringify(event)}\n\n`));
      if (end === "ends") controller.close();
      else if (signal?.aborted) controller.error(signal.reason);
      else signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
    },
  });
  return Promise.resolve(new Response(body));
}

function _makeRig(answers: ((signal: AbortSignal) => Promise<Response>)[]) {
  const lastEventIds: (string | undefined)[] = [];
  return {
    lastEventIds,
    open(lastEventId: string | undefined, signal: AbortSignal): Promise<Response> {
      const answer = answers[lastEventIds.length];
      lastEventIds.push(lastEventId);
      if (answer === undefined) throw new Error(`the test has no answer for the request ${lastEventIds.length}`);
      return answer(signal);
    },
  };
}

async function _read(chunks: string[]): Promise<string[]> {
  const encoder = new TextEncoder();
  return await _readBytes(chunks.map((chunk) => encoder.encode(chunk)));
}

async function _readBytes(chunks: Uint8Array[]): Promise<string[]> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return (await Array.fromAsync(sseMessages(stream))).map((message) => message.data);
}
