import type { FactoryEventDto, SessionEventDto } from './dto.ts';

export interface ReadOptions {
  follow: boolean;
  afterEventId?: string;
  signal?: AbortSignal;
}
export interface TaskHistoryStore {
  append(event: FactoryEventDto | SessionEventDto): Promise<void>;
  readFactory(options: ReadOptions): AsyncIterable<FactoryEventDto>;
  readTask(taskId: string, options: ReadOptions): AsyncIterable<SessionEventDto>;
}
