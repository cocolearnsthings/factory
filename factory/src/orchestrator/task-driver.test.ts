import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeFakeAgentRuntime } from "../../tests/fixtures/fake-agent-runtime.ts";
import { editTask, readTask, writeTask } from "../../tests/support/tasks.ts";
import { until } from "../../tests/support/wait.ts";
import { type AgentEvent, LEAD_AGENT, type RequestedStatus } from "../agent-runner/types.ts";
import type { Status } from "../tracker/types.ts";
import { scheduledJobPrompt } from "./prompt.ts";
import { createTaskDriver } from "./task-driver.ts";
import { makeRig, type Rig, type RigOptions } from "./test-programs/rig.ts";

let openRig: Rig | undefined;
afterEach(async () => {
  mock.restore();
  await openRig?.project.close();
  openRig = undefined;
});

describe("the tracker status of a task", () => {
  test("backlog: the task driver does nothing", async () => {
    const rig = await _makeRig({ name: "driver-backlog", tasks: ["FAC-1"] });
    rig.move("FAC-1", "backlog");

    expect(await rig.taskDriver.run()).toBe(false);

    expect(rig.fixture.calls).toEqual([]);
    expect(await rig.taskInfo("FAC-1")).toEqual({ task: expect.objectContaining({ status: "backlog", owner: null }) });
    rig.project.pass();
  });

  test("ready: the task driver claims the task and starts a session", async () => {
    const rig = await _makeRig({ name: "driver-ready", tasks: ["FAC-1"], script: { plan: () => "hang" } });

    expect(await rig.taskDriver.run()).toBe(true);
    await until(() => rig.liveStatusOf("FAC-1") === "running", _limit("the task FAC-1 is running"));

    const { task, live, workspace } = await rig.taskInfo("FAC-1");
    expect(task).toMatchObject({ status: "inProgress", owner: { ownerName: "driver-ready" } });
    expect(live).toEqual({ status: "running", retries: 0 });
    expect(workspace).toEqual({ type: "worktree", key: "FAC-1" });
    expect(rig.opsOf("FAC-1")).toEqual(["prepare", "exec", "toolsOpen", "launch", "start"]);
    expect([...rig.taskDriver.sessions.keys()]).toEqual(["FAC-1"]);
    rig.project.pass();
  });

  test("ready: the session gets the spec of the project with the tracker tools, and the prompt of the task", async () => {
    const rig = await _makeRig({ name: "driver-spec", tasks: ["FAC-5"], script: { plan: () => "hang" } });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-5") === "running", "the task FAC-5 is running");

    const { workspace, harness, agent } = rig.config;
    const trackerTools = { name: "tracker", url: "http://127.0.0.1:9/fake-agent-runtime", headers: {} };
    expect(rig.fixture.calls.find((call) => call.op === "launch")?.spec).toEqual({
      workspace,
      harness,
      agent: { ...agent, tools: [trackerTools] },
    });
    const prompt = rig.fixture.calls.find((call) => call.op === "start")?.prompt?.text ?? "";
    expect(prompt).toStartWith("# Task FAC-5\n\nPrint the greeting in upper case\n");
    expect(prompt.indexOf("Question: must `--upper` also change the farewell text?")).toBeGreaterThan(0);
    expect(prompt.indexOf("No. Change only the greeting.")).toBeGreaterThan(prompt.indexOf("Question: must"));
    expect(prompt).toContain("Your branch is `factory/FAC-5`.");
    expect(prompt).toContain("The base branch is `main`.");
    rig.project.pass();
  });

  test("ready: the setup command of the project runs in the workspace before each session", async () => {
    const rig = await _makeRig({
      name: "driver-setup-command",
      tasks: ["FAC-1"],
      config: { workspace: _worktreeWithSetupCommand(["sh", "-c", "echo ran >> set-up.txt"]) },
      script: { plan: (_key, attempt) => (attempt === 1 ? "failRun" : "hang") },
    });

    await _beatUntil(rig, async () => (await rig.taskInfo("FAC-1")).live?.retries === 1 && rig.liveStatusOf("FAC-1") === "running", "the retry of FAC-1 runs");

    expect(rig.opsOf("FAC-1").slice(0, 5)).toEqual(["prepare", "exec", "exec", "toolsOpen", "launch"]);
    expect(readFileSync(join(rig.fixture.root, "FAC-1", "set-up.txt"), "utf8")).toBe("ran\nran\n");
    rig.project.pass();
  });

  test("cancelled: the task driver stops the session at the next beat and removes the workspace", async () => {
    const rig = await _makeRig({ name: "driver-cancelled", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    rig.move("FAC-1", "cancelled");
    expect(await rig.taskDriver.run()).toBe(true);

    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.taskDriver.sessions.size).toBe(0);
    await until(() => !existsSync(join(rig.fixture.root, "FAC-1")), _limit("the workspace FAC-1 is removed"));
    expect(rig.opsOf("FAC-1").slice(5)).toEqual(["cancel", "close", "toolsClose", "teardown"]);
    expect(await rig.statusOf("FAC-1")).toBe("cancelled");
    rig.project.pass();
  });

  test.each<Status>(["backlog", "cancelled", "needsInput", "done"])(
    "a human move of a running task to %s cancels and closes its session",
    async (status) => {
      const rig = await _makeRig({ name: `driver-move-${status}`, tasks: ["FAC-1"], script: { plan: () => "hang" } });
      await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

      rig.move("FAC-1", status);
      await rig.taskDriver.run();

      expect(rig.opsOf("FAC-1").slice(5, 8)).toEqual(["cancel", "close", "toolsClose"]);
      expect((await rig.sessionEvents("FAC-1")).at(-1)).toMatchObject({ type: "agentErrored", agent: LEAD_AGENT });
      expect(await rig.taskInfo("FAC-1")).toEqual({
        task: expect.objectContaining({ status, updates: [] }),
        session: expect.objectContaining({ lastEvent: "agentErrored" }),
      });
      await rig.taskDriver.shutdown();
      expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(status !== "cancelled" && status !== "done");
      rig.project.pass();
    },
  );

  test("a human move of a running task to ready cancels and closes its session, and the task driver claims the task again for one new session", async () => {
    const rig = await _makeRig({ name: "driver-move-ready", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    const firstSession = (await rig.taskInfo("FAC-1")).session?.sessionId;

    rig.move("FAC-1", "ready");
    await _beatUntil(
      rig,
      async () => rig.liveStatusOf("FAC-1") === "running" && (await rig.taskInfo("FAC-1")).session?.sessionId !== firstSession,
      "a new session of the task FAC-1 runs",
    );

    expect(rig.opsOf("FAC-1").slice(5)).toEqual(["cancel", "close", "toolsClose", "prepare", "exec", "toolsOpen", "launch", "start"]);
    const ofFirstSession = (await rig.sessionEvents("FAC-1")).filter((event) => event.sessionId === firstSession);
    expect(ofFirstSession.at(-1)).toMatchObject({ type: "agentErrored", agent: LEAD_AGENT });
    expect(_statusesOf(await rig.factoryEvents(), "FAC-1")).toEqual(["claimed", "running", "claimed", "running"]);
    expect(await rig.taskInfo("FAC-1")).toMatchObject({ task: { status: "inProgress", updates: [] }, live: { status: "running", retries: 0 } });
    expect([...rig.taskDriver.sessions.keys()]).toEqual(["FAC-1"]);
    rig.project.pass();
  });

  test("a human who gives a running task a different owner stops its session, and the task driver writes nothing to the task file", async () => {
    const rig = await _makeRig({ name: "driver-new-owner", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    editTask(rig.project, "FAC-1", (text) => text.replace(/^owner: .*$/m, "owner: a human"));
    const edited = readTask(rig.project, "FAC-1").text;
    await rig.taskDriver.run();
    await rig.taskDriver.run();

    expect(rig.opsOf("FAC-1").slice(5)).toEqual(["cancel", "close", "toolsClose"]);
    expect((await rig.sessionEvents("FAC-1")).at(-1)).toMatchObject({ type: "agentErrored", agent: LEAD_AGENT });
    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.taskDriver.sessions.size).toBe(0);
    expect(readTask(rig.project, "FAC-1").text).toBe(edited);
    expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(true);
    rig.project.pass();
  });
});

describe("the end of a session", () => {
  test("a session that ends with no error moves an inProgress task to done and removes the workspace", async () => {
    const rig = await _makeRig({ name: "driver-done", tasks: ["FAC-1"] });

    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");

    await until(() => !existsSync(join(rig.fixture.root, "FAC-1")), _limit("the workspace FAC-1 is removed"));
    expect(rig.opsOf("FAC-1")).toEqual(["prepare", "exec", "toolsOpen", "launch", "start", "close", "toolsClose", "teardown"]);
    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.taskDriver.sessions.size).toBe(0);
    rig.project.pass();
  });

  test.each<RequestedStatus>(["needsInput", "done"])(
    "a status %s that the agent asks for with update_task keeps the session, and the task gets the status when the session ends",
    async (status) => {
      const rig = await _makeRig({ name: `driver-agent-asks-${status}`, tasks: ["FAC-1"], script: { plan: () => "hang" }, trackerTools: "real" });
      await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

      const answer = await _updateTaskAsAgent(rig, "FAC-1", { status, comment: "Which file?" });
      await rig.taskDriver.run();
      await rig.taskDriver.run();

      expect(answer).toBe(`The task FAC-1 gets the status ${status} when your session ends, and it has the new comment.`);
      expect(rig.liveStatusOf("FAC-1")).toBe("running");
      expect([...rig.taskDriver.sessions.keys()]).toEqual(["FAC-1"]);
      expect(await rig.statusOf("FAC-1")).toBe("inProgress");

      rig.fixture.finish("FAC-1");
      await _untilSessionEnded(rig, "FAC-1");
      await rig.taskDriver.run();
      await rig.taskDriver.shutdown();

      expect(rig.opsOf("FAC-1").slice(4)).toEqual(status === "done" ? ["close", "teardown"] : ["close"]);
      expect(await rig.taskInfo("FAC-1")).toEqual({
        task: expect.objectContaining({ status, updates: [expect.objectContaining({ comment: "Which file?" })] }),
        session: expect.objectContaining({ lastEvent: "agentFinished" }),
      });
      expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(status === "needsInput");
      rig.project.pass();
    },
  );

  test("a status that the agent asked for before its session failed does not go to the next attempt", async () => {
    const rig = await _makeRig({ name: "driver-agent-asks-then-fails", tasks: ["FAC-1"], script: { plan: () => "hang" }, trackerTools: "real" });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    await _updateTaskAsAgent(rig, "FAC-1", { status: "needsInput" });
    rig.fixture.fail("FAC-1", "The harness stopped.");
    await _beatUntil(rig, async () => (await rig.taskInfo("FAC-1")).live?.retries === 1 && rig.liveStatusOf("FAC-1") === "running", "the retry of FAC-1 runs");
    rig.fixture.finish("FAC-1");
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === undefined, "the task FAC-1 is not live");

    expect(await rig.statusOf("FAC-1")).toBe("done");
    rig.project.pass();
  });

  test("an edit of a human during a session stays in the task file when the session ends", async () => {
    const rig = await _makeRig({ name: "driver-human-edit", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    editTask(rig.project, "FAC-1", (text) => text.replace("Create hello.txt\n", "Create hello.txt\n\nUse a final line end.\n"));
    rig.fixture.finish("FAC-1");
    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");

    expect(readTask(rig.project, "FAC-1").body).toStartWith("Create hello.txt\n\nUse a final line end.\n");
    rig.project.pass();
  });
});

describe("a failure", () => {
  test.each(["failPrepare", "unhealthy", "failLaunch"] as const)(
    "%s: the task is awaitingRetry, then claimed at nextAttempt, with the same workspace key",
    async (failure) => {
      const rig = await _makeRig({
        name: `driver-${failure}`,
        tasks: ["FAC-1"],
        config: { retryDelayMs: 150 },
        script: { plan: (_key, attempt) => (attempt === 1 ? failure : "hang") },
      });

      await rig.taskDriver.run();
      await until(() => rig.liveStatusOf("FAC-1") === "awaitingRetry", _limit("the task FAC-1 waits for a retry"));
      const { live, task } = await rig.taskInfo("FAC-1");
      const error = {
        failPrepare: "fake agent runtime: cannot prepare the workspace 'FAC-1'",
        unhealthy: "the health command of the workspace 'FAC-1' ended with the status 1: fake agent runtime: the workspace is not usable",
        failLaunch: "fake agent runtime: cannot launch the harness in the workspace 'FAC-1'",
      }[failure];
      expect(live).toEqual({ status: "awaitingRetry", retries: 0, error, nextAttempt: expect.any(String) });
      expect(task.status).toBe("inProgress");

      await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

      expect(_statusesOf(await rig.factoryEvents(), "FAC-1")).toEqual(["claimed", "awaitingRetry", "claimed", "running"]);
      const secondClaim = (await rig.factoryEvents()).filter((event) => event.kind === "task" && event.emitted[0]?.status === "claimed")[1];
      expect(Date.parse(secondClaim?.currentTime ?? "")).toBeGreaterThanOrEqual(Date.parse(live?.nextAttempt ?? ""));
      expect(rig.fixture.calls.filter((call) => call.op === "prepare").map((call) => call.key)).toEqual(["FAC-1", "FAC-1"]);
      expect((await rig.taskInfo("FAC-1")).live).toEqual({ status: "running", retries: 1, error });
      rig.project.pass();
    },
  );

  test("a setup command that ends with a status other than 0: the task is awaitingRetry with the status and the output, and no session starts", async () => {
    const rig = await _makeRig({
      name: "driver-setup-command-fails",
      tasks: ["FAC-1"],
      config: { retryDelayMs: 60_000, workspace: _worktreeWithSetupCommand(["sh", "-c", "echo 'no file ~/hello.env' >&2; exit 3"]) },
    });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "awaitingRetry", "the task FAC-1 waits for a retry");

    expect((await rig.taskInfo("FAC-1")).live).toEqual({
      status: "awaitingRetry",
      retries: 0,
      error: "the setup command of the workspace 'FAC-1' ended with the status 3: no file ~/hello.env",
      nextAttempt: expect.any(String),
    });
    expect(rig.opsOf("FAC-1")).toEqual(["prepare", "exec", "exec"]);
    expect(rig.logger.records.filter(({ event }) => event.startsWith("workspace.command."))).toEqual([
      { event: "workspace.command.finished", fields: { task: "FAC-1", workspace: "FAC-1", name: "health", exitCode: 0, durationMs: expect.any(Number) } },
      {
        event: "workspace.command.failed",
        fields: {
          task: "FAC-1",
          workspace: "FAC-1",
          name: "setup",
          exitCode: 3,
          signal: null,
          outputTail: "no file ~/hello.env",
          durationMs: expect.any(Number),
        },
      },
    ]);
    rig.project.pass();
  });

  test("failRun: the task is awaitingRetry with the error of the agent", async () => {
    const rig = await _makeRig({
      name: "driver-fail-run",
      tasks: ["FAC-1"],
      config: { retryDelayMs: 60_000 },
      script: { plan: () => "failRun" },
    });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "awaitingRetry", "the task FAC-1 waits for a retry");

    expect((await rig.taskInfo("FAC-1")).live).toEqual({
      status: "awaitingRetry",
      retries: 0,
      error: "fake agent runtime: the agent of 'FAC-1' failed",
      nextAttempt: expect.any(String),
    });
    expect(rig.taskDriver.sessions.size).toBe(0);
    expect(rig.opsOf("FAC-1").slice(-2)).toEqual(["close", "toolsClose"]);
    rig.project.pass();
  });

  test("failed: at the retry limit, the task gets one failure comment and moves to needsInput", async () => {
    const rig = await _makeRig({
      name: "driver-retry-limit",
      tasks: ["FAC-1"],
      config: { maxRetries: 2, retryDelayMs: 5 },
      script: { plan: () => "failRun" },
    });

    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "needsInput", "the task FAC-1 is needsInput");
    await rig.taskDriver.run();
    await rig.taskDriver.run();

    const info = await rig.taskInfo("FAC-1");
    expect(info.live).toBeUndefined();
    expect(info.task.updates.map((update) => update.comment)).toEqual([
      "Factory stopped the work on this task after 3 attempt(s). The last error: fake agent runtime: the agent of 'FAC-1' failed\n\n" +
        "Correct the cause. Then move the task to `ready`.",
    ]);
    expect(rig.opsOf("FAC-1").filter((op) => op === "start")).toHaveLength(3);
    expect(_statusesOf(await rig.factoryEvents(), "FAC-1")).toEqual([
      ...["claimed", "running", "awaitingRetry"],
      ...["claimed", "running", "awaitingRetry"],
      ...["claimed", "running", "failed"],
    ]);
    expect(rig.opsOf("FAC-1")).not.toContain("teardown");
    expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(true);
    expect(rig.logger.records.filter(({ event }) => event === "task.failed")).toEqual([
      { event: "task.failed", fields: { task: "FAC-1", error: "fake agent runtime: the agent of 'FAC-1' failed" } },
    ]);
    rig.project.pass();
  });

  test("failed with workspaceCapacity: no failure is counted, and the next beat tries again", async () => {
    const rig = await _makeRig({
      name: "driver-capacity",
      tasks: ["FAC-1"],
      script: { plan: (_key, attempt) => (attempt <= 2 ? "fullCapacity" : "hang") },
    });

    await rig.taskDriver.run();
    await until(async () => (await rig.taskInfo("FAC-1")).blockedReason === "workspaceCapacity", _limit("the task FAC-1 waits for a workspace"));
    expect((await rig.taskInfo("FAC-1")).live).toEqual({ status: "claimed", retries: 0 });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    expect(await rig.taskInfo("FAC-1")).toEqual({
      task: expect.objectContaining({ status: "inProgress" }),
      live: { status: "running", retries: 0 },
      session: expect.anything(),
      workspace: { type: "worktree", key: "FAC-1" },
    });
    expect(_statusesOf(await rig.factoryEvents(), "FAC-1")).toEqual(["claimed", "running"]);
    expect(rig.opsOf("FAC-1").filter((op) => op === "prepare")).toHaveLength(3);
    expect(rig.warnings()).toEqual([]);
    expect(rig.logger.records.filter(({ event }) => event === "task.blocked")).toEqual([
      { event: "task.blocked", fields: { task: "FAC-1", reason: "workspaceCapacity" } },
    ]);
    rig.project.pass();
  });

  test("missingHarness: the task moves to needsInput at once, with the name of the program in the update and no retry", async () => {
    const rig = await _makeRig({ name: "driver-missing-harness", tasks: ["FAC-1"], script: { plan: () => "missingHarness" } });

    await rig.taskDriver.run();
    await until(async () => (await rig.statusOf("FAC-1")) === "needsInput", _limit("the task FAC-1 is needsInput"));
    await rig.taskDriver.run();

    const { task, live } = await rig.taskInfo("FAC-1");
    expect(live).toBeUndefined();
    expect(task.updates).toHaveLength(1);
    expect(task.updates[0]?.comment).toStartWith(
      "Factory stopped the work on this task after 1 attempt(s). The last error: cannot start the program 'claude' in ",
    );
    expect(_statusesOf(await rig.factoryEvents(), "FAC-1")).toEqual(["claimed", "failed"]);
    expect(rig.opsOf("FAC-1").filter((op) => op === "launch")).toHaveLength(1);
    rig.project.pass();
  });

  test("a launch that fails for one task gives a warning, and the next task gets its session", async () => {
    const rig = await _makeRig({
      name: "driver-one-fault",
      tasks: ["FAC-1", "FAC-3"],
      config: { retryDelayMs: 60_000 },
      script: { plan: (key) => (key === "FAC-1" ? "failLaunch" : "hang") },
    });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-3") === "running", "the task FAC-3 is running");

    expect(rig.liveStatusOf("FAC-1")).toBe("awaitingRetry");
    const error = "fake agent runtime: cannot launch the harness in the workspace 'FAC-1'";
    expect(rig.warnings()).toEqual([
      { event: "session.start.failed", fields: { task: "FAC-1", harness: rig.config.harness.type, reason: "failed", error } },
      { event: "task.launch.failed", fields: { task: "FAC-1", reason: "failed", error, retries: 0 } },
    ]);
    rig.project.pass();
  });

  test("the log gets one record for the claim, the launch that failed, the retry, each step of the session, and the end of the task", async () => {
    const rig = await _makeRig({
      name: "driver-log-records",
      tasks: ["FAC-1"],
      config: { retryDelayMs: 5 },
      script: { plan: (_key, attempt) => (attempt === 1 ? "failLaunch" : "finish") },
    });

    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");

    const error = "fake agent runtime: cannot launch the harness in the workspace 'FAC-1'";
    expect(rig.logger.records.filter(({ event }) => event.startsWith("task."))).toEqual([
      { event: "task.claimed", fields: { task: "FAC-1", freeSlots: rig.config.slots - 1 } },
      { event: "task.launch.failed", fields: { task: "FAC-1", reason: "failed", error, retries: 0 } },
      {
        event: "task.retry.scheduled",
        fields: { task: "FAC-1", reason: "failed", retries: 0, nextAttempt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) },
      },
      { event: "task.retry.started", fields: { task: "FAC-1", retries: 1 } },
      { event: "task.closed", fields: { task: "FAC-1", status: "done", reason: "sessionFinished" } },
    ]);
    const harness = rig.config.harness.type;
    const { model } = rig.config.agent;
    const session = (await rig.taskInfo("FAC-1")).session?.sessionId ?? "no session";
    const ofSession = { task: "FAC-1", session };
    expect(rig.logger.records.filter(({ event }) => event.startsWith("session.") || event.startsWith("agent."))).toEqual([
      { event: "session.start.failed", fields: { task: "FAC-1", harness, reason: "failed", error } },
      { event: "session.started", fields: { ...ofSession, workspace: "FAC-1", harness, model, durationMs: expect.any(Number) } },
      {
        event: "session.turn.completed",
        fields: { ...ofSession, harness, model, stopReason: "completed", tokensIn: 10, tokensOut: 5, costUsd: null, durationMs: expect.any(Number) },
      },
      {
        event: "session.ended",
        fields: {
          ...ofSession,
          harness,
          outcome: "finished",
          error: null,
          turns: 1,
          tokensIn: 10,
          tokensOut: 5,
          costUsd: null,
          durationMs: expect.any(Number),
        },
      },
    ]);
    rig.project.pass();
  });

  test("a session that fails after a human took its task gets no retry", async () => {
    const rig = await _makeRig({ name: "driver-taken", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    editTask(rig.project, "FAC-1", (text) => text.replace(/^owner: .*$/m, "owner: a human"));
    rig.fixture.fail("FAC-1", "The session stopped.");
    await _untilSessionEnded(rig, "FAC-1");
    await rig.taskDriver.run();
    await rig.taskDriver.run();

    expect(_statusesOf(await rig.factoryEvents(), "FAC-1")).toEqual(["claimed", "running"]);
    expect(rig.opsOf("FAC-1").filter((op) => op === "start")).toHaveLength(1);
    expect(rig.opsOf("FAC-1")).not.toContain("teardown");
    expect(await rig.taskInfo("FAC-1")).toEqual({
      task: expect.objectContaining({ status: "inProgress", owner: { ownerName: "a human" }, updates: [] }),
      session: expect.anything(),
    });
    rig.project.pass();
  });
});

describe("the claim of a task", () => {
  test("uses one slot for each claimed, awaitingRetry, and running task", async () => {
    const rig = await _makeRig({
      name: "driver-slots",
      tasks: ["FAC-1", "FAC-3", "FAC-4", "FAC-5"],
      config: { slots: 2, retryDelayMs: 60_000 },
      script: { plan: (key) => (key === "FAC-1" ? "failLaunch" : "hang") },
    });

    await rig.taskDriver.run();
    expect([...rig.taskDriver.liveTasks.values()].map(({ task, status }) => [task.id, status])).toEqual([
      ["FAC-1", "claimed"],
      ["FAC-3", "claimed"],
    ]);
    await _beatUntil(
      rig,
      () => rig.liveStatusOf("FAC-1") === "awaitingRetry" && rig.liveStatusOf("FAC-3") === "running",
      "the task FAC-1 waits for a retry and the task FAC-3 is running",
    );
    await rig.taskDriver.run();

    expect([...rig.taskDriver.liveTasks.keys()]).toEqual(["FAC-1", "FAC-3"]);
    expect(await Promise.all(["FAC-4", "FAC-5"].map(rig.statusOf))).toEqual(["ready", "ready"]);

    rig.fixture.finish("FAC-3");
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-4") === "running", "the task FAC-4 is running");

    expect([...rig.taskDriver.liveTasks.keys()]).toEqual(["FAC-1", "FAC-4"]);
    expect(await rig.statusOf("FAC-5")).toBe("ready");
    rig.project.pass();
  });

  test("the beat that sees the end of a session gives its slot to the next ready task", async () => {
    const rig = await _makeRig({
      name: "driver-slot-reuse",
      tasks: ["FAC-1", "FAC-2", "FAC-3"],
      config: { slots: 1 },
      script: { plan: () => "hang" },
    });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    await rig.taskDriver.run();
    expect(await Promise.all(["FAC-2", "FAC-3"].map(rig.statusOf))).toEqual(["ready", "ready"]);

    rig.fixture.finish("FAC-1");
    await _untilSessionEnded(rig, "FAC-1");
    await rig.taskDriver.run();

    expect(await Promise.all(["FAC-1", "FAC-2", "FAC-3"].map(rig.statusOf))).toEqual(["done", "inProgress", "ready"]);
    expect([...rig.taskDriver.liveTasks.keys()]).toEqual(["FAC-2"]);
    expect(rig.opsOf("FAC-2")).toContain("prepare");
    rig.project.pass();
  });

  test("skips a ready task while one of its blockers is not done", async () => {
    const rig = await _makeRig({ name: "driver-depends-on", tasks: ["FAC-1", "FAC-2"], script: { plan: () => "hang" } });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    await rig.taskDriver.run();
    expect(await rig.taskInfo("FAC-2")).toEqual({ task: expect.objectContaining({ status: "ready" }), blockedReason: "dependsOn" });

    rig.fixture.finish("FAC-1");
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-2") === "running", "the task FAC-2 is running");

    expect(await rig.statusOf("FAC-1")).toBe("done");
    expect((await rig.taskInfo("FAC-2")).blockedReason).toBeUndefined();
    rig.project.pass();
  });

  test("a ready task that was not claimed has the blocked reason slots or dependsOn in listTasks", async () => {
    const rig = await _makeRig({
      name: "driver-blocked-reason",
      tasks: ["FAC-1", "FAC-2", "FAC-3"],
      config: { slots: 1 },
      script: { plan: () => "hang" },
    });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    const infos = await rig.taskDriver.listTasks();
    expect(infos.map(({ task, blockedReason }) => [task.id, task.status, blockedReason])).toEqual([
      ["FAC-2", "ready", "dependsOn"],
      ["FAC-3", "ready", "slots"],
      ["FAC-1", "inProgress", undefined],
    ]);
    expect(rig.logger.records.filter(({ event }) => event === "task.blocked")).toEqual([
      { event: "task.blocked", fields: { task: "FAC-2", reason: "dependsOn" } },
      { event: "task.blocked", fields: { task: "FAC-3", reason: "slots" } },
    ]);

    rig.move("FAC-3", "backlog");
    expect((await rig.taskInfo("FAC-3")).blockedReason).toBeUndefined();
    rig.project.pass();
  });

  test("a claim that the tracker refuses gives a warning, starts no session, and the next beat claims the task", async () => {
    const rig = await _makeRig({ name: "driver-claim-fails", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    const refusal = spyOn(rig.tracker, "updateTask").mockRejectedValueOnce(new Error("the tracker refused the claim"));

    await rig.taskDriver.run();

    expect(refusal).toHaveBeenCalledTimes(1);
    expect(rig.warnings()).toEqual([{ event: "task.claim.failed", fields: { task: "FAC-1", error: "the tracker refused the claim" } }]);
    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.fixture.calls).toEqual([]);

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    rig.project.pass();
  });

  test("does not touch an inProgress task of a different owner or of no owner", async () => {
    const rig = await _makeRig({ name: "driver-other-owner", tasks: ["FAC-1", "FAC-3"] });
    editTask(rig.project, "FAC-1", (text) => text.replace("status: ready", "status: inProgress").replace(/^owner:.*$/m, "owner: a human"));
    rig.move("FAC-3", "inProgress");
    const files = ["FAC-1", "FAC-3"].map((name) => readTask(rig.project, name).text);

    await rig.taskDriver.recover();
    expect(await rig.taskDriver.run()).toBe(false);

    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.fixture.calls).toEqual([]);
    expect(["FAC-1", "FAC-3"].map((name) => readTask(rig.project, name).text)).toEqual(files);
    rig.project.pass();
  });

  test("a task file that is not valid gets a warning that names the file and the field, and each other task gets its session", async () => {
    const rig = await _makeRig({ name: "driver-bad-task-file", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    writeTask(rig.project, "FAC-9", "---\nid: FAC-9\nstatus: started\n---\nA task with a status that does not exist\n");

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    expect(rig.warnings()[0]).toEqual({
      event: "tracker.file.skipped",
      fields: { file: join(rig.project.trackerDir, "FAC-9.md"), error: expect.stringContaining("task FAC-9 (file ") },
    });
    expect(rig.warnings()[0]?.fields.error).toContain("field 'status':");
    expect((await rig.taskDriver.listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);
    rig.project.pass();
  });
});

describe("a fault of the tracker or of the workspace environment", () => {
  test("a tracker that is unavailable for one beat keeps the session; the next beat does the work", async () => {
    _refuseRoot();
    const rig = await _makeRig({
      name: "driver-tracker-unavailable",
      tasks: ["FAC-1", "FAC-3"],
      config: { slots: 1 },
      script: { plan: () => "hang" },
    });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    rig.move("FAC-1", "cancelled");

    chmodSync(rig.project.trackerDir, 0o000);
    try {
      await rig.taskDriver.run();
    } finally {
      chmodSync(rig.project.trackerDir, 0o755);
    }

    expect(rig.liveStatusOf("FAC-1")).toBe("running");
    expect(rig.opsOf("FAC-1")).not.toContain("cancel");
    expect(rig.warnings().map(({ event, fields }) => [event, fields.task])).toEqual([
      ["task.check.failed", "FAC-1"],
      ["tracker.read.failed", undefined],
    ]);

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-3") === "running", "the task FAC-3 is running");

    expect(rig.opsOf("FAC-1").slice(5, 8)).toEqual(["cancel", "close", "toolsClose"]);
    expect(rig.liveStatusOf("FAC-1")).toBeUndefined();
    rig.project.pass();
  });

  test("a task file that is not valid during its session keeps the session, with one warning for each beat", async () => {
    const rig = await _makeRig({ name: "driver-bad-file-in-session", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    const valid = readTask(rig.project, "FAC-1").text;

    writeTask(rig.project, "FAC-1", valid.replace("status: inProgress", "status: started"));
    await rig.taskDriver.run();

    expect(rig.liveStatusOf("FAC-1")).toBe("running");
    expect(rig.opsOf("FAC-1")).not.toContain("cancel");
    expect(rig.warnings().filter(({ event }) => event.startsWith("task."))).toEqual([
      { event: "task.check.failed", fields: { task: "FAC-1", error: expect.stringContaining("field 'status'") } },
    ]);

    writeTask(rig.project, "FAC-1", valid);
    rig.fixture.finish("FAC-1");
    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");
    rig.project.pass();
  });

  test("stops the session when the tracker no longer has its task, with a warning, and the workspace stays", async () => {
    const rig = await _makeRig({ name: "driver-task-gone", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    rmSync(join(rig.project.trackerDir, "FAC-1.md"));
    await rig.taskDriver.run();
    await rig.taskDriver.run();

    expect(rig.opsOf("FAC-1").slice(5)).toEqual(["cancel", "close", "toolsClose"]);
    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.taskDriver.sessions.size).toBe(0);
    expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(true);
    expect(rig.warnings()).toEqual([{ event: "task.lost", fields: { task: "FAC-1" } }]);
    rig.project.pass();
  });

  test("a removal of a workspace that fails gives a warning, and the loop continues", async () => {
    _refuseRoot();
    const rig = await _makeRig({ name: "driver-teardown-fails", tasks: ["FAC-1", "FAC-3"], script: { plan: () => "hang" } });
    await _beatUntil(
      rig,
      () => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf("FAC-3") === "running",
      "the tasks FAC-1 and FAC-3 are running",
    );

    const allowRemovals = _refuseRemovalsBelow(rig, rig.fixture.root);
    rig.move("FAC-1", "cancelled");
    await _beatUntil(rig, () => rig.warnings().length > 0, "the task driver gives a warning");
    allowRemovals();

    expect(rig.warnings()).toEqual([
      { event: "workspace.remove.failed", fields: { task: "FAC-1", workspace: "FAC-1", error: expect.stringContaining("EACCES") } },
    ]);
    expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(true);
    rig.fixture.finish("FAC-3");
    await _beatUntil(rig, async () => (await rig.statusOf("FAC-3")) === "done", "the task FAC-3 is done");
    rig.project.pass();
  });
});

describe("the stored events", () => {
  test("the store holds the status changes of a task, the agents of its session, and the agent events and turn events of the session, without a step of an agent", async () => {
    const events: AgentEvent[][] = [
      [{ type: "turnStarted" }, { type: "thought", agent: LEAD_AGENT, text: "A reviewer must read the change." }],
      [
        { type: "toolCallStarted", agent: LEAD_AGENT, toolCallId: "call-1", tool: "Agent", input: { subagent_type: "reviewer" } },
        { type: "agentStarted", agent: "reviewer", model: "sonnet" },
        { type: "message", agent: "reviewer", text: "The reviewer reads the change." },
      ],
      [
        { type: "agentFinished", agent: "reviewer", result: "The change is correct." },
        { type: "toolCallFinished", agent: LEAD_AGENT, toolCallId: "call-1", failed: false, output: "The change is correct." },
        { type: "planUpdated", agent: LEAD_AGENT, entries: [{ content: "Review the change", status: "completed" }] },
        { type: "turnCompleted", stopReason: "completed", tokensIn: 10, tokensOut: 5, costUsd: 0.01 },
      ],
      [{ type: "turnStarted" }, { type: "turnCompleted", stopReason: "maxTurns", tokensIn: 7, tokensOut: 3, costUsd: null }],
    ];
    const rig = await _makeRig({ name: "driver-stored-events", tasks: ["FAC-1"], script: { events: () => events } });

    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");

    const factory = await rig.factoryEvents();
    const session = await rig.sessionEvents("FAC-1");
    const sessionId = session[0]?.sessionId;
    expect(factory.flatMap((event) => (event.kind === "task" ? event.emitted : []))).toEqual([
      { status: "claimed", taskId: "FAC-1" },
      { status: "running", taskId: "FAC-1" },
    ]);
    const agent = { kind: "agent", taskId: "FAC-1", workspaceKey: "FAC-1", workspaceType: "worktree", sessionId, harness: "claude" };
    expect(factory.filter((event) => event.kind === "agent")).toEqual<unknown>(
      [
        { ...agent, action: "started", agent: LEAD_AGENT, model: "haiku" },
        { ...agent, action: "started", agent: "reviewer", model: "sonnet" },
        { ...agent, action: "finished", agent: "reviewer", model: "sonnet" },
        { ...agent, action: "finished", agent: LEAD_AGENT, model: "haiku" },
      ].map((fields) => ({ ...fields, ...EVENT_HEADER("driver-stored-events") })),
    );
    expect(session.map(({ factoryId, eventId, currentTime, kind, taskId, sessionId: _sessionId, ...event }) => event)).toEqual([
      { type: "agentStarted", agent: LEAD_AGENT, model: "haiku" },
      { type: "turnStarted" },
      { type: "agentStarted", agent: "reviewer", model: "sonnet" },
      { type: "agentFinished", agent: "reviewer" },
      { type: "turnCompleted", tokensIn: 10, tokensOut: 5, costUsd: 0.01 },
      { type: "turnStarted" },
      { type: "turnCompleted", tokensIn: 7, tokensOut: 3, costUsd: null },
      { type: "agentFinished", agent: LEAD_AGENT },
    ]);
    expect(new Set([...factory, ...session].map((event) => event.eventId)).size).toBe(factory.length + session.length);
    rig.project.pass();
  });

  test("the log gets the start and the end of a subagent, and the totals of the turns at the end of the session", async () => {
    const events: AgentEvent[][] = [
      [{ type: "turnStarted" }, { type: "agentStarted", agent: "reviewer", model: "sonnet" }],
      [{ type: "agentErrored", agent: "reviewer", error: "The reviewer stopped." }],
      [{ type: "agentStarted", agent: "reviewer", model: "sonnet" }, { type: "agentFinished", agent: "reviewer", result: null }],
      [{ type: "turnCompleted", stopReason: "completed", tokensIn: 10, tokensOut: 5, costUsd: 0.01 }],
      [{ type: "turnStarted" }, { type: "turnCompleted", stopReason: "maxTurns", tokensIn: 7, tokensOut: 3, costUsd: null }],
    ];
    const rig = await _makeRig({ name: "driver-log-agents", tasks: ["FAC-1"], script: { events: () => events } });

    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");

    const ofSession = { task: "FAC-1", session: (await rig.sessionEvents("FAC-1"))[0]?.sessionId ?? "no session" };
    expect(rig.logger.records.filter(({ event }) => event.startsWith("agent."))).toEqual([
      { event: "agent.started", fields: { ...ofSession, agent: "reviewer" } },
      { event: "agent.errored", fields: { ...ofSession, agent: "reviewer", error: "The reviewer stopped." } },
      { event: "agent.started", fields: { ...ofSession, agent: "reviewer" } },
      { event: "agent.finished", fields: { ...ofSession, agent: "reviewer" } },
    ]);
    expect(rig.logger.records.find(({ event }) => event === "session.ended")?.fields).toMatchObject({
      outcome: "finished",
      turns: 2,
      tokensIn: 17,
      tokensOut: 8,
      costUsd: 0.01,
    });
    rig.project.pass();
  });

  test("the token totals of listTasks equal the sum of the stored events, also after the task is done", async () => {
    const rig = await _makeRig({ name: "driver-token-totals", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    rig.fixture.emit("FAC-1", [{ type: "turnStarted" }, { type: "turnCompleted", stopReason: "completed", tokensIn: 100, tokensOut: 40, costUsd: null }]);
    const totals = async () => {
      const stored = await rig.sessionEvents("FAC-1");
      return {
        sessionId: stored[0]?.sessionId,
        harness: "claude",
        model: "haiku",
        turns: stored.filter((event) => event.type === "turnCompleted").length,
        tokensIn: stored.reduce((sum, event) => sum + (event.tokensIn ?? 0), 0),
        tokensOut: stored.reduce((sum, event) => sum + (event.tokensOut ?? 0), 0),
        lastEvent: stored.at(-1)?.type,
      };
    };

    await until(async () => (await rig.sessionEvents("FAC-1")).length === 5, _limit("the store has 5 events of the session"));
    expect((await rig.taskInfo("FAC-1")).session).toEqual<unknown>({ ...(await totals()), turns: 2, tokensIn: 110, tokensOut: 45 });

    rig.fixture.finish("FAC-1");
    await _beatUntil(rig, async () => (await rig.statusOf("FAC-1")) === "done", "the task FAC-1 is done");

    expect(await rig.taskInfo("FAC-1")).toEqual<unknown>({
      task: expect.objectContaining({ status: "done" }),
      session: { ...(await totals()), turns: 2, tokensIn: 110, tokensOut: 45, lastEvent: "agentFinished" },
    });
    rig.project.pass();
  });

  test("the token totals of a task do not go down when a retry starts a new session", async () => {
    const rig = await _makeRig({
      name: "driver-totals-of-retry",
      tasks: ["FAC-1"],
      config: { retryDelayMs: 5 },
      script: { plan: (_key, attempt) => (attempt === 1 ? "failRun" : "hang") },
    });

    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running" && rig.taskDriver.liveTasks.get("FAC-1")?.retries === 1, "the retry runs");
    await until(async () => (await rig.taskInfo("FAC-1")).session?.turns === 2, _limit("the second session completed its turn"));

    const sessionIds = [...new Set((await rig.sessionEvents("FAC-1")).map((event) => event.sessionId))];
    expect(sessionIds).toHaveLength(2);
    expect((await rig.taskInfo("FAC-1")).session).toEqual<unknown>({
      sessionId: sessionIds[1],
      harness: "claude",
      model: "haiku",
      turns: 2,
      tokensIn: 20,
      tokensOut: 10,
      lastEvent: "turnCompleted",
    });
    rig.project.pass();
  });
});

describe("recover and shutdown", () => {
  test("recover of a new task driver on the same tracker takes each inProgress task of the project again, and prepare gets the same key", async () => {
    const rig = await _makeRig({ name: "driver-recover", tasks: ["FAC-1", "FAC-3", "FAC-4"], script: { plan: () => "hang" } });
    await _beatUntil(
      rig,
      () => ["FAC-1", "FAC-3", "FAC-4"].every((id) => rig.liveStatusOf(id) === "running"),
      "each task is running",
    );
    editTask(rig.project, "FAC-4", (text) => text.replace(/^owner: .*$/m, "owner: a human"));
    await rig.taskDriver.shutdown();
    expect(await Promise.all(["FAC-1", "FAC-3", "FAC-4"].map(rig.statusOf))).toEqual(["inProgress", "inProgress", "inProgress"]);

    const fixture = makeFakeAgentRuntime({ root: rig.fixture.root, plan: () => "hang" });
    const taskDriver = createTaskDriver({ config: rig.config, tracker: rig.tracker, runtime: fixture.runtime, store: rig.store, logger: rig.logger });
    rig.project.onClose(() => taskDriver.shutdown());
    await taskDriver.recover();

    expect([...taskDriver.liveTasks.values()].map(({ task, status, retries }) => [task.id, status, retries])).toEqual([
      ["FAC-1", "claimed", 0],
      ["FAC-3", "claimed", 0],
    ]);
    await until(async () => {
      await taskDriver.run();
      return [...taskDriver.liveTasks.values()].every(({ status }) => status === "running");
    }, _limit("the new task driver runs each task"));
    expect(fixture.calls.filter((call) => call.op === "prepare").map((call) => call.key)).toEqual(["FAC-1", "FAC-3"]);
    rig.project.pass();
  });

  test("shutdown cancels and closes each session that runs, and its task stays inProgress", async () => {
    const rig = await _makeRig({ name: "driver-shutdown", tasks: ["FAC-1", "FAC-3"], script: { plan: () => "hang" } });
    await _beatUntil(
      rig,
      () => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf("FAC-3") === "running",
      "the tasks FAC-1 and FAC-3 are running",
    );

    await rig.taskDriver.shutdown();

    for (const id of ["FAC-1", "FAC-3"]) {
      expect(rig.opsOf(id).slice(5)).toEqual(["cancel", "close", "toolsClose"]);
      expect((await rig.sessionEvents(id)).at(-1)).toMatchObject({ type: "agentErrored", error: "the session was cancelled: the factory stops" });
      expect(await rig.taskInfo(id)).toEqual({ task: expect.objectContaining({ status: "inProgress" }), session: expect.anything() });
    }
    expect(rig.taskDriver.liveTasks.size).toBe(0);
    expect(rig.taskDriver.sessions.size).toBe(0);
    rig.project.pass();
  });

  test("a session that Factory stops ends in the log with the outcome `stopped` and the reason of the stop", async () => {
    const rig = await _makeRig({ name: "driver-stop-outcome", tasks: ["FAC-1", "FAC-3", "FAC-4"], script: { plan: (key) => (key === "FAC-4" ? "failRun" : "hang") } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running" && rig.liveStatusOf("FAC-3") === "running", "the tasks FAC-1 and FAC-3 are running");
    const endOf = (task: string) => rig.logger.records.findLast(({ event, fields }) => event === "session.ended" && fields.task === task)?.fields;
    await _beatUntil(rig, () => endOf("FAC-4") !== undefined, "the session of FAC-4 failed");

    rig.move("FAC-1", "cancelled");
    await rig.taskDriver.run();
    await rig.taskDriver.shutdown();

    expect(endOf("FAC-1")).toMatchObject({
      outcome: "stopped",
      error: "the session was cancelled: the task has the status 'cancelled' and the owner 'driver-stop-outcome'",
    });
    expect(endOf("FAC-3")).toMatchObject({ outcome: "stopped", error: "the session was cancelled: the factory stops" });
    expect(endOf("FAC-4")).toMatchObject({ outcome: "errored", error: "fake agent runtime: the agent of 'FAC-4' failed" });
    rig.project.pass();
  });

  test("a session whose lead agent failed before Factory stops it ends in the log with the outcome `errored` and the error of the agent", async () => {
    const rig = await _makeRig({
      name: "driver-error-before-stop",
      tasks: ["FAC-1"],
      script: { plan: () => "hang", events: () => [[{ type: "agentErrored", agent: LEAD_AGENT, error: "The harness stopped." }]] },
    });
    await _beatUntil(rig, async () => (await rig.taskInfo("FAC-1")).session?.lastEvent === "agentErrored", "the lead agent of FAC-1 failed");
    expect(rig.logger.records.some(({ event }) => event === "session.ended")).toBe(false);

    await rig.taskDriver.shutdown();

    expect(rig.logger.records.filter(({ event }) => event === "session.ended").map(({ fields }) => fields)).toEqual([
      expect.objectContaining({ task: "FAC-1", outcome: "errored", error: "The harness stopped." }),
    ]);
    rig.project.pass();
  });

  test("a session that refuses to close gives a warning, and the stop continues", async () => {
    const rig = await _makeRig({ name: "driver-close-fails", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    const session = rig.taskDriver.sessions.get("FAC-1");
    if (session === undefined) throw new Error("the task FAC-1 has no session");
    spyOn(session, "close").mockRejectedValue(new Error("the harness process does not exit"));

    await rig.taskDriver.shutdown();

    expect(rig.warnings()).toEqual([
      { event: "session.stop.failed", fields: { task: "FAC-1", session: session.sessionId, error: "the harness process does not exit" } },
    ]);
    expect(rig.taskDriver.sessions.size).toBe(0);
    rig.project.pass();
  });

  test("shutdown gives a task whose session ended with no error its status, and the next recover takes only the task whose session the shutdown cut", async () => {
    const rig = await _makeRig({
      name: "driver-shutdown-finished",
      tasks: ["FAC-1", "FAC-3", "FAC-4"],
      script: { plan: () => "hang" },
      trackerTools: "real",
    });
    await _beatUntil(
      rig,
      () => ["FAC-1", "FAC-3", "FAC-4"].every((id) => rig.liveStatusOf(id) === "running"),
      "each task is running",
    );
    await _updateTaskAsAgent(rig, "FAC-3", { status: "needsInput", comment: "Which file?" });
    rig.fixture.finish("FAC-1");
    rig.fixture.finish("FAC-3");
    await _untilSessionEnded(rig, "FAC-1");
    await _untilSessionEnded(rig, "FAC-3");

    await rig.taskDriver.shutdown();

    expect(await Promise.all(["FAC-1", "FAC-3", "FAC-4"].map(rig.statusOf))).toEqual(["done", "needsInput", "inProgress"]);
    expect((await rig.sessionEvents("FAC-4")).at(-1)).toMatchObject({ type: "agentErrored", error: "the session was cancelled: the factory stops" });
    expect(["FAC-1", "FAC-3", "FAC-4"].map((key) => existsSync(join(rig.fixture.root, key)))).toEqual([false, true, true]);

    await rig.taskDriver.recover();
    expect([...rig.taskDriver.liveTasks.values()].map(({ task, status }) => [task.id, status])).toEqual([["FAC-4", "claimed"]]);
    rig.project.pass();
  });

  test("shutdown writes no status for a task that a human took, also when its session ended with no error", async () => {
    const rig = await _makeRig({ name: "driver-shutdown-taken", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");
    rig.fixture.finish("FAC-1");
    await _untilSessionEnded(rig, "FAC-1");
    editTask(rig.project, "FAC-1", (text) => text.replace(/^owner: .*$/m, "owner: a human"));
    const edited = readTask(rig.project, "FAC-1").text;

    await rig.taskDriver.shutdown();

    expect(readTask(rig.project, "FAC-1").text).toBe(edited);
    expect(existsSync(join(rig.fixture.root, "FAC-1"))).toBe(true);
    rig.project.pass();
  });

  test("a launch that is in progress at shutdown starts no session, and the next recover launches the task one time", async () => {
    const rig = await _makeRig({ name: "driver-shutdown-in-launch", tasks: ["FAC-1"], script: { plan: () => "hang" } });

    await rig.taskDriver.run();
    expect(rig.opsOf("FAC-1")).toEqual(["prepare", "exec"]);
    await rig.taskDriver.shutdown();
    await rig.taskDriver.recover();
    await _beatUntil(rig, () => rig.liveStatusOf("FAC-1") === "running", "the task FAC-1 is running");

    expect(rig.opsOf("FAC-1").filter((op) => op === "launch" || op === "start")).toEqual(["launch", "start"]);
    expect([...rig.taskDriver.sessions.keys()]).toEqual(["FAC-1"]);
    rig.project.pass();
  });
});

describe("the schedule", () => {
  const schedule = [
    { name: "documentation-clean-up", everyMs: 50, promptFile: ".factory/documentation-clean-up.md" },
    { name: "skills-clean-up", everyMs: 50, promptFile: ".factory/skills-clean-up.md" },
  ];
  const files = {
    ".factory/documentation-clean-up.md": "Compare each document with the code. Correct each statement that is not true.\n",
    ".factory/skills-clean-up.md": "Read each skill. Remove each instruction that no task uses.\n",
  };

  test("two schedule entries with a period of 50 ms each run 3 times or more, and no entry has two sessions at one time", async () => {
    const rig = await _makeRig({
      name: "driver-schedule",
      tasks: [],
      config: { schedule },
      files,
      script: { plan: _hangFirstSessionOf("schedule-documentation-clean-up") },
    });
    const startsOf = (name: string) => rig.opsOf(`schedule-${name}`).filter((op) => op === "start").length;

    await _beatUntil(rig, () => startsOf("skills-clean-up") >= 3, "the skills job ran 3 times");
    expect(startsOf("documentation-clean-up")).toBe(1);
    expect([...rig.taskDriver.sessions.keys()]).toContain("documentation-clean-up");

    rig.fixture.finish("schedule-documentation-clean-up");
    await _beatUntil(
      rig,
      () => startsOf("documentation-clean-up") >= 3 && startsOf("skills-clean-up") >= 3,
      "each job ran 3 times",
    );

    for (const { name, promptFile } of schedule) {
      const key = `schedule-${name}`;
      const calls = rig.fixture.calls.filter((call) => call.key === key);
      const sessions = calls.filter((call) => call.op === "start" || call.op === "close").map((call) => call.op);
      expect(sessions).toEqual(sessions.map((_op, index) => (index % 2 === 0 ? "start" : "close")));
      expect(calls.find((call) => call.op === "launch")?.spec?.agent).toEqual({
        ...rig.config.agent,
        promptFile: join(rig.project.projectDir, promptFile),
        tools: [{ name: "tracker", url: "http://127.0.0.1:9/fake-agent-runtime", headers: {} }],
      });
      const toolOps = rig.opsOf(name);
      expect(toolOps.length).toBeGreaterThanOrEqual(6);
      expect(toolOps).toEqual(toolOps.map((_op, index) => (index % 2 === 0 ? "toolsOpen" : "toolsClose")));
      expect(calls.find((call) => call.op === "start")?.prompt).toEqual(scheduledJobPrompt(name, { own: `factory/${key}`, base: "main" }));
      expect(calls.filter((call) => call.op === "teardown").length).toBeGreaterThanOrEqual(2);
      await until(
        async () => (await rig.sessionEvents(name)).filter((event) => event.type === "agentStarted").length >= 3,
        _limit(`the store has 3 sessions of the job ${name}`),
      );
      expect((await rig.factoryEvents()).find((event) => event.kind === "agent" && event.taskId === name)).toMatchObject({
        action: "started",
        workspaceKey: key,
      });
    }
    expect(await rig.taskDriver.listTasks()).toEqual([]);
    const startsInTheLog = (name: string) => rig.logger.records.filter(({ event, fields }) => event === "schedule.started" && fields.job === name);
    for (const { name } of schedule) {
      expect(startsInTheLog(name).length).toBeGreaterThanOrEqual(3);
      expect(startsInTheLog(name)[0]).toEqual({ event: "schedule.started", fields: { job: name } });
    }
    expect(rig.warnings()).toEqual([]);
    rig.project.pass();
  });

  test("a scheduled job whose launch fails, and one whose session fails, each give the warning `schedule.failed`", async () => {
    const rig = await _makeRig({
      name: "driver-schedule-fails",
      tasks: [],
      config: { schedule },
      files,
      script: { plan: (key) => (key === "schedule-documentation-clean-up" ? "failLaunch" : "failRun") },
    });
    const ofTheSchedule = () => rig.logger.records.filter(({ event }) => event.startsWith("schedule."));
    const failed = (job: string) => ofTheSchedule().some(({ event, fields }) => event === "schedule.failed" && fields.job === job);

    await _beatUntil(rig, () => schedule.every(({ name }) => failed(name)), "each job failed one time or more");

    expect(ofTheSchedule()).toContainEqual({
      event: "schedule.failed",
      fields: { job: "documentation-clean-up", error: "fake agent runtime: cannot launch the harness in the workspace 'schedule-documentation-clean-up'" },
    });
    expect(ofTheSchedule()).toContainEqual({ event: "schedule.started", fields: { job: "skills-clean-up" } });
    expect(ofTheSchedule()).toContainEqual({
      event: "schedule.failed",
      fields: { job: "skills-clean-up", error: "fake agent runtime: the agent of 'schedule-skills-clean-up' failed" },
    });
    rig.project.pass();
  });

  test("a scheduled session counts against slots", async () => {
    const rig = await _makeRig({
      name: "driver-schedule-slots",
      tasks: [],
      config: { slots: 1, schedule: [{ ...schedule[0], everyMs: 20 }] },
      files,
      script: { plan: () => "hang" },
    });
    await _beatUntil(rig, () => rig.taskDriver.sessions.has("documentation-clean-up"), "the scheduled job runs");
    const startedBefore = Date.now();

    const task = await rig.tracker.createTask("Create hello.txt", true, []);
    await _beat(rig);
    await _beat(rig);
    expect(await rig.taskInfo(task.id)).toEqual({ task: expect.objectContaining({ status: "ready" }), blockedReason: "slots" });

    rig.fixture.finish("schedule-documentation-clean-up");
    await _beatUntil(rig, () => rig.liveStatusOf(task.id) === "running", "the task is running");

    await until(() => Date.now() - startedBefore > 20, _limit("the scheduled job is due again"));
    await _beat(rig);
    await _beat(rig);
    expect(rig.opsOf("schedule-documentation-clean-up").filter((op) => op === "prepare")).toHaveLength(1);
    rig.project.pass();
  });
});

describe("events in a random order", () => {
  test("the same events in random orders never give a task two sessions, or more sessions than slots", async () => {
    const slots = 3;
    const rig = await _makeRig({
      name: "driver-random-orders",
      tasks: ["FAC-1", "FAC-3", "FAC-4", "FAC-5"],
      config: { slots, maxRetries: 1000, retryDelayMs: 1, pollIntervalMs: 5 },
      script: { plan: () => "hang" },
    });
    const ids = ["FAC-1", "FAC-3", "FAC-4", "FAC-5"];
    for (let extra = 0; extra < 2; extra += 1) ids.push((await rig.tracker.createTask("One more task", true, [])).id);
    await rig.orchestrator.start(rig.config);

    const ifWaiting = (id: string, act: (id: string) => void) => (): void => {
      if (rig.taskDriver.sessions.has(id) && rig.liveStatusOf(id) === "running") {
        try {
          act(id);
        } catch (error) {
          const sessionEndedAfterTheCheck = error instanceof Error && error.message.includes("no session of the key");
          if (!sessionEndedAfterTheCheck) throw error;
        }
      }
    };
    const finish = (id: string) => ifWaiting(id, (key) => rig.fixture.finish(key));
    const fail = (id: string) => ifWaiting(id, (key) => rig.fixture.fail(key, "error"));
    const moveTo = (id: string, status: Status) => () => rig.tracker.updateTask(id, status, undefined, status === "ready" ? null : undefined);
    const events: (() => unknown)[] = [
      () => rig.orchestrator.beat(),
      () => rig.orchestrator.beat(),
      () => rig.orchestrator.beat(),
      () => rig.orchestrator.pause(),
      () => rig.orchestrator.resume(),
      finish(ids[0] as string),
      fail(ids[1] as string),
      fail(ids[2] as string),
      finish(ids[3] as string),
      fail(ids[4] as string),
      finish(ids[5] as string),
      moveTo(ids[0] as string, "ready"),
      moveTo(ids[3] as string, "needsInput"),
      moveTo(ids[3] as string, "ready"),
      moveTo(ids[5] as string, "cancelled"),
      moveTo(ids[5] as string, "ready"),
    ];

    for (const seed of [11, 23, 37, 41]) {
      const random = _makeRandom(seed);
      for (let order = 0; order < 6; order += 1) {
        const firedWithNoWaitForEarlierEvents: unknown[] = [];
        for (const fire of _shuffle(events, random)) {
          firedWithNoWaitForEarlierEvents.push(fire());
          for (let turns = Math.floor(random() * 4); turns > 0; turns -= 1) await Promise.resolve();
        }
        await Promise.all(firedWithNoWaitForEarlierEvents);
        expect(rig.taskDriver.sessions.size).toBeLessThanOrEqual(slots);
      }
    }
    await rig.orchestrator.stop();

    const open = new Map<string, string>();
    const violations: string[] = [];
    let sessions = 0;
    for (const event of await rig.factoryEvents()) {
      if (event.kind !== "agent" || event.agent !== LEAD_AGENT) continue;
      if (event.action !== "started") {
        open.delete(event.taskId);
        continue;
      }
      sessions += 1;
      if (open.has(event.taskId)) violations.push(`the task ${event.taskId} has two sessions: ${open.get(event.taskId)}, ${event.sessionId}`);
      open.set(event.taskId, event.sessionId);
      if (open.size > slots) violations.push(`${open.size} sessions with ${slots} slots: ${[...open.keys()].join(", ")}`);
    }
    expect(violations).toEqual([]);
    expect(open.size).toBe(0);
    expect(sessions).toBeGreaterThan(ids.length);
    rig.project.pass();
  }, 60_000);
});

const EVENT_HEADER = (factoryId: string) => ({ factoryId, eventId: expect.any(String), currentTime: expect.any(String) });

async function _makeRig(options: RigOptions): Promise<Rig> {
  openRig = await makeRig(options);
  return openRig;
}

function _limit(what: string): { ms: number; what: string } {
  return { ms: 10_000, what };
}

async function _beat(rig: Rig): Promise<void> {
  await rig.taskDriver.run();
  await rig.taskDriver.runSchedule();
}

async function _beatUntil(rig: Rig, condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  await until(async () => {
    await _beat(rig);
    return condition();
  }, _limit(what));
}

async function _updateTaskAsAgent(rig: Rig, taskId: string, args: { status?: RequestedStatus; comment?: string }): Promise<string> {
  const launch = rig.fixture.calls.findLast((call) => call.op === "launch" && call.key === taskId);
  const entry = launch?.spec?.agent.tools.find((tool) => tool.name === "tracker");
  if (entry === undefined) throw new Error(`no launch of the task ${taskId} got a tool server with the name 'tracker'`);
  const client = new Client({ name: "task-driver-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers } }));
  try {
    const result = await client.callTool({ name: "update_task", arguments: args });
    const text = (result.content as { text: string }[]).map((part) => part.text).join("\n");
    if (result.isError === true) throw new Error(`update_task of the task ${taskId} gave a tool error: ${text}`);
    return text;
  } finally {
    await client.close();
  }
}

async function _untilSessionEnded(rig: Rig, taskId: string): Promise<void> {
  await until(async () => {
    const last = (await rig.sessionEvents(taskId)).at(-1);
    return (last?.type === "agentFinished" || last?.type === "agentErrored") && last.agent === LEAD_AGENT;
  }, _limit(`the session of the task ${taskId} ended`));
}

function _statusesOf(events: Awaited<ReturnType<Rig["factoryEvents"]>>, taskId: string): string[] {
  return events.flatMap((event) => (event.kind === "task" ? event.emitted : [])).flatMap((change) => (change.taskId === taskId ? [change.status] : []));
}

function _refuseRemovalsBelow(rig: Rig, directory: string): () => void {
  const noWritePermission = 0o555;
  const writePermissionOfTheOwner = 0o755;
  const allowRemovals = (): void => chmodSync(directory, writePermissionOfTheOwner);
  chmodSync(directory, noWritePermission);
  rig.project.onClose(allowRemovals);
  return allowRemovals;
}

function _hangFirstSessionOf(workspaceKey: string) {
  return (key: string, attempt: number) => (key === workspaceKey && attempt === 1 ? "hang" : "finish");
}

function _worktreeWithSetupCommand(setupCommand: string[]): Record<string, unknown> {
  return { type: "worktree", repo: ".", baseBranch: "main", setupCommand };
}

function _refuseRoot(): void {
  if (process.getuid?.() === 0) throw new Error("this test changes the permission of a directory. Run it as a user that is not root.");
}

function _makeRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function _shuffle<T>(items: readonly T[], random: () => number): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other] as T, shuffled[index] as T];
  }
  return shuffled;
}
