import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeProject, PACKAGE_ROOT, type Project } from "../../../tests/support/project.ts";
import { editTask, readTask } from "../../../tests/support/tasks.ts";
import { Terminal } from "../../../tests/support/terminal.ts";
import { nullLogger } from "../../logger/index.ts";
import { createFileTracker } from "../../tracker/obsidian/index.ts";
import type { Status } from "../../tracker/types.ts";
import { terminalColumnsOf } from "../kit/text.ts";

const PROGRAM = join(import.meta.dir, "test-programs", "tracker-ui.tsx");
const KEY_LIMIT_MS = 10_000;

let project: Project;

afterEach(() => project.close());

test(
  "in a real terminal the board shows the task files, the keys change the screen and the task files, and q ends the program with the status 0",
  async () => {
    project = await makeProject({ name: "tracker-ui-terminal", tasks: [] });
    await _writeImageTasks(project.trackerDir);
    const terminal = await Terminal.start([process.execPath, PROGRAM, project.trackerDir, "TODO App"], {
      cols: 120,
      rows: 30,
      cwd: PACKAGE_ROOT,
      env: { TZ: "UTC" },
      artifactsDir: project.root,
    });
    project.onClose(() => terminal.close());

    await terminal.waitForText("Needs input 1", KEY_LIMIT_MS);
    const board = await terminal.text();
    writeFileSync(join(project.root, "board.txt"), `${_trimmed(board)}\n`);
    const lines = _trimmed(board).split("\n");
    expect(lines[0]).toBe("Tasks of TODO App");
    expect(lines[1]).toMatch(/^ {2}◌ Backlog 4\s+○ Ready 1\s+◐ In progress 3\s+◑ Needs input 1\s+›$/);
    expect(board).toContain("│ Summarize feedback from  │");
    expect(board).toContain("│ ⊘ Blocked by FAC-7       │");
    expect(board.match(/Updated Mar 2/g)).toHaveLength(9);
    expect(lines.at(-1)).toBe("Arrows or h j k l: move   Enter: open the task   n: new task   q: quit");

    await terminal.press("l");
    await terminal.waitForText("┃ FAC-8", KEY_LIMIT_MS);
    await terminal.press("Enter");
    await terminal.waitForText("Depends on  FAC-7 (In progress)", KEY_LIMIT_MS);
    const task = await terminal.text();
    expect(task).toContain("  Status      ○ Ready");
    expect(task).toContain("Upgrade to latest React version");
    expect(task).toContain("Updates (1)");
    expect(task).toContain("  Mar 2 12:00:00");

    await terminal.press("s");
    await terminal.waitForText("Status of FAC-8", KEY_LIMIT_MS);
    await terminal.press("j", "Down");
    await terminal.waitForText("> ◐ In progress", KEY_LIMIT_MS);
    await terminal.press("Enter");
    await terminal.waitForText("Status      ◐ In progress", KEY_LIMIT_MS);
    expect(readTask(project, "FAC-8").frontMatter.status).toBe("inProgress");

    await terminal.press("c");
    await terminal.waitForText("New update of FAC-8", KEY_LIMIT_MS);
    await _type(terminal, "A quick check passed.");
    await terminal.waitForText("A quick check passed.", KEY_LIMIT_MS);
    await terminal.press("Enter");
    await terminal.waitForText("Updates (2)", KEY_LIMIT_MS);
    expect(readTask(project, "FAC-8").body).toEndWith("\n\nA quick check passed.\n");

    await terminal.press("Escape");
    await terminal.waitForText("In progress 4", KEY_LIMIT_MS);
    expect(await terminal.text()).toContain("Ready 0");

    await terminal.press("n");
    await terminal.waitForText("New task", KEY_LIMIT_MS);
    await _type(terminal, "Print the list");
    await terminal.waitForText("Print the list", KEY_LIMIT_MS);
    await terminal.press("Control+s");
    await terminal.waitForText("Backlog 5", KEY_LIMIT_MS);
    const created = readTask(project, "FAC-10");
    expect(created.frontMatter).toMatchObject({ id: "FAC-10", status: "backlog", dependsOn: [] });
    expect(created.body).toBe("Print the list\n");

    editTask(project, "FAC-5", (text) => text.replace("status: needsInput", "status: cancelled"));
    await terminal.waitForText("Needs input 0", 2000);

    editTask(project, "FAC-2", (text) => text.replace("Mobile-friendly layout", "Mobile \u001b[2J\u001b[Hlayout"));
    await terminal.waitForText("Mobile [2J[Hlayout", KEY_LIMIT_MS);
    expect(await terminal.text()).toContain("Tasks of TODO App");

    await terminal.resize(80, 24);
    await terminal.waitForText("◐ In progress 4          ›", KEY_LIMIT_MS);
    const narrow = _trimmed(await terminal.text()).split("\n");
    expect(narrow[1]).toMatch(/^ {2}◌ Backlog 5\s+○ Ready 0\s+◐ In progress 4\s+›$/);
    for (const line of narrow) expect(terminalColumnsOf(line)).toBeLessThanOrEqual(80);
    await terminal.press("l", "l", "l");
    await terminal.waitForText("✕ Cancelled 1", KEY_LIMIT_MS);

    await terminal.press("q");
    expect(await terminal.waitForExit(KEY_LIMIT_MS)).toBe(0);
    project.pass();
  },
  120_000,
);

async function _writeImageTasks(dir: string): Promise<void> {
  const tracker = createFileTracker({ dir, idPrefix: "FAC" }, nullLogger);
  const tasks: [title: string, status: Status, dependsOn: string[]][] = [
    ["Dark theme", "inProgress", []],
    ["Mobile-friendly layout", "backlog", []],
    ["Agents SDK support", "inProgress", []],
    ["Add due date", "backlog", []],
    ["Archive instead of deleting by default", "needsInput", []],
    ["Repeated tasks", "backlog", []],
    ["Move to Vite", "inProgress", ["FAC-3"]],
    ["Upgrade to latest React version", "ready", ["FAC-7"]],
    ["Summarize feedback from Slack", "backlog", []],
  ];
  for (const [index, [title, status, dependsOn]] of tasks.entries()) {
    const task = await tracker.createTask(`${title}\n\nThe tasks of the app need this change.\n`, status !== "backlog", dependsOn);
    const update = { id: `u-${index + 1}`, created: "2026-03-02T12:00:00.000Z", comment: `The status is ${status}.` };
    await tracker.updateTask(task.id, status, [update]);
  }
}

async function _type(terminal: Terminal, text: string): Promise<void> {
  await terminal.press(...[...text].map((character) => (character === " " ? "Space" : character)));
}

function _trimmed(screen: string): string {
  return screen
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trimEnd();
}
