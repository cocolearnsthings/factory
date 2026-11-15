import { type AgentEvent, type AgentSession, type Connection, LEAD_AGENT, type Prompt } from "../../types.ts";
import { lines } from "../lines.ts";
import { StreamConverter } from "./stream.ts";

export class ClaudeSession implements AgentSession {
  private started = false;
  private reasonOfCancelOrClose: string | null = null;
  private closed: Promise<void> | null = null;
  private readonly stdin: WritableStreamDefaultWriter<Uint8Array>;
  private logTail = "";
  private readonly logRead: Promise<void>;

  constructor(
    readonly sessionId: string,
    private readonly program: Connection,
    private readonly removePrivateFile: () => Promise<void>,
  ) {
    this.stdin = program.writable.getWriter();
    this.logRead = this.passLog();
  }

  start(input: Prompt): AsyncIterable<AgentEvent[]> {
    if (this.started) {
      throw new Error(`session '${this.sessionId}' got a second prompt; one session takes one prompt. Launch a new session for the next prompt.`);
    }
    this.started = true;
    return this.events(this.writePrompt(input));
  }

  async cancel(reason: string): Promise<void> {
    this.reasonOfCancelOrClose ??= `cancelled: ${reason}`;
    await this.program.terminate(STOP_GRACE_MS);
  }

  close(): Promise<void> {
    this.closed ??= (async () => {
      this.reasonOfCancelOrClose ??= "the session closed before the agent finished";
      await this.program.terminate(STOP_GRACE_MS);
      await this.removePrivateFile();
    })();
    return this.closed;
  }

  private async *events(promptFailure: Promise<string | null>): AsyncGenerator<AgentEvent[]> {
    const stream = new StreamConverter();
    let readFailure: string | null = null;
    try {
      for await (const line of lines(this.program.readable)) {
        const events = stream.convert(line);
        const last = events.at(-1);
        if (last === undefined) continue;
        yield events;
        if ((last.type === "agentFinished" || last.type === "agentErrored") && last.agent === LEAD_AGENT) return;
      }
    } catch (error) {
      readFailure = error instanceof Error ? error.message : String(error);
      await this.stopProgramThatNothingReads();
    }

    const end = await this.program.ended();
    await this.logRead;
    const how = end.signal === null ? `the exit status ${end.exitCode}` : `the signal ${end.signal}`;
    const details = [
      [" It did not get the prompt: ", await promptFailure],
      [" The adapter cannot read its output: ", readFailure],
      [" Its last error output: ", this.logTail.trim() === "" ? null : this.logTail.trim()],
    ].flatMap(([label, text]) => (text === null ? [] : [`${label}${text}`]));
    const error = this.reasonOfCancelOrClose ?? `the harness program ended with ${how} before the result line of the prompt.${details.join("")}`;
    yield [{ type: "agentErrored", agent: LEAD_AGENT, error }];
  }

  private stopProgramThatNothingReads(): Promise<void> {
    return this.program.terminate(STOP_GRACE_MS);
  }

  private async writePrompt(input: Prompt): Promise<string | null> {
    const message = { type: "user", message: { role: "user", content: [{ type: "text", text: input.text }] } };
    try {
      await this.stdin.write(new TextEncoder().encode(`${JSON.stringify(message)}\n`));
      return null;
    } catch (error) {
      void this.program.terminate(STOP_GRACE_MS);
      return error instanceof Error ? error.message : String(error);
    }
  }

  private async passLog(): Promise<void> {
    const tailChars = 1_000;
    try {
      for await (const line of lines(this.program.log)) {
        console.error(`claude: session ${this.sessionId}: ${line}`);
        this.logTail = `${this.logTail}${line}\n`.slice(-tailChars);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`claude: session ${this.sessionId}: cannot read the error output of the harness program: ${reason}. Its later errors are lost.`);
    }
  }
}

const STOP_GRACE_MS = 5_000;
