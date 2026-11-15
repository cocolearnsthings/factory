import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { FIXTURES_DIR } from "../../../../tests/support/project.ts";
import { type AgentEvent, LEAD_AGENT } from "../../types.ts";
import { StreamConverter } from "./stream.ts";

describe("claude stream: the events of a real session", () => {
  test("a session with a background subagent gives the events of the lead and of the subagent, in the order of the stream", () => {
    const { events } = _convertSession(_stdoutLines("with-subagent"));

    expect(events.map(_summary)).toEqual([
      "agentStarted lead claude-haiku-5-5",
      "turnStarted",
      "toolCallStarted lead Bash",
      "toolCallFinished lead ok",
      "toolCallStarted lead Bash",
      "toolCallFinished lead ok",
      "toolCallStarted lead Agent",
      "toolCallFinished lead ok",
      "agentStarted reviewer claude-haiku-5-5",
      "message reviewer approve",
      "agentFinished reviewer approve",
      "message lead The reviewer is running in the b",
      "turnCompleted completed 78309 975",
      "turnStarted",
      "message lead The reviewer approved. Review mo",
      "toolCallStarted lead Bash",
      "toolCallFinished lead ok",
      "toolCallStarted lead ToolSearch",
      "toolCallFinished lead ok",
      "toolCallStarted lead mcp__tracker__tracker_set_status",
      "toolCallStarted lead mcp__tracker__tracker_comment",
      "toolCallFinished lead ok",
      "toolCallFinished lead ok",
      "message lead FAC-1 is done. `hello.txt` is in",
      "turnCompleted completed 82751 700",
      "agentFinished lead FAC-1 is done. `hello.txt` is in",
    ]);
  });

  test("one batch is the events of one line, and a line with no event gives no batch entry", () => {
    const converter = new StreamConverter();

    const batches = _stdoutLines("done").map((line) => converter.convert(line));

    expect(batches.find((batch) => batch.length > 0)).toEqual([
      { type: "agentStarted", agent: LEAD_AGENT, model: "claude-haiku-5-5" },
      { type: "turnStarted" },
    ]);
    expect(batches.at(-1)?.map((event) => event.type)).toEqual(["turnCompleted", "agentFinished"]);
    expect(batches.filter((batch) => batch.length === 0).length).toBeGreaterThan(0);
  });

  test("a result line with an error and no init line before it gives turnCompleted and agentErrored of the lead, and no agentStarted", () => {
    const { events } = _convertSession(_stdoutLines("error-resume"));

    expect(events).toEqual([
      { type: "turnCompleted", stopReason: "failed", tokensIn: 0, tokensOut: 0, costUsd: 0 },
      {
        type: "agentErrored",
        agent: LEAD_AGENT,
        error: "Claude Code reported the result 'error_during_execution'. No conversation found with session ID: 00000000-0000-4000-8000-00000000dead",
      },
    ]);
  });

  test("a line that is not JSON, and a line with a field of a wrong type, give agentErrored of the lead with the cause and without the content of the line", () => {
    const notJson = new StreamConverter().convert("claude: a text with the secret word");
    const wrongType = new StreamConverter().convert(JSON.stringify({ type: "system", subtype: "init", model: 5 }));

    expect(notJson).toEqual([{ type: "agentErrored", agent: LEAD_AGENT, error: "a line of the harness stream is not JSON (35 characters)" }]);
    expect(wrongType).toEqual([{ type: "agentErrored", agent: LEAD_AGENT, error: "model of the 'init' line is number; it must be a text" }]);
  });

  test("an ID or a status that the converter does not know gives agentErrored of the lead with the first 40 characters of the value only", () => {
    const unknownToolCall = _makeConverter()(HAND_WRITTEN_LINES.toolResult(`${"i".repeat(40)}-the-rest-of-the-id`));
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1"));
    const unknownStatus = convert(HAND_WRITTEN_LINES.taskNotification("run-1", `${"s".repeat(40)}-the-rest-of-the-status`));

    expect(unknownToolCall).toEqual([
      { type: "agentErrored", agent: LEAD_AGENT, error: `a 'tool_result' block names the tool call "${"i".repeat(40)}", and no 'tool_use' block came for it` },
    ]);
    expect(unknownStatus).toEqual([
      {
        type: "agentErrored",
        agent: LEAD_AGENT,
        error: `a 'task_notification' line has the status "${"s".repeat(40)}"; the adapter knows: pending, running, completed, failed, killed, stopped`,
      },
    ]);
  });
});

describe("claude stream: the result line that ends the prompt, in real sessions", () => {
  test("a prompt with no background task ends at its own result line", () => {
    const lines = _stdoutLines("done");

    const { events, consumed } = _convertSession(lines);

    expect(events.filter((event) => event.type === "turnCompleted")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "agentFinished", agent: LEAD_AGENT, result: JSON.parse(lines.at(-1)!).result });
    expect(consumed).toBe(lines.length);
  });

  test("a prompt with a background task does not end at its own result line; it ends at the result line of the task notification", () => {
    const lines = _stdoutLines("human-review");
    const resultLines = lines.flatMap((line, index) => (JSON.parse(line).type === "result" ? [index] : []));
    const converter = new StreamConverter();

    const batches = lines.map((line) => converter.convert(line));

    expect(resultLines).toHaveLength(2);
    expect(batches[resultLines[0]!]!.map((event) => event.type)).toEqual(["turnCompleted"]);
    expect(batches[resultLines[1]!]!.map((event) => event.type)).toEqual(["turnCompleted", "agentFinished"]);
  });

  test("a background task that ends before a tool result of the lead does not delay the prompt: the prompt ends at its own result line", () => {
    const lines = _stdoutLines("subagent-ends-in-turn");
    const ownResult = lines.findIndex((line) => JSON.parse(line).type === "result");

    const { events, consumed } = _convertSession(lines);

    expect(events.map(_summary)).toContain("agentFinished reviewer approve");
    expect(events.at(-1)).toEqual({ type: "agentFinished", agent: LEAD_AGENT, result: JSON.parse(lines[ownResult]!).result });
    expect(consumed).toBe(ownResult + 1);
  });

  test("a background task that ends after the last tool result of the lead keeps the prompt open until the result line of its notification", () => {
    const lines = _stdoutLines("with-subagent");

    const { events, consumed } = _convertSession(lines);

    expect(events.filter((event) => event.type === "turnStarted" || event.type === "turnCompleted").map((event) => event.type)).toEqual([
      "turnStarted",
      "turnCompleted",
      "turnStarted",
      "turnCompleted",
    ]);
    expect(consumed).toBe(lines.length);
  });

  test("a prompt that failed ends at its own result line, with agentErrored of the lead and the errors of the line", () => {
    const { events } = _convertSession(_stdoutLines("error-budget"));

    expect(events.slice(-2)).toEqual([
      { type: "turnCompleted", stopReason: "budgetExhausted", tokensIn: 17568, tokensOut: 4, costUsd: 0.00110544 },
      { type: "agentErrored", agent: LEAD_AGENT, error: "Claude Code reported the result 'error_max_budget_usd'. Reached maximum budget ($0.0001)" },
    ]);
  });
});

describe("claude stream: the tokens and the cost of a turn", () => {
  test.each(["done", "plan-two-tasks", "with-subagent", "human-review", "subagent-ends-in-turn", "two-turns-text", "error-budget"])(
    "in the real session %s, the sum over each turnCompleted is equal to modelUsage and total_cost_usd of the last result line, with the cached tokens in tokensIn",
    (name) => {
      const lines = _stdoutLines(name);

      const { events, consumed } = _convertSession(lines);

      const turns = events.flatMap((event) => (event.type === "turnCompleted" ? [event] : []));
      const lastResult = JSON.parse(lines.slice(0, consumed).findLast((line) => JSON.parse(line).type === "result")!);
      const models = Object.values(lastResult.modelUsage) as Record<string, number>[];
      const total = (field: string): number => models.reduce((sum, model) => sum + model[field]!, 0);
      expect(turns.length).toBeGreaterThan(0);
      expect(turns.reduce((sum, turn) => sum + turn.tokensIn, 0)).toBe(total("inputTokens") + total("cacheReadInputTokens") + total("cacheCreationInputTokens"));
      expect(turns.reduce((sum, turn) => sum + turn.tokensOut, 0)).toBe(total("outputTokens"));
      expect(turns.reduce((sum, turn) => sum + (turn.costUsd ?? Number.NaN), 0)).toBeCloseTo(lastResult.total_cost_usd, 10);
    },
  );

  test("the tokens of each turn of a real session are the tokens that the harness reports for that turn in model_usage_since_last_result", () => {
    const lines = _stdoutLines("with-subagent");

    const { events } = _convertSession(lines);

    const turns = events.flatMap((event) => (event.type === "turnCompleted" ? [event] : []));
    const reported = lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.type === "result")
      .map((line) => Object.values(line.model_usage_since_last_result) as Record<string, number>[])
      .map(([model]) => ({
        tokensIn: model!.inputTokens! + model!.cacheReadInputTokens! + model!.cacheCreationInputTokens!,
        tokensOut: model!.outputTokens!,
      }));
    expect(turns.map(({ tokensIn, tokensOut }) => ({ tokensIn, tokensOut }))).toEqual(reported);
    expect(turns).toHaveLength(2);
  });

  test("a turn is the difference of modelUsage to the result line before it, for each model", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.result({ modelUsage: { "model-a": HAND_WRITTEN_LINES.modelUsage(10, 100, 20, 5, 0.5) } }));

    const events = convert(
      HAND_WRITTEN_LINES.result({ modelUsage: { "model-a": HAND_WRITTEN_LINES.modelUsage(12, 150, 20, 9, 0.75), "model-b": HAND_WRITTEN_LINES.modelUsage(1, 0, 30, 2, 0.25) } }),
    );

    expect(events[0]).toEqual({ type: "turnCompleted", stopReason: "completed", tokensIn: 2 + 50 + 31, tokensOut: 6, costUsd: 0.5 });
  });
});

describe("claude stream: the steps of an agent", () => {
  test("a real tool call gives toolCallStarted with the input of the call, and its tool result gives toolCallFinished with the text of the result", () => {
    const { events } = _convertSession(_stdoutLines("error-max-turns"));

    const toolCallId = "toolu_01Hg5Tw1KHPfeAqBFXC55JfE";
    expect(events.filter((event) => event.type === "toolCallStarted" || event.type === "toolCallFinished")).toEqual([
      { type: "toolCallStarted", agent: LEAD_AGENT, toolCallId, tool: "Bash", input: { command: "echo one", description: "Print the word one" } },
      { type: "toolCallFinished", agent: LEAD_AGENT, toolCallId, failed: false, output: "one" },
    ]);
  });

  test("a real tool result with an error gives toolCallFinished with failed true and the text of the error", () => {
    const { events } = _convertSession(_stdoutLines("tool-error"));

    expect(events.filter((event) => event.type === "toolCallFinished")).toEqual([
      {
        type: "toolCallFinished",
        agent: LEAD_AGENT,
        toolCallId: "toolu_01TV4pF99CpWM6eJR5S7S1yD",
        failed: true,
        output: "Exit code 1\ncat: /no/such/file-7: No such file or directory",
      },
      {
        type: "toolCallFinished",
        agent: LEAD_AGENT,
        toolCallId: "toolu_01JaGrZHooDdmTSJUYy44eVP",
        failed: true,
        output: "File does not exist. Note: your current working directory is /tmp/record/rec/tool-error.",
      },
    ]);
  });

  test("a real tool result whose content is a list gives the text blocks of the list, and a list with no text block gives an empty output", () => {
    const lines = _stdoutLines("with-subagent");
    const contentOfToolResults = lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.type === "user" && Array.isArray(line.message.content))
      .flatMap((line) => line.message.content as { type: string; content: unknown }[])
      .filter((block) => block.type === "tool_result")
      .map((block) => block.content);

    const outputs = _convertSession(lines).events.flatMap((event) => (event.type === "toolCallFinished" ? [event.output] : []));

    const expected = contentOfToolResults.map((content) =>
      typeof content === "string" ? content : (content as { type: string; text?: string }[]).flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n"),
    );
    expect(outputs).toEqual(expected);
    expect(contentOfToolResults.some((content) => Array.isArray(content) && content.some((block) => block.type === "text"))).toBe(true);
    expect(contentOfToolResults.some((content) => Array.isArray(content) && content.every((block) => block.type !== "text"))).toBe(true);
  });

  test("the result of the lead is the result field of the result line that ends the prompt", () => {
    const lines = _stdoutLines("with-subagent");

    const { events } = _convertSession(lines);

    const results = lines.map((line) => JSON.parse(line)).filter((line) => line.type === "result");
    expect(results).toHaveLength(2);
    expect(events.filter((event) => event.type === "agentFinished" && event.agent === LEAD_AGENT)).toEqual([
      { type: "agentFinished", agent: LEAD_AGENT, result: results[1].result },
    ]);
  });

  test("a result line with an empty result gives agentFinished of the lead with the result null", () => {
    expect(_makeConverter()(HAND_WRITTEN_LINES.result({ result: "" })).at(-1)).toEqual({ type: "agentFinished", agent: LEAD_AGENT, result: null });
  });

  test("a turn that ends at the turn limit gives the stop reason maxTurns, then agentErrored of the lead", () => {
    const { events } = _convertSession(_stdoutLines("error-max-turns"));

    expect(events.slice(-2)).toEqual([
      { type: "turnCompleted", stopReason: "maxTurns", tokensIn: 33790, tokensOut: 74, costUsd: 0.00210028 },
      { type: "agentErrored", agent: LEAD_AGENT, error: "Claude Code reported the result 'error_max_turns'. Reached maximum number of turns (1)" },
    ]);
  });

  test("a real thinking block, which has an empty text, gives no event", () => {
    const realThinkingLine = _stdoutLines("done").find((line) => line.includes('"type":"thinking"'))!;

    expect(JSON.parse(realThinkingLine).message.content).toMatchObject([{ type: "thinking", thinking: "" }]);
    expect(new StreamConverter().convert(realThinkingLine)).toEqual([]);
  });

  test("a thinking block with a text gives thought, a text block with a text gives message, and an empty text block gives no event", () => {
    const convert = _makeConverter();

    const events = convert(HAND_WRITTEN_LINES.assistant({ type: "thinking", thinking: "abc" }, { type: "text", text: "" }, { type: "text", text: "ok" }));

    expect(events).toEqual([
      { type: "thought", agent: LEAD_AGENT, text: "abc" },
      { type: "message", agent: LEAD_AGENT, text: "ok" },
    ]);
  });

  test("a tool result whose content is not a text and not a list gives agentErrored of the lead", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.toolCall("call-1"));

    const events = convert({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: 5 }] } });

    expect(events).toEqual([{ type: "agentErrored", agent: LEAD_AGENT, error: "content of a 'tool_result' block is number; it must be a list" }]);
  });
});

describe("claude stream: the end of a prompt with background tasks (constructed lines: no real stream has these cases)", () => {
  test("a prompt with two background tasks ends at the result line of the second task notification", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1"));
    convert(HAND_WRITTEN_LINES.taskStarted("run-2"));

    expect(_endsSession(convert(HAND_WRITTEN_LINES.result()))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-2")))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-1")))).toBe(true);
  });

  test("a task that moves to the background keeps the prompt open, and an ambient task does not", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1", { is_backgrounded: false }));
    convert(HAND_WRITTEN_LINES.taskMovedToBackground("run-1"));
    convert(HAND_WRITTEN_LINES.taskStarted("run-2", { ambient: true }));

    expect(_endsSession(convert(HAND_WRITTEN_LINES.result()))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-1")))).toBe(true);
  });

  test("a background task of a subagent does not keep the prompt of the lead open, also when it moves to the background later", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1", { is_backgrounded: false }));
    convert(HAND_WRITTEN_LINES.taskStarted("run-2", { subagent_type: undefined, parent_task_id: "task-of-run-1" }));
    convert(HAND_WRITTEN_LINES.taskStarted("run-3", { subagent_type: undefined, parent_task_id: "task-of-run-1", is_backgrounded: false }));
    convert(HAND_WRITTEN_LINES.taskMovedToBackground("run-3"));

    expect(_endsSession(convert(HAND_WRITTEN_LINES.result()))).toBe(true);
  });

  test("a prompt that failed ends at its own result line, also when a background task did not end", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1"));

    const events = convert(HAND_WRITTEN_LINES.failedResult());

    expect(events.at(-1)).toEqual({
      type: "agentErrored",
      agent: LEAD_AGENT,
      error: "Claude Code reported the result 'error_max_budget_usd'. The budget is used.",
    });
  });

  test("a tool result of a subagent after the notification of a task does not end the wait for that task", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.init());
    convert(HAND_WRITTEN_LINES.taskStarted("run-1"));
    convert(HAND_WRITTEN_LINES.taskStarted("run-2"));
    convert(HAND_WRITTEN_LINES.toolCall("call-of-subagent", "task-of-run-2"));
    convert(HAND_WRITTEN_LINES.taskNotification("run-1"));
    convert(HAND_WRITTEN_LINES.toolResult("call-of-subagent"));

    expect(_endsSession(convert(HAND_WRITTEN_LINES.result()))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-2")))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-1")))).toBe(true);
  });

  test("a task with a notification before the answer and no tool result of the lead before the answer waits for the result line of its notification, also after a tool result of the lead in a later turn", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.init());
    convert(HAND_WRITTEN_LINES.taskStarted("run-1"));
    convert(HAND_WRITTEN_LINES.taskStarted("run-2"));
    convert(HAND_WRITTEN_LINES.taskNotification("run-1"));
    expect(_endsSession(convert(HAND_WRITTEN_LINES.result()))).toBe(false);

    convert(HAND_WRITTEN_LINES.taskNotification("run-2"));
    convert(HAND_WRITTEN_LINES.init());
    convert(HAND_WRITTEN_LINES.toolCall("call-1"));
    convert(HAND_WRITTEN_LINES.toolResult("call-1"));

    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-2")))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-1")))).toBe(true);
  });

  test("two tasks with a notification after the answer each wait for the result line of their notification, also after a tool result of the lead", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.init());
    convert(HAND_WRITTEN_LINES.taskStarted("run-1"));
    convert(HAND_WRITTEN_LINES.taskStarted("run-2"));
    expect(_endsSession(convert(HAND_WRITTEN_LINES.result()))).toBe(false);

    convert(HAND_WRITTEN_LINES.taskNotification("run-1"));
    convert(HAND_WRITTEN_LINES.taskNotification("run-2"));
    convert(HAND_WRITTEN_LINES.init());
    convert(HAND_WRITTEN_LINES.toolCall("call-1"));
    convert(HAND_WRITTEN_LINES.toolResult("call-1"));

    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-1")))).toBe(false);
    expect(_endsSession(convert(HAND_WRITTEN_LINES.notificationResult("run-2")))).toBe(true);
  });
});

describe("claude stream: subagents (constructed lines: each real subagent sent a message and ended with the status completed)", () => {
  test("a subagent that ends with a status that is not completed gives agentErrored with the subagent name and the status, one time", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1", { is_backgrounded: false }));
    const started = convert({ ...HAND_WRITTEN_LINES.assistant({ type: "text", text: "I start." }), agent_id: "task-of-run-1" });

    const ended = [convert(HAND_WRITTEN_LINES.taskNotification("run-1", "killed")), convert(HAND_WRITTEN_LINES.taskNotification("run-1", "killed"))];

    expect(started).toEqual([
      { type: "agentStarted", agent: "reviewer", model: "model-a" },
      { type: "message", agent: "reviewer", text: "I start." },
    ]);
    expect(ended).toEqual([[{ type: "agentErrored", agent: "reviewer", error: "the subagent ended with the status 'killed'" }], []]);
  });

  test("a subagent that ends before its first message gives agentStarted with the model unknown, then its end with the result null", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1", { is_backgrounded: false }));

    expect(convert(HAND_WRITTEN_LINES.taskNotification("run-1"))).toEqual([
      { type: "agentStarted", agent: "reviewer", model: "unknown" },
      { type: "agentFinished", agent: "reviewer", result: null },
    ]);
  });

  test("the result of a subagent is its last message, and a tool call and its result carry the name of the subagent", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.taskStarted("run-1", { is_backgrounded: false }));
    convert({ ...HAND_WRITTEN_LINES.assistant({ type: "text", text: "I start." }), agent_id: "task-of-run-1" });

    const steps = [
      ...convert(HAND_WRITTEN_LINES.toolCall("call-of-subagent", "task-of-run-1")),
      ...convert(HAND_WRITTEN_LINES.toolResult("call-of-subagent")),
      ...convert({ ...HAND_WRITTEN_LINES.assistant({ type: "text", text: "approve" }), agent_id: "task-of-run-1" }),
    ];
    const ended = convert(HAND_WRITTEN_LINES.taskNotification("run-1"));

    expect(steps).toEqual([
      { type: "toolCallStarted", agent: "reviewer", toolCallId: "call-of-subagent", tool: "Bash", input: { command: "ls" } },
      { type: "toolCallFinished", agent: "reviewer", toolCallId: "call-of-subagent", failed: false, output: "ok" },
      { type: "message", agent: "reviewer", text: "approve" },
    ]);
    expect(ended).toEqual([{ type: "agentFinished", agent: "reviewer", result: "approve" }]);
  });

  test("an assistant line of an agent with no task_started line gives agentErrored of the lead with the first 40 characters of the ID only", () => {
    const events = _makeConverter()({ ...HAND_WRITTEN_LINES.assistant({ type: "text", text: "I start." }), agent_id: `${"a".repeat(40)}-the-rest-of-the-id` });

    expect(events).toEqual([
      {
        type: "agentErrored",
        agent: LEAD_AGENT,
        error: `an 'assistant' line names the agent "${"a".repeat(40)}", and no 'task_started' line with a 'subagent_type' came for it`,
      },
    ]);
  });
});

describe("claude stream: the rate limit (constructed lines: each real session had only the status allowed)", () => {
  test("allowed_warning gives no event, and a later failed turn keeps its own subtype and errors", () => {
    const convert = _makeConverter();

    const warning = convert(HAND_WRITTEN_LINES.rateLimit("allowed_warning", 1_796_083_200));
    const failed = convert(HAND_WRITTEN_LINES.failedResult());

    expect(warning).toEqual([]);
    expect(failed.at(-1)).toEqual({
      type: "agentErrored",
      agent: LEAD_AGENT,
      error: "Claude Code reported the result 'error_max_budget_usd'. The budget is used.",
    });
  });

  test("rejected gives no event, and the agentErrored of the turn that fails after it names the usage limit and the reset time", () => {
    const convert = _makeConverter();
    const resetAt = "2026-12-01T00:00:00.000Z";

    const rejected = convert(HAND_WRITTEN_LINES.rateLimit("rejected", Date.parse(resetAt) / 1000));
    const failed = convert(HAND_WRITTEN_LINES.failedResult());

    expect(rejected).toEqual([]);
    expect(failed.at(-1)).toEqual({
      type: "agentErrored",
      agent: LEAD_AGENT,
      error:
        "Claude Code reported the result 'error_max_budget_usd'. The budget is used. " +
        `The provider rejected a request because of a usage limit. The limit resets at ${resetAt}.`,
    });
  });

  test("a reset time that is not a valid date gives the usage limit with no reset time", () => {
    const convert = _makeConverter();
    convert(HAND_WRITTEN_LINES.rateLimit("rejected", 1e300));

    const failed = convert(HAND_WRITTEN_LINES.failedResult());

    expect(failed.at(-1)).toMatchObject({
      error: "Claude Code reported the result 'error_max_budget_usd'. The budget is used. The provider rejected a request because of a usage limit.",
    });
  });
});

describe("claude stream: the hand-written lines", () => {
  test("each field of a hand-written line is a field of a line of the same type and subtype in a stream of a real run", () => {
    const kindOf = (line: { type?: unknown; subtype?: unknown }): string => `${String(line.type)} ${String(line.subtype)}`;
    const fieldsOfRealLines = Map.groupBy(
      readdirSync(join(FIXTURES_DIR, "claude-streams"))
        .flatMap((file) => _stdoutLines(basename(file, ".jsonl")))
        .map((text) => JSON.parse(text) as object),
      kindOf,
    );
    const handWritten = [
      HAND_WRITTEN_LINES.taskStarted("run-1"),
      HAND_WRITTEN_LINES.taskMovedToBackground("run-1"),
      HAND_WRITTEN_LINES.init(),
      HAND_WRITTEN_LINES.taskNotification("run-1"),
      HAND_WRITTEN_LINES.toolCall("call-1", "task-of-run-1"),
      HAND_WRITTEN_LINES.toolResult("call-1"),
      HAND_WRITTEN_LINES.notificationResult("run-1"),
      HAND_WRITTEN_LINES.failedResult(),
      HAND_WRITTEN_LINES.rateLimit("allowed", 0),
    ];

    const fieldsThatNoRealLineHas = handWritten.flatMap((line) => {
      const fieldsOfRealLine = new Set((fieldsOfRealLines.get(kindOf(line)) ?? []).flatMap(Object.keys));
      return Object.keys(line).flatMap((field) => (fieldsOfRealLine.has(field) ? [] : [`${kindOf(line)}: ${field}`]));
    });

    expect(fieldsThatNoRealLineHas).toEqual([]);
  });
});

const HAND_WRITTEN_LINES = {
  taskStarted: (runId: string, fields: object = {}) => ({
    type: "system",
    subtype: "task_started",
    task_id: `task-of-${runId}`,
    run_id: runId,
    subagent_type: "reviewer",
    is_backgrounded: true,
    ...fields,
  }),
  taskMovedToBackground: (runId: string) => ({
    type: "system",
    subtype: "task_updated",
    task_id: `task-of-${runId}`,
    run_id: runId,
    patch: { is_backgrounded: true },
  }),
  init: () => ({ type: "system", subtype: "init", claude_code_version: "0.0.0", model: "model-a" }),
  assistant: (...content: object[]) => ({ type: "assistant", message: { model: "model-a", content } }),
  taskNotification: (runId: string, status = "completed") => ({ type: "system", subtype: "task_notification", task_id: `task-of-${runId}`, run_id: runId, status }),
  toolCall: (id: string, agentId?: string) => ({ ...HAND_WRITTEN_LINES.assistant({ type: "tool_use", id, name: "Bash", input: { command: "ls" } }), agent_id: agentId }),
  toolResult: (id: string) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } }),
  result: (fields: object = {}) => ({ type: "result", subtype: "success", is_error: false, modelUsage: {}, ...fields }),
  notificationResult: (runId: string) => HAND_WRITTEN_LINES.result({ origin: { kind: "task-notification", runId } }),
  failedResult: () => HAND_WRITTEN_LINES.result({ subtype: "error_max_budget_usd", is_error: true, errors: ["The budget is used."] }),
  rateLimit: (status: string, resetsAt: number) => ({ type: "rate_limit_event", rate_limit_info: { status, resetsAt } }),
  modelUsage: (inputTokens: number, cacheReadInputTokens: number, cacheCreationInputTokens: number, outputTokens: number, costUSD: number) => ({
    inputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    outputTokens,
    costUSD,
  }),
};

function _makeConverter(): (line: object) => AgentEvent[] {
  const converter = new StreamConverter();
  return (line) => converter.convert(JSON.stringify(line));
}

function _stdoutLines(name: string): string[] {
  const linesOfFile = readFileSync(join(FIXTURES_DIR, "claude-streams", `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((text) => text !== "");
  return _withoutCaptureHeader(linesOfFile)
    .map((text) => JSON.parse(text) as { dir?: string; line?: string })
    .flatMap((entry) => (entry.dir === "out" && entry.line !== undefined ? [entry.line] : []));
}

function _withoutCaptureHeader(linesOfFile: string[]): string[] {
  return linesOfFile.slice(1);
}

function _convertSession(lines: string[]): { events: AgentEvent[]; consumed: number } {
  const converter = new StreamConverter();
  const events: AgentEvent[] = [];
  for (const [index, line] of lines.entries()) {
    const batch = converter.convert(line);
    events.push(...batch);
    if (_endsSession(batch)) return { events, consumed: index + 1 };
  }
  throw new Error(`the ${lines.length} lines hold no end of the lead`);
}

function _endsSession(batch: AgentEvent[]): boolean {
  const last = batch.at(-1);
  return last !== undefined && (last.type === "agentFinished" || last.type === "agentErrored") && last.agent === LEAD_AGENT;
}

function _summary(event: AgentEvent): string {
  switch (event.type) {
    case "agentStarted":
      return `agentStarted ${event.agent} ${event.model}`;
    case "agentFinished":
      return `agentFinished ${event.agent} ${event.result?.slice(0, 32)}`;
    case "agentErrored":
      return `agentErrored ${event.agent} ${event.error}`;
    case "turnStarted":
      return "turnStarted";
    case "turnCompleted":
      return `turnCompleted ${event.stopReason} ${event.tokensIn} ${event.tokensOut}`;
    case "message":
    case "thought":
      return `${event.type} ${event.agent} ${event.text.slice(0, 32)}`;
    case "toolCallStarted":
      return `toolCallStarted ${event.agent} ${event.tool}`;
    case "toolCallFinished":
      return `toolCallFinished ${event.agent} ${event.failed ? "failed" : "ok"}`;
    case "planUpdated":
      return `planUpdated ${event.agent} ${event.entries.length}`;
  }
}
