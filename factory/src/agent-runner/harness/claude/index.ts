import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type { Spec, McpHttpServer, WorkspaceFiles } from "../../../config/types.ts";
import type { Logger } from "../../../logger/types.ts";
import { type Command, type Connection, type HarnessAdapter, LaunchException, LEAD_AGENT, type Workspace } from "../../types.ts";
import { ClaudeSession } from "./session.ts";

export const claudeAdapter: HarnessAdapter = {
  async launch({ spec, workspace, instructions, workspaceFiles, exec, task, logger }) {
    const base = workspace.startHarnessCommand(spec);
    if (base.argv.length === 0) {
      throw new LaunchException(
        "failed",
        `the harness command of the workspace '${workspace.key}' is empty; give the program in 'harness.command', for example [claude]`,
      );
    }
    const sessionId = randomUUID();
    const argv = [...base.argv, ...sessionArguments(spec, instructions, sessionId)];
    await copyWorkspaceFilesAndLog(workspaceFiles, base, exec, { task, workspace, logger });
    const toolServers = await writeToolServersToPrivateFile(spec.agent.tools, base, exec, (error) =>
      logger.emit("harness.cleanup.failed", { task, session: sessionId, error }),
    );
    try {
      const program = await exec({ ...base, argv: [...argv, ...toolServers.argumentsThatMustBeLast] });
      return new ClaudeSession(sessionId, program, toolServers.remove, { task, logger });
    } catch (error) {
      await toolServers.remove();
      throw error;
    }
  },
};

function sessionArguments(spec: Spec, instructions: string, sessionId: string): string[] {
  const agents = JSON.stringify({ [LEAD_AGENT]: { description: "The agent of one factory session.", prompt: instructions } });
  const linuxMaxArgStrlenBytes = 131_072;
  if (Buffer.byteLength(agents) + 1 > linuxMaxArgStrlenBytes) {
    throw new LaunchException(
      "failed",
      `the instructions of the agent ('${spec.agent.promptFile}') give an --agents value of ${Buffer.byteLength(agents)} bytes; ` +
        `one argument of a process can have ${linuxMaxArgStrlenBytes - 1} bytes at most. Make the prompt file shorter.`,
    );
  }
  const eachToolPermissionApproved = ["--permission-mode", "bypassPermissions"];
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--forward-subagent-text",
    "--strict-mcp-config",
    ...eachToolPermissionApproved,
    "--agents",
    agents,
    "--agent",
    LEAD_AGENT,
    "--model",
    spec.agent.model,
    "--session-id",
    sessionId,
  ];
}

async function copyWorkspaceFilesAndLog(
  files: WorkspaceFiles,
  base: Command,
  exec: (command: Command) => Promise<Connection>,
  log: { task: string; workspace: Workspace; logger: Logger },
): Promise<void> {
  const counts = { blueprints: files.blueprints.length, agents: files.agents.length, skills: files.skills.length };
  if (counts.blueprints + counts.agents + counts.skills === 0) return;
  const facts = { task: log.task, workspace: log.workspace.key };
  const startMs = performance.now();
  try {
    await copyWorkspaceFiles(files, base, exec);
  } catch (error) {
    log.logger.emit("workspace.files.copy.failed", { ...facts, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  log.logger.emit("workspace.files.copied", { ...facts, ...counts, durationMs: Math.round(performance.now() - startMs) });
}

async function copyWorkspaceFiles(files: WorkspaceFiles, base: Command, exec: (command: Command) => Promise<Connection>): Promise<void> {
  const copies = [
    ...files.blueprints.map((source) => ({ source, directory: "blueprints/factory", ignoredAt: "blueprints/factory" })),
    ...files.agents.map((source) => ({ source, directory: "agents/factory", ignoredAt: "agents/factory" })),
    ...files.skills.map((source) => ({ source, directory: "skills", ignoredAt: `skills/${basename(source)}` })),
  ];
  const purpose = "copy the workspace files of `factory.yaml` into the workspace";

  const staging = await mkdtemp(join(tmpdir(), "factory-workspace-files-"));
  let archive: Buffer;
  try {
    for (const { source, directory, ignoredAt } of copies) {
      await mkdir(join(staging, directory), { recursive: true });
      await cp(source, join(staging, directory, basename(source)), { recursive: true });
      await writeFile(join(staging, ignoredAt, ".gitignore"), "*\n");
    }
    const kinds = [...new Set(copies.map(({ directory }) => directory.split("/")[0]!))];
    const tar = await promisify(execFile)("tar", ["-c", "-f", "-", "-C", staging, ...kinds], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
    archive = tar.stdout;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LaunchException("failed", `cannot ${purpose}: ${reason}`, { cause: error });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }

  const targets = [...new Set(copies.map(({ ignoredAt }) => `.claude/${ignoredAt}`))];
  const refuseTrackedFiles =
    'tracked=$(git ls-files -- "$@") || exit 1; ' +
    'if [ -n "$tracked" ]; then printf "the repository tracks files at a path that Factory writes: %s. ' +
    'Remove the entry from workspaceFiles in factory.yaml, or remove the files from the repository.\\n" "$(printf %s "$tracked" | tr "\\n" " ")" >&2; exit 1; fi';
  const writeEachTargetNew = 'rm -rf -- "$@" && mkdir -p .claude && tar -x -f - -C .claude';
  await runToEnd(exec, base, ["sh", "-c", `${refuseTrackedFiles}; ${writeEachTargetNew}`, "sh", ...targets], archive, purpose);
}

async function writeToolServersToPrivateFile(
  tools: readonly McpHttpServer[],
  base: Command,
  exec: (command: Command) => Promise<Connection>,
  onRemoveFailure: (error: string) => void,
): Promise<{ argumentsThatMustBeLast: string[]; remove: () => Promise<void> }> {
  if (tools.length === 0) return { argumentsThatMustBeLast: [], remove: async () => {} };
  const names = tools.map((server) => server.name);
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) {
    throw new LaunchException(
      "failed",
      `the agent has two tool servers with the name '${repeated}'; each tool server of a session must have its own name`,
    );
  }
  const config = JSON.stringify({
    mcpServers: Object.fromEntries(tools.map(({ name, url, headers }) => [name, { type: "http", url, headers }])),
  });

  const run = (argv: string[], input: string, purpose: string): Promise<string> => runToEnd(exec, base, argv, input, purpose);

  const onlyTheOwnerReadsEachNewFile = "umask 077";
  const makeDirectoryOutsideWorkspace = "directory=$(mktemp -d)";
  const writeStdinToFile = 'cat > "$directory/mcp.json" || { rm -rf -- "$directory"; exit 1; }';
  const writePrivateFileOutsideWorkspace = `${onlyTheOwnerReadsEachNewFile} && ${makeDirectoryOutsideWorkspace} && { ${writeStdinToFile}; } && printf %s "$directory"`;
  const directory = await run(["sh", "-c", writePrivateFileOutsideWorkspace], config, "write the tool servers of the session to a private file");
  if (!directory.startsWith("/") || directory.includes("\n")) {
    throw new LaunchException(
      "failed",
      `cannot write the tool servers of the session to a private file: 'mktemp -d' gave ${JSON.stringify(directory.slice(0, 200))}, which is not an absolute path`,
    );
  }
  return {
    argumentsThatMustBeLast: ["--mcp-config", `${directory}/mcp.json`],
    remove: async () => {
      try {
        await run(["rm", "-rf", "--", directory], "", `remove the private directory '${directory}' of the session`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        onRemoveFailure(
          `${reason}. The file '${directory}/mcp.json' stays. It can hold the token of a tool server of a session that ended. Remove the directory by hand.`,
        );
      }
    },
  };
}

async function runToEnd(
  exec: (command: Command) => Promise<Connection>,
  base: Command,
  argv: string[],
  input: string | Uint8Array,
  purpose: string,
): Promise<string> {
  const program = await exec({ argv, cwd: base.cwd, entireEnv: base.entireEnv, timeoutMs: 60_000, loopbackPortsOfFactoryMachine: [] });
  const output = Promise.all([new Response(program.readable).text(), new Response(program.log).text()]);
  const stdin = program.writable.getWriter();
  const programCanEndBeforeItReadsTheInput = (): void => {};
  await stdin
    .write(typeof input === "string" ? new TextEncoder().encode(input) : input)
    .then(() => stdin.close())
    .catch(programCanEndBeforeItReadsTheInput);
  const [end, [stdout, stderr]] = await Promise.all([program.ended(), output]);
  if (end.exitCode !== 0) {
    const how = end.signal === null ? `the exit status ${end.exitCode}` : `the signal ${end.signal}`;
    throw new LaunchException("failed", `cannot ${purpose}: '${argv[0]}' ended with ${how}: ${stderr.trim()}`);
  }
  return stdout;
}
