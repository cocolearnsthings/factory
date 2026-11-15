export interface EventDto { factoryId: string; eventId: string; currentTime: string }

export type OrchestratorActionDto = 'started' | 'stopped' | 'paused' | 'resumed';
export interface OrchestratorEventDto extends EventDto { kind: 'orchestrator'; action: OrchestratorActionDto }

export type LiveStatusDto = 'claimed' | 'awaitingRetry' | 'running' | 'failed';
export interface SingleTaskEventDto { status: LiveStatusDto; taskId: string }
export interface TaskEventDto extends EventDto { kind: 'task'; taskIds: string[]; emitted: SingleTaskEventDto[] }

export type AgentActionTypeDto = 'started' | 'errored' | 'finished';
export const DTO_OF_WORKSPACE_TYPE = { worktree: 'worktree', devbox: 'coder' } as const;
export type WorkspaceTypeDto = (typeof DTO_OF_WORKSPACE_TYPE)[keyof typeof DTO_OF_WORKSPACE_TYPE];
export interface AgentEventDto extends EventDto {
  kind: 'agent';
  action: AgentActionTypeDto;
  agent: string;
  taskId: string;
  workspaceKey: string;
  workspaceType: WorkspaceTypeDto;
  sessionId: string;
  error?: string;
  model: string;
  harness: string;
}

export type FactoryEventDto = OrchestratorEventDto | TaskEventDto | AgentEventDto;

export type SessionEventTypeDto =
  'agentStarted' | 'agentErrored' | 'agentFinished' | 'turnStarted' | 'turnCompleted';
export interface SessionEventDto extends EventDto {
  kind: 'session';
  taskId: string;
  sessionId: string;
  type: SessionEventTypeDto;
  agent?: string;
  model?: string;
  error?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number | null;
}
