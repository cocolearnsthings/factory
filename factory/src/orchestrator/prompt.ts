import type { Prompt } from "../agent-runner/types.ts";
import type { Task } from "../tracker/types.ts";

/** `own` is the branch of the workspace of the session. `base` is `workspace.baseBranch`. */
export interface Branches {
  own: string;
  base: string;
}

export function taskPrompt(task: Task, branches: Branches): Prompt {
  const sections = [`# Task ${task.id}`, task.desc.trim(), branchSection(branches)];
  if (task.updates.length > 0) {
    sections.push(
      "## Updates of the task\n\nRead each update before you start the work. The oldest update is first.",
      ...task.updates.map((update) => `### Update ${update.id}, ${update.created}\n\n${update.comment.trim()}`),
    );
  }
  return { text: `${sections.join("\n\n")}\n` };
}

export function scheduledJobPrompt(name: string, branches: Branches): Prompt {
  return { text: `Run the scheduled job "${name}".\n\n${branchSection(branches)}\n` };
}

function branchSection({ own, base }: Branches): string {
  return (
    "## Branches\n\n" +
    `Your branch is \`${own}\`. It is the current branch of the working directory. ` +
    `The base branch is \`${base}\`. Your branch started from the base branch on the remote \`origin\`. ` +
    "A merge of your work goes into the base branch on `origin`."
  );
}
