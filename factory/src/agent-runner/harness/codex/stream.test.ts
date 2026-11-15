import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES_DIR } from "../../../../tests/support/project.ts";
import { type AgentEvent, LEAD_AGENT } from "../../types.ts";
import { StreamConverter } from "./stream.ts";
import { type CodexSchema, generateCodexSchema } from "./testing.ts";

describe("codex stream: the events of a real session", () => {
  test("a turn of the lead gives agentStarted with the model, turnStarted, each message and each tool call, then turnCompleted and agentFinished with the last message", () => {
    const { events } = _convertSession("done");

    expect(events.map(_summary)).toEqual([
      "agentStarted lead gpt-6-luna",
      "turnStarted",
      "message lead I’ll create `hello.txt` with the requested single line.",
      "toolCallStarted lead commandExecution",
      "toolCallFinished lead ok",
      "message lead QUOKKA-7319",
      "turnCompleted completed 28197 117 null",
      "agentFinished lead QUOKKA-7319",
    ]);
  });

  test("one batch is the events of one notification, and a notification that the converter does not convert gives no event", () => {
    const { batches, notifications } = _convertSession("done");
    const methodsWithNoEvent = new Set(notifications.filter((_, index) => batches[index]?.length === 0).map(({ method }) => method));

    expect(batches.find((batch) => batch.length > 0)).toEqual([{ type: "agentStarted", agent: LEAD_AGENT, model: "gpt-6-luna" }, { type: "turnStarted" }]);
    expect(batches.at(-1)?.map((event) => event.type)).toEqual(["turnCompleted", "agentFinished"]);
    expect([...methodsWithNoEvent].sort()).toEqual([
      "hook/completed",
      "hook/started",
      "item/completed",
      "item/started",
      "remoteControl/status/changed",
      "thread/started",
      "thread/status/changed",
      "thread/tokenUsage/updated",
    ]);
  });

  test("a command gives toolCallStarted with the command and the working directory, and toolCallFinished with the output of the command", () => {
    const { events } = _convertSession("with-subagent");

    const toolCallId = "exec-e717247c-f6a3-4f61-a453-6291ae08d010";
    expect(events.filter((event) => "toolCallId" in event && event.toolCallId === toolCallId)).toEqual([
      { type: "toolCallStarted", agent: "count_ls_entries", toolCallId, tool: "commandExecution", input: { command: "/bin/bash -lc ls", cwd: "/workspace" } },
      { type: "toolCallFinished", agent: "count_ls_entries", toolCallId, failed: false, output: "README.md\ncheck.sh\nfactory.yaml\ngreet.sh\n" },
    ]);
  });

  test("a command that wrote nothing has the output null in the stream, and it gives an empty output", () => {
    const { events, notifications } = _convertSession("done");
    const completed = notifications.flatMap(({ method, params }) => {
      const { item } = params as { item?: { type: string; aggregatedOutput: unknown } };
      return method === "item/completed" && item?.type === "commandExecution" ? [item.aggregatedOutput] : [];
    });

    expect(completed).toEqual([null]);
    expect(events.flatMap((event) => (event.type === "toolCallFinished" ? [event.output] : []))).toEqual([""]);
  });

  test("a tool of an MCP server gives the tool name in the form mcp__<server>__<tool>, the arguments as the input, and the text of the result as the output", () => {
    const { events } = _convertSession("with-tool-server");

    const toolCallId = "exec-4fa5de79-29e8-4c9e-8567-739e22b40fa1";
    expect(events.filter((event) => event.type === "toolCallStarted" || event.type === "toolCallFinished")).toEqual([
      { type: "toolCallStarted", agent: LEAD_AGENT, toolCallId, tool: "mcp__words__record_word", input: { word: "WOMBAT" } },
      { type: "toolCallFinished", agent: LEAD_AGENT, toolCallId, failed: false, output: "recorded WOMBAT" },
    ]);
  });

  test("a file change gives the tool name fileChange, the changes as the input, and an empty output", () => {
    const { events } = _convertSession("with-file-change");

    const toolCallId = "exec-c73bf890-170c-462a-86b9-d3688585f3e6";
    expect(events.filter((event) => "toolCallId" in event && event.toolCallId === toolCallId)).toEqual([
      { type: "toolCallStarted", agent: LEAD_AGENT, toolCallId, tool: "fileChange", input: { changes: [{ path: "/workspace/a.txt", kind: { type: "add" }, diff: "a\n" }] } },
      { type: "toolCallFinished", agent: LEAD_AGENT, toolCallId, failed: false, output: "" },
    ]);
  });

  test("a real reasoning item, which has no text, gives no event", () => {
    const { batches, notifications } = _convertSession("done");
    const ofReasoning = notifications.flatMap(({ params }, index) => ((params as { item?: { type: string } }).item?.type === "reasoning" ? [batches[index]] : []));

    expect(ofReasoning.length).toBeGreaterThan(0);
    expect(ofReasoning.every((batch) => batch?.length === 0)).toBe(true);
  });
});

describe("codex stream: the tokens of a turn, in real sessions", () => {
  test("the tokens of turnCompleted are the last usage total of the thread, tokensIn includes the cached tokens, and the cost is null", () => {
    const { events, notifications } = _convertSession("done");
    const totals = notifications.flatMap(({ method, params }) => (method === "thread/tokenUsage/updated" ? [_usageTotal(params)] : []));
    const last = totals.at(-1)!;

    expect(totals.length).toBeGreaterThan(1);
    expect(last.cachedInputTokens).toBeGreaterThan(0);
    expect(last.totalTokens).toBe(last.inputTokens + last.outputTokens);
    expect(events.filter((event) => event.type === "turnCompleted")).toEqual([
      { type: "turnCompleted", stopReason: "completed", tokensIn: last.inputTokens, tokensOut: last.outputTokens, costUsd: null },
    ]);
  });

  test("the tokens of a turn with a subagent are the sum of the last totals of the lead thread and of the subagent thread", () => {
    const { events, notifications, threadId } = _convertSession("with-subagent");
    const lastTotals = new Map<string, ReturnType<typeof _usageTotal>>();
    for (const { method, params } of notifications) {
      if (method === "thread/tokenUsage/updated") lastTotals.set((params as { threadId: string }).threadId, _usageTotal(params));
    }
    const [lead, subagent] = [lastTotals.get(threadId)!, [...lastTotals].find(([thread]) => thread !== threadId)![1]];

    expect(lastTotals.size).toBe(2);
    expect(subagent.inputTokens).toBeGreaterThan(0);
    expect(events.filter((event) => event.type === "turnCompleted")).toEqual([
      {
        type: "turnCompleted",
        stopReason: "completed",
        tokensIn: lead.inputTokens + subagent.inputTokens,
        tokensOut: lead.outputTokens + subagent.outputTokens,
        costUsd: null,
      },
    ]);
  });
});

describe("codex stream: the end of a turn, in real sessions", () => {
  test("the status of the turn is the stop reason: completed gives agentFinished of the lead with its last message, and interrupted and failed give agentErrored with the status and the error of Codex", () => {
    const lastTwo = (name: string): AgentEvent[] => _convertSession(name).events.slice(-2);

    expect(lastTwo("done")).toEqual([
      { type: "turnCompleted", stopReason: "completed", tokensIn: 28197, tokensOut: 117, costUsd: null },
      { type: "agentFinished", agent: LEAD_AGENT, result: "QUOKKA-7319" },
    ]);
    expect(lastTwo("interrupted")).toEqual([
      { type: "turnCompleted", stopReason: "interrupted", tokensIn: 14047, tokensOut: 111, costUsd: null },
      { type: "agentErrored", agent: LEAD_AGENT, error: "Codex reported the turn status 'interrupted'." },
    ]);
    expect(lastTwo("failed")).toEqual([
      { type: "turnCompleted", stopReason: "failed", tokensIn: 0, tokensOut: 0, costUsd: null },
      {
        type: "agentErrored",
        agent: LEAD_AGENT,
        error: expect.stringMatching(
          /^Codex reported the turn status 'failed'\. unexpected status 404 Not Found: The model `no-such-model-7` does not exist or you do not have access to it\./,
        ),
      },
    ]);
  });

  test("an error notification that the app-server tries again gives no event: the turn ends only at turn/completed", () => {
    const { batches, notifications } = _convertSession("failed");
    const retries = notifications.flatMap(({ method, params }, index) =>
      method === "error" && (params as { willRetry: boolean }).willRetry ? [batches[index]] : [],
    );

    expect(retries.length).toBeGreaterThan(1);
    expect(retries.every((batch) => batch?.length === 0)).toBe(true);
  });
});

describe("codex stream: a subagent, in a real session", () => {
  test("the items of the lead about a subagent give agentStarted and agentFinished with the name of the subagent, each step of the subagent carries its name, and its result is its last message", () => {
    const { events } = _convertSession("with-subagent");

    expect(events.map(_summary)).toEqual([
      "agentStarted lead gpt-6-luna",
      "turnStarted",
      "agentStarted count_ls_entries unknown",
      "toolCallStarted count_ls_entries commandExecution",
      "toolCallFinished count_ls_entries ok",
      "toolCallStarted lead wait",
      "message count_ls_entries `ls` printed 4 entries.",
      "agentFinished count_ls_entries `ls` printed 4 entries.",
      "toolCallFinished lead ok",
      "message lead `ls` printed 4 entries.",
      "turnCompleted completed 70337 234 null",
      "agentFinished lead `ls` printed 4 entries.",
    ]);
  });

  test("the turn/started and the turn/completed of the subagent thread give no event: the session has one turn and ends with the lead", () => {
    const { batches, notifications, threadId } = _convertSession("with-subagent");
    const ofSubagent = notifications.flatMap(({ method, params }, index) =>
      (method === "turn/started" || method === "turn/completed") && (params as { threadId: string }).threadId !== threadId ? [batches[index]] : [],
    );

    expect(ofSubagent).toEqual([[], []]);
  });
});

describe("codex stream: constructed notifications, which no real session has", () => {
  let schema: CodexSchema;
  beforeAll(() => {
    schema = generateCodexSchema();
  });
  afterAll(() => schema?.close());

  test("a turn/plan/updated notification that is valid against the schema of the installed codex gives planUpdated with each step and its status", () => {
    const planUpdated = {
      method: "turn/plan/updated",
      params: {
        threadId: "thr_lead",
        turnId: "turn_1",
        explanation: null,
        plan: [
          { step: "Create a.txt", status: "completed" },
          { step: "Create b.txt", status: "inProgress" },
          { step: "Commit", status: "pending" },
        ],
      },
    };

    const events = new StreamConverter("thr_lead", "gpt-test").convert(planUpdated.method, planUpdated.params);

    expect(schema.problems("ServerNotification.json", planUpdated)).toEqual([]);
    expect(events).toEqual([
      {
        type: "planUpdated",
        agent: LEAD_AGENT,
        entries: [
          { content: "Create a.txt", status: "completed" },
          { content: "Create b.txt", status: "inProgress" },
          { content: "Commit", status: "pending" },
        ],
      },
    ]);
  });

  test("a reasoning item with a text, valid against the schema, gives thought with the lines of the summary and of the content", () => {
    const reasoning = {
      method: "item/completed",
      params: { threadId: "thr_lead", turnId: "turn_1", completedAtMs: 0, item: { type: "reasoning", id: "rs_1", summary: ["I read the task."], content: ["The file is absent."] } },
    };

    const events = new StreamConverter("thr_lead", "gpt-test").convert(reasoning.method, reasoning.params);

    expect(schema.problems("ServerNotification.json", reasoning)).toEqual([]);
    expect(events).toEqual([{ type: "thought", agent: LEAD_AGENT, text: "I read the task.\nThe file is absent." }]);
  });

  test("a command with the status failed, valid against the schema, gives toolCallFinished with failed true and its output", () => {
    const real = _notifications("with-subagent").find(({ method, params }) => method === "item/completed" && (params as { item: { type: string } }).item.type === "commandExecution")!;
    const { item, ...scope } = real.params as { item: object };
    const failed = { method: real.method, params: { ...scope, item: { ...item, id: "exec-1", status: "failed", exitCode: 2, aggregatedOutput: "ls: no such file\n" } } };

    const events = new StreamConverter("thr_lead", "gpt-test").convert(failed.method, failed.params);

    expect(schema.problems("ServerNotification.json", failed)).toEqual([]);
    expect(events).toMatchObject([{ type: "toolCallFinished", toolCallId: "exec-1", failed: true, output: "ls: no such file\n" }]);
  });

  test("an MCP tool call with an error and no result, valid against the schema, gives toolCallFinished with failed true and the message of the error", () => {
    const real = _notifications("with-tool-server").find(({ method, params }) => method === "item/completed" && (params as { item: { type: string } }).item.type === "mcpToolCall")!;
    const { item, ...scope } = real.params as { item: object };
    const failed = { method: real.method, params: { ...scope, item: { ...item, id: "exec-1", status: "failed", result: null, error: { message: "the server refused the word" } } } };

    const events = new StreamConverter("thr_lead", "gpt-test").convert(failed.method, failed.params);

    expect(schema.problems("ServerNotification.json", failed)).toEqual([]);
    expect(events).toMatchObject([{ type: "toolCallFinished", toolCallId: "exec-1", failed: true, output: "the server refused the word" }]);
  });

  test("a step of a thread that no subAgentActivity item named carries the ID of the thread as the agent", () => {
    const message = { threadId: "thr_other", item: { type: "agentMessage", id: "msg_1", text: "ok" } };

    expect(new StreamConverter("thr_lead", "gpt-test").convert("item/completed", message)).toEqual([{ type: "message", agent: "thr_other", text: "ok" }]);
  });

  test("a notification with a field of a wrong type gives agentErrored of the lead, with the name of the field and without its value", () => {
    const secret = "the-content-of-a-message";

    const events = new StreamConverter("thr_lead", "gpt-test").convert("turn/completed", { threadId: "thr_lead", turn: { status: secret } });

    expect(events).toEqual([
      {
        type: "agentErrored",
        agent: LEAD_AGENT,
        error: expect.stringMatching(/^the adapter cannot read a 'turn\/completed' notification of the Codex app-server: turn\.status: /),
      },
    ]);
    expect(JSON.stringify(events)).not.toContain(secret);
  });
});

interface Notification {
  method: string;
  params: unknown;
}

function _notifications(name: string): Notification[] {
  return readFileSync(join(FIXTURES_DIR, "codex-streams", `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Notification);
}

function _convertSession(name: string): { threadId: string; notifications: Notification[]; batches: AgentEvent[][]; events: AgentEvent[] } {
  const notifications = _notifications(name);
  const started = notifications.find(({ method }) => method === "thread/started");
  if (started === undefined) throw new Error(`the fixture '${name}' has no 'thread/started' line`);
  const { thread } = started.params as { thread: { id: string; model: string } };
  const converter = new StreamConverter(thread.id, thread.model);
  const batches = notifications.map(({ method, params }) => converter.convert(method, params));
  return { threadId: thread.id, notifications, batches, events: batches.flat() };
}

function _usageTotal(params: unknown): { inputTokens: number; cachedInputTokens: number; outputTokens: number; totalTokens: number } {
  return (params as { tokenUsage: { total: { inputTokens: number; cachedInputTokens: number; outputTokens: number; totalTokens: number } } }).tokenUsage.total;
}

function _summary(event: AgentEvent): string {
  switch (event.type) {
    case "agentStarted":
      return `agentStarted ${event.agent} ${event.model}`;
    case "agentFinished":
      return `agentFinished ${event.agent} ${event.result}`;
    case "agentErrored":
      return `agentErrored ${event.agent} ${event.error}`;
    case "turnStarted":
      return "turnStarted";
    case "turnCompleted":
      return `turnCompleted ${event.stopReason} ${event.tokensIn} ${event.tokensOut} ${event.costUsd}`;
    case "message":
    case "thought":
      return `${event.type} ${event.agent} ${event.text}`;
    case "toolCallStarted":
      return `toolCallStarted ${event.agent} ${event.tool}`;
    case "toolCallFinished":
      return `toolCallFinished ${event.agent} ${event.failed ? "failed" : "ok"}`;
    case "planUpdated":
      return `planUpdated ${event.agent} ${event.entries.length}`;
  }
}
