import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { type AgentEvent, LEAD_AGENT } from "../../src/agent-runner/types.ts";
import { readTaskThroughUpdateWithNoChange } from "../../src/tracker/types.ts";
import { collect, finishedToolCalls, gitOutput, makeRig, type Rig, SESSION_LIMIT_MS, type TaskRun } from "./rig.ts";

describe("a session with the prompt file `implementer` on the task fixture FAC-1", () => {
  let session: Promise<{ rig: Rig; run: TaskRun; batches: AgentEvent[][] }> | null = null;
  let passed = 0;
  const executedTask = (): Promise<{ rig: Rig; run: TaskRun; batches: AgentEvent[][] }> => {
    session ??= (async () => {
      const rig = await makeRig({ name: "task-fac-1", tasks: ["FAC-1"] });
      try {
        const run = await rig.startTask("FAC-1", "implementer");
        const batches = await collect(run.session.start(run.prompt));
        await run.session.close();
        return { rig, run, batches };
      } catch (error) {
        await rig.project.close();
        throw error;
      }
    })();
    return session;
  };

  afterAll(async () => {
    const rig = (await session?.catch(() => null))?.rig;
    if (passed === 5) rig?.project.pass();
    await rig?.project.close();
  });

  test(
    "the branch factory/FAC-1 holds a commit with the change of the task, and the base branch does not change",
    async () => {
      const { rig } = await executedTask();
      const { project } = rig;

      expect(Number(gitOutput(project, project.projectDir, "rev-list", "--count", "main..factory/FAC-1"))).toBeGreaterThanOrEqual(1);
      expect(gitOutput(project, project.projectDir, "show", "factory/FAC-1:hello.txt").trim()).toBe("hello");
      expect(gitOutput(project, project.projectDir, "rev-list", "--count", "main").trim()).toBe("1");
      expect(project.gitStatus(project.projectDir, "cat-file", "-e", "main:hello.txt")).not.toBe(0);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the batches of the session start with agentStarted of the lead and end with agentFinished of the lead",
    async () => {
      const { run, batches } = await executedTask();
      const events = batches.flat();

      expect(batches.every((batch) => batch.length > 0)).toBe(true);
      expect(batches[0]?.[0]).toEqual({ type: "agentStarted", agent: LEAD_AGENT, model: expect.stringContaining(run.spec.agent.model) });
      expect(batches.at(-1)?.at(-1)).toEqual({ type: "agentFinished", agent: LEAD_AGENT, result: expect.stringMatching(/\S/) });
      expect(events.filter((event) => event.type === "agentErrored")).toEqual([]);
      expect(events.filter((event) => event.type === "agentFinished")).toHaveLength(1);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the log gets `workspace.created` for the worktree and one `harness.exited` for the harness program of the session",
    async () => {
      const { rig, run } = await executedTask();

      expect(rig.records.filter(({ event }) => event === "workspace.created").map(({ fields }) => fields.task)).toEqual(["FAC-1"]);
      const exits = rig.records.filter(({ event }) => event === "harness.exited");
      expect(exits).toHaveLength(1);
      expect(exits[0]?.fields).toMatchObject({ task: "FAC-1", session: run.session.sessionId, harness: "claude" });
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the turns of the session give token counts above 0 and a cost that is a number",
    async () => {
      const { batches } = await executedTask();
      const turns = batches.flat().flatMap((event) => (event.type === "turnCompleted" ? [event] : []));

      expect(turns.length).toBeGreaterThanOrEqual(1);
      expect(turns.reduce((sum, turn) => sum + turn.tokensIn, 0)).toBeGreaterThan(0);
      expect(turns.reduce((sum, turn) => sum + turn.tokensOut, 0)).toBeGreaterThan(0);
      for (const turn of turns) expect(Number.isFinite(turn.costUsd)).toBe(true);
      expect(turns.reduce((sum, turn) => sum + (turn.costUsd ?? 0), 0)).toBeGreaterThan(0);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the agent reports its work with update_task as the prompt file tells it, and the task holds the comment",
    async () => {
      const { rig, batches } = await executedTask();
      const task = await readTaskThroughUpdateWithNoChange(rig.tracker, "FAC-1");

      expect(finishedToolCalls(batches.flat(), "mcp__tracker__update_task")).toContainEqual({
        agent: LEAD_AGENT,
        input: expect.objectContaining({ comment: expect.stringMatching(/\S/) }),
        failed: false,
        output: expect.stringMatching(/^The task FAC-1 (has the new comment\.|gets the status \w+ when your session ends, and it has the new comment\.)$/),
      });
      expect(task.owner).toEqual({ ownerName: rig.project.name });
      expect(task.updates.length).toBeGreaterThanOrEqual(1);
      for (const update of task.updates) expect(update.comment.trim()).not.toBe("");
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );
});

describe("a task that makes the agent use a subagent", () => {
  let rig: Rig | null = null;

  afterEach(async () => {
    await rig?.project.close();
    rig = null;
  });

  test(
    "the events hold agentStarted and agentFinished of a second agent name, between the start and the end of the lead",
    async () => {
      rig = await makeRig({ name: "task-subagent", tasks: [] });
      const { project } = rig;
      const task = await rig.tracker.createTask(
        [
          "Count the shell scripts",
          "",
          "Start one `general-purpose` subagent with the Agent tool. Tell it to count the files with the extension `.sh` " +
            "in the working directory and to answer with the number. Wait for the answer of the subagent. Do not count the files yourself.",
          "",
          "Then write the number as the one line of the new file `count.txt`.",
          "",
          "## Acceptance criteria",
          "",
          "- The file `count.txt` is in the root of the repository.",
          "- Its content is the one line with the number.",
        ].join("\n"),
        true,
        [],
      );
      const run = await rig.startTask(task.id, "implementer");

      const events = (await collect(run.session.start(run.prompt))).flat();
      await run.session.close();

      const started = events.flatMap((event, index) => (event.type === "agentStarted" ? [{ agent: event.agent, index }] : []));
      const finished = events.flatMap((event, index) => (event.type === "agentFinished" ? [{ agent: event.agent, index }] : []));
      const subagent = started.find(({ agent }) => agent !== LEAD_AGENT);
      expect(started[0]).toEqual({ agent: LEAD_AGENT, index: 0 });
      expect(subagent).toBeDefined();
      expect(finished.find(({ agent }) => agent === subagent!.agent)?.index).toBeGreaterThan(subagent!.index);
      expect(finished.at(-1)).toEqual({ agent: LEAD_AGENT, index: events.length - 1 });
      expect(events.filter((event) => event.type === "agentErrored")).toEqual([]);
      expect(gitOutput(project, project.projectDir, "show", `${run.workspace.branch}:count.txt`).trim()).toBe("2");
      project.pass();
    },
    SESSION_LIMIT_MS,
  );
});
