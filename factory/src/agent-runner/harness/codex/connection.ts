import type { Connection } from "../../types.ts";
import { lines } from "../lines.ts";
import { answerTo, type ClientCall, type RequestId, type ServerRequest } from "./protocol.ts";

export class JsonRpcConnection {
  private readonly lines: AsyncGenerator<string>;
  private readonly stdin: WritableStreamDefaultWriter<Uint8Array>;
  private writes: Promise<void> = Promise.resolve();
  private nextId = 1;
  private openRead: string | null = null;

  constructor(program: Connection) {
    this.lines = lines(program.readable);
    this.stdin = program.writable.getWriter();
  }

  request(call: ClientCall): RequestId {
    const id = this.nextId++;
    this.send({ id, ...call });
    return id;
  }

  notify(notification: { method: string }): void {
    this.send(notification);
  }

  next(): Promise<Exclude<Incoming, { kind: "request" }> | null> {
    return this.asTheOneReader("next", () => this.readAndAnswerRequests());
  }

  async callAndDropNotifications(call: ClientCall, limitMs: number): Promise<unknown> {
    const answer = this.asTheOneReader(`the call '${call.method}'`, async () => {
      const id = this.request(call);
      for (;;) {
        const message = await this.readAndAnswerRequests();
        if (message === null) throw new Error(`the Codex app-server ended before it answered '${call.method}'`);
        if (message.kind === "malformed") throw new Error(`the adapter cannot read a line of the Codex app-server: ${message.reason}`);
        if (message.kind === "notification" || message.id !== id) continue;
        if (message.kind === "result") return message.result;
        throw new Error(`the Codex app-server refused the request '${call.method}' with the error ${message.error.code}: ${message.error.message}`);
      }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the Codex app-server gave no answer to '${call.method}' in ${limitMs} ms`)), limitMs);
    });
    ignoreFailureOfReadThatStaysOpenAfterTheTimeLimit(answer);
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async asTheOneReader<T>(read: string, run: () => Promise<T>): Promise<T> {
    if (this.openRead !== null) {
      throw new Error(`the connection has one reader: ${read} started while ${this.openRead} is open. Wait for the end of the earlier read.`);
    }
    this.openRead = read;
    try {
      return await run();
    } finally {
      this.openRead = null;
    }
  }

  private async readAndAnswerRequests(): Promise<Exclude<Incoming, { kind: "request" }> | null> {
    for (;;) {
      const line = await this.lines.next();
      if (line.done) return null;
      const message = parseLine(line.value);
      if (message.kind !== "request") return message;
      const answer = answerTo(message);
      this.send({ id: message.id, ...answer });
      if ("error" in answer) {
        console.error(`codex: the app-server sent the request '${message.method}', which the adapter does not serve. The request got an error answer.`);
      }
    }
  }

  private send(message: object): void {
    const bytes = new TextEncoder().encode(`${JSON.stringify(message)}\n`);
    this.writes = this.writes.then(() => this.stdin.write(bytes)).catch(ignoreClosedStdinNextGivesNull);
  }
}

function ignoreFailureOfReadThatStaysOpenAfterTheTimeLimit(read: Promise<unknown>): void {
  read.catch(() => {});
}

function ignoreClosedStdinNextGivesNull(): void {}

export type Incoming =
  | { kind: "result"; id: RequestId; result: unknown }
  | { kind: "error"; id: RequestId; error: { code: number; message: string } }
  | ({ kind: "request" } & ServerRequest)
  | { kind: "notification"; method: string; params: unknown }
  | { kind: "malformed"; reason: string };

export function parseLine(line: string): Incoming {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { kind: "malformed", reason: `a line of ${line.length} characters is not JSON` };
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return { kind: "malformed", reason: `a line of ${line.length} characters is JSON, and it is not an object` };
  }
  const { id, method, params, error } = message as Record<string, unknown>;
  const hasId = typeof id === "string" || typeof id === "number";
  if (typeof method === "string") {
    return hasId ? { kind: "request", id, method, params } : { kind: "notification", method, params };
  }
  if (hasId && "result" in message) return { kind: "result", id, result: message.result };
  if (hasId && isRpcError(error)) return { kind: "error", id, error: { code: error.code, message: error.message } };
  return {
    kind: "malformed",
    reason: `a JSON object with the keys [${Object.keys(message).join(", ")}] is not a request, a notification, or an answer`,
  };
}

function isRpcError(error: unknown): error is { code: number; message: string } {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as Record<string, unknown>;
  return typeof code === "number" && typeof message === "string";
}
