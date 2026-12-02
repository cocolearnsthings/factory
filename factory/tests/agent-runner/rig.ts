import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../../src/agent-runner/harness/claude/index.ts";
import { codexAdapter } from "../../src/agent-runner/harness/codex/index.ts";
import { createLauncher } from "../../src/agent-runner/launcher.ts";
import type {
  AgentEvent,
  AgentSession,
  JsonValue,
  Launcher,
  Prompt,
  TrackerToolAccess,
  Workspace,
  WorkspaceEnvironment,
} from "../../src/agent-runner/types.ts";
import { createWorktreeEnvironment } from "../../src/agent-runner/workspace/worktree.ts";
import { startTrackerToolServer } from "../../src/agent-tools/index.ts";
import type { Spec } from "../../src/config/types.ts";
import { type EmittedRecord, memoryLogger, nullLogger } from "../../src/logger/index.ts";
import { createFileTracker } from "../../src/tracker/obsidian/index.ts";
import type { Task, TrackerClient } from "../../src/tracker/types.ts";
import { FIXTURES_DIR, makeProject, type Project } from "../support/project.ts";

export const SESSION_LIMIT_MS = 300_000;

export type PromptName = "implementer" | "planner-implementer";

export interface Rig {
  project: Project;
  tracker: TrackerClient;
  trackerTools: TrackerToolAccess;
  environment: WorkspaceEnvironment;
  launch: Launcher;
  records: readonly EmittedRecord[];
  spec(taskId: string, prompt: PromptName): Spec;
  startTask(taskId: string, prompt: PromptName): Promise<TaskRun>;
}

export interface TaskRun {
  task: Task;
  spec: Spec;
  workspace: Workspace;
  session: AgentSession;
  prompt: Prompt;
}

export async function makeRig(options: { name: string; tasks: readonly string[] }): Promise<Rig> {
  for (const program of ["claude", "git"]) {
    if (Bun.which(program) === null) {
      throw new Error(
        `${program} is not installed: the tests of the AgentRunner run the real program.` +
          (program === "claude" ? " Install Claude Code and log in." : ""),
      );
    }
  }
  const project = await makeProject(options);
  const logger = memoryLogger();
  const tracker = createFileTracker({ dir: project.trackerDir, idPrefix: "FAC" }, nullLogger);
  const trackerTools = await startTrackerToolServer(tracker, nullLogger);
  project.onClose(() => trackerTools.stop());
  const environment = createWorktreeEnvironment({ env: project.env, logger });
  const launch = createLauncher(environment, { claude: claudeAdapter, codex: codexAdapter }, { blueprints: [], agents: [], skills: [] }, logger);

  const withoutUserSettingsOfTheMachine = ["--setting-sources", "project"];
  const spec = (taskId: string, prompt: PromptName): Spec => ({
    workspace: { type: "worktree", repo: project.projectDir, baseBranch: "main", setupCommand: null, root: join(project.root, "workspaces") },
    harness: { type: "claude", command: ["claude", ...withoutUserSettingsOfTheMachine] },
    agent: {
      model: "haiku",
      promptFile: join(FIXTURES_DIR, "blueprints", `${prompt}.md`),
      tools: [trackerTools.open({ task: taskId })],
    },
  });

  return {
    project,
    tracker,
    trackerTools,
    environment,
    launch,
    spec,
    records: logger.records,
    async startTask(taskId, prompt) {
      const task = await tracker.updateTask(taskId, "inProgress", undefined, { ownerName: project.name });
      const taskSpec = spec(taskId, prompt);
      await environment.setup(taskSpec);
      const workspace = await environment.prepare(taskId, taskSpec.workspace);
      const session = await launch(taskSpec, workspace, taskId);
      project.onClose(() => session.close());
      return { task, spec: taskSpec, workspace, session, prompt: { text: `Task ${task.id}\n\n${task.desc}` } };
    },
  };
}

export async function collect(stream: AsyncIterable<AgentEvent[]>, into: AgentEvent[][] = []): Promise<AgentEvent[][]> {
  for await (const batch of stream) into.push(batch);
  return into;
}

export interface FinishedToolCall {
  agent: string;
  input: JsonValue;
  failed: boolean;
  output: string;
}

/** Each call of the tool that has a `toolCallStarted` and its `toolCallFinished` in the events. */
export function finishedToolCalls(events: readonly AgentEvent[], tool: string): FinishedToolCall[] {
  return events.flatMap((started) => {
    if (started.type !== "toolCallStarted" || started.tool !== tool) return [];
    return events.flatMap((finished) =>
      finished.type === "toolCallFinished" && finished.toolCallId === started.toolCallId
        ? [{ agent: finished.agent, input: started.input, failed: finished.failed, output: finished.output }]
        : [],
    );
  });
}

export function gitOutput(project: Project, cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: project.env, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} (in ${cwd}) ended with the status ${result.exitCode}:\n${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

export function harnessProcessesOf(session: AgentSession): number[] {
  return processesWith(`--session-id\0${session.sessionId}\0`);
}

export function processesWith(text: string): number[] {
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
