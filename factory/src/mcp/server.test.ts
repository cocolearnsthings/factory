import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startMcpClient } from "../../tests/support/mcp-client.ts";
import { makeProject, type Project } from "../../tests/support/project.ts";
import { readTask } from "../../tests/support/tasks.ts";
import { type Limit, until } from "../../tests/support/wait.ts";
import { makeRig, type Rig, type RigOptions } from "../orchestrator/test-programs/rig.ts";
import { createProjectServer } from "../server/project-server.ts";
import type { ProjectServer } from "../server/types.ts";
import { createMcpServer } from "./server.ts";

const FOUR_TOOLS = ["factory_create_task", "factory_pause", "factory_resume", "factory_status"];

let openProject: Project | undefined;
afterEach(async () => {
  await openProject?.close();
  openProject = undefined;
});

describe("createMcpServer", () => {
  test("the server lists four tools, each with an input form", async () => {
    const { rig, client } = await _connect({ name: "mcp-list-tools", tasks: [] });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(FOUR_TOOLS);
    for (const tool of tools) {
      expect(tool.description).toBeString();
      expect(tool.inputSchema.type).toBe("object");
    }
    const createTask = tools.find((tool) => tool.name === "factory_create_task");
    expect(createTask?.inputSchema.required).toEqual(["desc", "ready", "dependsOn"]);
    rig.project.pass();
  });

  test("factory_status names a running task, a retrying task with its error, and a blocked task with its reason", async () => {
    const retryAfterTheTestEndsMs = 600_000;
    const { rig, server, client } = await _connect({
      name: "mcp-status",
      tasks: ["FAC-1", "FAC-2", "FAC-3"],
      config: { retryDelayMs: retryAfterTheTestEndsMs },
      script: { plan: (key) => (key === "FAC-3" ? "failLaunch" : "hang") },
    });
    await server.startProject();
    await until(
      async () => (await rig.taskInfo("FAC-1")).session?.turns === 1 && rig.liveStatusOf("FAC-3") === "awaitingRetry",
      _limit("FAC-1 had one turn, and FAC-3 waits for a retry"),
    );

    const result = await client.callTool({ name: "factory_status", arguments: {} });

    const launchError = "fake agent runtime: cannot launch the harness in the workspace 'FAC-3'";
    const session = { harness: "claude", model: "haiku", turns: 1, tokensIn: 10, tokensOut: 5, lastEvent: "turnCompleted" };
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      loop: "running",
      tasks: { backlog: 0, ready: 1, inProgress: 2, needsInput: 0, done: 0, cancelled: 0 },
      live: [
        {
          id: "FAC-1",
          title: "Create hello.txt",
          status: "running",
          retries: 0,
          session: { sessionId: rig.taskDriver.sessions.get("FAC-1")?.sessionId, ...session },
          workspace: { type: "worktree", key: "FAC-1" },
        },
        {
          id: "FAC-3",
          title: "Add a usage line to the README",
          status: "awaitingRetry",
          retries: 0,
          nextAttempt: rig.taskDriver.liveTasks.get("FAC-3")?.nextAttempt,
          error: launchError,
          workspace: { type: "worktree", key: "FAC-3" },
        },
      ],
      blocked: [{ id: "FAC-2", title: "Add a farewell option to the greeting script", reason: "dependsOn" }],
      tokens: { in: 10, out: 5 },
    });
    const lines = _text(result).split("\n");
    expect(lines).toContain("Polling loop: running.");
    expect(lines).toContain("Tasks: 0 backlog, 1 ready, 2 inProgress, 0 needsInput, 0 done, 0 cancelled.");
    expect(lines).toContainEqual(expect.stringMatching(/^- FAC-1 Create hello\.txt: running; retries 0; harness claude, model haiku, turns 1, /));
    expect(lines).toContainEqual(expect.stringMatching(/^- FAC-3 Add a usage line to the README: awaitingRetry; retries 0; next attempt \S+Z; /));
    expect(lines).toContainEqual(expect.stringMatching(/; error: fake agent runtime: cannot launch the harness in the workspace 'FAC-3'$/));
    expect(lines).toContain("- FAC-2 Add a farewell option to the greeting script: dependsOn");
    expect(lines).toContain("Tokens: 10 in, 5 out.");
    rig.project.pass();
  });

  test("factory_pause and factory_resume change the loop state, and factory_status reports it", async () => {
    const { rig, server, client } = await _connect({ name: "mcp-pause-resume", tasks: [] });
    const reported = async () => {
      const status = await client.callTool({ name: "factory_status", arguments: {} });
      return (status.structuredContent as { loop?: unknown } | undefined)?.loop;
    };
    expect(await reported()).toBe("stopped");
    await server.startProject();

    const paused = await client.callTool({ name: "factory_pause", arguments: {} });
    expect(paused.isError).toBeFalsy();
    expect(_text(paused)).toStartWith("The factory is paused.");
    expect(rig.orchestrator.state).toBe("paused");
    expect(await reported()).toBe("paused");

    const resumed = await client.callTool({ name: "factory_resume", arguments: {} });
    expect(resumed.isError).toBeFalsy();
    expect(_text(resumed)).toStartWith("The factory runs.");
    expect(rig.orchestrator.state).toBe("running");
    expect(await reported()).toBe("running");
    rig.project.pass();
  });

  test("factory_create_task with `ready: false` makes a `backlog` task file, and with `ready: true` the task driver claims it", async () => {
    const { rig, server, client } = await _connect({ name: "mcp-create-task", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();

    const later = await client.callTool({
      name: "factory_create_task",
      arguments: { desc: "Write the release notes\n\nList each change.", ready: false, dependsOn: ["FAC-1"] },
    });
    expect(_text(later)).toBe("The new task has the id FAC-2 and the status backlog.");
    const file = readTask(rig.project, "FAC-2");
    expect(file.frontMatter).toMatchObject({ id: "FAC-2", status: "backlog", dependsOn: ["FAC-1"] });
    expect(file.body).toStartWith("Write the release notes\n\nList each change.");

    const now = await client.callTool({ name: "factory_create_task", arguments: { desc: "Create bye.txt", ready: true, dependsOn: [] } });
    expect(_text(now)).toBe("The new task has the id FAC-3 and the status ready.");
    await until(() => rig.liveStatusOf("FAC-3") === "running", _limit("the task driver started FAC-3"));
    expect(readTask(rig.project, "FAC-3").frontMatter).toMatchObject({ status: "inProgress", owner: "mcp-create-task" });
    expect(rig.liveStatusOf("FAC-2")).toBeUndefined();
    rig.project.pass();
  });

  test("bad arguments give a tool error that names the argument", async () => {
    const { rig, client } = await _connect({ name: "mcp-bad-arguments", tasks: [] });
    const create = (args: Record<string, unknown>) => client.callTool({ name: "factory_create_task", arguments: args });

    const wrongType = await create({ desc: "Create bye.txt", ready: "yes", dependsOn: [] });
    expect(wrongType.isError).toBe(true);
    expect(_text(wrongType)).toContain("ready");

    const absent = await create({ desc: "Create bye.txt", ready: true });
    expect(absent.isError).toBe(true);
    expect(_text(absent)).toContain("dependsOn");

    const refusedByTracker = await create({ desc: "  \n", ready: true, dependsOn: [] });
    expect(refusedByTracker.isError).toBe(true);
    expect(_text(refusedByTracker)).toBe(
      "factory_create_task failed: cannot create the task, field 'desc': the text is empty. Its first line is the title of the task.",
    );

    expect(await rig.taskDriver.listTasks()).toEqual([]);
    rig.project.pass();
  });

  test("a tool that fails gives a tool error with the name of the tool and the cause", async () => {
    const { rig, client } = await _connect({ name: "mcp-tool-error", tasks: [] });

    const result = await client.callTool({ name: "factory_pause", arguments: {} });

    expect(result.isError).toBe(true);
    expect(_text(result)).toBe("factory_pause failed: cannot pause the polling loop: the loop is stopped. Call `start` first.");
    rig.project.pass();
  });
});

describe("runMcpServer", () => {
  test("serves the tools on stdio, writes only protocol messages on stdout, and completes when the client closes", async () => {
    const project = await makeProject({ name: "mcp-stdio", tasks: ["FAC-1"] });
    openProject = project;
    const doneFile = join(project.root, "served");
    const program = join(import.meta.dir, "test-programs", "serve.ts");

    const { client, protocolErrors } = await startMcpClient(project, [process.execPath, program, project.projectDir, doneFile]);
    const { tools } = await client.listTools();
    const status = await client.callTool({ name: "factory_status", arguments: {} });

    expect(tools.map((tool) => tool.name).sort()).toEqual(FOUR_TOOLS);
    expect(_text(status)).toContain("Tasks: 0 backlog, 1 ready, 0 inProgress, 0 needsInput, 0 done, 0 cancelled.");
    expect(existsSync(doneFile)).toBe(false);
    await client.close();
    await until(() => existsSync(doneFile), _limit("runMcpServer completed"));
    expect(protocolErrors).toEqual([]);
    project.pass();
  });
});

async function _connect(options: RigOptions): Promise<{ rig: Rig; server: ProjectServer; client: Client }> {
  const rig = await makeRig(options);
  openProject = rig.project;
  const server = createProjectServer({ orchestrator: rig.orchestrator, taskDriver: rig.taskDriver, store: rig.store, config: rig.config });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "factory-test", version: "0.0.0" });
  rig.project.onClose(() => client.close());
  await createMcpServer({ server, tracker: rig.tracker }).connect(serverSide);
  await client.connect(clientSide);
  return { rig, server, client };
}

function _text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const [first] = result.content as { type: string; text: string }[];
  if (first?.type !== "text") throw new Error(`the result of the tool has no text: ${JSON.stringify(result)}`);
  return first.text;
}

function _limit(what: string): Limit {
  return { ms: 4000, what };
}
