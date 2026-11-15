import type { EventDto } from "../storage/dto.ts";

export const EVENT_STREAM = "text/event-stream";

export const ERROR_EVENT = "error";

export function eventStream(feed: AsyncIterable<EventDto>): ReadableStream<Uint8Array> {
  const messages = (async function* (): AsyncGenerator<string> {
    // Bun sends the headers of an answer with the first chunk of its body. A client waits for the
    // headers, also when the feed has no event.
    yield ": open\n\n";
    try {
      for await (const event of feed) yield `id: ${event.eventId}\ndata: ${JSON.stringify(event)}\n\n`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      yield `event: ${ERROR_EVENT}\ndata: ${JSON.stringify({ message })}\n\n`;
    }
  })();
  const encoder = new TextEncoder();
  let cancelled = false;
  const pullOnlyWhenTheConnectionCanTake = { highWaterMark: 0 };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await messages.next();
        if (cancelled) return;
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      },
      async cancel() {
        cancelled = true;
        await messages.return(undefined);
      },
    },
    pullOnlyWhenTheConnectionCanTake,
  );
}
