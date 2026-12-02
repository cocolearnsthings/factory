import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProject, type Project } from "../../../../tests/support/project.ts";
import { until } from "../../../../tests/support/wait.ts";
import type { Spec, McpHttpServer } from "../../../config/types.ts";
import { type EmittedRecord, memoryLogger } from "../../../logger/index.ts";
import type { Logger } from "../../../logger/types.ts";
import { type AgentEvent, type AgentSession, type Command, type Connection, LaunchException, LEAD_AGENT, type Workspace } from "../../types.ts";
import { startLocalProcess } from "../../workspace/local-process.ts";
import { codexAdapter } from "./index.ts";
import { threadStart } from "./protocol.ts";
import { CodexSession } from "./session.ts";
import { CODEX_COMMAND, requireCodex } from "./testing.ts";

const MODEL = "gpt-6-luna";
const SESSION_LIMIT_MS = 180_000;
const LAUNCH_LIMIT_MS = 60_000;
const FIXED_WORD = "QUOKKA-7319";
const TOKEN = "MARKER-not-a-secret-harness-codex";
const UNREACHABLE_TOOL_SERVER: McpHttpServer = { name: "tracker", url: "http://127.0.0.1:9/mcp", headers: { Authorization: `Bearer ${TOKEN}` } };

let rig: Rig | null = null;

afterEach(async () => {
  await rig?.project.close();
  rig = null;
});

describe("codex session: one real session with a small task", () => {
  let run: Promise<{ task: Rig; events: AgentEvent[] }> | null = null;
  let passed = 0;
  const smallTask = (): Promise<{ task: Rig; events: AgentEvent[] }> => {
    run ??= (async () => {
      const task = await _makeRig("codex-small-task");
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
    if (passed === 3) task?.project.pass();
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
    "the events of the session start with agentStarted of the lead with the model of the agent, and hold one turnCompleted with token counts above 0 and no cost",
    async () => {
      const { events } = await smallTask();
      const turns = events.flatMap((event) => (event.type === "turnCompleted" ? [event] : []));

      expect(events[0]).toEqual({ type: "agentStarted", agent: LEAD_AGENT, model: MODEL });
      expect(events.filter((event) => event.type === "turnStarted")).toHaveLength(1);
      expect(turns).toEqual([{ type: "turnCompleted", stopReason: "completed", tokensIn: expect.any(Number), tokensOut: expect.any(Number), costUsd: null }]);
      expect(turns[0]?.tokensIn).toBeGreaterThan(0);
      expect(turns[0]?.tokensOut).toBeGreaterThan(0);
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

describe("codex session: the stop of a session", () => {
  test(
    "cancel during a turn ends the stream with turnCompleted and agentErrored of the lead, the command of the agent stops, and close leaves no codex process",
    async () => {
      rig = await _makeRig("codex-cancel");
      const session = await rig.launch({ instructions: "You run the shell command of the prompt in the foreground. You do nothing before it." });
      const neverThere = `never-there-${randomUUID()}.stop`;
      const events: AgentEvent[] = [];
      const streamEnd = _collect(session.start({ text: `Run this shell command: \`until [ -f ${neverThere} ]; do sleep 1; done\`` }), events);
      await until(() => _processesWithArgument(neverThere).length > 0, { ms: 120_000, what: "the shell command of the agent runs" });
      const duringTheTurn = rig.processes();

      await session.cancel("the test stops the turn");
      await streamEnd;
      const commandAfterCancel = _processesWithArgument(neverThere);
      await session.close();

      expect(duringTheTurn.length).toBeGreaterThan(0);
      expect(events.slice(-2)).toEqual([
        { type: "turnCompleted", stopReason: "interrupted", tokensIn: expect.any(Number), tokensOut: expect.any(Number), costUsd: null },
        { type: "agentErrored", agent: LEAD_AGENT, error: "cancelled: the test stops the turn" },
      ]);
      expect(commandAfterCancel).toEqual([]);
      expect(rig.processes()).toEqual([]);
      rig.project.pass();
    },
    SESSION_LIMIT_MS,
  );

  test(
    "a second close does nothing, close before the prompt leaves no codex process, and a prompt after close gives agentErrored of the lead",
    async () => {
      rig = await _makeRig("codex-close-twice");
      const session = await rig.launch();
      const afterLaunch = rig.processes();

      await session.close();
      await session.close();
      const events = await _collect(session.start({ text: "Reply with the one word ok." }));

      expect(afterLaunch.length).toBeGreaterThan(0);
      expect(rig.processes()).toEqual([]);
      expect(events).toEqual([{ type: "agentErrored", agent: LEAD_AGENT, error: "the session closed before the agent finished" }]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );
});

describe("codex session: launch", () => {
  test(
    "a new session has the thread ID of Codex after launch, before the prompt, and a second prompt for the session fails",
    async () => {
      rig = await _makeRig("codex-new-session");

      const session = await rig.launch();
      const idAfterLaunch = session.sessionId;
      const stream = session.start({ text: "Reply with the one word ok." });
      const secondPrompt = (): unknown => session.start({ text: "Reply with the one word ok." });

      expect(idAfterLaunch).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(secondPrompt).toThrow(`session '${idAfterLaunch}' got a second prompt; one session takes one prompt`);
      expect(stream[Symbol.asyncIterator]).toBeFunction();
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "the adapter starts one command: the harness command with no added argument, in the workspace, with only the variables of the workspace command; the token of a tool server is in no argument",
    async () => {
      rig = await _makeRig("codex-one-command");

      const session = await rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });
      await session.close();

      expect(rig.commands).toEqual([rig.workspace.startHarnessCommand(rig.spec)]);
      expect(rig.commands[0]?.argv).toEqual(CODEX_COMMAND);
      expect(rig.commands[0]?.cwd).toBe(rig.workspace.workingDir);
      expect(JSON.stringify(rig.commands)).not.toContain(TOKEN);
      expect(readdirSync(rig.privateFilesRoot)).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a command that does not exist throws LaunchException with harnessMissing and the name of the program",
    async () => {
      rig = await _makeRig("codex-missing-program", ["no-such-program-harness-codex", "app-server"]);

      const launch = rig.launch({ tools: [UNREACHABLE_TOOL_SERVER] });

      await expect(launch).rejects.toBeInstanceOf(LaunchException);
      await expect(launch).rejects.toMatchObject({ reason: "harnessMissing", message: expect.stringContaining("no-such-program-harness-codex") });
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a harness command that exits at once throws LaunchException with failed, the request with no answer, the exit status, and the error output",
    async () => {
      rig = await _makeRig("codex-exits-at-once", [...CODEX_COMMAND, "--no-such-option"]);

      const launch = rig.launch();

      await expect(launch).rejects.toBeInstanceOf(LaunchException);
      await expect(launch).rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(
          /^cannot start a Codex session: the Codex app-server ended before it answered 'initialize'\. The harness program ended with the exit status 2\. Its last error output: error: unexpected argument '--no-such-option' found/,
        ),
      });
      expect(rig.processes()).toEqual([]);
      const facts = { task: "FAC-1", session: null, harness: "codex" };
      expect(rig.logger.records).toContainEqual({ event: "harness.exited", fields: { ...facts, exitCode: 2, signal: null, exit: "error" } });
      expect(rig.logger.records).toContainEqual({
        event: "harness.stderr",
        fields: { ...facts, line: expect.stringContaining("unexpected argument '--no-such-option' found") },
      });
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "a program that gives no answer fails the launch after the time limit with LaunchException, the name of the request, and the limit, and the program ends",
    async () => {
      rig = await _makeRig("codex-no-answer", [...CODEX_COMMAND, "--listen", "ws://127.0.0.1:0"]);
      const program = startLocalProcess(rig.workspace.startHarnessCommand(rig.spec));
      const whileItRuns = await until(() => rig?.processes(), { ms: 10_000, what: "the app-server runs" });

      const open = CodexSession.open(program, threadStart(rig.workspace.workingDir, rig.spec.agent, ""), 1_000, { task: "FAC-1", logger: rig.logger });

      await expect(open).rejects.toBeInstanceOf(LaunchException);
      await expect(open).rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(/^cannot start a Codex session: the Codex app-server gave no answer to 'initialize' in 1000 ms\. The harness program ended with /),
      });
      expect(whileItRuns.length).toBeGreaterThan(0);
      expect(rig.processes()).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "an empty harness command fails before a process starts, with the workspace key and an example",
    async () => {
      rig = await _makeRig("codex-empty-command", []);

      const launch = rig.launch();

      await expect(launch).rejects.toThrow(
        "the harness command of the workspace 'codex-empty-command' is empty; give the program in 'harness.command', for example [codex, app-server]",
      );
      await expect(launch).rejects.toMatchObject({ reason: "failed" });
      expect(rig.commands).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );

  test(
    "two tool servers with one name fail before a process starts, with the name",
    async () => {
      rig = await _makeRig("codex-tool-names");

      const launch = rig.launch({ tools: [UNREACHABLE_TOOL_SERVER, { ...UNREACHABLE_TOOL_SERVER, url: "http://127.0.0.1:9/other" }] });

      await expect(launch).rejects.toThrow("the agent has two tool servers with the name 'tracker'");
      await expect(launch).rejects.toMatchObject({ reason: "failed" });
      expect(rig.commands).toEqual([]);
      rig.project.pass();
    },
    LAUNCH_LIMIT_MS,
  );
});

describe("codex session: the warnings of a session", () => {
  test("a request that Factory does not serve, and an error output that the adapter cannot read, each give one warning with the task", async () => {
    const logger = memoryLogger();
    const program = _makeProgramThatWrote([
      '{"id":"request-1","method":"account/chooseColour","params":{}}',
      '{"id":1,"result":{}}',
      '{"id":2,"result":{"thread":{"id":"thr_1"},"model":"gpt-6-luna"}}',
    ]);

    const session = await CodexSession.open(program, threadStart("/workspace", { model: MODEL, promptFile: "/prompt.md", tools: [] }, ""), 5_000, {
      task: "FAC-1",
      logger,
    });
    await session.close();

    expect(session.sessionId).toBe("thr_1");
    expect(logger.records.filter(({ event }) => event !== "harness.exited")).toEqual([
      { event: "harness.stderr.lost", fields: { task: "FAC-1", session: null, harness: "codex", error: "the pipe of the error output broke" } },
      { event: "harness.request.unserved", fields: { task: "FAC-1", method: "account/chooseColour" } },
    ]);
  });
});

interface Rig {
  project: Project;
  workspace: Workspace;
  spec: Spec;
  commands: Command[];
  privateFilesRoot: string;
  processes(): number[];
  logger: Logger & { readonly records: EmittedRecord[] };
  launch(options?: { instructions?: string; tools?: McpHttpServer[] }): Promise<AgentSession>;
}

async function _makeRig(name: string, harnessCommand: string[] = CODEX_COMMAND): Promise<Rig> {
  requireCodex();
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
    harness: { type: "codex", command: harnessCommand },
    agent: { model: MODEL, promptFile: project.promptFile, tools: [] },
  };
  const commands: Command[] = [];
  const logger = memoryLogger();
  const processes = (): number[] => _processesWhere("environ", `TMPDIR=${privateFilesRoot}\0`);
  project.onClose(async () => {
    for (const pid of processes()) process.kill(pid, "SIGKILL");
  });
  return {
    project,
    workspace,
    spec,
    commands,
    privateFilesRoot,
    processes,
    logger,
    launch: async ({ instructions = "You do the task of the prompt.", tools = [] } = {}) => {
      const session = await codexAdapter.launch({
        spec: { ...spec, agent: { ...spec.agent, tools } },
        workspace,
        instructions,
        workspaceFiles: { blueprints: [], agents: [], skills: [] },
        task: "FAC-1",
        logger,
        exec: async (command) => {
          commands.push(command);
          return startLocalProcess(command);
        },
      });
      project.onClose(() => session.close());
      return session;
    },
  };
}

function _makeProgramThatWrote(linesOfStandardOutput: string[]): Connection {
  const end = Promise.withResolvers<{ exitCode: number | null; signal: string | null }>();
  return {
    writable: new WritableStream<Uint8Array>(),
    readable: new Blob([`${linesOfStandardOutput.join("\n")}\n`]).stream(),
    log: new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error("the pipe of the error output broke")) }),
    ended: () => end.promise,
    terminate: async () => end.resolve({ exitCode: 0, signal: null }),
  };
}

async function _collect(stream: AsyncIterable<AgentEvent[]>, into: AgentEvent[] = []): Promise<AgentEvent[]> {
  for await (const batch of stream) into.push(...batch);
  return into;
}

function _processesWithArgument(text: string): number[] {
  return _processesWhere("cmdline", text);
}

function _processesWhere(file: "cmdline" | "environ", text: string): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/${file}`, "utf8").includes(text);
      } catch {
        return false;
      }
    })
    .map(Number);
}
