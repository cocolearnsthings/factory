import * as z from "zod";
import { type AgentEvent, type JsonValue, LEAD_AGENT } from "../../types.ts";

export class StreamConverter {
  private readonly subagents = new Map<string, string>();
  private readonly lastMessageOfThread = new Map<string, string>();
  private readonly totals = new Map<string, { tokensIn: number; tokensOut: number }>();

  constructor(
    private readonly threadId: string,
    private readonly model: string,
  ) {}

  convert(method: string, params: unknown): AgentEvent[] {
    try {
      switch (method) {
        case "turn/started":
          if (ThreadScope.parse(params).threadId !== this.threadId) return [];
          this.lastMessageOfThread.delete(this.threadId);
          return [{ type: "agentStarted", agent: LEAD_AGENT, model: this.model }, { type: "turnStarted" }];
        case "item/started":
          return this.itemStarted(ItemNotification.parse(params));
        case "item/completed":
          return this.itemCompleted(ItemNotification.parse(params));
        case "turn/plan/updated": {
          const { threadId, plan } = PlanUpdated.parse(params);
          return [{ type: "planUpdated", agent: this.agentOf(threadId), entries: plan.map(({ step, status }) => ({ content: step, status })) }];
        }
        case "thread/tokenUsage/updated": {
          const { threadId, tokenUsage } = TokenUsageUpdated.parse(params);
          this.totals.set(threadId, { tokensIn: tokenUsage.total.inputTokens, tokensOut: tokenUsage.total.outputTokens });
          return [];
        }
        case "turn/completed":
          return this.turnCompleted(TurnCompleted.parse(params));
        case "error": {
          const appServerTriesAgainOrTurnCompletedRepeatsTheError: AgentEvent[] = [];
          return appServerTriesAgainOrTurnCompletedRepeatsTheError;
        }
        default:
          return [];
      }
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      const pathsAndTypesOfBadValues = error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
      return [{ type: "agentErrored", agent: LEAD_AGENT, error: `the adapter cannot read a '${method}' notification of the Codex app-server: ${pathsAndTypesOfBadValues}` }];
    }
  }

  private itemStarted({ threadId, item }: z.infer<typeof ItemNotification>): AgentEvent[] {
    const call = toolCallOrNull(item);
    if (call === null) return [];
    return [{ type: "toolCallStarted", agent: this.agentOf(threadId), toolCallId: call.toolCallId, tool: call.tool, input: call.input }];
  }

  private itemCompleted({ threadId, item }: z.infer<typeof ItemNotification>): AgentEvent[] {
    switch (item.type) {
      case "agentMessage": {
        const { text } = AgentMessage.parse(item);
        if (text === "") return [];
        this.lastMessageOfThread.set(threadId, text);
        return [{ type: "message", agent: this.agentOf(threadId), text }];
      }
      case "reasoning": {
        const { summary, content } = Reasoning.parse(item);
        const text = [...summary, ...content].join("\n");
        return text === "" ? [] : [{ type: "thought", agent: this.agentOf(threadId), text }];
      }
      case "subAgentActivity":
        return this.subAgentActivity(SubAgentActivity.parse(item));
      default: {
        const call = toolCallOrNull(item);
        if (call === null) return [];
        return [{ type: "toolCallFinished", agent: this.agentOf(threadId), toolCallId: call.toolCallId, failed: call.failed, output: call.output }];
      }
    }
  }

  private subAgentActivity({ agentThreadId, agentPath, kind }: z.infer<typeof SubAgentActivity>): AgentEvent[] {
    const agent = agentPath.split("/").at(-1) || agentThreadId;
    switch (kind) {
      case "started":
        this.subagents.set(agentThreadId, agent);
        return [{ type: "agentStarted", agent, model: "unknown" }];
      case "completed":
        return [{ type: "agentFinished", agent, result: this.lastMessageOfThread.get(agentThreadId) ?? null }];
      case "interrupted":
        return [{ type: "agentErrored", agent, error: "the subagent ended with the status 'interrupted'" }];
      case "interacted":
        return [];
    }
  }

  private turnCompleted({ threadId, turn }: z.infer<typeof TurnCompleted>): AgentEvent[] {
    const isTurnOfSubagentWhoseEndComesInSubAgentActivity = threadId !== this.threadId;
    if (isTurnOfSubagentWhoseEndComesInSubAgentActivity) return [];
    const totals = [...this.totals.values()];
    const usage: AgentEvent = {
      type: "turnCompleted",
      stopReason: turn.status,
      tokensIn: totals.reduce((sum, total) => sum + total.tokensIn, 0),
      tokensOut: totals.reduce((sum, total) => sum + total.tokensOut, 0),
      costUsd: null,
    };
    if (turn.status === "completed") return [usage, { type: "agentFinished", agent: LEAD_AGENT, result: this.lastMessageOfThread.get(threadId) ?? null }];
    const cause = turn.error ? ` ${[turn.error.message, turn.error.additionalDetails ?? ""].filter((part) => part !== "").join(" ")}` : "";
    return [usage, { type: "agentErrored", agent: LEAD_AGENT, error: `Codex reported the turn status '${turn.status}'.${cause}` }];
  }

  private agentOf(threadId: string): string {
    if (threadId === this.threadId) return LEAD_AGENT;
    const threadIdIsTheNameOfSubagentWithNoStartedActivity = threadId;
    return this.subagents.get(threadId) ?? threadIdIsTheNameOfSubagentWithNoStartedActivity;
  }
}

interface ToolCall {
  toolCallId: string;
  tool: string;
  input: JsonValue;
  failed: boolean;
  output: string;
}

function toolCallOrNull(item: z.infer<typeof ItemNotification>["item"]): ToolCall | null {
  switch (item.type) {
    case "commandExecution": {
      const { id, command, cwd, status, aggregatedOutput } = CommandExecution.parse(item);
      return { toolCallId: id, tool: item.type, input: { command, cwd }, failed: status !== "completed", output: aggregatedOutput ?? "" };
    }
    case "fileChange": {
      const { id, changes, status } = FileChange.parse(item);
      return { toolCallId: id, tool: item.type, input: { changes }, failed: status !== "completed", output: "" };
    }
    case "mcpToolCall": {
      const call = McpToolCall.parse(item);
      const textOfResult = (call.result?.content ?? []).flatMap((block) => (block.type === "text" ? [TextBlock.parse(block).text] : [])).join("\n");
      return {
        toolCallId: call.id,
        tool: `mcp__${call.server}__${call.tool}`,
        input: call.arguments,
        failed: call.status !== "completed",
        output: call.error?.message ?? textOfResult,
      };
    }
    case "collabAgentToolCall": {
      const { id, tool, status, prompt, model, receiverThreadIds } = CollabAgentToolCall.parse(item);
      return { toolCallId: id, tool, input: { prompt, model, receiverThreadIds }, failed: status !== "completed", output: "" };
    }
    default:
      return null;
  }
}

const ThreadScope = z.object({ threadId: z.string() });

const ItemNotification = ThreadScope.extend({ item: z.looseObject({ type: z.string() }) });

const AgentMessage = z.object({ text: z.string() });

const Reasoning = z.object({ summary: z.array(z.string()), content: z.array(z.string()) });

const CommandExecution = z.object({
  id: z.string(),
  command: z.string(),
  cwd: z.string(),
  status: z.enum(["inProgress", "completed", "failed", "declined"]),
  aggregatedOutput: z.string().nullable(),
});

const FileChange = z.object({
  id: z.string(),
  changes: z.array(z.json()),
  status: z.enum(["inProgress", "completed", "failed", "declined"]),
});

const McpToolCall = z.object({
  id: z.string(),
  server: z.string(),
  tool: z.string(),
  arguments: z.json(),
  status: z.enum(["inProgress", "completed", "failed"]),
  result: z.object({ content: z.array(z.looseObject({ type: z.string() })) }).nullable(),
  error: z.object({ message: z.string() }).nullable(),
});

const TextBlock = z.object({ text: z.string() });

const CollabAgentToolCall = z.object({
  id: z.string(),
  tool: z.string(),
  status: z.enum(["inProgress", "completed", "failed", "interrupted"]),
  prompt: z.string().nullable(),
  model: z.string().nullable(),
  receiverThreadIds: z.array(z.string()),
});

const SubAgentActivity = z.object({
  agentThreadId: z.string(),
  agentPath: z.string(),
  kind: z.enum(["started", "interacted", "interrupted", "completed"]),
});

const PlanUpdated = ThreadScope.extend({
  plan: z.array(z.object({ step: z.string(), status: z.enum(["pending", "inProgress", "completed"]) })),
});

const TokenBreakdown = z.object({ inputTokens: z.number(), outputTokens: z.number() });

const TokenUsageUpdated = ThreadScope.extend({ tokenUsage: z.object({ total: TokenBreakdown }) });

const TurnCompleted = ThreadScope.extend({
  turn: z.object({
    status: z.enum(["completed", "interrupted", "failed"]),
    error: z.object({ message: z.string(), additionalDetails: z.string().nullish() }).nullish(),
  }),
});
