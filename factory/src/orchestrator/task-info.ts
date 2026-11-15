import { LEAD_AGENT, type LifecycleEvent, type Workspace } from "../agent-runner/types.ts";
import type { Task } from "../tracker/types.ts";
import type { BlockedReason, LiveTask, TaskInfo } from "./types.ts";

export function taskInfos(tasks: readonly Task[], view: LiveView): TaskInfo[] {
  const unique = new Map(tasks.map((task) => [task.id, task]));
  return [...unique.values()].map((task) => {
    const live = view.liveTasks.get(task.id);
    const blockedAtLastPass = view.blocked.get(task.id);
    const mayStillBeBlocked = task.status === "ready" || live !== undefined;
    const session = view.sessions.get(task.id);
    const workspace = view.workspaces.get(task.id);
    return {
      task,
      ...(live && {
        live: {
          status: live.status,
          retries: live.retries,
          ...(live.nextAttempt !== undefined && { nextAttempt: live.nextAttempt }),
          ...(live.error !== undefined && { error: live.error }),
        },
      }),
      ...(blockedAtLastPass && mayStillBeBlocked && { blockedReason: blockedAtLastPass }),
      ...(session && { session }),
      ...(workspace && { workspace: { type: workspace.type, key: workspace.key } }),
    };
  });
}

export interface LiveView {
  liveTasks: ReadonlyMap<string, LiveTask>;
  blocked: ReadonlyMap<string, BlockedReason>;
  sessions: ReadonlyMap<string, SessionInfo>;
  workspaces: ReadonlyMap<string, Workspace>;
}

export type SessionInfo = NonNullable<TaskInfo["session"]>;

export function withNewSession(
  earlier: SessionInfo | undefined,
  session: Pick<SessionInfo, "sessionId" | "harness" | "model">,
): SessionInfo {
  const { turns, tokensIn, tokensOut } = earlier ?? { turns: 0, tokensIn: 0, tokensOut: 0 };
  return { ...session, turns, tokensIn, tokensOut, lastEvent: null };
}

export function withEvent(session: SessionInfo, event: LifecycleEvent): SessionInfo {
  const after = { ...session, lastEvent: event.type };
  if (event.type === "agentStarted" && event.agent === LEAD_AGENT) after.model = event.model;
  if (event.type === "turnCompleted") {
    after.turns += 1;
    after.tokensIn += event.tokensIn;
    after.tokensOut += event.tokensOut;
  }
  return after;
}
