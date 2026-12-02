import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LaunchException, LEAD_AGENT, type AgentEvent } from "../../src/agent-runner/types.ts";
import { readTaskThroughUpdateWithNoChange, STATUSES } from "../../src/tracker/types.ts";
import { readTask } from "../support/tasks.ts";
import { collect, finishedToolCalls, gitOutput, makeRig, type Rig, SESSION_LIMIT_MS, type TaskRun } from "./rig.ts";

describe("a session with the prompt file `planner-implementer` on the task FAC-4", () => {
  let session: Promise<{ rig: Rig; run: TaskRun; events: AgentEvent[] }> | null = null;
  let passed = 0;
  const plannedTask = (): Promise<{ rig: Rig; run: TaskRun; events: AgentEvent[] }> => {
    session ??= (async () => {
      const rig = await makeRig({ name: "agent-planner", tasks: ["FAC-4"] });
      try {
        const run = await rig.startTask("FAC-4", "planner-implementer");
        const events = (await collect(run.session.start(run.prompt))).flat();
        await run.session.close();
        return { rig, run, events };
      } catch (error) {
        await rig.project.close();
        throw error;
      }
    })();
    return session;
  };

  afterAll(async () => {
    const rig = (await session?.catch(() => null))?.rig;
    if (passed === 4) rig?.project.pass();
    await rig?.project.close();
  });

  test(
    "the workspace of the task is a git worktree below the workspace root, on the branch factory/FAC-4",
    async () => {
      const { rig, run } = await plannedTask();

      expect(run.workspace).toMatchObject({
        type: "worktree",
        key: "FAC-4",
        branch: "factory/FAC-4",
        workingDir: join(rig.project.root, "workspaces", "FAC-4"),
      });
      expect(gitOutput(rig.project, run.workspace.workingDir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("factory/FAC-4");
      expect(existsSync(join(run.workspace.workingDir, "greet.sh"))).toBe(true);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the session reports the model of the agent and ends with agentFinished of the lead",
    async () => {
      const { run, events } = await plannedTask();

      expect(events[0]).toEqual({ type: "agentStarted", agent: LEAD_AGENT, model: expect.stringContaining(run.spec.agent.model) });
      expect(events.at(-1)).toEqual({ type: "agentFinished", agent: LEAD_AGENT, result: expect.stringMatching(/\S/) });
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the agent calls mcp__tracker__update_task as the prompt file tells it, and the task file holds the update",
    async () => {
      const { rig, events } = await plannedTask();
      const task = await readTaskThroughUpdateWithNoChange(rig.tracker, "FAC-4");

      expect(finishedToolCalls(events, "mcp__tracker__update_task")).toContainEqual({
        agent: LEAD_AGENT,
        input: expect.objectContaining({ comment: expect.stringMatching(/\S/) }),
        failed: false,
        output: expect.stringMatching(/^The task FAC-4 (has the new comment\.|gets the status \w+ when your session ends, and it has the new comment\.)$/),
      });
      expect(task.updates.length).toBeGreaterThanOrEqual(1);
      for (const update of task.updates) expect(update.comment.trim()).not.toBe("");
      expect(readTask(rig.project, "FAC-4").body).toContain(`## Updates\n\n### ${task.updates[0]?.created} ${task.updates[0]?.id}\n`);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the agent calls mcp__tracker__create_task for each task of the plan, and a new task file exists for each one",
    async () => {
      const { rig, events } = await plannedTask();
      const tasks = (await Promise.all(STATUSES.map((status) => rig.tracker.getTasks(status)))).flat();
      const created = tasks.filter((task) => task.id !== "FAC-4");
      const titles = created.map((task) => task.desc.split("\n")[0]).sort();

      const calls = finishedToolCalls(events, "mcp__tracker__create_task");
      for (const task of created) {
        expect(calls).toContainEqual({
          agent: LEAD_AGENT,
          input: { desc: expect.stringContaining(task.desc.split("\n")[0] ?? ""), ready: expect.any(Boolean), dependsOn: expect.any(Array) },
          failed: false,
          output: expect.stringMatching(new RegExp(`^The new task has the id ${task.id} and the status \\w+\\.$`)),
        });
      }
      expect(created.map((task) => task.id).sort()).toEqual(["FAC-5", "FAC-6"]);
      expect(titles).toEqual([expect.stringMatching(/\bA\b/), expect.stringMatching(/\bB\b/)]);
      for (const task of created) expect(existsSync(join(rig.project.trackerDir, `${task.id}.md`))).toBe(true);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );
});

describe("a launch that cannot start", () => {
  let rig: Rig | null = null;

  afterEach(async () => {
    await rig?.project.close();
    rig = null;
  });

  test("an agent with a prompt file that does not exist fails with `failed` and the path of the file", async () => {
    rig = await makeRig({ name: "agent-no-prompt-file", tasks: ["FAC-1"] });
    const spec = rig.spec("FAC-1", "implementer");
    const promptFile = join(rig.project.projectDir, ".factory", "no-such-file.md");
    await rig.environment.setup(spec);
    const workspace = await rig.environment.prepare("FAC-1", spec.workspace);

    const launch = rig.launch({ ...spec, agent: { ...spec.agent, promptFile } }, workspace, "FAC-1");

    await expect(launch).rejects.toBeInstanceOf(LaunchException);
    await expect(launch).rejects.toMatchObject({
      reason: "failed",
      message: expect.stringContaining(`cannot read the prompt file '${promptFile}' of the agent`),
    });
    rig.project.pass();
  });

  test("a harness program that does not exist fails with `harnessMissing` and the name of the program", async () => {
    rig = await makeRig({ name: "agent-no-harness", tasks: ["FAC-1"] });
    const spec = rig.spec("FAC-1", "implementer");
    await rig.environment.setup(spec);
    const workspace = await rig.environment.prepare("FAC-1", spec.workspace);

    const launch = rig.launch({ ...spec, harness: { type: "claude", command: ["no-such-program-agent-runner"] } }, workspace, "FAC-1");

    await expect(launch).rejects.toBeInstanceOf(LaunchException);
    await expect(launch).rejects.toMatchObject({ reason: "harnessMissing", message: expect.stringContaining("no-such-program-agent-runner") });
    rig.project.pass();
  });
});
