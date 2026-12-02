import type { AbsolutePath, McpHttpServer, Spec, WorkspaceFiles, WorkspaceSpec } from '../config/types.ts';
import type { Logger } from '../logger/types.ts';

export type WorkspaceType = 'worktree' | 'devbox';
export type WorktreeNameOrDevboxName = string;

export interface Workspace {
  type: WorkspaceType;
  key: WorktreeNameOrDevboxName;
  branch: string;
  workingDir: AbsolutePath;
  startHarnessCommand: (spec: Spec) => Command;
  /** A command that exits with 0 when the workspace is usable. */
  getWorkspaceHealthCommand: () => Command;
  /** `argv` in the working directory, with the environment of the harness command. */
  setupCommand: (argv: readonly string[]) => Command;
}

export const SETUP_COMMAND_LIMIT_MS = 10 * 60_000;

export interface Command {
  argv: readonly string[];
  cwd: AbsolutePath;
  entireEnv: Readonly<Record<string, string>>;
  timeoutMs: number | null;
  /**
   * Ports on `127.0.0.1` of the factory machine. The command connects to each
   * one at `127.0.0.1` with the same port number, on each machine that it
   * runs on.
   */
  loopbackPortsOfFactoryMachine: readonly number[];
}

export interface ConnectionEnd { exitCode: number | null; signal: string | null }

export interface Connection {
  writable: WritableStream<Uint8Array>;
  readable: ReadableStream<Uint8Array>;
  log: ReadableStream<Uint8Array>;
  ended(): Promise<ConnectionEnd>;
  terminate(graceMs: number): Promise<void>;
}

export interface WorkspaceEnvironment {
  /** Makes what `prepare` needs. A second call changes nothing. */
  setup(spec: Spec): Promise<void>;
  /** Creates the workspace of the key, or gives the one that exists. */
  prepare(key: string, spec: WorkspaceSpec): Promise<Workspace>;
  exec(workspace: Workspace, launcher: Command): Promise<Connection>;
  /** A workspace that does not exist is not an error. */
  teardown(workspace: Workspace): Promise<void>;
}

export interface Prompt { text: string }

export const LEAD_AGENT = 'lead';

export type AgentEvent = LifecycleEvent | StepEvent;

/** The start and the end of an agent, and the start and the end of a turn. */
export type LifecycleEvent =
  | { type: 'agentStarted'; agent: string; model: string }
  | { type: 'agentErrored'; agent: string; error: string }
  /** `result` is the final answer of the agent. It is `null` when the harness gives no final answer of that agent. */
  | { type: 'agentFinished'; agent: string; result: string | null }
  | { type: 'turnStarted' }
  | { type: 'turnCompleted'; stopReason: StopReason; tokensIn: number; tokensOut: number; costUsd: number | null };

/** One whole step of an agent. `agent` is `LEAD_AGENT` or the name of a subagent. */
export type StepEvent =
  | { type: 'message'; agent: string; text: string }
  | { type: 'thought'; agent: string; text: string }
  | { type: 'toolCallStarted'; agent: string; toolCallId: string; tool: string; input: JsonValue }
  /** `toolCallId` is the `toolCallId` of the `toolCallStarted` of the same call. `output` is the text of the tool result. */
  | { type: 'toolCallFinished'; agent: string; toolCallId: string; failed: boolean; output: string }
  /** `entries` is the whole plan of the agent. */
  | { type: 'planUpdated'; agent: string; entries: PlanEntry[] };

export type StopReason = 'completed' | 'interrupted' | 'failed' | 'budgetExhausted' | 'maxTurns';

export interface PlanEntry { content: string; status: 'pending' | 'inProgress' | 'completed' }

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface AgentSession {
  readonly sessionId: string;
  /**
   * The stream does not throw. Its last event is `agentFinished` or
   * `agentErrored` of `LEAD_AGENT`. The token counts of a `turnCompleted`
   * are for that turn only.
   */
  start(input: Prompt): AsyncIterable<AgentEvent[]>;
  /** The stream then ends with `agentErrored`. */
  cancel(reason: string): Promise<void>;
  /** A second call does nothing. */
  close(): Promise<void>;
}

export type LaunchFailure = 'workspaceCapacity' | 'harnessMissing' | 'failed';
export class LaunchException extends Error {
  constructor(readonly reason: LaunchFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LaunchException';
  }
}

/** `task` is the task id, or the name of a scheduled job. It names the session in the log. */
export type Launcher = (spec: Spec, workspace: Workspace, task: string) => Promise<AgentSession>;

export interface HarnessAdapter {
  launch(start: HarnessStart): Promise<AgentSession>;
}
export interface HarnessStart {
  spec: Spec;
  workspace: Workspace;
  instructions: string;
  workspaceFiles: WorkspaceFiles;
  exec: (command: Command) => Promise<Connection>;
  task: string;
  logger: Logger;
}

export interface TrackerToolAccess {
  /** Permits the tool calls of the session. The same session gives the same entry. */
  open(session: TrackerToolSession): McpHttpServer;
  /** The last status that the agent of the task asked for its own task since `open`. */
  requestedStatus(taskId: string): RequestedStatus | null;
  /** Refuses each later tool call of the session, and forgets the status that its agent asked for. */
  closeAndForgetRequestedStatus(session: TrackerToolSession): void;
}

/** The session of a task has that task as its own task. The session of a scheduled job has no own task. */
export type TrackerToolSession = { task: string } | { scheduledJob: string };

export type RequestedStatus = 'needsInput' | 'done';
