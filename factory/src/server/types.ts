import type { LoopState, TaskInfo } from '../orchestrator/types.ts';
import type { FactoryEventDto, SessionEventDto } from '../storage/dto.ts';
export type { TaskInfo, BlockedReason, LiveStatus, LoopState } from '../orchestrator/types.ts';
export type { FactoryEventDto, SessionEventDto } from '../storage/dto.ts';

export interface FeedOptions {
  afterEventId?: string;
  signal?: AbortSignal;
}

export interface ProjectServer {
  startProject(): Promise<void>;
  stopProject(): Promise<void>;
  pauseProject(): Promise<void>;
  resumeProject(): Promise<void>;
  getLoopState(): Promise<LoopState>;
  listTasks(): Promise<TaskInfo[]>;
  /** Each stored event of the task, then each new one. */
  getTaskFeed(taskId: string, options?: FeedOptions): AsyncIterable<SessionEventDto>;
  /** Each stored event of the factory, then each new one. */
  getFactoryFeed(options?: FeedOptions): AsyncIterable<FactoryEventDto>;
}
