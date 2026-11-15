import { z } from "zod";
import type { BlockedReason, LiveStatus, LoopState, ProjectServer, TaskInfo } from "../server/types.ts";
import { STATUSES, type Status, type IsoUtcTimestamp, type TrackerClient } from "../tracker/types.ts";

export const TOOLS = {
  factory_status: tool({
    description:
      "Gives what the factory of the project does now: the state of the polling loop (running, paused, or stopped), " +
      "the count of tasks with each status, each live task with its live status, " +
      "its retries, its session, and its workspace, each blocked task with the reason, and the token totals of the sessions " +
      "since the factory process started.",
    input: {},
    run: async ({ server }) => {
      const status = factoryStatus(await server.getLoopState(), await server.listTasks());
      return { text: statusText(status), structured: status };
    },
  }),

  factory_pause: tool({
    description:
      "Pauses the factory of the project. The factory then starts no session and makes no retry. A session that runs continues to its end.",
    input: {},
    run: async ({ server }) => {
      await server.pauseProject();
      return { text: "The factory is paused. It starts no session until `factory_resume`." };
    },
  }),

  factory_resume: tool({
    description: "Resumes the factory of the project after a pause. The factory then starts a session for each `ready` task that it can claim.",
    input: {},
    run: async ({ server }) => {
      await server.resumeProject();
      return { text: "The factory runs. It starts sessions again." };
    },
  }),

  factory_create_task: tool({
    description: "Creates one task in the tracker of the project. The answer gives the id of the new task.",
    input: {
      desc: z
        .string()
        .describe("Markdown. The first line is the title. Then the goal, the acceptance criteria, and the commands that validate the work."),
      ready: z
        .boolean()
        .describe(
          "true: the task gets the status `ready`, and the factory starts it when each task of dependsOn is done. " +
            "false: the task gets the status `backlog` and stays there until a human makes it ready.",
        ),
      dependsOn: z
        .array(z.string())
        .describe("The id of each task that must be done before this one. An empty list when no such task exists."),
    },
    run: async ({ tracker }, { desc, ready, dependsOn }) => {
      const task = await tracker.createTask(desc, ready, dependsOn);
      return { text: `The new task has the id ${task.id} and the status ${task.status}.` };
    },
  }),
} satisfies Readonly<Record<string, Tool>>;

export interface Tool {
  description: string;
  input: z.ZodRawShape;
  run(deps: ToolDeps, input: never): Promise<ToolAnswer>;
}

export interface ToolDeps {
  server: ProjectServer;
  tracker: TrackerClient;
}

export interface ToolAnswer {
  text: string;
  structured?: Record<string, unknown>;
}

export type FactoryStatus = {
  loop: LoopState;
  tasks: Record<Status, number>;
  live: LiveTaskSummary[];
  blocked: (TaskName & { reason: BlockedReason })[];
  tokens: { in: number; out: number };
};

export interface LiveTaskSummary extends TaskName, Pick<TaskInfo, "session" | "workspace"> {
  status: LiveStatus;
  retries: number;
  nextAttempt?: IsoUtcTimestamp;
  error?: string;
}

export interface TaskName {
  id: string;
  title: string;
}

function tool<Shape extends z.ZodRawShape>(spec: {
  description: string;
  input: Shape;
  run: (deps: ToolDeps, input: z.infer<z.ZodObject<Shape>>) => Promise<ToolAnswer>;
}): Tool {
  return spec;
}

function factoryStatus(loop: LoopState, infos: TaskInfo[]): FactoryStatus {
  const nameOf = ({ task }: TaskInfo): TaskName => ({ id: task.id, title: (task.desc.trimStart().split("\n", 1)[0] ?? "").trimEnd() });
  const sum = (count: (info: TaskInfo) => number): number => infos.reduce((total, info) => total + count(info), 0);
  return {
    loop,
    tasks: Object.fromEntries(STATUSES.map((status) => [status, sum(({ task }) => (task.status === status ? 1 : 0))])) as Record<Status, number>,
    live: infos.flatMap((info) => (info.live === undefined ? [] : [{ ...nameOf(info), ...info.live, session: info.session, workspace: info.workspace }])),
    blocked: infos.flatMap((info) => (info.blockedReason === undefined ? [] : [{ ...nameOf(info), reason: info.blockedReason }])),
    tokens: { in: sum(({ session }) => session?.tokensIn ?? 0), out: sum(({ session }) => session?.tokensOut ?? 0) },
  };
}

function statusText(status: FactoryStatus): string {
  const liveLine = ({ id, title, status: liveStatus, retries, nextAttempt, session, workspace, error }: LiveTaskSummary): string => {
    const facts = [
      `retries ${retries}`,
      nextAttempt !== undefined && `next attempt ${nextAttempt}`,
      session !== undefined &&
        `harness ${session.harness}, model ${session.model}, turns ${session.turns}, tokens in ${session.tokensIn}, ` +
          `tokens out ${session.tokensOut}, last event ${session.lastEvent ?? "none"}`,
      workspace !== undefined && `workspace ${workspace.type} ${workspace.key}`,
      error !== undefined && `error: ${error}`,
    ];
    return `- ${id} ${title}: ${liveStatus}; ${facts.filter((fact) => fact !== false).join("; ")}`;
  };
  return [
    `Polling loop: ${status.loop}.`,
    `Tasks: ${STATUSES.map((name) => `${status.tasks[name]} ${name}`).join(", ")}.`,
    `Live tasks: ${status.live.length}`,
    ...status.live.map(liveLine),
    `Blocked tasks: ${status.blocked.length}`,
    ...status.blocked.map(({ id, title, reason }) => `- ${id} ${title}: ${reason}`),
    `Tokens: ${status.tokens.in} in, ${status.tokens.out} out.`,
  ].join("\n");
}
