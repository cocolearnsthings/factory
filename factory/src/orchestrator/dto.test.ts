import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LEAD_AGENT, type LifecycleEvent } from "../agent-runner/types.ts";
import { createFileStore } from "../storage/file-store.ts";
import { agentEventDto, orchestratorEventDto, type SessionFacts, sessionEventDto, taskEventDto } from "./dto.ts";

const FACTS: SessionFacts = {
  factoryId: "demo",
  taskIdOrScheduleEntryName: "FAC-1",
  sessionId: "session-1",
  workspaceKey: "FAC-1",
  workspaceType: "devbox",
  harness: "codex",
};
const HEADER = { factoryId: "demo", eventId: expect.any(String), currentTime: expect.any(String) };

let stateDir: string | undefined;
afterEach(() => {
  if (stateDir !== undefined) rmSync(stateDir, { recursive: true, force: true });
  stateDir = undefined;
});

test("the store accepts the event of each `LifecycleEvent` type and gives each stored field back, without the stop reason and without the result", async () => {
  stateDir = mkdtempSync(join(tmpdir(), "factory-orchestrator-dto-"));
  const store = createFileStore(stateDir);
  const events: LifecycleEvent[] = [
    { type: "agentStarted", agent: LEAD_AGENT, model: "gpt-5" },
    { type: "turnStarted" },
    { type: "turnCompleted", stopReason: "completed", tokensIn: 120, tokensOut: 30, costUsd: 0.02 },
    { type: "turnCompleted", stopReason: "interrupted", tokensIn: 1, tokensOut: 2, costUsd: null },
    { type: "agentErrored", agent: "reviewer", error: "The reviewer stopped." },
    { type: "agentFinished", agent: LEAD_AGENT, result: "The file is ready." },
  ];
  const storedFields = [
    { type: "agentStarted", agent: LEAD_AGENT, model: "gpt-5" },
    { type: "turnStarted" },
    { type: "turnCompleted", tokensIn: 120, tokensOut: 30, costUsd: 0.02 },
    { type: "turnCompleted", tokensIn: 1, tokensOut: 2, costUsd: null },
    { type: "agentErrored", agent: "reviewer", error: "The reviewer stopped." },
    { type: "agentFinished", agent: LEAD_AGENT },
  ];

  for (const event of events) await store.append(sessionEventDto(FACTS, event));

  const stored: unknown[] = [];
  for await (const event of store.readTask("FAC-1", { follow: false })) stored.push(event);
  expect(stored).toEqual(storedFields.map((fields) => ({ ...HEADER, kind: "session", taskId: "FAC-1", sessionId: "session-1", ...fields })));
});

test("an agent event has the session facts, and the workspace type `devbox` is `coder`", () => {
  const facts = { kind: "agent", taskId: "FAC-1", workspaceKey: "FAC-1", workspaceType: "coder", sessionId: "session-1", harness: "codex" };

  expect(agentEventDto(FACTS, { type: "agentStarted", agent: LEAD_AGENT, model: "gpt-5" }, "gpt-5")).toEqual<unknown>({
    ...HEADER,
    ...facts,
    action: "started",
    agent: LEAD_AGENT,
    model: "gpt-5",
  });
  expect(agentEventDto(FACTS, { type: "agentErrored", agent: "reviewer", error: "The reviewer stopped." }, "gpt-5-mini")).toEqual<unknown>({
    ...HEADER,
    ...facts,
    action: "errored",
    agent: "reviewer",
    model: "gpt-5-mini",
    error: "The reviewer stopped.",
  });
  expect(agentEventDto({ ...FACTS, workspaceType: "worktree" }, { type: "agentFinished", agent: LEAD_AGENT, result: null }, "gpt-5")).toEqual<unknown>({
    ...HEADER,
    ...facts,
    workspaceType: "worktree",
    action: "finished",
    agent: LEAD_AGENT,
    model: "gpt-5",
  });
});

test("a task event lists each task one time and each status change in order, and each event has a new id", () => {
  const event = taskEventDto("demo", [
    { taskId: "FAC-1", status: "claimed" },
    { taskId: "FAC-2", status: "claimed" },
    { taskId: "FAC-1", status: "failed" },
  ]);

  expect(event).toEqual<unknown>({
    ...HEADER,
    kind: "task",
    taskIds: ["FAC-1", "FAC-2"],
    emitted: [
      { status: "claimed", taskId: "FAC-1" },
      { status: "claimed", taskId: "FAC-2" },
      { status: "failed", taskId: "FAC-1" },
    ],
  });
  expect(orchestratorEventDto("demo", "paused")).toEqual<unknown>({ ...HEADER, kind: "orchestrator", action: "paused" });
  expect(orchestratorEventDto("demo", "paused").eventId).not.toBe(event.eventId);
  expect(new Date(event.currentTime).toISOString()).toBe(event.currentTime);
});
