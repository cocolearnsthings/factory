import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProject, type Project } from "../../../../tests/support/project.ts";
import { startTrackerToolServer } from "../../../agent-tools/index.ts";
import type { AgentSpec, McpHttpServer } from "../../../config/types.ts";
import { createFileTracker } from "../../../tracker/obsidian/index.ts";
import { LaunchException } from "../../types.ts";
import { startLocalProcess } from "../../workspace/local-process.ts";
import { JsonRpcConnection } from "./connection.ts";
import { answerTo, type ClientCall, INITIALIZED, initialize, threadStart, turnInterrupt, turnStart } from "./protocol.ts";
import { handshake } from "./session.ts";
import { CODEX_COMMAND, type CodexSchema, drainSoThatAFullPipeDoesNotStopTheProgram, generateCodexSchema, requireCodex } from "./testing.ts";

const ANSWER_LIMIT_MS = 30_000;
const TOOL_SERVER: McpHttpServer = { name: "tracker", url: "http://127.0.0.1:41001/mcp", headers: { Authorization: "Bearer MARKER-not-a-secret-codex-protocol" } };
const AGENT: AgentSpec = { model: "gpt-test", promptFile: "/projects/demo/.factory/implementer.md", autoCompactTokens: 280_000, tools: [TOOL_SERVER] };
const SERVER_REQUESTS = [
  { method: "item/commandExecution/requestApproval", params: {}, response: "CommandExecutionRequestApprovalResponse.json" },
  { method: "item/fileChange/requestApproval", params: {}, response: "FileChangeRequestApprovalResponse.json" },
  { method: "item/permissions/requestApproval", params: { permissions: { network: { enabled: true } } }, response: "PermissionsRequestApprovalResponse.json" },
  { method: "item/tool/requestUserInput", params: {}, response: "ToolRequestUserInputResponse.json" },
  { method: "mcpServer/elicitation/request", params: {}, response: "McpServerElicitationRequestResponse.json" },
  { method: "item/tool/call", params: {}, response: null },
].map((request, index) => ({ ...request, id: index + 1 }));

let project: Project | null = null;

afterEach(async () => {
  await project?.close();
  project = null;
});

describe("codex protocol: the messages of the adapter", () => {
  test("thread/start holds the directory, the model and the instructions of the agent, the trust posture, the tool servers, the token limit of `agent.autoCompactTokens`, and the trust of the directory", () => {
    const call = threadStart("/workspaces/FAC-1", AGENT, "You are the implementer.");

    expect(call).toEqual({
      method: "thread/start",
      params: {
        cwd: "/workspaces/FAC-1",
        model: "gpt-test",
        developerInstructions: "You are the implementer.",
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        config: {
          "mcp_servers.tracker": { url: TOOL_SERVER.url, http_headers: TOOL_SERVER.headers },
          model_auto_compact_token_limit: 280_000,
          projects: { "/workspaces/FAC-1": { trust_level: "trusted" } },
        },
      },
    });
  });

  test("turn/start holds the prompt as one text input, and turn/interrupt names the thread and the turn", () => {
    expect(turnStart("thr_123", "Do the task.")).toEqual({
      method: "turn/start",
      params: { threadId: "thr_123", input: [{ type: "text", text: "Do the task." }] },
    });
    expect(turnInterrupt("thr_123", "turn_456")).toEqual({ method: "turn/interrupt", params: { threadId: "thr_123", turnId: "turn_456" } });
  });

  test("a tool server with a name that is not valid for a Codex config path fails with LaunchException, and the message names it", () => {
    const start = (): ClientCall => threadStart("/workspaces/FAC-1", { ...AGENT, tools: [{ ...TOOL_SERVER, name: "my.server" }] }, "");

    expect(start).toThrow(LaunchException);
    expect(start).toThrow("the name 'my.server' of a tool server of the agent is not valid for Codex; it must have only the characters [A-Za-z0-9_-]");
  });

  test("two tool servers with one name fail with LaunchException, and the message names it", () => {
    const start = (): ClientCall => threadStart("/workspaces/FAC-1", { ...AGENT, tools: [TOOL_SERVER, TOOL_SERVER] }, "");

    expect(start).toThrow(LaunchException);
    expect(start).toThrow("the agent has two tool servers with the name 'tracker'");
  });

  test("the adapter approves a command, a file change, and a permission request, declines a question and an elicitation, and answers each other request with an error", () => {
    const answers = Object.fromEntries(SERVER_REQUESTS.map((request) => [request.method, answerTo(request)]));

    expect(answers).toEqual({
      "item/commandExecution/requestApproval": { result: { decision: "accept" } },
      "item/fileChange/requestApproval": { result: { decision: "accept" } },
      "item/permissions/requestApproval": { result: { permissions: { network: { enabled: true } } } },
      "item/tool/requestUserInput": { result: { answers: {} } },
      "mcpServer/elicitation/request": { result: { action: "decline", content: null } },
      "item/tool/call": { error: { code: -32601, message: "the factory does not serve the request 'item/tool/call'" } },
    });
  });
});

describe("codex protocol: the messages against the schema of `codex app-server generate-json-schema`", () => {
  let schema: CodexSchema;
  beforeAll(() => {
    schema = generateCodexSchema();
  });
  afterAll(() => schema?.close());

  test("each request of the adapter is valid against ClientRequest.json, and each parameter is a declared property", () => {
    const calls = [
      { call: initialize(), params: "v1/InitializeParams.json" },
      { call: threadStart("/workspaces/FAC-1", AGENT, "You are the implementer."), params: "v2/ThreadStartParams.json" },
      { call: turnStart("thr_123", "Do the task."), params: "v2/TurnStartParams.json" },
      { call: turnInterrupt("thr_123", "turn_456"), params: "v2/TurnInterruptParams.json" },
    ];

    for (const { call, params } of calls) {
      expect(schema.problems("ClientRequest.json", { id: 1, ...call })).toEqual([]);
      expect(schema.problems(params, call.params)).toEqual([]);
      expect(schema.properties(params)).toEqual(expect.arrayContaining(Object.keys(call.params)));
    }
  });

  test("the schema refuses a request with a wrong value: the check can fail", () => {
    const call = threadStart("/workspaces/FAC-1", AGENT, "You are the implementer.");

    expect(schema.problems("ClientRequest.json", { id: 1, method: call.method, params: { ...call.params, sandbox: "no-such-mode" } })).not.toEqual([]);
    expect(schema.problems("ClientRequest.json", { id: 1, method: "turn/start", params: { threadId: "thr_123" } })).not.toEqual([]);
  });

  test("the `initialized` notification is valid against ClientNotification.json", () => {
    expect(schema.problems("ClientNotification.json", INITIALIZED)).toEqual([]);
  });

  test("each answer to a server request is valid against the response schema of that request, and an error answer against JSONRPCError.json", () => {
    for (const request of SERVER_REQUESTS) {
      const answer = answerTo(request);
      if ("result" in answer && request.response !== null) expect(schema.problems(request.response, answer.result)).toEqual([]);
      else expect(schema.problems("JSONRPCError.json", { id: request.id, ...answer })).toEqual([]);
    }
  });

  test("the installed codex reads the config of a tool server as an MCP server over HTTP with its headers", async () => {
    const codex = requireCodex();
    project = await makeProject({ name: "codex-tool-server-config", tasks: [] });
    const config = threadStart("/workspaces/FAC-1", AGENT, "").params.config as Record<string, { url: string; http_headers: Record<string, string> }>;
    const server = config["mcp_servers.tracker"]!;
    const tomlValue = `{ url = ${JSON.stringify(server.url)}, http_headers = { ${Object.entries(server.http_headers).map(([name, value]) => `${JSON.stringify(name)} = ${JSON.stringify(value)}`).join(", ")} } }`;

    const read = Bun.spawnSync([codex, "-c", `mcp_servers.tracker=${tomlValue}`, "mcp", "get", "tracker", "--json"], {
      env: _emptyCodexHome(project),
      stderr: "ignore",
    });

    expect(read.exitCode).toBe(0);
    expect(JSON.parse(read.stdout.toString())).toMatchObject({
      name: "tracker",
      enabled: true,
      transport: { type: "streamable_http", url: TOOL_SERVER.url, http_headers: TOOL_SERVER.headers },
    });
    project.pass();
  });
});

describe("codex protocol: thread/start with the real `codex app-server`", () => {
  test(
    "the app-server connects to the tool server of the agent with its header and lists its tools; with a wrong header it gets none",
    async () => {
      requireCodex();
      project = await makeProject({ name: "codex-tool-server", tasks: ["FAC-1"] });
      const trackerTools = await startTrackerToolServer(createFileTracker({ dir: project.trackerDir, idPrefix: "FAC" }));
      project.onClose(() => trackerTools.stop());
      const server = trackerTools.open({ task: "FAC-1" });
      const header = Object.keys(server.headers)[0]!;

      const tools: string[][] = [];
      for (const headers of [server.headers, { [header]: "Bearer not-the-token" }]) {
        const link = _startAppServer(project);
        await handshake(link, ANSWER_LIMIT_MS);
        const thread = (await link.callAndDropNotifications(threadStart(project.projectDir, { ...AGENT, tools: [{ ...server, headers }] }, ""), ANSWER_LIMIT_MS)) as {
          thread: { id: string };
        };
        const status = (await link.callAndDropNotifications({ method: "mcpServerStatus/list", params: { threadId: thread.thread.id } }, ANSWER_LIMIT_MS)) as {
          data: { name: string; tools: Record<string, unknown> }[];
        };
        tools.push(Object.keys(status.data.find(({ name }) => name === server.name)?.tools ?? {}).sort());
      }

      expect(tools).toEqual([["create_task", "update_task"], []]);
      project.pass();
    },
    3 * ANSWER_LIMIT_MS,
  );

  test(
    "thread/start of the adapter writes no trust record into config.toml of the Codex home; a thread/start with no trust entry writes one",
    async () => {
      requireCodex();
      project = await makeProject({ name: "codex-trust-record", tasks: [] });
      const call = threadStart(project.projectDir, { ...AGENT, tools: [] }, "");
      const { projects: _, ...configWithNoTrustEntry } = call.params.config as Record<string, unknown>;

      const records: (string | null)[] = [];
      for (const [home, config] of [
        ["home-of-the-adapter", call.params.config],
        ["home-with-no-trust-entry", configWithNoTrustEntry],
      ] as const) {
        const link = _startAppServer(project, home);
        await handshake(link, ANSWER_LIMIT_MS);
        const thread = (await link.callAndDropNotifications({ method: call.method, params: { ...call.params, config } }, ANSWER_LIMIT_MS)) as { thread: { id: string } };
        await link.callAndDropNotifications({ method: "thread/read", params: { threadId: thread.thread.id } }, ANSWER_LIMIT_MS);
        const file = join(project.root, home, "config.toml");
        records.push(existsSync(file) ? readFileSync(file, "utf8") : null);
      }

      expect(records[0]).toBeNull();
      expect(records[1]).toContain(`[projects."${project.projectDir}"]\ntrust_level = "trusted"`);
      project.pass();
    },
    3 * ANSWER_LIMIT_MS,
  );
});

function _startAppServer(project: Project, home = "codex-home"): JsonRpcConnection {
  const program = startLocalProcess({ argv: CODEX_COMMAND, cwd: project.projectDir, entireEnv: _emptyCodexHome(project, home), timeoutMs: 4 * ANSWER_LIMIT_MS, loopbackPortsOfFactoryMachine: [] });
  project.onClose(() => program.terminate(2_000));
  drainSoThatAFullPipeDoesNotStopTheProgram(program.log);
  return new JsonRpcConnection(program);
}

function _emptyCodexHome(project: Project, home = "codex-home"): Record<string, string> {
  const directory = join(project.root, home);
  mkdirSync(directory, { recursive: true });
  return { ...project.env, CODEX_HOME: directory };
}
