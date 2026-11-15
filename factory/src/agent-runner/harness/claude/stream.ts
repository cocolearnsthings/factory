import { type AgentEvent, type JsonValue, LEAD_AGENT, type StopReason } from "../../types.ts";

export class StreamConverter {
  private sessionStarted = false;
  private readonly callerOfOpenToolCall = new Map<string, { agent: string; isLead: boolean }>();
  private readonly subagents = new Map<string, Subagent>();
  private readonly backgroundRunsThatKeepPromptOpen = new Set<string>();
  private readonly notifiedWithNoToolResultAfter = new Set<string>();
  private readonly tasksOfSubagents = new Set<string>();
  private promptAnswered = false;
  private totalsOfProcess: Usage = { tokensIn: 0, tokensOut: 0, costUsd: 0 };
  private usageLimit: string | null = null;

  convert(raw: string): AgentEvent[] {
    const events: AgentEvent[] = [];
    try {
      let line: JsonValue;
      try {
        line = JSON.parse(raw) as JsonValue;
      } catch {
        throw MalformedLine.notJson(raw);
      }
      this.convertLine(object(line, "a line of the harness stream"), events);
    } catch (error) {
      if (!(error instanceof MalformedLine)) throw error;
      events.push({ type: "agentErrored", agent: LEAD_AGENT, error: error.message });
    }
    return events;
  }

  private convertLine(line: JsonObject, events: AgentEvent[]): void {
    const kind = line.type === "system" ? `system/${line.subtype}` : line.type;
    switch (kind) {
      case "system/init":
        // Claude Code writes an `init` line at the start of each turn.
        if (!this.sessionStarted) {
          events.push({ type: "agentStarted", agent: LEAD_AGENT, model: string(line.model, "model of the 'init' line") });
          this.sessionStarted = true;
        }
        events.push({ type: "turnStarted" });
        break;
      case "assistant":
        this.assistant(line, events);
        break;
      case "user":
        this.user(line, events);
        break;
      case "system/task_started":
        this.taskStarted(line);
        break;
      case "system/task_updated": {
        const patch = object(line.patch, "patch of a 'task_updated' line");
        this.taskChanged(line, patch.status, events);
        if (movedToBackgroundAfterItsTaskStartedLine(patch) && !this.tasksOfSubagents.has(string(line.task_id, "task_id of a 'task_updated' line"))) {
          this.backgroundRunsThatKeepPromptOpen.add(string(line.run_id, "run_id of a 'task_updated' line"));
        }
        break;
      }
      case "system/task_notification":
        this.taskChanged(line, line.status, events);
        if (!this.promptAnswered && typeof line.run_id === "string" && this.backgroundRunsThatKeepPromptOpen.has(line.run_id)) {
          this.notifiedWithNoToolResultAfter.add(line.run_id);
        }
        break;
      case "rate_limit_event":
        this.rateLimit(line);
        break;
      case "result":
        this.result(line, events);
        break;
      default:
    }
  }

  private assistant(line: JsonObject, events: AgentEvent[]): void {
    const message = object(line.message, "message of an 'assistant' line");
    const subagent = typeof line.agent_id === "string" ? this.startedSubagent(line.agent_id, message, events) : null;
    const agent = subagent?.name ?? LEAD_AGENT;

    for (const item of array(message.content, "message.content of an 'assistant' line")) {
      const block = object(item, "a content block of an 'assistant' line");
      if (block.type === "text") {
        const text = string(block.text, "text of a content block");
        if (text === "") continue;
        events.push({ type: "message", agent, text });
        if (subagent !== null) subagent.lastMessage = text;
      }
      if (block.type === "thinking") {
        const text = string(block.thinking, "thinking of a content block");
        if (text !== "") events.push({ type: "thought", agent, text });
      }
      if (block.type === "tool_use") {
        const toolCallId = string(block.id, "id of a 'tool_use' block");
        this.callerOfOpenToolCall.set(toolCallId, { agent, isLead: subagent === null });
        const input = block.input ?? null;
        events.push({ type: "toolCallStarted", agent, toolCallId, tool: string(block.name, "name of a 'tool_use' block"), input });
      }
    }
  }

  private startedSubagent(agentId: string, message: JsonObject, events: AgentEvent[]): Subagent {
    const subagent = this.subagents.get(agentId);
    if (subagent === undefined) throw MalformedLine.messageOfUnknownAgent(agentId);
    if (!subagent.started) {
      events.push({ type: "agentStarted", agent: subagent.name, model: string(message.model, "message.model of an 'assistant' line") });
      subagent.started = true;
    }
    return subagent;
  }

  private user(line: JsonObject, events: AgentEvent[]): void {
    const { content } = object(line.message, "message of a 'user' line");
    if (!Array.isArray(content)) return;
    for (const item of content) {
      const block = object(item, "a content block of a 'user' line");
      if (block.type !== "tool_result") continue;
      const toolCallId = string(block.tool_use_id, "tool_use_id of a 'tool_result' block");
      const caller = this.callerOfOpenToolCall.get(toolCallId);
      if (caller === undefined) throw MalformedLine.toolResultWithNoToolUse(toolCallId);
      this.callerOfOpenToolCall.delete(toolCallId);
      events.push({ type: "toolCallFinished", agent: caller.agent, toolCallId, failed: block.is_error === true, output: textOfToolResult(block.content) });
      if (caller.isLead) {
        for (const run of this.notifiedWithNoToolResultAfter) this.backgroundRunsThatKeepPromptOpen.delete(run);
        this.notifiedWithNoToolResultAfter.clear();
      }
    }
  }

  private taskStarted(line: JsonObject): void {
    const taskId = string(line.task_id, "task_id of a 'task_started' line");
    if (typeof line.subagent_type === "string") this.subagents.set(taskId, { name: line.subagent_type, started: false, lastMessage: null });
    // Do NOT count a task with a `parent_task_id`: Claude Code gives its notification to the subagent that started
    // it, and the lead gets no `result` line for it, so the prompt then never ends. UNVERIFIED: this is from the
    // Claude Code documentation only.
    if (typeof line.parent_task_id === "string") {
      this.tasksOfSubagents.add(taskId);
      return;
    }
    const claudeCodeRunsItForItsOwnOperation = line.ambient === true;
    if (line.is_backgrounded === true && !claudeCodeRunsItForItsOwnOperation) {
      this.backgroundRunsThatKeepPromptOpen.add(string(line.run_id, "run_id of a 'task_started' line"));
    }
  }

  private taskChanged(line: JsonObject, status: JsonValue | undefined, events: AgentEvent[]): void {
    const taskId = string(line.task_id, `task_id of a '${line.subtype}' line`);
    const subagent = this.subagents.get(taskId);
    if (subagent === undefined || status === undefined) return;
    const hasEnded = new Map(Object.entries({ pending: false, running: false, completed: true, failed: true, killed: true, stopped: true }));
    const name = string(status, `status of a '${line.subtype}' line`);
    const ended = hasEnded.get(name);
    if (ended === undefined) throw MalformedLine.unknownStatus(`a '${line.subtype}' line`, name, [...hasEnded.keys()]);
    if (!ended) return;
    this.subagents.delete(taskId);
    if (!subagent.started) events.push({ type: "agentStarted", agent: subagent.name, model: "unknown" });
    events.push(
      name === "completed"
        ? { type: "agentFinished", agent: subagent.name, result: subagent.lastMessage }
        : { type: "agentErrored", agent: subagent.name, error: `the subagent ended with the status '${name}'` },
    );
  }

  private rateLimit(line: JsonObject): void {
    const info = object(line.rate_limit_info, "rate_limit_info of a 'rate_limit_event' line");
    if (string(info.status, "rate_limit_info.status") !== "rejected") return;
    const resetAt = typeof info.resetsAt === "number" ? new Date(info.resetsAt * 1000) : null;
    const reset = resetAt === null || Number.isNaN(resetAt.getTime()) ? "" : ` The limit resets at ${resetAt.toISOString()}.`;
    this.usageLimit = `The provider rejected a request because of a usage limit.${reset}`;
  }

  private result(line: JsonObject, events: AgentEvent[]): void {
    const failedUnlessTheLineSaysNoError = line.is_error !== false;
    const stopReasonOfFailure: StopReason =
      line.subtype === "error_max_budget_usd" ? "budgetExhausted" : line.subtype === "error_max_turns" ? "maxTurns" : "failed";
    events.push({ type: "turnCompleted", stopReason: failedUnlessTheLineSaysNoError ? stopReasonOfFailure : "completed", ...this.usageOfTurn(line) });
    const usageLimit = this.usageLimit;
    this.usageLimit = null;
    const endsPrompt = this.endsPrompt(line);
    if (failedUnlessTheLineSaysNoError) {
      const errors = Array.isArray(line.errors) ? line.errors.filter((error) => typeof error === "string") : [];
      const apiStatus = typeof line.api_error_status === "number" ? `API status: ${line.api_error_status}.` : "";
      const parts = [`Claude Code reported the result '${line.subtype}'.`, apiStatus, ...errors, usageLimit ?? ""];
      events.push({ type: "agentErrored", agent: LEAD_AGENT, error: parts.filter((part) => part !== "").join(" ") });
    } else if (endsPrompt) {
      const answer = string(line.result, "result of a 'result' line");
      events.push({ type: "agentFinished", agent: LEAD_AGENT, result: answer === "" ? null : answer });
    }
  }

  /**
   * Claude Code gives one more `result` line, with `origin.kind:
   * "task-notification"`, for a background task whose notification no
   * model request of the turn of the prompt got.
   *
   * Do NOT end the prompt at its own `result` line: the answer of the lead
   * to that task is then lost. Do NOT use the order of `task_notification`
   * and the own `result` line alone: in real runs the notification came
   * first and Claude Code then started the turn of the notification. Do
   * NOT use `background_tasks_changed`: its list was empty before the first
   * `result` line in those runs. UNVERIFIED as a rule of Claude Code: it is
   * the rule that 10 real runs with a background subagent show.
   */
  private endsPrompt(line: JsonObject): boolean {
    const origin = originOrNullWhenAbsentOrBad(line);
    if (origin === null) {
      this.promptAnswered = true;
      this.notifiedWithNoToolResultAfter.clear();
    } else if (origin.kind === "task-notification" && typeof origin.runId === "string") {
      this.backgroundRunsThatKeepPromptOpen.delete(origin.runId);
    }
    return this.promptAnswered && this.backgroundRunsThatKeepPromptOpen.size === 0;
  }

  private usageOfTurn(line: JsonObject): Usage {
    const models = Object.values(object(line.modelUsage, "modelUsage of a 'result' line")).map((model) => object(model, "a model of modelUsage"));
    const sum = (field: string): number => models.reduce((total, model) => total + number(model[field], `modelUsage.<model>.${field}`), 0);
    const inputTokensWithCached = sum("inputTokens") + sum("cacheReadInputTokens") + sum("cacheCreationInputTokens");
    const totalsOfProcess: Usage = {
      tokensIn: inputTokensWithCached,
      tokensOut: sum("outputTokens"),
      costUsd: sum("costUSD"),
    };
    const ofTurn: Usage = {
      tokensIn: totalsOfProcess.tokensIn - this.totalsOfProcess.tokensIn,
      tokensOut: totalsOfProcess.tokensOut - this.totalsOfProcess.tokensOut,
      costUsd: totalsOfProcess.costUsd - this.totalsOfProcess.costUsd,
    };
    this.totalsOfProcess = totalsOfProcess;
    return ofTurn;
  }
}

type JsonObject = { [key: string]: JsonValue };

interface Subagent {
  name: string;
  started: boolean;
  lastMessage: string | null;
}

interface Usage {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

class MalformedLine extends Error {
  private constructor(message: string) {
    super(message);
  }

  static notJson(raw: string): MalformedLine {
    return new MalformedLine(`a line of the harness stream is not JSON (${raw.length} characters)`);
  }

  static wrongType(value: JsonValue | undefined, what: string, expected: string): MalformedLine {
    const found = value === null ? "null" : Array.isArray(value) ? "a list" : typeof value;
    return new MalformedLine(`${what} is ${found}; it must be ${expected}`);
  }

  static messageOfUnknownAgent(agentId: string): MalformedLine {
    return new MalformedLine(`an 'assistant' line names the agent ${first40Characters(agentId)}, and no 'task_started' line with a 'subagent_type' came for it`);
  }

  static toolResultWithNoToolUse(toolCallId: string): MalformedLine {
    return new MalformedLine(`a 'tool_result' block names the tool call ${first40Characters(toolCallId)}, and no 'tool_use' block came for it`);
  }

  static unknownStatus(line: string, status: string, known: string[]): MalformedLine {
    return new MalformedLine(`${line} has the status ${first40Characters(status)}; the adapter knows: ${known.join(", ")}`);
  }
}

function first40Characters(valueOfLine: string): string {
  return JSON.stringify(valueOfLine.slice(0, 40));
}

function textOfToolResult(content: JsonValue | undefined): string {
  if (typeof content === "string") return content;
  return array(content, "content of a 'tool_result' block")
    .map((item) => object(item, "a content block of a 'tool_result' block"))
    .flatMap((block) => (block.type === "text" ? [string(block.text, "text of a content block of a 'tool_result' block")] : []))
    .join("\n");
}

function movedToBackgroundAfterItsTaskStartedLine(patch: JsonObject): boolean {
  return patch.is_backgrounded === true;
}

function originOrNullWhenAbsentOrBad(resultLine: JsonObject): JsonObject | null {
  const { origin } = resultLine;
  return typeof origin === "object" && origin !== null && !Array.isArray(origin) ? origin : null;
}

function object(value: JsonValue | undefined, what: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw MalformedLine.wrongType(value, what, "an object");
  return value;
}

function array(value: JsonValue | undefined, what: string): JsonValue[] {
  if (!Array.isArray(value)) throw MalformedLine.wrongType(value, what, "a list");
  return value;
}

function string(value: JsonValue | undefined, what: string): string {
  if (typeof value !== "string") throw MalformedLine.wrongType(value, what, "a text");
  return value;
}

function number(value: JsonValue | undefined, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw MalformedLine.wrongType(value, what, "a number");
  return value;
}
