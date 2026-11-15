import type { Task, IsoUtcTimestamp } from '../tracker/types.ts';
import type { AgentSession, Launcher, TrackerToolAccess, WorkspaceEnvironment, WorkspaceType } from '../agent-runner/types.ts';
import type { Config, ScheduleEntry } from '../config/types.ts';

export type LiveStatus = 'claimed' | 'awaitingRetry' | 'running' | 'failed';

export interface LiveTask {
  task: Task;
  status: LiveStatus;
  nextAttempt?: IsoUtcTimestamp;
  retries: number;
  error?: string;
}

export interface Runtime {
  environment: WorkspaceEnvironment;
  launch: Launcher;
  trackerTools: TrackerToolAccess;
}

export type BlockedReason = 'slots' | 'workspaceCapacity' | 'dependsOn';

export interface TaskInfo {
  task: Task;
  live?: { status: LiveStatus; retries: number; nextAttempt?: IsoUtcTimestamp; error?: string };
  blockedReason?: BlockedReason;
  session?: {              // the session that runs, or the last session of the task in this factory process
    sessionId: string; harness: string; model: string;
    turns: number; tokensIn: number; tokensOut: number; lastEvent: string | null;
  };
  workspace?: { type: WorkspaceType; key: string };
}

export type TaskId = Task['id'];
export type ScheduleEntryName = ScheduleEntry['name'];

export interface TaskDriver {
  readonly config: Config;
  readonly liveTasks: ReadonlyMap<TaskId, LiveTask>;
  readonly sessions: ReadonlyMap<TaskId | ScheduleEntryName, AgentSession>;
  /** Puts each `inProgress` task that this factory owns back as `claimed`. */
  recover(): Promise<void>;
  /** One pass: does the work of `check`, makes each retry that is due, claims tasks, then launches them. Gives true when a live task changed. */
  run(): Promise<boolean>;
  /** Claims and launches nothing. Gives true when a live task changed. */
  check(): Promise<boolean>;
  runSchedule(): Promise<void>;
  listTasks(): Promise<TaskInfo[]>;
  /**
   * Stops each session. A task whose session ended with no error gets its
   * status, as at the end of a session. Each other task stays `inProgress`.
   */
  shutdown(): Promise<void>;
}

export type LoopState = 'stopped' | 'running' | 'paused';

export interface Orchestrator {
  readonly state: LoopState;
  readonly taskDriver: TaskDriver;
  start(config: Config): Promise<void>;
  stop(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  beat(): Promise<void>;
}
