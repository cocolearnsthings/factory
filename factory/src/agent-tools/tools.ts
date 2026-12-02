import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { version } from "../../package.json";
import type { RequestedStatus, TrackerToolSession } from "../agent-runner/types.ts";
import type { Logger } from "../logger/types.ts";
import { newTaskUpdate, readTaskThroughUpdateWithNoChange, type Status, type Task, type TrackerClient, TrackerError } from "../tracker/types.ts";

export const TRACKER_TOOL_SERVER_NAME = "tracker";

export const LIMITS = {
  descriptionOrCommentChars: 100_000,
  taskIdChars: 300,
  dependsOnEntries: 50,
  httpBodyBytes: 1024 * 1024,
} as const;

export function trackerTools(
  session: TrackerToolSession,
  tracker: TrackerClient,
  recordStatusOfOwnTaskForSessionEnd: (taskId: string, status: RequestedStatus) => void,
  logger: Logger,
): McpServer {
  const server = new McpServer({ name: TRACKER_TOOL_SERVER_NAME, version });
  const ownTask = "task" in session ? session.task : null;

  server.registerTool(
    "create_task",
    {
      description:
        "Create a new task in the tracker of the project, for example one part of a plan, " +
        "or work that you found and that is outside your task. The answer gives the id of the new task.",
      inputSchema: {
        desc: z
          .string()
          .min(1)
          .max(LIMITS.descriptionOrCommentChars)
          .describe("Markdown. The first line is the title. Then the goal, the acceptance criteria, and the commands that validate the work."),
        ready: z
          .boolean()
          .describe("true: an agent starts the task when each task of dependsOn is done. false: the task stays in the backlog until a human makes it ready."),
        dependsOn: z
          .array(taskIdLine())
          .max(LIMITS.dependsOnEntries)
          .describe("The id of each task that must be done before this one. An empty list when no such task exists."),
      },
    },
    ({ desc, ready, dependsOn }) =>
      answer("create_task", session, logger, async () => {
        const task = await tracker.createTask(desc, ready, dependsOn);
        return `The new task has the id ${task.id} and the status ${task.status}.`;
      }),
  );

  server.registerTool(
    "update_task",
    {
      description:
        ownTask === null
          ? "Write to the task with the id `id`. `comment` adds one note to the task now. `status` gives the task that status now. " +
            `The status can be ${STATUSES_OF_A_DIFFERENT_TASK.join(", ")}. Give \`status\`, \`comment\`, or both.`
          : "Write to a task. With no `id`, the task is your own task. " +
            "`comment` adds one note to the task now: a plan, a progress note, the result of the work, or a question to a human. " +
            "`status` of your own task is `needsInput` when a human must answer before the work can continue, or `done` when the task is complete. " +
            "Your own task gets that status when your session ends. With no `status`, it gets `done` when your session ends. " +
            `\`status\` of a different task can be ${STATUSES_OF_A_DIFFERENT_TASK.join(", ")}, and that task gets it now. ` +
            "Give `status`, `comment`, or both.",
      inputSchema: {
        id: taskIdLine()
          .optional()
          .describe(ownTask === null ? "The id of the task." : "The id of the task. With no id, the task is your own task."),
        status: z
          .enum(STATUSES_OF_A_DIFFERENT_TASK, {
            error: (issue) => `the value ${JSON.stringify(issue.input)} is not permitted (permitted: ${STATUSES_OF_A_DIFFERENT_TASK.join(", ")})`,
          })
          .optional(),
        comment: z.string().min(1).max(LIMITS.descriptionOrCommentChars).optional().describe("Markdown."),
      },
    },
    ({ id, status, comment }) =>
      answer("update_task", session, logger, async () => {
        if (status === undefined && comment === undefined) {
          throw new TrackerError("invalid", "the call has no `status` and no `comment`; give one of the two arguments, or both");
        }
        const taskId = id ?? ownTask;
        if (taskId === null) throw new TrackerError("invalid", "the session of a scheduled job has no task of its own; give the `id` of the task");
        const updates = comment === undefined ? undefined : [newTaskUpdate(comment)];

        if (taskId !== ownTask) {
          await tracker.updateTask(taskId, status, updates);
          const changes = [status === undefined ? [] : [`the status ${status}`], comment === undefined ? [] : ["the new comment"]].flat();
          return `The task ${taskId} has ${changes.join(" and ")}.`;
        }

        if (status !== undefined) {
          if (!isStatusOfOwnTask(status)) {
            throw new TrackerError(
              "invalid",
              `the status '${status}' is not permitted for your own task ${taskId} (permitted: ${STATUSES_OF_OWN_TASK.join(", ")}); ` +
                "the task driver writes the status of your own task when your session ends",
            );
          }
          refuseStatusWhenAHumanMovedTheTask(await readTaskThroughUpdateWithNoChange(tracker, taskId));
        }
        if (updates !== undefined) await tracker.updateTask(taskId, undefined, updates);
        if (status === undefined) return `The task ${taskId} has the new comment.`;
        recordStatusOfOwnTaskForSessionEnd(taskId, status);
        return `The task ${taskId} gets the status ${status} when your session ends${comment === undefined ? "" : ", and it has the new comment"}.`;
      }),
  );

  return server;
}

export function nameOf(session: TrackerToolSession): string {
  return "task" in session ? `the task ${session.task}` : `the scheduled job '${session.scheduledJob}'`;
}

const STATUSES_OF_OWN_TASK = ["needsInput", "done"] as const satisfies readonly RequestedStatus[];

// `inProgress` is absent: only the claim of the task driver gives a task that status, together with its owner.
const STATUSES_OF_A_DIFFERENT_TASK = ["backlog", "ready", "needsInput", "done", "cancelled"] as const satisfies readonly Status[];

function isStatusOfOwnTask(status: Status): status is RequestedStatus {
  return (STATUSES_OF_OWN_TASK as readonly Status[]).includes(status);
}

function refuseStatusWhenAHumanMovedTheTask(task: Task): void {
  if (task.status === "inProgress") return;
  throw new TrackerError("invalid", `the task ${task.id} has the status '${task.status}'; an agent can change the status of a task only from 'inProgress'`);
}

async function answer(tool: string, session: TrackerToolSession, logger: Logger, run: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: await run() }] };
  } catch (error) {
    if (error instanceof TrackerError) return toolError(`${error.kind}: ${error.message}`);
    // Do NOT rethrow: the MCP SDK gives the message of a thrown error to the agent, and the message can hold a path
    // of the machine.
    logger.emit("tools.call.failed", {
      tool,
      task: "task" in session ? session.task : null,
      job: "scheduledJob" in session ? session.scheduledJob : null,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
    return toolError("internal: the factory process could not execute the tool; its log has the cause");
  }
}

function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function taskIdLine() {
  const c0OrC1Control = "\\x00-\\x1f\\x7f-\\x9f";
  const unicodeLineBreak = "\\u2028\\u2029";
  const unicodeDirectionControl = "\\u202a-\\u202e\\u2066-\\u2069";
  const notPlainTextOfOneLine = new RegExp(`[${c0OrC1Control}${unicodeLineBreak}${unicodeDirectionControl}]`);
  return z
    .string()
    .min(1)
    .max(LIMITS.taskIdChars)
    .refine((value) => !notPlainTextOfOneLine.test(value), "the value must be one line with no control character and no direction control character");
}
