import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { LEAD_AGENT } from "../factory/src/agent-runner/types.ts";
import { loadConfig } from "../factory/src/config/load.ts";
import type { Config } from "../factory/src/config/types.ts";
import type { AgentEventDto, EventDto, SessionEventDto } from "../factory/src/storage/dto.ts";
import { createFileStore } from "../factory/src/storage/file-store.ts";
import { isAlive } from "./processes.ts";

export const REPO_ROOT = join(import.meta.dir, "..");
export const FACTORY_EXECUTABLE = join(REPO_ROOT, "factory", "dist", "factory");
export const WORKING_DIR = join(import.meta.dir, "working");
export const ORIGIN_DIR = join(import.meta.dir, "origin.git");
export const WORKSPACE_ROOT = "/tmp/factory-demo";
export const LAST_RUN_DIR = join(import.meta.dir, "last-run");

export async function setUpDemo(): Promise<Config> {
  for (const program of ["git", "claude"]) {
    if (Bun.which(program) === null) {
      throw new Error(`the demo needs the program '${program}', and '${program}' is not on the path. Install it, then run the setup again.`);
    }
  }
  const lockFile = join(WORKING_DIR, ".factory", "history", "daemon.lock");
  const holder = existsSync(lockFile) ? Number.parseInt(readFileSync(lockFile, "utf8")) : Number.NaN;
  if (Number.isInteger(holder) && isAlive(holder)) {
    throw new Error(
      `the factory process ${holder} runs on ${WORKING_DIR}. Stop it first: press q in its terminal, or run 'kill ${holder}'. ` +
        `If the process ${holder} is not a factory process, remove ${lockFile}.`,
    );
  }

  rmSync(WORKING_DIR, { recursive: true, force: true });
  rmSync(ORIGIN_DIR, { recursive: true, force: true });
  rmSync(WORKSPACE_ROOT, { recursive: true, force: true });

  const seed = join(import.meta.dir, "seed");
  cpSync(join(seed, "app"), WORKING_DIR, { recursive: true });
  cpSync(join(seed, "factory.yaml"), join(WORKING_DIR, "factory.yaml"));
  writeFileSync(join(WORKING_DIR, ".gitignore"), ".factory/\n");
  git("init", "--quiet", "--initial-branch", "main");
  setCommitIdentityOfRepository();
  git("add", "--all");
  git("commit", "--quiet", "--message", "The application after DEMO-1 and DEMO-2");
  git("clone", "--quiet", "--bare", WORKING_DIR, ORIGIN_DIR);
  git("remote", "add", "origin", ORIGIN_DIR);
  git("fetch", "--quiet", "origin");

  mkdirSync(join(WORKING_DIR, ".factory"));
  cpSync(join(seed, "planner-implementer.md"), join(WORKING_DIR, ".factory", "planner-implementer.md"));
  cpSync(join(seed, "tasks"), join(WORKING_DIR, ".factory", "tasks"), { recursive: true });

  const config = await loadConfig(WORKING_DIR);
  if (config.workspace.type !== "worktree" || config.workspace.root !== WORKSPACE_ROOT) {
    throw new Error(
      `${join(seed, "factory.yaml")} gives the workspace ${JSON.stringify(config.workspace)}. ` +
        `The demo needs \`workspace.type: worktree\` and \`workspace.root: ${WORKSPACE_ROOT}\`: the setup removes that directory.`,
    );
  }
  await writeSeedHistory(config);
  return config;
}

interface SeedSession {
  taskId: string;
  sessionId: string;
  claimed: string;
  seconds: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

const SEED_LOOP = { started: "2026-12-01T08:10:00.000Z", stopped: "2026-12-01T09:15:00.000Z" };

const SEED_SESSIONS: readonly SeedSession[] = [
  {
    taskId: "DEMO-1",
    sessionId: "0b6f4c1e-52a7-4d3b-9a80-6f1d2c7e4a11",
    claimed: "2026-12-01T08:11:00.000Z",
    seconds: 55,
    tokensIn: 148_112,
    tokensOut: 1164,
    costUsd: 0.0049,
  },
  {
    taskId: "DEMO-2",
    sessionId: "7e3a9d20-1c44-4f6e-b2d5-0a9c8e5b7f32",
    claimed: "2026-12-01T08:21:00.000Z",
    seconds: 61,
    tokensIn: 163_540,
    tokensOut: 1407,
    costUsd: 0.0058,
  },
  {
    taskId: "DEMO-4",
    sessionId: "c41d8b6a-9e05-4a72-8f13-5d2e7a0b6c93",
    claimed: "2026-12-01T09:13:38.000Z",
    seconds: 25,
    tokensIn: 71_906,
    tokensOut: 388,
    costUsd: 0.0021,
  },
];

async function writeSeedHistory(config: Config): Promise<void> {
  if (Date.parse(SEED_LOOP.stopped) >= Date.now()) {
    throw new Error(
      `the clock of this machine gives ${new Date().toISOString()}, and the seed history ends at ${SEED_LOOP.stopped}. ` +
        "The history must be before the time of the setup. Correct the clock.",
    );
  }
  const store = createFileStore(config.stateDir);
  const event = (currentTime: string): EventDto => ({ factoryId: config.project, eventId: crypto.randomUUID(), currentTime });

  await store.append({ ...event(SEED_LOOP.started), kind: "orchestrator", action: "started" });
  for (const session of SEED_SESSIONS) {
    const { taskId, sessionId } = session;
    const at = (seconds: number) => event(new Date(Date.parse(session.claimed) + seconds * 1000).toISOString());
    const taskEvent = (seconds: number, status: "claimed" | "running") =>
      store.append({ ...at(seconds), kind: "task", taskIds: [taskId], emitted: [{ status, taskId }] });
    const agentEvent = (seconds: number, action: AgentEventDto["action"]) =>
      store.append({
        ...at(seconds),
        kind: "agent",
        action,
        agent: LEAD_AGENT,
        taskId,
        workspaceKey: taskId,
        workspaceType: "worktree",
        sessionId,
        model: config.agent.model,
        harness: config.harness.type,
      });
    const sessionEvent = (seconds: number, fields: Omit<SessionEventDto, keyof EventDto | "kind" | "taskId" | "sessionId">) =>
      store.append({ ...at(seconds), kind: "session", taskId, sessionId, ...fields });

    await taskEvent(0, "claimed");
    await taskEvent(1, "running");
    await agentEvent(3, "started");
    await sessionEvent(3, { type: "agentStarted", agent: LEAD_AGENT, model: config.agent.model });
    await sessionEvent(3, { type: "turnStarted" });
    await sessionEvent(session.seconds, {
      type: "turnCompleted",
      tokensIn: session.tokensIn,
      tokensOut: session.tokensOut,
      costUsd: session.costUsd,
    });
    await sessionEvent(session.seconds, { type: "agentFinished", agent: LEAD_AGENT });
    await agentEvent(session.seconds, "finished");
  }
  await store.append({ ...event(SEED_LOOP.stopped), kind: "orchestrator", action: "stopped" });
}

function setCommitIdentityOfRepository(): void {
  git("config", "user.name", "Factory Demo");
  git("config", "user.email", "factory-demo@example.invalid");
}

function git(...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], { cwd: WORKING_DIR, env: envWithoutGitVariables(), stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(
      `'git ${args.join(" ")}' in ${WORKING_DIR} ended with the status ${result.exitCode}:\n${result.stderr.toString()}${result.stdout.toString()}`,
    );
  }
}

export function envWithoutGitVariables(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
}

if (import.meta.main) {
  try {
    await setUpDemo();
  } catch (error) {
    console.error(`demo setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  console.log(`The working directory of the demo: ${WORKING_DIR}`);
  console.log(
    `Start the demo from ${REPO_ROOT}: ${relative(REPO_ROOT, FACTORY_EXECUTABLE)} run --project ${relative(REPO_ROOT, WORKING_DIR)}`,
  );
}
