import { join } from "node:path";
import { parseArgs } from "node:util";
import { version } from "../package.json";
import { claudeAdapter } from "./agent-runner/harness/claude/index.ts";
import { codexAdapter } from "./agent-runner/harness/codex/index.ts";
import { createLauncher } from "./agent-runner/launcher.ts";
import { coderEnvOf, envWithoutCoderCredential } from "./agent-runner/workspace/devbox/coder-env.ts";
import { createDevboxEnvironment } from "./agent-runner/workspace/devbox/index.ts";
import { createWorktreeEnvironment } from "./agent-runner/workspace/worktree.ts";
import { startTrackerToolServer } from "./agent-tools/index.ts";
import { loadConfig } from "./config/load.ts";
import { claimStateDir } from "./config/state-dir.ts";
import type { Config } from "./config/types.ts";
import { createLogger, LOG_FILES } from "./logger/index.ts";
import type { OwnedLogger } from "./logger/types.ts";
import { runMcpServer } from "./mcp/server.ts";
import { createOrchestrator } from "./orchestrator/orchestrator.ts";
import { createTaskDriver } from "./orchestrator/task-driver.ts";
import { connectProject } from "./server/client.ts";
import { acquireDaemonLock } from "./server/daemon-lock.ts";
import { serveProject } from "./server/http.ts";
import { createProjectServer } from "./server/project-server.ts";
import type { ProjectServer } from "./server/types.ts";
import { STOP_LIMIT_MS } from "./stop-limit.ts";
import { createFileStore } from "./storage/file-store.ts";
import { createFileTracker } from "./tracker/obsidian/index.ts";
import { runFactoryUi } from "./ui/factory/index.tsx";
import { runTrackerUi } from "./ui/tracker/index.tsx";

const COMMANDS = {
  run: { summary: "Start the factory of one project. In a terminal, also show the factory UI.", run: runFactory },
  ui: { summary: "Open the factory UI of a factory process that runs.", run: openFactoryUi },
  tracker: { summary: "Open the tracker UI of one project.", run: openTrackerUi },
  mcp: { summary: "Serve the MCP tools of one project on stdio.", run: serveMcp },
} satisfies Record<string, { summary: string; run(projectDir: string): Promise<void> }>;

const EXIT_STATUS = { ok: 0, failure: 1, invalidCommandLine: 2 } as const;

const [command, ...args] = process.argv.slice(2);

if (command === "--help" || command === "-h") {
  console.log(usage());
} else if (command === "--version") {
  console.log(version);
} else if (command !== undefined && Object.hasOwn(COMMANDS, command)) {
  const projectDir = projectDirOf(args);
  try {
    await COMMANDS[command as keyof typeof COMMANDS].run(projectDir);
  } catch (error) {
    console.error(`factory ${command}: ${error instanceof Error ? error.message : String(error)}`);
    exitAlsoWithOpenTimersAndConnections(EXIT_STATUS.failure);
  }
  exitAlsoWithOpenTimersAndConnections(EXIT_STATUS.ok);
} else {
  console.error(command === undefined ? "factory: no command" : `factory: unknown command '${command}'`);
  console.error(usage());
  process.exitCode = EXIT_STATUS.invalidCommandLine;
}

async function runFactory(projectDir: string): Promise<void> {
  const config = await loadConfig(projectDir);
  const showsUi = process.stdin.isTTY && process.stdout.isTTY;
  const logger = loggerOf(config, { aUiHasTheTerminal: showsUi });
  const startTime = Date.now();
  const lock = await acquireDaemonLock(config.stateDir).catch(async (error: unknown) => {
    await logger.close();
    throw error;
  });
  const stopSignalAlsoDuringStart = new Promise<void>((resolve) => {
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => resolve());
  });

  const started: Part[] = [{ what: "the lock of the state directory", end: lock.release }];
  try {
    claimStateDir(config.stateDir, config.projectDir);
    const store = createFileStore(config.stateDir);
    const tracker = createFileTracker(config.tracker, logger);
    const env = envWithoutCoderCredential(process.env);
    const environment =
      config.workspace.type === "devbox"
        ? createDevboxEnvironment({ project: config.project, env, coderEnv: coderEnvOf(config.workspace.coderUrl, process.env), logger })
        : createWorktreeEnvironment({ env, logger });
    await environment.setup({ workspace: config.workspace, harness: config.harness, agent: config.agent });
    const launch = createLauncher(environment, { claude: claudeAdapter, codex: codexAdapter }, config.workspaceFiles, logger);
    const trackerTools = await startTrackerToolServer(tracker, logger);
    started.push({ what: "the tracker tool server", end: trackerTools.stop });

    const taskDriver = createTaskDriver({ config, tracker, runtime: { environment, launch, trackerTools }, store, logger });
    const orchestrator = createOrchestrator({ taskDriver, store, logger });
    const server = createProjectServer({ orchestrator, taskDriver, store, config });
    const listener = await serveProject(server, { stateDir: config.stateDir, logger });
    started.push({ what: "the HTTP listener", end: listener.close });
    started.push({ what: "the polling loop and its sessions", end: server.stopProject });
    await server.startProject();
    logger.emit("factory.started", { pid: process.pid, project: config.project, logger: config.logger.type, url: listener.url });

    if (showsUi) {
      await runFactoryUi(server, { project: config.project, endAlsoAt: stopSignalAlsoDuringStart });
    } else {
      const worktrees = config.workspace.type === "worktree" ? ` Worktrees: ${config.workspace.root}.` : "";
      console.error(
        `factory: the factory process ${process.pid} of the project '${config.project}' runs. ` +
          `Tasks: ${config.tracker.dir}. State directory: ${config.stateDir}.${worktrees} Log: ${placeOfTheLog(config)}.`,
      );
      await stopSignalAlsoDuringStart;
      console.error(`factory: the factory process of the project '${config.project}' stops.`);
    }
  } finally {
    await endParts(started, config.stateDir)
      .then(
        () => logger.emit("factory.stopped", { pid: process.pid, durationMs: Date.now() - startTime }),
        (error: unknown) => {
          logger.emit("factory.stop.failed", { error: error instanceof Error ? error.message : String(error) });
          throw error;
        },
      )
      .finally(async () => {
        await logger.close();
        if (showsUi) console.error(`factory: the log of the factory process is ${placeOfTheLog(config)}`);
      });
  }
}

function loggerOf(config: Config, terminal: { aUiHasTheTerminal: boolean }): OwnedLogger {
  if (config.logger.type === "stderr" && terminal.aUiHasTheTerminal && process.stderr.isTTY) {
    throw new Error(
      "`logger.type` is stderr, and the UI uses the terminal of the standard error. " +
        "Send the standard error to a file, for example with `2>factory.err`, or set `logger.type` to file.",
    );
  }
  return createLogger(config.logger, { stateDir: config.stateDir, project: config.project, stderr: process.stderr });
}

function placeOfTheLog(config: Config): string {
  switch (config.logger.type) {
    case "file":
    case "jsonl":
      return join(config.stateDir, LOG_FILES[config.logger.type]);
    case "stderr":
      return "the standard error";
    case "otlp":
      return config.logger.endpoint;
  }
}

async function openFactoryUi(projectDir: string): Promise<void> {
  const config = await loadConfig(projectDir);
  const server = connectProject(config.stateDir);
  await failBeforeTheUiTakesTheScreen(server, config.project);
  requireTerminal();
  await runFactoryUi(server, { project: config.project });
}

async function failBeforeTheUiTakesTheScreen(server: Pick<ProjectServer, "listTasks">, project: string): Promise<void> {
  await server.listTasks().catch((error: unknown) => {
    throw new Error(`project '${project}': ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  });
}

async function openTrackerUi(projectDir: string): Promise<void> {
  const config = await loadConfig(projectDir);
  requireTerminal();
  const logger = loggerOf(config, { aUiHasTheTerminal: true });
  try {
    await runTrackerUi(createFileTracker(config.tracker, logger), { project: config.project });
  } finally {
    await logger.close();
  }
}

async function serveMcp(projectDir: string): Promise<void> {
  const config = await loadConfig(projectDir);
  const logger = loggerOf(config, { aUiHasTheTerminal: false });
  try {
    await runMcpServer({ server: connectProject(config.stateDir), tracker: createFileTracker(config.tracker, logger) });
  } finally {
    await logger.close();
  }
}

function usage(): string {
  return [
    "Usage: factory <command> [--project <dir>]",
    "",
    "Commands:",
    ...Object.entries(COMMANDS).map(([name, { summary }]) => `  ${name.padEnd(9)}${summary}`),
    "",
    "Options:",
    "  --project <dir>  The directory that holds factory.yaml. The default is the current directory.",
    "  --help           Show this text.",
    "  --version        Show the version.",
  ].join("\n");
}

function projectDirOf(commandArgs: string[]): string {
  try {
    const { values } = parseArgs({ args: commandArgs, options: { project: { type: "string" }, help: { type: "boolean", short: "h" } } });
    if (values.help) {
      console.log(usage());
      process.exit(EXIT_STATUS.ok);
    }
    return values.project ?? process.cwd();
  } catch (error) {
    console.error(`factory: ${error instanceof Error ? error.message : String(error)}`);
    console.error(usage());
    process.exit(EXIT_STATUS.invalidCommandLine);
  }
}

function exitAlsoWithOpenTimersAndConnections(status: number): never {
  process.exit(status);
}

function requireTerminal(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("the UI needs a terminal on its standard input and on its standard output. Start the command in a terminal.");
  }
}

interface Part {
  what: string;
  end(): Promise<void>;
}

async function endParts(started: readonly Part[], stateDir: string): Promise<void> {
  let current = "";
  const failures: string[] = [];
  const ended = (async () => {
    for (const { what, end } of started.toReversed()) {
      current = what;
      await end().catch((error: unknown) => failures.push(`${what}: ${error instanceof Error ? error.message : String(error)}`));
    }
    return "ended" as const;
  })();
  const late = new Promise<"late">((resolve) => setTimeout(() => resolve("late"), STOP_LIMIT_MS));
  if ((await Promise.race([ended, late])) === "late") {
    throw new Error(
      `the stop did not end in ${STOP_LIMIT_MS / 1000} seconds: ${current} did not end. The factory process ends now. ` +
        `A harness process of a session can continue, and \`endpoint.json\` and \`daemon.lock\` can stay in ${stateDir}.`,
    );
  }
  if (failures.length > 0) throw new Error(`the stop failed. ${failures.join(". ")}`);
}
