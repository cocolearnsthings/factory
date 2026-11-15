import type { LifecycleEvent, WorkspaceType } from "../agent-runner/types.ts";
import {
  type AgentEventDto,
  DTO_OF_WORKSPACE_TYPE,
  type EventDto,
  type OrchestratorActionDto,
  type OrchestratorEventDto,
  type SessionEventDto,
  type TaskEventDto,
} from "../storage/dto.ts";
import type { LiveStatus, ScheduleEntryName, TaskId } from "./types.ts";

export function orchestratorEventDto(factoryId: string, action: OrchestratorActionDto): OrchestratorEventDto {
  return { ...newEvent(factoryId), kind: "orchestrator", action };
}

export function taskEventDto(factoryId: string, changes: readonly { taskId: string; status: LiveStatus }[]): TaskEventDto {
  return {
    ...newEvent(factoryId),
    kind: "task",
    taskIds: [...new Set(changes.map(({ taskId }) => taskId))],
    emitted: changes.map(({ taskId, status }) => ({ status, taskId })),
  };
}

export interface SessionFacts {
  factoryId: string;
  taskIdOrScheduleEntryName: TaskId | ScheduleEntryName;
  sessionId: string;
  workspaceKey: string;
  workspaceType: WorkspaceType;
  harness: string;
}

export function sessionEventDto(facts: SessionFacts, event: LifecycleEvent): SessionEventDto {
  const base = { ...newEvent(facts.factoryId), kind: "session", taskId: facts.taskIdOrScheduleEntryName, sessionId: facts.sessionId } as const;
  switch (event.type) {
    case "agentStarted":
      return { ...base, type: event.type, agent: event.agent, model: event.model };
    case "agentErrored":
      return { ...base, type: event.type, agent: event.agent, error: event.error };
    case "agentFinished":
      return { ...base, type: event.type, agent: event.agent };
    case "turnStarted":
      return { ...base, type: event.type };
    case "turnCompleted":
      return { ...base, type: event.type, tokensIn: event.tokensIn, tokensOut: event.tokensOut, costUsd: event.costUsd };
  }
}

export function agentEventDto(facts: SessionFacts, event: Extract<LifecycleEvent, { agent: string }>, model: string): AgentEventDto {
  const actions = { agentStarted: "started", agentErrored: "errored", agentFinished: "finished" } as const;
  return {
    ...newEvent(facts.factoryId),
    kind: "agent",
    action: actions[event.type],
    agent: event.agent,
    taskId: facts.taskIdOrScheduleEntryName,
    workspaceKey: facts.workspaceKey,
    workspaceType: DTO_OF_WORKSPACE_TYPE[facts.workspaceType],
    sessionId: facts.sessionId,
    ...(event.type === "agentErrored" && { error: event.error }),
    model,
    harness: facts.harness,
  };
}

function newEvent(factoryId: string): EventDto {
  return { factoryId, eventId: crypto.randomUUID(), currentTime: new Date().toISOString() };
}
