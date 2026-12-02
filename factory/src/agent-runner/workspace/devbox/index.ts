import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { posix } from "node:path";
import { absolutePath, type McpHttpServer, type WorkspaceSpec } from "../../../config/types.ts";
import type { Logger } from "../../../logger/types.ts";
import { LaunchException, SETUP_COMMAND_LIMIT_MS, type Workspace, type WorkspaceEnvironment } from "../../types.ts";
import { workspaceKey } from "../key.ts";
import { startLocalProcess } from "../local-process.ts";
import {
  type CoderDevbox,
  createArgs,
  listArgs,
  parseDevboxList,
  sshArgs,
  startArgs,
  stopArgs,
  waitReadyArgs,
} from "./coder-cli.ts";
import { type CoderEnv, VARIABLE_OF_CODER_API_TOKEN } from "./coder-env.ts";
import { devboxNamePrefix, endReset, fill, type Pool, poolWithEachDevboxFree, remove, startReset, take } from "./pool.ts";
import {
  BRANCH_ABSENT_STATUS,
  BRANCH_PREFIX,
  branchCheckCommand,
  execCommandWithEnvOnStdin,
  killCommand,
  killEachCommand,
  makeBranchCommand,
  stepsThatDiscardRepoChangesAndDeleteHomeFiles,
} from "./remote.ts";

/**
 * The workspace of a key is the repository at `workspace.repo` of one
 * devbox, on the branch `factory/<key>`. The devbox must have that
 * repository. `teardown` discards each change in the repository and deletes
 * the branch.
 *
 * `setup` starts the creation of the free devboxes and does not wait for
 * them. `prepare` throws a `LaunchException` with the reason
 * `workspaceCapacity` when no devbox is free at `maxWorkspaces`. Each other
 * failure is a `LaunchException` with the reason `failed`. No function
 * deletes a devbox.
 */
export function createDevboxEnvironment(options: {
  project: string;
  env: Readonly<Record<string, string>>;
  coderEnv: CoderEnv;
  logger: Logger;
}): WorkspaceEnvironment {
  const { logger } = options;
  let pool: Pool | null = null;
  const changesOfDevboxes = new SerialWorkPerDevbox();

  return {
    async setup(spec) {
      const devboxSpec = devboxSpecOf(spec.workspace);
      if (pool !== null) return;
      const names = (await listDevboxes()).map(({ name }) => name);
      pool ??= poolWithEachDevboxFree(devboxNamePrefix(hostname(), options.project, devboxSpec.template, devboxSpec.preset), names);
      createFreeDevboxes(devboxSpec);
    },

    async prepare(key, workspaceSpec) {
      const devboxSpec = devboxSpecOf(workspaceSpec);
      const keyOnDevbox = workspaceKey(key);
      const name = takeDevboxAndRecordItInOneSynchronousStep(keyOnDevbox, devboxSpec);
      createFreeDevboxes(devboxSpec);
      const workspace = workspaceOnDevbox(name, keyOnDevbox, devboxSpec.repo, options.env);
      const startMs = performance.now();
      const durationMs = (): number => Math.round(performance.now() - startMs);
      try {
        const how = await changesOfDevboxes.run(name, () => finishPrepareThatNextPrepareOfKeyRepeatsAfterFailure(workspace, devboxSpec));
        if (how === "reused") logger.emit("workspace.reused", { task: key, workspace: name, type: "devbox" });
        else logger.emit("workspace.created", { task: key, workspace: name, type: "devbox", branch: workspace.branch, durationMs: durationMs() });
      } catch (error) {
        logger.emit("workspace.create.failed", { task: key, type: "devbox", error: withoutToken(reasonOf(error)), durationMs: durationMs() });
        throw error;
      }
      return workspace;
    },

    async exec(workspace, command) {
      const program = command.argv[0];
      if (program === undefined) throw new LaunchException("failed", "cannot start a command with an empty argv");
      if (!isInUse(workspace)) {
        throw new LaunchException(
          "failed",
          `cannot start the program '${program}': no key uses the devbox '${workspace.key}' with the branch ` +
            `'${workspace.branch}'. Call prepare first.`,
        );
      }
      const cwd = posix.resolve("/", command.cwd);
      if (!command.cwd.startsWith("/") || !isInsideByPathTextOnly(cwd, workspace.workingDir)) {
        throw new LaunchException(
          "failed",
          `cannot start the program '${program}': the working directory '${command.cwd}' is not inside the workspace ` +
            `'${workspace.workingDir}'`,
        );
      }

      const execId = randomUUID();
      const exec = execCommandWithEnvOnStdin(execId, cwd, command.entireEnv, command.argv);
      const connection = startLocalProcess({
        argv: ["coder", ...sshArgs(workspace.key, exec.command, command.loopbackPortsOfFactoryMachine)],
        cwd: absolutePath("/"),
        entireEnv: options.coderEnv,
        timeoutMs: command.timeoutMs,
        loopbackPortsOfFactoryMachine: [],
      });
      const stdin = connection.writable.getWriter();
      await stdin.write(new TextEncoder().encode(exec.envLineForStdin)).catch(ignoreClosedStdinBecauseEndedGivesTheFailure);
      stdin.releaseLock();
      const ended = connection.ended().then(async (end) => {
        await stopProcessesThatOutliveCoderSsh(workspace.key, execId, program);
        return end;
      });
      return { ...connection, ended: () => ended };
    },

    async teardown(workspace) {
      const purpose = `give the devbox '${workspace.key}' of the branch '${workspace.branch}' back to the pool`;
      const name = workspace.key;
      const atEntry = poolFor(purpose);
      if (!isInUse(workspace)) return;
      pool = startReset(atEntry, name);
      const startMs = performance.now();
      await changesOfDevboxes.run(name, async () => {
        let coderHasDevbox = true;
        try {
          const status = await statusOf(name);
          coderHasDevbox = status !== null;
          const keepsItsFilesUntilPrepareOfTheNextKey = status !== "running";
          if (keepsItsFilesUntilPrepareOfTheNextKey) return;
          await discardRepoChangesAndDeleteSessionFiles(name, workspace.workingDir);
          await coder(stopArgs(name), `stop the devbox '${name}'`, BUILD_LIMIT_MS);
        } finally {
          pool = coderHasDevbox ? endReset(poolFor(purpose), name) : remove(poolFor(purpose), name);
        }
      });
      logger.emit("workspace.removed", { workspace: name, type: "devbox", durationMs: Math.round(performance.now() - startMs) });
    },
  };

  function poolFor(purpose: string): Pool {
    if (pool === null) {
      throw new LaunchException("failed", `cannot ${purpose}: the environment has no pool. Call setup first.`);
    }
    return pool;
  }

  function takeDevboxAndRecordItInOneSynchronousStep(keyOnDevbox: string, devboxSpec: DevboxSpec): string {
    const purpose = `prepare the workspace '${keyOnDevbox}'`;
    const taken = take(poolFor(purpose), keyOnDevbox, devboxSpec);
    if (taken === null) {
      throw new LaunchException(
        "workspaceCapacity",
        `cannot ${purpose}: the pool has ${poolFor(purpose).devboxes.length} devboxes, no devbox is free, and ` +
          `maxWorkspaces is ${devboxSpec.maxWorkspaces}`,
      );
    }
    pool = taken.pool;
    return taken.name;
  }

  async function finishPrepareThatNextPrepareOfKeyRepeatsAfterFailure(
    { key: name, workingDir: repo, branch }: Workspace,
    devboxSpec: DevboxSpec,
  ): Promise<"created" | "reused"> {
    await makeRunning(name, devboxSpec);
    const earlierPrepareOfKeyCameToItsEnd = (await branchOnDevbox(name, repo, branch)) === "present";
    if (earlierPrepareOfKeyCameToItsEnd) {
      await onDevbox(name, killEachCommand(), `stop the processes of an earlier command on the devbox '${name}'`);
      return "reused";
    }
    await discardRepoChangesAndDeleteSessionFiles(name, repo);
    await coder(
      sshArgs(name, makeBranchCommand(repo, devboxSpec.baseBranch, branch), []),
      `make the branch '${branch}' in the repository '${repo}' on the devbox '${name}', from the base branch ` +
        `'${devboxSpec.baseBranch}' of the remote 'origin'`,
      FETCH_LIMIT_MS,
    );
    return "created";
  }

  async function stopProcessesThatOutliveCoderSsh(name: string, execId: string, program: string): Promise<void> {
    await onDevbox(name, killCommand(execId), `stop the processes of the program '${program}' on the devbox '${name}'`).catch(
      (error: unknown) => {
        warn(name, `${reasonOf(error)}. A process of the program can run on the devbox until the next prepare or teardown.`);
      },
    );
  }

  function isInUse(workspace: { key: string; branch: string }): boolean {
    const devbox = pool?.devboxes.find(({ name }) => name === workspace.key);
    return devbox?.state === "inUse" && branchOf(devbox.key) === workspace.branch;
  }

  function createFreeDevboxes(spec: DevboxSpec): void {
    const filled = fill(poolFor("create the free devboxes of the pool"), spec);
    pool = filled.pool;
    for (const name of filled.created) {
      changesOfDevboxes
        .run(name, () =>
          coder(
            createArgs(name, spec.template, spec.preset),
            `create the free devbox '${name}' from the template '${spec.template}' with the preset '${spec.preset}'`,
            BUILD_LIMIT_MS,
          ),
        )
        .catch((error: unknown) => {
          warn(name, `${reasonOf(error)}. The pool has one ready devbox less. The prepare call that takes '${name}' creates it.`);
        });
    }
  }

  async function makeRunning(name: string, { template, preset }: DevboxSpec): Promise<void> {
    const status = await statusOf(name);
    if (status === null) {
      await coder(
        createArgs(name, template, preset),
        `create the devbox '${name}' from the template '${template}' with the preset '${preset}'`,
        BUILD_LIMIT_MS,
      );
    } else if (status === "stopped") {
      await coder(startArgs(name), `start the devbox '${name}'`, BUILD_LIMIT_MS);
    } else if (status !== "running") {
      throw new LaunchException(
        "failed",
        `the devbox '${name}' has the status '${status}' in Coder. The environment uses only a devbox with the ` +
          "status 'running' or 'stopped'. Examine the devbox in Coder. Delete it there if it is broken.",
      );
    }
    await coder(waitReadyArgs(name), `wait until the devbox '${name}' is ready`, BUILD_LIMIT_MS);
  }

  async function discardRepoChangesAndDeleteSessionFiles(name: string, repo: string): Promise<void> {
    for (const { purpose, command } of stepsThatDiscardRepoChangesAndDeleteHomeFiles(repo)) {
      await onDevbox(name, command, `reset the devbox '${name}': ${purpose}`);
    }
  }

  async function branchOnDevbox(name: string, repo: string, branch: string): Promise<"present" | "absent"> {
    const args = sshArgs(name, branchCheckCommand(repo, branch), []);
    const purpose = `look for the branch '${branch}' in the repository '${repo}' on the devbox '${name}'`;
    const result = await runCoder(args, purpose, COMMAND_LIMIT_MS);
    if (result.status === 0) return "present";
    if (result.status === BRANCH_ABSENT_STATUS) return "absent";
    throw failure(args, purpose, result);
  }

  async function statusOf(name: string): Promise<string | null> {
    return (await listDevboxes()).find((devbox) => devbox.name === name)?.status ?? null;
  }

  async function listDevboxes(): Promise<CoderDevbox[]> {
    return parseDevboxList(await coder(listArgs(), "read the devboxes of the Coder user", COMMAND_LIMIT_MS));
  }

  async function onDevbox(name: string, script: string, purpose: string): Promise<void> {
    await coder(sshArgs(name, script, []), purpose, COMMAND_LIMIT_MS);
  }

  async function coder(args: readonly string[], purpose: string, limitMs: number): Promise<string> {
    const result = await runCoder(args, purpose, limitMs);
    if (result.status !== 0) throw failure(args, purpose, result);
    return result.stdout;
  }

  async function runCoder(args: readonly string[], purpose: string, limitMs: number): Promise<CoderResult> {
    let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
      child = Bun.spawn({ cmd: ["coder", ...args], env: { ...options.coderEnv }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    } catch (error) {
      throw new LaunchException(
        "failed",
        `cannot ${purpose}: cannot start the program 'coder': ${reasonOf(error)}. The variables of the 'coder' ` +
          "program must have a PATH that holds 'coder'.",
        { cause: error },
      );
    }
    let isLate = false;
    const limit = setTimeout(() => {
      isLate = true;
      child.kill("SIGKILL");
    }, limitMs);
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    clearTimeout(limit);
    if (isLate) {
      throw new LaunchException(
        "failed",
        `cannot ${purpose}: 'coder ${args.join(" ")}' did not end in ${limitMs} ms, and the environment stopped it`,
      );
    }
    return { status, stdout, stderr };
  }

  function failure(args: readonly string[], purpose: string, result: CoderResult): LaunchException {
    const output = [result.stderr.trim(), result.stdout.trim()].filter((text) => text !== "").join("\n");
    return new LaunchException(
      "failed",
      withoutToken(`cannot ${purpose}: 'coder ${args.join(" ")}' ended with the status ${result.status}: ${output}`),
    );
  }

  function warn(name: string, message: string): void {
    logger.emit("workspace.devbox.warning", { workspace: name, message: withoutToken(message) });
  }

  function withoutToken(text: string): string {
    return text.replaceAll(options.coderEnv.CODER_SESSION_TOKEN, `<${VARIABLE_OF_CODER_API_TOKEN}>`);
  }
}

export function workspaceOnDevbox(name: string, keyOnDevbox: string, repo: string, env: Readonly<Record<string, string>>): Workspace {
  const workingDir = absolutePath(repo);
  return {
    type: "devbox",
    key: name,
    branch: branchOf(keyOnDevbox),
    workingDir,
    startHarnessCommand: (spec) => ({
      argv: spec.harness.command,
      cwd: workingDir,
      entireEnv: env,
      timeoutMs: null,
      loopbackPortsOfFactoryMachine: portsOfToolServersOnFactoryMachine(name, spec.agent.tools),
    }),
    getWorkspaceHealthCommand: () => ({
      argv: ["git", "-C", workingDir, "rev-parse", "--is-inside-work-tree"],
      cwd: workingDir,
      entireEnv: env,
      timeoutMs: 60_000,
      loopbackPortsOfFactoryMachine: [],
    }),
    setupCommand: (argv) => ({ argv, cwd: workingDir, entireEnv: env, timeoutMs: SETUP_COMMAND_LIMIT_MS, loopbackPortsOfFactoryMachine: [] }),
  };
}

class SerialWorkPerDevbox {
  private readonly lastWorkOn = new Map<string, Promise<unknown>>();

  run<T>(name: string, work: () => Promise<T>): Promise<T> {
    const result = (this.lastWorkOn.get(name) ?? Promise.resolve()).then(work);
    this.lastWorkOn.set(
      name,
      result.catch(() => undefined),
    );
    return result;
  }
}

type DevboxSpec = Extract<WorkspaceSpec, { type: "devbox" }>;

interface CoderResult {
  status: number;
  stdout: string;
  stderr: string;
}

function devboxSpecOf(spec: WorkspaceSpec): DevboxSpec {
  if (spec.type !== "devbox") {
    throw new LaunchException(
      "failed",
      `the devbox environment got a workspace spec of the type '${spec.type}'. It accepts only the type 'devbox'.`,
    );
  }
  return spec;
}

function branchOf(keyOnDevbox: string): string {
  return `${BRANCH_PREFIX}${keyOnDevbox}`;
}

function portsOfToolServersOnFactoryMachine(name: string, tools: readonly McpHttpServer[]): number[] {
  const ports = new Set<number>();
  for (const tool of tools) {
    if (!URL.canParse(tool.url)) continue;
    const url = new URL(tool.url);
    const host = url.hostname;
    const isOnFactoryMachine = host === "localhost" || host.endsWith(".localhost") || host.startsWith("127.") || host === "[::1]";
    if (!isOnFactoryMachine) continue;
    const onlyHostThatCoderSshForwards = "127.0.0.1";
    if (host !== onlyHostThatCoderSshForwards) {
      throw new LaunchException(
        "failed",
        `cannot start the harness on the devbox '${name}': the tool server '${tool.name}' has the address '${url.host}', ` +
          "which is on the machine of the factory process. The devbox workspace forwards only the host " +
          `'${onlyHostThatCoderSshForwards}' to that machine. Write the address of the tool server with the host ` +
          `'${onlyHostThatCoderSshForwards}', or use a workspace of the type 'worktree'.`,
      );
    }
    const defaultPort = url.protocol === "https:" ? 443 : 80;
    ports.add(url.port === "" ? defaultPort : Number(url.port));
  }
  return [...ports];
}

function isInsideByPathTextOnly(path: string, directory: string): boolean {
  return path === directory || path.startsWith(`${directory}/`);
}

function ignoreClosedStdinBecauseEndedGivesTheFailure(): void {}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const BUILD_LIMIT_MS = 60 * 60 * 1000;

const FETCH_LIMIT_MS = 30 * 60 * 1000;

const COMMAND_LIMIT_MS = 2 * 60 * 1000;
