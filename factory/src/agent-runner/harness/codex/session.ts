import * as z from "zod";
import type { Logger } from "../../../logger/types.ts";
import { type AgentEvent, type AgentSession, type Connection, LaunchException, LEAD_AGENT, type Prompt } from "../../types.ts";
import { lines } from "../lines.ts";
import { type Incoming, JsonRpcConnection } from "./connection.ts";
import { type ClientCall, INITIALIZED, initialize, type RequestId, turnInterrupt, turnStart } from "./protocol.ts";
import { StreamConverter } from "./stream.ts";

export class CodexSession implements AgentSession {
  private started = false;
  private turnId: string | null = null;
  private reasonOfCancelOrClose: string | null = null;
  private closed: Promise<void> | null = null;
  private readonly streamEnd = Promise.withResolvers<void>();

  static async open(program: Connection, thread: ClientCall, answerLimitMs: number, log: { task: string; logger: Logger }): Promise<CodexSession> {
    const link = new JsonRpcConnection(program, (method) => log.logger.emit("harness.request.unserved", { task: log.task, method }));
    const errorOutput = new ErrorOutput(program.log, log);
    void program.ended().then(({ exitCode, signal }) => {
      const exit = signal !== null ? "signal" : exitCode === 0 ? "ok" : "error";
      log.logger.emit("harness.exited", { ...errorOutput.facts(), exitCode, signal, exit });
    });
    try {
      await handshake(link, answerLimitMs);
      const answer = ThreadAnswer.safeParse(await link.callAndDropNotifications(thread, answerLimitMs));
      if (!answer.success) {
        const pathsAndTypesOfBadValues = answer.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
        throw new Error(`the adapter cannot read the answer of the Codex app-server to 'thread/start': ${pathsAndTypesOfBadValues}`);
      }
      errorOutput.sessionId = answer.data.thread.id;
      return new CodexSession(answer.data.thread.id, answer.data.model, program, link, errorOutput);
    } catch (error) {
      await program.terminate(STOP_GRACE_MS);
      const reason = error instanceof Error ? error.message : String(error);
      throw new LaunchException("failed", `cannot start a Codex session: ${reason}. ${await endOf(program, errorOutput)}`, { cause: error });
    }
  }

  private constructor(
    readonly sessionId: string,
    private readonly model: string,
    private readonly program: Connection,
    private readonly link: JsonRpcConnection,
    private readonly errorOutput: ErrorOutput,
  ) {}

  start(input: Prompt): AsyncIterable<AgentEvent[]> {
    if (this.started) {
      throw new Error(`session '${this.sessionId}' got a second prompt; one session takes one prompt. Launch a new session for the next prompt.`);
    }
    this.started = true;
    return this.events(input);
  }

  async cancel(reason: string): Promise<void> {
    this.reasonOfCancelOrClose ??= `cancelled: ${reason}`;
    if (this.turnId !== null) {
      this.link.request(turnInterrupt(this.sessionId, this.turnId));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, INTERRUPT_GRACE_MS)));
      await Promise.race([this.streamEnd.promise, late]);
      clearTimeout(timer);
    }
    // Do NOT leave the program in operation: `turn/interrupt` of Codex ends the turn, and a shell command that the agent
    // started runs on until the app-server ends.
    await this.program.terminate(STOP_GRACE_MS);
  }

  close(): Promise<void> {
    this.closed ??= (async () => {
      this.reasonOfCancelOrClose ??= "the session closed before the agent finished";
      await this.program.terminate(STOP_GRACE_MS);
    })();
    return this.closed;
  }

  private async *events(input: Prompt): AsyncGenerator<AgentEvent[]> {
    try {
      const stream = new StreamConverter(this.sessionId, this.model);
      const prompt = this.link.request(turnStart(this.sessionId, input.text));
      let readFailure: string | null = null;
      try {
        for (;;) {
          const message = await this.link.next();
          if (message === null) break;
          const events = message.kind === "notification" ? stream.convert(message.method, message.params) : this.answerEvents(message, prompt);
          const last = events.at(-1);
          if (last === undefined) continue;
          const isEnd = (last.type === "agentFinished" || last.type === "agentErrored") && last.agent === LEAD_AGENT;
          if (isEnd) this.replaceStatusOfCodexWithReasonOfCancelOrClose(last);
          yield events;
          if (isEnd) return;
        }
      } catch (error) {
        readFailure = error instanceof Error ? error.message : String(error);
        await this.stopProgramThatNothingReads();
      }
      const details = readFailure === null ? "" : ` The adapter cannot read its output: ${readFailure}.`;
      const error = this.reasonOfCancelOrClose ?? `${await endOf(this.program, this.errorOutput)} The turn of the prompt did not end.${details}`;
      yield [{ type: "agentErrored", agent: LEAD_AGENT, error }];
    } finally {
      this.streamEnd.resolve();
    }
  }

  private replaceStatusOfCodexWithReasonOfCancelOrClose(endOfLead: AgentEvent): void {
    if (endOfLead.type === "agentErrored" && this.reasonOfCancelOrClose !== null) endOfLead.error = this.reasonOfCancelOrClose;
  }

  private stopProgramThatNothingReads(): Promise<void> {
    return this.program.terminate(STOP_GRACE_MS);
  }

  private answerEvents(message: Exclude<Incoming, { kind: "request" | "notification" }>, prompt: RequestId): AgentEvent[] {
    if (message.kind === "malformed") {
      return [{ type: "agentErrored", agent: LEAD_AGENT, error: `the adapter cannot read a line of the Codex app-server: ${message.reason}` }];
    }
    const isAnswerToTurnInterrupt = message.id !== prompt;
    if (isAnswerToTurnInterrupt) return [];
    if (message.kind === "error") {
      const error = `the Codex app-server refused the request 'turn/start' with the error ${message.error.code}: ${message.error.message}`;
      return [{ type: "agentErrored", agent: LEAD_AGENT, error }];
    }
    const turn = z.object({ turn: z.object({ id: z.string().min(1) }) }).safeParse(message.result);
    if (!turn.success) {
      return [{ type: "agentErrored", agent: LEAD_AGENT, error: "the answer of the Codex app-server to 'turn/start' has no turn ID" }];
    }
    this.turnId = turn.data.turn.id;
    return [];
  }
}

export async function handshake(link: JsonRpcConnection, answerLimitMs: number): Promise<unknown> {
  const answer = await link.callAndDropNotifications(initialize(), answerLimitMs);
  link.notify(INITIALIZED);
  return answer;
}

const INTERRUPT_GRACE_MS = 10_000;
const STOP_GRACE_MS = 5_000;

const ThreadAnswer = z.object({ thread: z.object({ id: z.string().min(1) }), model: z.string() });

async function endOf(program: Connection, errorOutput: ErrorOutput): Promise<string> {
  const end = await program.ended();
  await errorOutput.ended;
  const how = end.signal === null ? `the exit status ${end.exitCode}` : `the signal ${end.signal}`;
  const tail = errorOutput.tail.trim();
  return `The harness program ended with ${how}.${tail === "" ? "" : ` Its last error output: ${tail}`}`;
}

class ErrorOutput {
  sessionId: string | null = null;
  tail = "";
  readonly ended: Promise<void>;

  constructor(
    output: ReadableStream<Uint8Array>,
    private readonly log: { task: string; logger: Logger },
  ) {
    this.ended = this.pass(output);
  }

  facts(): { task: string; session: string | null; harness: "codex" } {
    return { task: this.log.task, session: this.sessionId, harness: "codex" };
  }

  private async pass(output: ReadableStream<Uint8Array>): Promise<void> {
    const tailChars = 1_000;
    try {
      for await (const line of lines(output)) {
        this.log.logger.emit("harness.stderr", { ...this.facts(), line });
        this.tail = `${this.tail}${line}\n`.slice(-tailChars);
      }
    } catch (error) {
      this.log.logger.emit("harness.stderr.lost", { ...this.facts(), error: error instanceof Error ? error.message : String(error) });
    }
  }
}
