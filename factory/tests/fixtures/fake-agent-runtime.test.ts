import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentEvent, type AgentSession, LaunchException, LEAD_AGENT, type Workspace } from "../../src/agent-runner/types.ts";
import type { Spec, WorkspaceSpec } from "../../src/config/types.ts";
import { type FakeAgentRuntime, type FixturePlan, makeFakeAgentRuntime } from "./fake-agent-runtime.ts";

const STARTED: AgentEvent = { type: "agentStarted", agent: LEAD_AGENT, model: "haiku" };
const TURN: AgentEvent[] = [{ type: "turnStarted" }, { type: "turnCompleted", stopReason: "completed", tokensIn: 10, tokensOut: 5, costUsd: null }];
const FINISHED: AgentEvent = { type: "agentFinished", agent: LEAD_AGENT, result: null };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("a plan of the fake agent runtime", () => {
  test("finish: the session gives `agentStarted`, one turn with 10 tokens in and 5 out, and `agentFinished`", async () => {
    const fixture = _makeFixture(() => "finish");
    const session = await _launch(fixture, "FAC-1");

    expect(await _eventsOf(session)).toEqual([STARTED, ...TURN, FINISHED]);
  });

  test("failPrepare: `prepare` throws `LaunchException` with `failed`", async () => {
    const fixture = _makeFixture(() => "failPrepare");

    expect(await _failureOf(fixture.runtime.environment.prepare("FAC-1", WORKSPACE_SPEC))).toEqual({
      reason: "failed",
      message: "fake agent runtime: cannot prepare the workspace 'FAC-1'",
    });
  });

  test("fullCapacity: `prepare` throws `LaunchException` with `workspaceCapacity`", async () => {
    const fixture = _makeFixture(() => "fullCapacity");

    expect(await _failureOf(fixture.runtime.environment.prepare("FAC-1", WORKSPACE_SPEC))).toEqual({
      reason: "workspaceCapacity",
      message: "fake agent runtime: no free workspace for 'FAC-1'",
    });
  });

  test("hangPrepare: `prepare` does not end", async () => {
    const fixture = _makeFixture(() => "hangPrepare");
    let hasEnded = false;
    void fixture.runtime.environment.prepare("FAC-1", WORKSPACE_SPEC).finally(() => {
      hasEnded = true;
    });

    await _launch(_makeFixture(() => "finish"), "FAC-2");
    expect(hasEnded).toBe(false);
  });

  test("unhealthy: the health command of the workspace ends with the status 1 and says why", async () => {
    const fixture = _makeFixture(() => "unhealthy");
    const workspace = await fixture.runtime.environment.prepare("FAC-1", WORKSPACE_SPEC);

    expect(await _healthOf(fixture, workspace)).toEqual({ exitCode: 1, log: "fake agent runtime: the workspace is not usable\n" });
  });

  test("failLaunch: `launch` throws `LaunchException` with `failed`", async () => {
    const fixture = _makeFixture(() => "failLaunch");

    expect(await _failureOf(_launch(fixture, "FAC-1"))).toEqual({
      reason: "failed",
      message: "fake agent runtime: cannot launch the harness in the workspace 'FAC-1'",
    });
  });

  test("missingHarness: `launch` throws `LaunchException` with `harnessMissing` and the name of the program", async () => {
    const fixture = _makeFixture(() => "missingHarness");

    const failure = await _failureOf(_launch(fixture, "FAC-1"));
    expect(failure.reason).toBe("harnessMissing");
    expect(failure.message).toStartWith("cannot start the program 'claude' in ");
  });

  test("failRun: the session gives its events and ends with `agentErrored`", async () => {
    const fixture = _makeFixture(() => "failRun");
    const session = await _launch(fixture, "FAC-1");

    expect(await _eventsOf(session)).toEqual([
      STARTED,
      ...TURN,
      { type: "agentErrored", agent: LEAD_AGENT, error: "fake agent runtime: the agent of 'FAC-1' failed" },
    ]);
  });

  test("hang: the session waits, gives each batch of `emit`, and ends at `finish`", async () => {
    const fixture = _makeFixture(() => "hang");
    const session = await _launch(fixture, "FAC-1");
    const events = _eventsOf(session);

    const one: AgentEvent = { type: "message", agent: LEAD_AGENT, text: "one" };
    const two: AgentEvent = { type: "message", agent: LEAD_AGENT, text: "two" };
    fixture.emit("FAC-1", [one]);
    fixture.emit("FAC-1", [two]);
    fixture.finish("FAC-1");

    expect(await events).toEqual([STARTED, ...TURN, one, two, FINISHED]);
  });

  test("hang: `fail` ends the session with the error", async () => {
    const fixture = _makeFixture(() => "hang");
    const session = await _launch(fixture, "FAC-1");

    fixture.fail("FAC-1", "The model refused.");

    expect((await _eventsOf(session)).at(-1)).toEqual({ type: "agentErrored", agent: LEAD_AGENT, error: "The model refused." });
  });

  test("hang: `cancel` and `close` each end the session with `agentErrored`", async () => {
    const fixture = _makeFixture(() => "hang");
    const cancelled = await _launch(fixture, "FAC-1");
    const closed = await _launch(fixture, "FAC-2");

    await cancelled.cancel("a human moved the task");
    await closed.close();

    expect((await _eventsOf(cancelled)).at(-1)).toEqual({
      type: "agentErrored",
      agent: LEAD_AGENT,
      error: "the session was cancelled: a human moved the task",
    });
    expect((await _eventsOf(closed)).at(-1)).toEqual({
      type: "agentErrored",
      agent: LEAD_AGENT,
      error: "the session closed before the agent finished",
    });
  });
});

describe("the fake agent runtime", () => {
  test("gives the plan the workspace key and the number of the attempt", async () => {
    const asked: [string, number][] = [];
    const fixture = _makeFixture((key, attempt) => {
      asked.push([key, attempt]);
      return key === "FAC-1" && attempt === 1 ? "failPrepare" : "finish";
    });

    await _failureOf(_launch(fixture, "FAC-1"));
    await _launch(fixture, "FAC-1");
    await _launch(fixture, "../a b");

    expect(asked).toEqual([
      ["FAC-1", 1],
      ["FAC-1", 2],
      ["task-2c2c791a0618990c", 1],
    ]);
  });

  test("with no script, a session finishes", async () => {
    const fixture = makeFakeAgentRuntime();
    roots.push(fixture.root);

    expect((await _eventsOf(await _launch(fixture, "FAC-1"))).at(-1)).toEqual(FINISHED);
  });

  test("gives the events of the script between `agentStarted` and the end", async () => {
    const root = mkdtempSync(join(tmpdir(), "factory-fake-agent-runtime-test-"));
    roots.push(root);
    const batches: AgentEvent[][] = [[{ type: "agentStarted", agent: "reviewer", model: "haiku" }], [{ type: "agentFinished", agent: "reviewer", result: "The change is correct." }]];
    const fixture = makeFakeAgentRuntime({ root, events: () => batches });

    expect(await _eventsOf(await _launch(fixture, "FAC-1"))).toEqual([STARTED, ...batches.flat(), FINISHED]);
  });

  test("a workspace is a directory below the root, its health command passes, and `teardown` removes it", async () => {
    const fixture = _makeFixture(() => "finish");
    const workspace = await fixture.runtime.environment.prepare("FAC-1", WORKSPACE_SPEC);

    expect<string>(workspace.workingDir).toBe(join(fixture.root, "FAC-1"));
    expect(existsSync(workspace.workingDir)).toBe(true);
    expect((await _healthOf(fixture, workspace)).exitCode).toBe(0);

    await fixture.runtime.environment.teardown("FAC-1", WORKSPACE_SPEC);
    expect(existsSync(workspace.workingDir)).toBe(false);
  });

  test("records each call with its key, in order", async () => {
    const fixture = _makeFixture(() => "hang");
    await fixture.runtime.environment.setup(SPEC);
    const session = await _launch(fixture, "FAC-1");
    const events = _eventsOf(session);
    fixture.runtime.trackerTools.closeAndForgetRequestedStatus({ task: "FAC-1" });
    await session.cancel("stop");
    await session.close();
    await events;
    await fixture.runtime.environment.prepare("FAC-1", WORKSPACE_SPEC);
    await fixture.runtime.environment.teardown("FAC-1", WORKSPACE_SPEC);

    expect(fixture.calls.map(({ op, key }) => `${op} ${key}`.trim())).toEqual([
      "setup",
      "prepare FAC-1",
      "exec FAC-1",
      "toolsOpen FAC-1",
      "launch FAC-1",
      "start FAC-1",
      "toolsClose FAC-1",
      "cancel FAC-1",
      "close FAC-1",
      "prepare FAC-1",
      "teardown FAC-1",
    ]);
  });

  test("`trackerTools.open` gives the same entry for each session, and records the task id or the name of the scheduled job as the key", () => {
    const fixture = _makeFixture(() => "finish");

    const entry = { name: "tracker", url: "http://127.0.0.1:9/fake-agent-runtime", headers: {} };
    expect(fixture.runtime.trackerTools.open({ task: "FAC-1" })).toEqual(entry);
    expect(fixture.runtime.trackerTools.open({ scheduledJob: "clean-up" })).toEqual(entry);
    fixture.runtime.trackerTools.closeAndForgetRequestedStatus({ scheduledJob: "clean-up" });

    expect(fixture.calls.map(({ op, key }) => `${op} ${key}`)).toEqual(["toolsOpen FAC-1", "toolsOpen clean-up", "toolsClose clean-up"]);
  });

  test("`emit` for a key with no session that waits fails and names the keys that wait", async () => {
    const fixture = _makeFixture((key) => (key === "FAC-2" ? "hang" : "finish"));
    await _launch(fixture, "FAC-1");
    await _launch(fixture, "FAC-2");

    expect(() => fixture.emit("FAC-1", [])).toThrow(
      "fake agent runtime: no session of the key 'FAC-1' waits. The keys with a session that waits: FAC-2",
    );
  });

  test("a launch in a workspace of a different environment fails for a plan that acts in `prepare`", async () => {
    const fixture = _makeFixture(() => "failPrepare");
    const other = await _makeFixture(() => "finish").runtime.environment.prepare("FAC-1", WORKSPACE_SPEC);

    await expect(fixture.runtime.launch(SPEC, other)).rejects.toThrow(
      "fake agent runtime: the plan 'failPrepare' of the key 'FAC-1' acts in `prepare` of the fixture environment",
    );
  });
});

const WORKSPACE_SPEC: WorkspaceSpec = { type: "worktree", repo: "/repo", baseBranch: "main", setupCommand: null, root: "/workspaces" };
const SPEC: Spec = {
  workspace: WORKSPACE_SPEC,
  harness: { type: "claude", command: ["claude"] },
  agent: { model: "haiku", promptFile: "/repo/.factory/implementer.md", autoCompactTokens: 280_000, tools: [] },
};

function _makeFixture(plan: (key: string, attempt: number) => FixturePlan): FakeAgentRuntime {
  const root = mkdtempSync(join(tmpdir(), "factory-fake-agent-runtime-test-"));
  roots.push(root);
  return makeFakeAgentRuntime({ root, plan });
}

async function _launch(fixture: FakeAgentRuntime, key: string): Promise<AgentSession> {
  const workspace = await fixture.runtime.environment.prepare(key, WORKSPACE_SPEC);
  await _healthOf(fixture, workspace);
  fixture.runtime.trackerTools.open({ task: key });
  return fixture.runtime.launch(SPEC, workspace);
}

async function _healthOf(fixture: FakeAgentRuntime, workspace: Workspace): Promise<{ exitCode: number | null; log: string }> {
  const connection = await fixture.runtime.environment.exec(workspace, workspace.getWorkspaceHealthCommand());
  const [end, log] = await Promise.all([connection.ended(), new Response(connection.log).text()]);
  return { exitCode: end.exitCode, log };
}

async function _eventsOf(session: AgentSession): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const batch of session.start({ text: "Do the task." })) events.push(...batch);
  return events;
}

async function _failureOf(launch: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await launch;
  } catch (error) {
    if (error instanceof LaunchException) return { reason: error.reason, message: error.message };
    throw error;
  }
  throw new Error("the call did not throw");
}
