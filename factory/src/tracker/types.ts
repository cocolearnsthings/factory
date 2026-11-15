export type IsoUtcTimestamp = string;

export type Status = 'backlog' | 'ready' | 'inProgress' | 'needsInput' | 'done' | 'cancelled';
export const STATUSES: readonly Status[] = ['backlog', 'ready', 'inProgress', 'needsInput', 'done', 'cancelled'];

export interface Owner { ownerName: string }
export interface TaskUpdate { id: string; created: IsoUtcTimestamp; comment: string }

export interface Task {
  id: string;
  desc: string;            // Markdown. The first line is the title.
  status: Status;
  owner: Owner | null;
  dependsOn: string[];
  updates: TaskUpdate[];   // oldest first
}

export interface TrackerClient {
  /** The tasks are in the order of creation. */
  getTasks(status: Status): Promise<Task[]>;
  /**
   * Appends each update whose `id` the task does not have. `owner: null`
   * removes the owner. An absent argument changes nothing.
   */
  updateTask(taskId: string, newStatus?: Status, updates?: TaskUpdate[], owner?: Owner | null): Promise<Task>;
  /** `ready: false` gives the status `backlog`. */
  createTask(desc: string, ready: boolean, dependsOn: string[]): Promise<Task>;
}

export function readTaskThroughUpdateWithNoChange(tracker: TrackerClient, taskId: string): Promise<Task> {
  return tracker.updateTask(taskId);
}

export function newTaskUpdate(comment: string): TaskUpdate {
  return { id: `u-${crypto.randomUUID().slice(0, 8)}`, created: new Date().toISOString(), comment };
}

export type TrackerErrorKind = 'notFound' | 'invalid';
export class TrackerError extends Error {
  constructor(readonly kind: TrackerErrorKind, message: string) {
    super(message);
    this.name = 'TrackerError';
  }
}
