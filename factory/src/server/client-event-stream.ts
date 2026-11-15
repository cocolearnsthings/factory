import { setTimeout as delay } from "node:timers/promises";
import type { EventDto } from "../storage/dto.ts";
import { ERROR_EVENT } from "./event-stream.ts";
import type { FeedOptions } from "./types.ts";

export class ClientError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ClientError";
  }
}

export async function* followFeed<Event extends EventDto>(
  open: (lastEventId: string | undefined, signal: AbortSignal) => Promise<Response>,
  options: FeedOptions,
  reconnectDelayMs = 1000,
): AsyncGenerator<Event> {
  const connection = new AbortController();
  const signal = options.signal === undefined ? connection.signal : AbortSignal.any([options.signal, connection.signal]);
  let lastEventId = options.afterEventId;
  try {
    while (!signal.aborted) {
      try {
        const response = await open(lastEventId, signal);
        if (response.body === null) throw new ClientError("the factory process gave an event stream with no body.");
        for await (const message of sseMessages(response.body)) {
          if (signal.aborted) return;
          const event = eventOf<Event>(message);
          lastEventId = event.eventId;
          yield event;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ClientError) throw error;
      }
      await delay(reconnectDelayMs, undefined, { signal }).catch(() => {});
    }
  } finally {
    connection.abort();
  }
}

export interface SseMessage {
  event: string;
  data: string;
}

export async function* sseMessages(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let data: string[] = [];

  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    // Server-sent events: a `\r` at the end of the buffer can be the first half of a `\r\n` that the next chunk
    // completes. It is not a line end until then.
    const lines = buffer.split(/\r\n|\n|\r(?!$)/);
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (line === "") {
        if (data.length > 0) yield { event: event === "" ? "message" : event, data: data.join("\n") };
        event = "";
        data = [];
        continue;
      }
      const colon = line.indexOf(":");
      if (colon === 0) continue;
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "data") data.push(value);
      if (field === "event") event = value;
    }
  }
}

function eventOf<Event extends EventDto>(message: SseMessage): Event {
  const sameVersion = "Make sure that this program and the factory process have the same version.";
  let value: unknown;
  try {
    value = JSON.parse(message.data);
  } catch (error) {
    throw new ClientError(`the factory process sent an event that is not JSON. ${sameVersion}`, { cause: error });
  }
  const fields = typeof value === "object" && value !== null ? (value as { message?: unknown; eventId?: unknown }) : {};
  if (message.event === ERROR_EVENT) {
    throw new ClientError(
      typeof fields.message === "string" ? fields.message : `the factory process ended the feed with a failure that has no message. ${sameVersion}`,
    );
  }
  if (typeof fields.eventId !== "string") {
    throw new ClientError(`the factory process sent an event that has no \`eventId\`. ${sameVersion}`);
  }
  return value as Event;
}
