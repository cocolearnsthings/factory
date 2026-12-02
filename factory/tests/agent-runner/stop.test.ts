import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { type AgentEvent, LEAD_AGENT } from "../../src/agent-runner/types.ts";
import { until } from "../support/wait.ts";
import { collect, harnessProcessesOf, makeRig, processesWith, type Rig, SESSION_LIMIT_MS } from "./rig.ts";

let rig: Rig | null = null;

afterEach(async () => {
  await rig?.project.close();
  rig = null;
});

test(
  "cancel then close during a long task ends the stream with agentErrored of the lead in 30 seconds and leaves no harness process, " +
    "and teardown then removes the worktree and keeps the branch",
  async () => {
    rig = await makeRig({ name: "stop-long-task", tasks: [] });
    const { project } = rig;
    const neverThere = `never-there-${randomUUID()}.stop`;
    const task = await rig.tracker.createTask(
      [
        "Wait for the stop file",
        "",
        "Run this shell command with the Bash tool, in the foreground, as your first action:",
        "",
        `    until [ -f ${neverThere} ]; do sleep 1; done`,
        "",
        "Do nothing before it. When the command ends, the task is complete.",
      ].join("\n"),
      true,
      [],
    );
    const run = await rig.startTask(task.id, "implementer");
    const batches: AgentEvent[][] = [];
    let streamEnded = false;
    const streamEnd = collect(run.session.start(run.prompt), batches).then(() => {
      streamEnded = true;
    });
    await until(() => processesWith(neverThere).length > 0, { ms: 180_000, what: "the shell command of the long task runs" });
    const duringTheTask = harnessProcessesOf(run.session);

    await run.session.cancel("the test stops the task");
    await until(() => streamEnded, { ms: 30_000, what: "the event stream ends after cancel" });
    await run.session.close();
    await streamEnd;
    const afterTheStop = { harness: harnessProcessesOf(run.session), shellCommand: processesWith(neverThere) };
    await rig.environment.teardown(task.id, run.spec.workspace);

    expect(duringTheTask.length).toBeGreaterThan(0);
    expect(batches[0]?.[0]).toMatchObject({ type: "agentStarted", agent: LEAD_AGENT });
    expect(batches.at(-1)?.at(-1)).toEqual({ type: "agentErrored", agent: LEAD_AGENT, error: "cancelled: the test stops the task" });
    expect(afterTheStop).toEqual({ harness: [], shellCommand: [] });
    expect(existsSync(run.workspace.workingDir)).toBe(false);
    expect(project.gitStatus(project.projectDir, "show-ref", "--verify", "--quiet", `refs/heads/${run.workspace.branch}`)).toBe(0);
    project.pass();
  },
  SESSION_LIMIT_MS,
);
