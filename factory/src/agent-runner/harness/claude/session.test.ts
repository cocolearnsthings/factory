import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeProject, type Project } from "../../../../tests/support/project.ts";
import { until } from "../../../../tests/support/wait.ts";
import type { Spec, McpHttpServer, WorkspaceFiles } from "../../../config/types.ts";
import { type EmittedRecord, memoryLogger } from "../../../logger/index.ts";
import { type AgentEvent, type AgentSession, type Command, LaunchException, LEAD_AGENT, type Workspace } from "../../types.ts";
import { startLocalProcess } from "../../workspace/local-process.ts";
import { claudeAdapter } from "./index.ts";

const WITHOUT_USER_SETTINGS_OF_THIS_MACHINE = ["--setting-sources", "project"];
const CLAUDE = ["claude", ...WITHOUT_USER_SETTINGS_OF_THIS_MACHINE];
const SESSION_LIMIT_MS = 180_000;
const LAUNCH_LIMIT_MS = 60_000;
const FIXED_WORD = "QUOKKA-7319";
const TOKEN = "MARKER-not-a-secret-harness-claude";
const UNREACHABLE_TOOL_SERVER: McpHttpServer = { name: "tracker", url: "http://127.0.0.1:9/mcp", headers: { Authorization: `Bearer ${TOKEN}` } };

let rig: Rig | null = null;

afterEach(async () => {
  await rig?.project.close();
  rig = null;
});

describe("claude session: one real session with a small task", () => {
  let run: Promise<{ task: Rig; events: AgentEvent[] }> | null = null;
  let passed = 0;
  const smallTask = (): Promise<{ task: Rig; events: AgentEvent[] }> => {
    run ??= (async () => {
      const task = await _makeRig("claude-small-task");
      try {
        const session = await task.launch({
          instructions: `You do the task of the prompt in the working directory. When the task is done, write the one word ${FIXED_WORD} as your last message.`,
        });
        const events = await _collect(session.start({ text: "Create the file `hello.txt` in the working directory. Its content is the one line `hello`." }));
        await session.close();
        return { task, events };
      } catch (error) {
        await task.project.close();
        throw error;
      }
    })();
    return run;
  };

  afterAll(async () => {
    const task = (await run?.catch(() => null))?.task;
    if (passed === 4) task?.project.pass();
    await task?.project.close();
  });

  test(
    "a session that gets a small task ends with agentFinished of the lead, and the file that the task asked for is in the workspace",
    async () => {
      const { task, events } = await smallTask();

      const lastMessage = events.findLast((event) => event.type === "message" && event.agent === LEAD_AGENT);
      expect(events.at(-1)).toEqual({ type: "agentFinished", agent: LEAD_AGENT, result: expect.stringMatching(/./) });
      expect(events.at(-1)).toMatchObject({ result: (lastMessage as { text: string }).text });
      expect(readFileSync(join(task.workspace.workingDir, "hello.txt"), "utf8").trim()).toBe("hello");
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the events of the session hold agentStarted with the model of the agent, one turnCompleted or more, and token counts above 0",
    async () => {
      const { task, events } = await smallTask();
      const turns = events.flatMap((event) => (event.type === "turnCompleted" ? [event] : []));

      expect(events[0]).toEqual({ type: "agentStarted", agent: LEAD_AGENT, model: expect.stringContaining(task.spec.agent.model) });
      expect(turns.length).toBeGreaterThanOrEqual(1);
      expect(events.filter((event) => event.type === "turnStarted")).toHaveLength(turns.length);
      expect(turns.reduce((sum, turn) => sum + turn.tokensIn, 0)).toBeGreaterThan(0);
      expect(turns.reduce((sum, turn) => sum + turn.tokensOut, 0)).toBeGreaterThan(0);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the cost of the session is a number",
    async () => {
      const { events } = await smallTask();
      const costs = events.flatMap((event) => (event.type === "turnCompleted" ? [event.costUsd] : []));

      expect(costs.every((cost) => typeof cost === "number" && Number.isFinite(cost))).toBe(true);
      expect(costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)).toBeGreaterThan(0);
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );

  test(
    "the instructions of the agent reach the agent: instructions that tell the agent to write a fixed word give that word in a message of the lead, and the session has a tool call with its result",
    async () => {
      const { events } = await smallTask();
      const messages = events.flatMap((event) => (event.type === "message" && event.agent === LEAD_AGENT ? [event.text] : []));
      const started = events.flatMap((event) => (event.type === "toolCallStarted" ? [event.toolCallId] : []));
      const finished = events.flatMap((event) => (event.type === "toolCallFinished" ? [event.toolCallId] : []));

      expect(messages.some((text) => text.includes(FIXED_WORD))).toBe(true);
      expect(started.length).toBeGreaterThan(0);
      expect(finished.sort()).toEqual(started.sort());
      passed += 1;
    },
    SESSION_LIMIT_MS,
  );
});

describe("claude session: the stop of a session", () => {
  test(
    "cancel during a turn ends the stream with agentErrored of the lead, and close leaves no claude process",
    async () => {
      rig = await _makeRig("claude-cancel");
      const session = await rig.launch({ instructions: "You run the shell command of the prompt with the Bash tool, in the foreground. You do nothing before it." });
      const neverThere = `never-there-${randomUUID()}.stop`;
      const events: AgentEvent[] = [];
      const streamEnd = _collect(session.start({ text: `Run this shell command: \`until [ -f ${neverThere} ]; do sleep 1; done\`` }), events);
      await until(() => _processesWith(neverThere).length > 0, { ms: 120_000, what: "the shell command of the agent runs" });
      const duringTheTurn = _claudeProcessesOf(session);

      await session.cancel("the test stops the turn");
      await streamEnd;
      await session.close();

      expect(duringTheTurn.length).toBeGreaterThan(0);
      expect(events.at(-1)).toEqual({ type: "agentErrored", agent: LEAD_AGENT, error: "cancelled: the test stops the turn" });
      expect(_claudeProcessesOf(session)).toEqual([]);
      expect(_processesWith(neverThere)).toEqual([]);
      rig.project.pass();
    },
    SESSION_LIMIT_MS,
  );

  test(
    "a harness command that exits at once gives agentErrored with the exit status and the error output, and a second prompt for the session fails",
    async () => {
      rig = await _makeRig("claude-exits-at-once", ["claude", "--no-such-option"]);
      const session = await rig.launch();

      const events = await _collect(session.start({ text: "Reply with the one word ok." }));
      const secondPrompt = (): unknown => session.start({ text: "Reply with the one word ok." });

      expect(events).toEqual([
        {
          type: "agentErrored",
          agent: LEAD_AGENT,
          error: expect.stringMatching(
            /^the harness program ended with the exit status 1 before the result line of the prompt\..* Its last error output: error: unknown option '--no-such-option'$/,
          ),
        },
      ]);
      expect(secondPrompt).toThrow(`session '${session.sessionId}' got a second prompt; one session takes one prompt`);
      const facts = { task: "FAC-1", session: session.sessionId, harness: "claude" };
      expect(rig.records).toContainEqual({ event: "harness.stderr", fields: { ...facts, line: "error: unknown option '--no-such-option'" } });
      expect(rig.records).toContainEqual({ event: "harness.exited", fields: { ...facts, exitCode: 1, signal: null, exit: "error" } });
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a second close does nothing, and close before the prompt leaves no claude process",
    async () => {
      rig = await _makeRig("claude-close-twice");
      const session = await rig.launch();
      const afterLaunch = _claudeProcessesOf(session);

      await session.close();
      await session.close();

      expect(afterLaunch.length).toBeGreaterThan(0);
      expect(_claudeProcessesOf(session)).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );
});

describe("claude session: launch", () => {
  test(
    "the argument vector has the stream flags, the limit to the tool servers of the agent, the permission mode, the lead agent with the instructions, the model, the session ID, and the tool server",
    async () => {
      rig = await _makeRig("claude-argv");

      const session = await rig.launch({ instructions: "You do one task.", tools: [UNREACHABLE_TOOL_SERVER] });
      await session.close();

      const launch = rig.harnessCommand();
      const agents = launch.argv.indexOf("--agents") + 1;
      expect(launch.argv.map((argument, index) => (index === agents ? JSON.parse(argument) : argument))).toEqual([
        ...CLAUDE,
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--forward-subagent-text",
        "--strict-mcp-config",
        "--permission-mode",
        "bypassPermissions",
        "--agents",
        { [LEAD_AGENT]: { description: expect.any(String), prompt: "You do one task." } },
        "--agent",
        LEAD_AGENT,
        "--model",
        "haiku",
        "--session-id",
        session.sessionId,
        "--mcp-config",
        expect.stringMatching(/\/mcp\.json$/),
      ]);
      expect(launch.cwd).toBe(rig.workspace.workingDir);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "the token of a tool server is in no argument: the config is a file of the user only, outside the workspace, and it is gone after close",
    async () => {
      rig = await _makeRig("claude-private-file");

      const session = await rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });
      const file = rig.harnessCommand().argv.at(-1)!;
      const duringTheSession = {
        fileMode: statSync(file).mode & 0o777,
        directoryMode: statSync(dirname(file)).mode & 0o777,
        config: JSON.parse(readFileSync(file, "utf8")),
      };
      await session.close();

      expect(rig.commands.flatMap((command) => command.argv).join("\n")).not.toContain(TOKEN);
      expect(rig.harnessCommand().argv.at(-2)).toBe("--mcp-config");
      expect(duringTheSession).toEqual({
        fileMode: 0o600,
        directoryMode: 0o700,
        config: { mcpServers: { tracker: { type: "http", url: UNREACHABLE_TOOL_SERVER.url, headers: UNREACHABLE_TOOL_SERVER.headers } } },
      });
      expect(dirname(dirname(file))).toBe(rig.privateFilesRoot);
      expect(file.startsWith(rig.workspace.workingDir)).toBe(false);
      expect(existsSync(dirname(file))).toBe(false);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "the harness connects the tool servers of the agent only: an MCP server that the settings of the project permit is not in the session",
    async () => {
      rig = await _makeRig("claude-own-tool-servers");
      const { projectDir } = rig.project;
      writeFileSync(join(projectDir, ".mcp.json"), JSON.stringify({ mcpServers: { "of-the-project": { type: "http", url: UNREACHABLE_TOOL_SERVER.url } } }));
      mkdirSync(join(projectDir, ".claude"));
      writeFileSync(join(projectDir, ".claude", "settings.json"), JSON.stringify({ enableAllProjectMcpServers: true }));

      const session = await rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });
      await _collect(session.start({ text: "Reply with the one word ok. Call no tool." }));
      await session.close();

      const lines = rig.harnessOutput().split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
      const init = lines.find((line) => line.type === "system" && line.subtype === "init");
      expect((init?.mcp_servers as { name: string }[]).map((server) => server.name)).toEqual([UNREACHABLE_TOOL_SERVER.name]);
      rig.project.pass();
    },
    SESSION_LIMIT_MS,
  );

  test(
    "a command that does not exist throws LaunchException with harnessMissing and the name of the program, and leaves no private file",
    async () => {
      rig = await _makeRig("claude-missing-program", ["no-such-program-harness-claude"]);

      const launch = rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });

      await expect(launch).rejects.toBeInstanceOf(LaunchException);
      await expect(launch).rejects.toMatchObject({ reason: "harnessMissing", message: expect.stringContaining("no-such-program-harness-claude") });
      expect(readdirSync(rig.privateFilesRoot)).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "instructions that give an --agents value above the limit of one argument fail before a process starts, with the size and the limit",
    async () => {
      rig = await _makeRig("claude-agents-size");

      const launch = rig.launch({ instructions: "A long prompt file. ".repeat(8000), tools: [UNREACHABLE_TOOL_SERVER] });

      await expect(launch).rejects.toThrow(/give an --agents value of 16\d{4} bytes; one argument of a process can have 131071 bytes at most/);
      await expect(launch).rejects.toMatchObject({ reason: "failed" });
      expect(rig.commands).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "an empty harness command fails before a process starts, with the workspace key and an example",
    async () => {
      rig = await _makeRig("claude-empty-command", []);

      const launch = rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });

      await expect(launch).rejects.toThrow("the harness command of the workspace 'claude-empty-command' is empty; give the program in 'harness.command', for example [claude]");
      await expect(launch).rejects.toMatchObject({ reason: "failed" });
      expect(rig.commands).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "two tool servers with one name fail before a process starts, with the name",
    async () => {
      rig = await _makeRig("claude-tool-names");

      const launch = rig.launch({ tools: [UNREACHABLE_TOOL_SERVER, { ...UNREACHABLE_TOOL_SERVER, url: "http://127.0.0.1:9/other" }] });

      await expect(launch).rejects.toThrow("the agent has two tool servers with the name 'tracker'");
      expect(rig.commands).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a new session has its ID after launch, before the prompt, and the harness gets --session-id and only the variables of the workspace command",
    async () => {
      rig = await _makeRig("claude-new-session");

      const session = await rig.launch();
      const idAfterLaunch = session.sessionId;
      await session.close();

      const launch = rig.harnessCommand();
      expect(idAfterLaunch).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(launch.argv.slice(launch.argv.indexOf("--session-id")).slice(0, 2)).toEqual(["--session-id", idAfterLaunch]);
      expect(launch.entireEnv).toEqual(rig.workspace.startHarnessCommand(rig.spec).entireEnv);
      expect(launch.entireEnv.TMPDIR).toBe(rig.privateFilesRoot);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );
});

describe("claude adapter: the workspace files of `factory.yaml`", () => {
  const REPOSITORY = join(import.meta.dir, "../../../../..");
  const BUNDLED: WorkspaceFiles = {
    blueprints: [join(REPOSITORY, "blueprints", "implement.md"), join(REPOSITORY, "blueprints", "plan.md")],
    agents: [join(REPOSITORY, "blueprints", "roles", "planner.md")],
    skills: [join(REPOSITORY, "skills", "technical-writing")],
  };
  const A_PROGRAM_THAT_ENDS_AT_ONCE = ["true"];
  const _gitStatus = (task: Rig): string =>
    Bun.spawnSync(["git", "status", "--porcelain"], { cwd: task.workspace.workingDir, env: task.project.env }).stdout.toString();

  test(
    "a launch writes each blueprint, agent, and skill below `.claude/`, with the bytes of the source, and git shows no change",
    async () => {
      rig = await _makeRig("claude-workspace-files", A_PROGRAM_THAT_ENDS_AT_ONCE);
      const inWorkspace = (...parts: string[]): string => join(rig!.workspace.workingDir, ".claude", ...parts);

      await (await rig.launch({ workspaceFiles: BUNDLED })).close();

      expect(readdirSync(inWorkspace("blueprints", "factory")).sort()).toEqual([".gitignore", "implement.md", "plan.md"]);
      expect(readdirSync(inWorkspace("agents", "factory")).sort()).toEqual([".gitignore", "planner.md"]);
      expect(readFileSync(inWorkspace("blueprints", "factory", "plan.md"), "utf8")).toBe(readFileSync(BUNDLED.blueprints[1]!, "utf8"));
      expect(readFileSync(inWorkspace("skills", "technical-writing", "SKILL.md"), "utf8")).toBe(
        readFileSync(join(BUNDLED.skills[0]!, "SKILL.md"), "utf8"),
      );
      expect(_gitStatus(rig)).toBe("");
      expect(rig.records.filter(({ event }) => event.startsWith("workspace."))).toEqual([
        {
          event: "workspace.files.copied",
          fields: { task: "FAC-1", workspace: "claude-workspace-files", blueprints: 2, agents: 1, skills: 1, durationMs: expect.any(Number) },
        },
      ]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a second launch removes a file that is not in the list of that launch, and keeps a blueprint of the project",
    async () => {
      rig = await _makeRig("claude-workspace-files-again", A_PROGRAM_THAT_ENDS_AT_ONCE);
      const blueprints = join(rig.workspace.workingDir, ".claude", "blueprints");
      await (await rig.launch({ workspaceFiles: BUNDLED })).close();
      writeFileSync(join(blueprints, "own.md"), "The workflow of the project.\n");

      await (await rig.launch({ workspaceFiles: { ...BUNDLED, blueprints: [BUNDLED.blueprints[0]!] } })).close();

      expect(readdirSync(join(blueprints, "factory")).sort()).toEqual([".gitignore", "implement.md"]);
      expect(readFileSync(join(blueprints, "own.md"), "utf8")).toBe("The workflow of the project.\n");
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a launch fails with the tracked path when the repository tracks a file where Factory writes, and changes no file",
    async () => {
      rig = await _makeRig("claude-workspace-files-tracked", A_PROGRAM_THAT_ENDS_AT_ONCE);
      const skill = join(rig.workspace.workingDir, ".claude", "skills", "technical-writing");
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), "The skill of the repository.\n");
      rig.project.git(rig.workspace.workingDir, "add", "--all");
      rig.project.git(rig.workspace.workingDir, "commit", "--quiet", "--message", "Add a skill");

      const error = await rig.launch({ workspaceFiles: BUNDLED }).then(
        () => null,
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(LaunchException);
      expect((error as LaunchException).message).toContain(
        "the repository tracks files at a path that Factory writes: .claude/skills/technical-writing/SKILL.md. " +
          "Remove the entry from workspaceFiles in factory.yaml, or remove the files from the repository.",
      );
      expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("The skill of the repository.\n");
      expect(existsSync(join(rig.workspace.workingDir, ".claude", "blueprints"))).toBe(false);
      expect(rig.commands.some(({ argv }) => argv.includes("--session-id"))).toBe(false);
      expect(rig.records).toEqual([
        { event: "workspace.files.copy.failed", fields: { task: "FAC-1", workspace: "claude-workspace-files-tracked", error: (error as LaunchException).message } },
      ]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );
});

describe("claude adapter: the warnings of a session", () => {
  const A_PROGRAM_THAT_ENDS_AT_ONCE = ["true"];

  test(
    "a close that cannot remove the private file of the tool servers gives a warning with the path of the file",
    async () => {
      _refuseRoot();
      rig = await _makeRig("claude-cleanup-fails", A_PROGRAM_THAT_ENDS_AT_ONCE);
      const session = await rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });
      const privateFile = rig.harnessCommand().argv.at(-1) ?? "";
      const { privateFilesRoot } = rig;
      chmodSync(privateFilesRoot, 0o555);
      rig.project.onClose(() => chmodSync(privateFilesRoot, 0o755));

      await session.close();

      expect(rig.records.filter(({ event }) => event === "harness.cleanup.failed")).toEqual([
        {
          event: "harness.cleanup.failed",
          fields: { task: "FAC-1", session: session.sessionId, error: expect.stringContaining(`The file '${privateFile}' stays.`) },
        },
      ]);
      expect(existsSync(dirname(privateFile))).toBe(true);
      expect(JSON.stringify(rig.records)).not.toContain(TOKEN);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "an error output of the harness that the adapter cannot read gives a warning with the task and the session",
    async () => {
      rig = await _makeRig("claude-stderr-lost", A_PROGRAM_THAT_ENDS_AT_ONCE);
      const logger = memoryLogger();
      const brokenLog = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error("the pipe of the error output broke")) });

      const session = await claudeAdapter.launch({
        spec: rig.spec,
        workspace: rig.workspace,
        instructions: "You do the task of the prompt.",
        workspaceFiles: { blueprints: [], agents: [], skills: [] },
        task: "FAC-1",
        logger,
        exec: async (command) => ({ ...startLocalProcess(command), log: brokenLog }),
      });
      await session.close();

      expect(logger.records.filter(({ event }) => event === "harness.stderr.lost")).toEqual([
        { event: "harness.stderr.lost", fields: { task: "FAC-1", session: session.sessionId, harness: "claude", error: "the pipe of the error output broke" } },
      ]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );
});

interface Rig {
  project: Project;
  workspace: Workspace;
  spec: Spec;
  commands: Command[];
  harnessCommand(): Command;
  harnessOutput(): string;
  privateFilesRoot: string;
  records: readonly EmittedRecord[];
  launch(options?: { instructions?: string; tools?: McpHttpServer[]; workspaceFiles?: WorkspaceFiles }): Promise<AgentSession>;
}

async function _makeRig(name: string, harnessCommand: string[] = CLAUDE): Promise<Rig> {
  if (Bun.which("claude") === null) {
    throw new Error("claude is not installed: the tests of the claude harness run the real program. Install Claude Code and log in.");
  }
  const project = await makeProject({ name, tasks: [] });
  const privateFilesRoot = join(project.root, "tmp");
  mkdirSync(privateFilesRoot);
  const env = { ...project.env, TMPDIR: privateFilesRoot };
  const workspace: Workspace = {
    type: "worktree",
    key: name,
    branch: "main",
    workingDir: project.projectDir,
    startHarnessCommand: (spec) => ({ argv: spec.harness.command, cwd: project.projectDir, entireEnv: env, timeoutMs: 2 * SESSION_LIMIT_MS, loopbackPortsOfFactoryMachine: [] }),
    getWorkspaceHealthCommand: () => ({ argv: ["git", "rev-parse", "--git-dir"], cwd: project.projectDir, entireEnv: env, timeoutMs: 10_000, loopbackPortsOfFactoryMachine: [] }),
    setupCommand: (argv) => ({ argv, cwd: project.projectDir, entireEnv: env, timeoutMs: 10_000, loopbackPortsOfFactoryMachine: [] }),
  };
  const spec: Spec = {
    workspace: { type: "worktree", repo: project.projectDir, baseBranch: "main", setupCommand: null, root: join(project.root, "workspaces") },
    harness: { type: "claude", command: harnessCommand },
    agent: { model: "haiku", promptFile: project.promptFile, tools: [] },
  };
  const commands: Command[] = [];
  const logger = memoryLogger();
  let harnessOutput = "";
  return {
    records: logger.records,
    project,
    workspace,
    spec,
    commands,
    harnessCommand: () => {
      const command = commands.find(({ argv }) => argv.includes("--session-id"));
      if (command === undefined) throw new Error(`the adapter started no harness program; it started: ${commands.map(({ argv }) => argv[0]).join(", ")}`);
      return command;
    },
    harnessOutput: () => harnessOutput,
    privateFilesRoot,
    launch: async ({ instructions = "You do the task of the prompt.", tools = [], workspaceFiles = { blueprints: [], agents: [], skills: [] } } = {}) => {
      const session = await claudeAdapter.launch({
        spec: { ...spec, agent: { ...spec.agent, tools } },
        workspace,
        instructions,
        workspaceFiles,
        task: "FAC-1",
        logger,
        exec: async (command) => {
          commands.push(command);
          const program = startLocalProcess(command);
          if (!command.argv.includes("--session-id")) return program;
          const decoder = new TextDecoder();
          const copied = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              harnessOutput += decoder.decode(chunk, { stream: true });
              controller.enqueue(chunk);
            },
          });
          return {
            writable: program.writable,
            readable: program.readable.pipeThrough(copied),
            log: program.log,
            ended: () => program.ended(),
            terminate: (graceMs) => program.terminate(graceMs),
          };
        },
      });
      project.onClose(() => session.close());
      return session;
    },
  };
}

function _refuseRoot(): void {
  if (process.getuid?.() === 0) throw new Error("this test changes the permission of a directory. Run it as a user that is not root.");
}

async function _collect(stream: AsyncIterable<AgentEvent[]>, into: AgentEvent[] = []): Promise<AgentEvent[]> {
  for await (const batch of stream) into.push(...batch);
  return into;
}

function _claudeProcessesOf(session: AgentSession): number[] {
  return _processesWith(`--session-id\0${session.sessionId}\0`);
}

function _processesWith(text: string): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(text);
      } catch {
        return false;
      }
    })
    .map(Number);
}
