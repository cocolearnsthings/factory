import { writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import * as z from "zod";
import { lines } from "../../../src/agent-runner/harness/lines.ts";
import { codexAdapter } from "../../../src/agent-runner/harness/codex/index.ts";
import { CODEX_COMMAND, requireCodex } from "../../../src/agent-runner/harness/codex/testing.ts";
import type { AgentEvent, Workspace } from "../../../src/agent-runner/types.ts";
import { startLocalProcess } from "../../../src/agent-runner/workspace/local-process.ts";
import type { Spec, McpHttpServer } from "../../../src/config/types.ts";
import { nullLogger } from "../../../src/logger/index.ts";
import { makeProject } from "../../support/project.ts";

interface RecordOptions {
  prompt: string;
  instructions?: string;
  model?: string;
  toolServer?: boolean;
  cancelOn?: string;
}

const [name, optionsJson] = process.argv.slice(2);
if (name === undefined || optionsJson === undefined) {
  console.error("usage: bun tests/fixtures/codex-streams/record.ts <name> '{\"prompt\": \"...\"}'");
  process.exit(2);
}
const options = JSON.parse(optionsJson) as RecordOptions;
requireCodex();

const project = await makeProject({ name: `codex-record-${name}`, tasks: [] });
const words = options.toolServer ? startWordsServer() : null;
const tools: McpHttpServer[] = words === null ? [] : [words.entry];
const spec: Spec = {
  workspace: { type: "worktree", repo: project.projectDir, baseBranch: "main", setupCommand: null, root: join(project.root, "workspaces") },
  harness: { type: "codex", command: CODEX_COMMAND },
  agent: { model: options.model ?? "gpt-6-luna", promptFile: project.promptFile, tools },
};
const workspace: Workspace = {
  type: "worktree",
  key: project.name,
  branch: "main",
  workingDir: project.projectDir,
  startHarnessCommand: (spec) => ({ argv: spec.harness.command, cwd: project.projectDir, entireEnv: project.env, timeoutMs: 300_000, loopbackPortsOfFactoryMachine: [] }),
  getWorkspaceHealthCommand: () => ({ argv: ["git", "rev-parse", "--git-dir"], cwd: project.projectDir, entireEnv: project.env, timeoutMs: 10_000, loopbackPortsOfFactoryMachine: [] }),
  setupCommand: (argv) => ({ argv, cwd: project.projectDir, entireEnv: project.env, timeoutMs: 10_000, loopbackPortsOfFactoryMachine: [] }),
};

const recorded: string[] = [];
let recording: Promise<void> = Promise.resolve();
let cancel: (() => void) | null = null;
const startedAt = performance.now();
try {
  const session = await codexAdapter.launch({
    spec,
    workspace,
    instructions: options.instructions ?? "You do the task of the prompt in the working directory.",
    workspaceFiles: { blueprints: [], agents: [], skills: [] },
    task: name,
    logger: nullLogger,
    exec: async (command) => {
      const program = startLocalProcess(command);
      const [forAdapter, forRecording] = program.readable.tee();
      recording = (async () => {
        for await (const line of lines(forRecording)) {
          recorded.push(line);
          if (options.cancelOn !== undefined && line.includes('"method":"item/started"') && line.includes(options.cancelOn)) cancel?.();
        }
      })();
      return { ...program, readable: forAdapter };
    },
  });
  project.onClose(() => session.close());
  cancel = () => {
    cancel = null;
    void session.cancel("the recording stops the turn");
  };
  console.log(`session ${session.sessionId}`);
  for await (const batch of session.start({ text: options.prompt })) {
    for (const event of batch) console.log(`${String(Math.round(performance.now() - startedAt)).padStart(6)} ms  ${JSON.stringify(event)}`);
  }
  await session.close();
  await recording;
  writeFileSync(join(import.meta.dir, `${name}.jsonl`), `${fixtureLines(recorded).join("\n")}\n`);
  console.log(`wrote ${name}.jsonl`);
  project.pass();
} finally {
  await words?.stop();
  await project.close();
}

function fixtureLines(stdout: readonly string[]): string[] {
  const privateStrings = new Map<string, string>([
    [project.projectDir, "/workspace"],
    [project.root, "/tmp/project"],
    [homedir(), "/home/user"],
    [hostname(), "host"],
  ]);
  const kept: string[] = [];
  for (const line of stdout) {
    const message = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown> };
    if (message.method === undefined || message.id !== undefined) continue;
    if (message.method === "mcpServer/startupStatus/updated" && !tools.some((server) => server.name === message.params?.name)) continue;
    if (message.method === "remoteControl/status/changed") {
      privateStrings.set(String(message.params?.serverName), "host");
      privateStrings.set(String(message.params?.installationId), "00000000-0000-4000-8000-000000000000");
    }
    kept.push(line);
  }
  const clean = kept.map((line) => [...privateStrings].reduce((text, [from, to]) => text.replaceAll(from, to), line));
  const left = [...privateStrings.keys()].filter((text) => clean.some((line) => line.includes(text)));
  if (left.length > 0) throw new Error(`the fixture still holds ${left.length} private string(s) of the machine; it is not written`);
  return clean;
}

function startWordsServer(): { entry: McpHttpServer; stop(): Promise<void> } {
  const authorization = "Bearer MARKER-not-a-secret-codex-record";
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("authorization") !== authorization) return new Response(null, { status: 401 });
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const server = new McpServer({ name: "words", version: "0.0.1" });
      server.registerTool("record_word", { description: "Records one word.", inputSchema: { word: z.string() } }, async ({ word }) => ({
        content: [{ type: "text", text: `recorded ${word}` }],
      }));
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      try {
        return await transport.handleRequest(request);
      } finally {
        await server.close();
      }
    },
  });
  return {
    entry: { name: "words", url: `http://127.0.0.1:${listener.port}/mcp`, headers: { Authorization: authorization } },
    stop: () => listener.stop(true),
  };
}
