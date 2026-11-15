import { expect, test } from "bun:test";
import type { Task } from "../tracker/types.ts";
import { scheduledJobPrompt, taskPrompt } from "./prompt.ts";

test("the prompt has the task id, the description, the branch of the workspace, the base branch, and each update with the oldest first", () => {
  const task = _makeTask({
    updates: [
      { id: "u-5a01c3e2", created: "2026-12-01T09:14:00.000Z", comment: "Question: must `--upper` also change the farewell text?" },
      { id: "u-9b7d04f1", created: "2026-12-01T09:40:00.000Z", comment: "No. Change only the greeting.\n" },
    ],
  });

  expect(taskPrompt(task, BRANCHES).text).toBe(
    [
      "# Task FAC-5",
      "",
      "Print the greeting in upper case",
      "",
      "`sh greet.sh --upper` must print `HELLO`.",
      "",
      "## Branches",
      "",
      "Your branch is `factory/FAC-5`. It is the current branch of the working directory. The base branch is `release-2`. Your branch started from the base branch on the remote `origin`. A merge of your work goes into the base branch on `origin`.",
      "",
      "## Updates of the task",
      "",
      "Read each update before you start the work. The oldest update is first.",
      "",
      "### Update u-5a01c3e2, 2026-12-01T09:14:00.000Z",
      "",
      "Question: must `--upper` also change the farewell text?",
      "",
      "### Update u-9b7d04f1, 2026-12-01T09:40:00.000Z",
      "",
      "No. Change only the greeting.",
      "",
    ].join("\n"),
  );
});

test("the prompt of a task with no update has no update section", () => {
  const text = taskPrompt(_makeTask({ updates: [] }), BRANCHES).text;

  expect(text).toStartWith("# Task FAC-5\n\nPrint the greeting in upper case\n\n`sh greet.sh --upper` must print `HELLO`.\n\n## Branches\n\n");
  expect(text).toEndWith("on `origin`.\n");
  expect(text).not.toContain("Updates of the task");
});

test("the prompt of a scheduled job has the name of the job, the branch of the workspace, and the base branch", () => {
  const text = scheduledJobPrompt("nightly", { own: "factory/schedule-nightly", base: "release-2" }).text;

  expect(text).toStartWith('Run the scheduled job "nightly".\n\n## Branches\n\n');
  expect(text).toContain("Your branch is `factory/schedule-nightly`.");
  expect(text).toContain("The base branch is `release-2`.");
});

const BRANCHES = { own: "factory/FAC-5", base: "release-2" };

function _makeTask(fields: Pick<Task, "updates">): Task {
  return {
    id: "FAC-5",
    desc: "Print the greeting in upper case\n\n`sh greet.sh --upper` must print `HELLO`.\n",
    status: "inProgress",
    owner: { ownerName: "demo" },
    dependsOn: [],
    ...fields,
  };
}
