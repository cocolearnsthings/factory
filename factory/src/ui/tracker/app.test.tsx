import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeProject, type Project } from "../../../tests/support/project.ts";
import { openScreen, type Screen } from "../../../tests/support/screen.tsx";
import { editTask, readTask, writeTask } from "../../../tests/support/tasks.ts";
import { until } from "../../../tests/support/wait.ts";
import { nullLogger } from "../../logger/index.ts";
import { createFileTracker } from "../../tracker/obsidian/index.ts";
import { terminalColumnsOf } from "../kit/text.ts";
import { App } from "./app.tsx";

const FIXTURES = ["FAC-1", "FAC-2", "FAC-3", "FAC-4", "FAC-5"] as const;
const KEY_LIMIT_MS = 5000;

setDefaultTimeout(60_000);

let project: Project;
let view: View | null = null;

afterEach(async () => {
  await view?.close();
  view = null;
  await project.close();
});

describe("the board", () => {
  test("the board shows six columns in the status order, each with its count", async () => {
    project = await makeProject({ name: "tracker-ui-columns", tasks: FIXTURES });
    _setStatus("FAC-1", "done");
    _setStatus("FAC-4", "backlog");
    _setStatus("FAC-5", "needsInput");
    view = await _open(200, 40);

    const frame = await view.shows("the six columns", (text) => text.includes("Ready 2"));

    expect(_lineWith(frame, "Backlog")).toMatch(/^◌ Backlog 1\s+○ Ready 2\s+◐ In progress 0\s+◑ Needs input 1\s+✓ Done 1\s+✕ Cancelled 0$/);
    project.pass();
  });

  test("a card shows the id, the first line of the description, and the date of the last update", async () => {
    project = await makeProject({ name: "tracker-ui-card", tasks: FIXTURES });
    view = await _open(240, 40);

    const frame = await view.shows("the five cards", (text) => text.includes("FAC-5"));

    expect(_card(frame, "FAC-5")).toEqual(["FAC-5", "Print the greeting in upper case", `Updated ${_localDay("2026-12-01T09:40:00.000Z")}`]);
    expect(_card(frame, "FAC-1")).toEqual(["FAC-1", "Create hello.txt"]);
    project.pass();
  });

  test("a task with a dependsOn task that is not done shows the marker, and loses it after that task is done", async () => {
    project = await makeProject({ name: "tracker-ui-marker", tasks: FIXTURES });
    view = await _open(200, 40);

    const blocked = await view.shows("the five cards", (text) => text.includes("FAC-5"));
    expect(_card(blocked, "FAC-2")).toEqual(["FAC-2", "Add a farewell option to the", "greeting script", "⊘ Blocked by FAC-1"]);
    expect(blocked.match(/Blocked by/g)).toHaveLength(1);

    _setStatus("FAC-1", "done");

    const free = await view.shows("FAC-1 in the column Done", (text) => text.includes("Done 1"));
    expect(_card(free, "FAC-2")).toEqual(["FAC-2", "Add a farewell option to the", "greeting script"]);
    project.pass();
  });

  test.each([
    ["done", "Done 1"],
    ["cancelled", "Cancelled 1"],
  ])("a task with the status %s shows no marker, also when its dependsOn task is not done", async (status, column) => {
    project = await makeProject({ name: `tracker-ui-marker-${status}`, tasks: FIXTURES });
    view = await _open(200, 40);
    await view.shows("the five cards", (text) => text.includes("FAC-5"));

    _setStatus("FAC-2", status);

    const frame = await view.shows(`FAC-2 in the column of ${status}`, (text) => text.includes(column));
    expect(_card(frame, "FAC-2")).toEqual(["FAC-2", "Add a farewell option to the", "greeting script"]);
    expect(frame).not.toContain("Blocked by");
    project.pass();
  });

  test("a task file that an editor changes shows on the board in 2 seconds", async () => {
    project = await makeProject({ name: "tracker-ui-editor", tasks: FIXTURES });
    view = await _open(200, 40);
    await view.shows("the five cards", (text) => text.includes("FAC-5"));

    editTask(project, "FAC-3", (text) => text.replace("Add a usage line to the README", "Describe the options in the README"));
    writeTask(project, "FAC-8", "---\nid: FAC-8\nstatus: cancelled\n---\nDelete the old script\n");

    const frame = await view.shows("the new title and the new task", (text) => text.includes("Describe the options") && text.includes("FAC-8"), 2000);
    expect(_card(frame, "FAC-3")).toEqual(["FAC-3", "Describe the options in the", "README"]);
    expect(_card(frame, "FAC-8")).toEqual(["FAC-8", "Delete the old script"]);
    expect(_lineWith(frame, "Backlog")).toContain("Cancelled 1");
    project.pass();
  });

  test("a control character in a description does not reach the screen", async () => {
    project = await makeProject({ name: "tracker-ui-control", tasks: ["FAC-1"] });
    const text = [
      "---\nid: FAC-2\nstatus: ready\nowner: \"ali\\u001b[5mce\"\n---",
      "Paint \u001b[31mred\u0007 and\tclear \u001b[2J\u001b[Hthe screen \u202Enow",
      "",
      "The body has a bell \u0007 and a colour \u001b[32mgreen\u001b[0m.",
      "",
      "## Updates",
      "",
      "### 2026-12-01T09:14:00.000Z u-1",
      "",
      "An update with \u001b[1;1Ha cursor move.",
      "",
    ].join("\n");
    writeTask(project, "FAC-2", text);
    view = await _open(120, 40);

    const board = await view.shows("the card of FAC-2", (frame) => frame.includes("FAC-2"));
    expect(_card(board, "FAC-2").slice(0, 3)).toEqual(["FAC-2", "Paint [31mred and clear", "[2J[Hthe screen now"]);
    expect(board).not.toMatch(CONTROL_CHARACTERS);

    view.keys.pressKey("l");
    view.keys.pressKey("j");
    view.keys.pressEnter();
    const task = await view.shows("the task view of FAC-2", (frame) => frame.includes("Updates (1)"));
    expect(task).toContain("Owner       ali[5mce");
    expect(task).toContain("The body has a bell  and a colour [32mgreen[0m.");
    expect(task).toContain("An update with [1;1Ha cursor move.");
    expect(task).not.toMatch(CONTROL_CHARACTERS);
    project.pass();
  });

  test.each([80, 200])("at %i columns the board draws with no line wider than the terminal", async (width) => {
    project = await makeProject({ name: `tracker-ui-width-${width}`, tasks: FIXTURES });
    _setStatus("FAC-4", "backlog");
    _setStatus("FAC-3", "inProgress");
    view = await _open(width, 24);

    const frame = await view.shows("the cards", (text) => text.includes("FAC-1"));

    for (const line of frame.split("\n")) expect(terminalColumnsOf(line)).toBeLessThanOrEqual(width);
    const tops = frame.split("\n").filter((line) => /[╭┏]/.test(line));
    expect(tops.length).toBeGreaterThan(0);
    for (const line of tops) expect(line.match(/[╭┏]/g)?.length).toBe(line.match(/[╮┓]/g)?.length);
    expect(frame.split("\n").at(-1)).toBe("Arrows or h j k l: move   Enter: open the task   n: new task   q: quit");
    project.pass();
  });

  test("a narrow terminal shows the columns that fit, and the cursor brings the other columns to the screen", async () => {
    project = await makeProject({ name: "tracker-ui-sideways", tasks: FIXTURES });
    view = await _open(80, 24);

    const left = await view.shows("the cards", (text) => text.includes("FAC-1"));
    expect(_lineWith(left, "Backlog")).toMatch(/^ {2}◌ Backlog 0\s+○ Ready 5\s+◐ In progress 0\s+›$/);

    for (const key of ["l", "l", "right"]) view.keys.pressKey(key === "right" ? "ARROW_RIGHT" : key);
    const right = await view.shows("the last three columns", (text) => text.includes("Cancelled"));
    expect(_lineWith(right, "Cancelled")).toMatch(/^‹ ◑ Needs input 0\s+✓ Done 0\s+✕ Cancelled 0$/);

    for (const key of ["h", "left"]) view.keys.pressKey(key === "left" ? "ARROW_LEFT" : key);
    const back = await view.shows("the first three columns", (text) => text.includes("Backlog"));
    expect(_cursorCard(back)).toBe("FAC-1");
    project.pass();
  });

  test("a column with more cards than the terminal has lines keeps the card of the cursor on the screen", async () => {
    project = await makeProject({ name: "tracker-ui-rows", tasks: FIXTURES });
    view = await _open(120, 14);
    const top = await view.shows("the cards", (text) => text.includes("FAC-1"));
    expect(top).toContain("↓ 3 more");
    expect(top).not.toContain("FAC-5");

    view.keys.pressKey("l");
    for (const key of ["j", "j", "j", "ARROW_DOWN", "j"]) view.keys.pressKey(key);

    const bottom = await view.shows("the card of FAC-5 with the cursor", (text) => _cursorCard(text) === "FAC-5");
    expect(bottom).toMatch(/↑ \d more/);
    for (const key of ["k", "ARROW_UP", "k", "k"]) view.keys.pressKey(key);
    await view.shows("the card of FAC-1 with the cursor", (text) => _cursorCard(text) === "FAC-1");
    project.pass();
  });
});

describe("the task view", () => {
  test("enter on a card opens the task view with each field and each update", async () => {
    project = await makeProject({ name: "tracker-ui-task", tasks: FIXTURES });
    editTask(project, "FAC-5", (text) => text.replace("owner:", "owner: demo").replace("dependsOn: []", "dependsOn: [FAC-1, FAC-77]"));
    view = await _open(120, 40);
    await view.shows("the cards", (text) => text.includes("FAC-5"));

    view.keys.pressKey("l");
    for (let moves = 0; moves < 4; moves++) view.keys.pressKey("j");
    view.keys.pressEnter();

    const frame = await view.shows("the task view of FAC-5", (text) => text.includes("Updates (2)"));
    const lines = frame.split("\n");
    expect(lines.slice(1, 5)).toEqual([
      "FAC-5",
      "  Status      ○ Ready",
      "  Owner       demo",
      "  Depends on  FAC-1 (Ready), FAC-77 (no task has this id)",
    ]);
    expect(frame).toContain("Print the greeting in upper case");
    expect(frame).toContain("sh greet.sh --upper must print HELLO.");
    expect(frame).toContain("Acceptance criteria");
    expect(frame).not.toContain("## Acceptance criteria");
    expect(lines.slice(lines.indexOf("Updates (2)"), lines.indexOf("Updates (2)") + 5)).toEqual([
      "Updates (2)",
      `  ${_localDay("2026-12-01T09:14:00.000Z")} ${_localClock("2026-12-01T09:14:00.000Z")}`,
      "      Question: must `--upper` also change the farewell text?",
      `  ${_localDay("2026-12-01T09:40:00.000Z")} ${_localClock("2026-12-01T09:40:00.000Z")}`,
      "      No. Change only the greeting.",
    ]);
    project.pass();
  });

  test("a status change in the task view is in the task file, and the card is in the new column after esc", async () => {
    project = await makeProject({ name: "tracker-ui-status", tasks: FIXTURES });
    view = await _open(200, 40);
    await _openTask(view, "FAC-1");

    view.keys.pressKey("s");
    const list = await view.shows("the list of the statuses", (text) => text.includes("Status of FAC-1"));
    expect(list.split("\n").slice(1, 8)).toEqual([
      "Status of FAC-1",
      "> ◌ Backlog",
      "  ○ Ready  (the status now)",
      "  ◐ In progress",
      "  ◑ Needs input",
      "  ✓ Done",
      "  ✕ Cancelled",
    ]);
    view.keys.pressKey("j");
    view.keys.pressArrow("down");
    view.keys.pressKey("j");
    view.keys.pressKey("k");
    view.keys.pressEnter();

    await view.shows("the task view with the new status", (text) => text.includes("  Status      ◐ In progress"));
    expect(readTask(project, "FAC-1").frontMatter.status).toBe("inProgress");

    view.keys.pressEscape();
    const board = await view.shows("the board", (text) => text.includes("Backlog"));
    const header = _lineWith(board, "Backlog");
    expect(header).toContain("Ready 4");
    expect(header).toContain("In progress 1");
    const cardColumn = _lineWith(board, "FAC-1 ").indexOf("FAC-1");
    expect(cardColumn).toBeGreaterThanOrEqual(header.indexOf("In progress"));
    expect(cardColumn).toBeLessThan(header.indexOf("Needs input"));
    project.pass();
  });

  test("a new update in the task view is in the task file", async () => {
    project = await makeProject({ name: "tracker-ui-update", tasks: FIXTURES });
    view = await _open(120, 40);
    await _openTask(view, "FAC-1");

    view.keys.pressKey("c");
    await view.shows("the field of the update", (text) => text.includes("New update of FAC-1"));
    await view.keys.typeText("The file ends with a new line. q is a letter.");
    view.keys.pressEnter();

    const frame = await view.shows("the task view with the update", (text) => text.includes("Updates (1)"));
    expect(frame).toContain("      The file ends with a new line. q is a letter.");
    expect(view.quits).toBe(0);
    expect(readTask(project, "FAC-1").body).toMatch(/\n## Updates\n\n### \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z u-[0-9a-f]{8}\n\nThe file ends with a new line\. q is a letter\.\n$/);
    project.pass();
  });

  test("j and k scroll a task that is longer than the terminal, and a new update is on the screen", async () => {
    project = await makeProject({ name: "tracker-ui-scroll", tasks: FIXTURES });
    view = await _open(80, 14);
    const top = await _openTask(view, "FAC-5");
    expect(top).toContain("Print the greeting in upper case");
    expect(top).not.toContain("No. Change only the greeting.");

    for (let moves = 0; moves < 20; moves++) view.keys.pressKey(moves % 2 === 0 ? "j" : "ARROW_DOWN");
    const end = await view.shows("the last update", (text) => text.includes("No. Change only the greeting."));
    expect(end).not.toContain("Print the greeting in upper case");
    expect(end.split("\n").slice(1, 3)).toEqual(["FAC-5", "  Status      ○ Ready"]);

    for (let moves = 0; moves < 20; moves++) view.keys.pressKey(moves % 2 === 0 ? "k" : "ARROW_UP");
    await view.shows("the first line of the description", (text) => text.includes("Print the greeting in upper case"));

    view.keys.pressKey("c");
    await view.shows("the field of the update", (text) => text.includes("New update of FAC-5"));
    await view.keys.typeText("Upper case only.");
    view.keys.pressEnter();
    await view.shows("the new update", (text) => text.includes("Updates (3)") && text.includes("      Upper case only."));
    project.pass();
  });

  test("a task file that an editor deletes leaves the task view with a message, and esc goes back to the board", async () => {
    project = await makeProject({ name: "tracker-ui-deleted", tasks: FIXTURES });
    view = await _open(120, 40);
    await _openTask(view, "FAC-3");

    rmSync(join(project.trackerDir, "FAC-3.md"));

    await view.shows("the message", (text) => text.includes("The tracker has no task FAC-3. Press Esc."), 3000);
    view.keys.pressEscape();
    const board = await view.shows("the board", (text) => text.includes("Ready 4"));
    expect(board).not.toContain("FAC-3");
    project.pass();
  });

  test("an update with no text is not in the task file, and the bottom line says why", async () => {
    project = await makeProject({ name: "tracker-ui-empty-update", tasks: FIXTURES });
    view = await _open(120, 40);
    await _openTask(view, "FAC-1");
    const before = readTask(project, "FAC-1").text;

    view.keys.pressKey("c");
    await view.shows("the field of the update", (text) => text.includes("New update of FAC-1"));
    view.keys.pressEnter();

    const frame = await view.shows("the message", (text) => text.includes("no text"));
    expect(frame.split("\n").at(-1)).toBe("The update has no text. Write the text, then press Enter.");
    expect(frame).toContain("New update of FAC-1");
    expect(readTask(project, "FAC-1").text).toBe(before);
    project.pass();
  });
});

describe("the create form", () => {
  test("the create form with ready off makes a backlog task file, and with ready on a ready one, with the dependsOn list", async () => {
    project = await makeProject({ name: "tracker-ui-create", tasks: FIXTURES });
    view = await _open(200, 40);
    await view.shows("the cards", (text) => text.includes("FAC-5"));

    view.keys.pressKey("n");
    await view.shows("the form", (text) => text.includes("[ ] off: the new task is in Backlog"));
    await view.keys.typeText("Write the changelog");
    view.keys.pressKey("s", { ctrl: true });

    const first = await view.shows("the board with the new task", (text) => text.includes("Backlog 1"));
    expect(_card(first, "FAC-6")).toEqual(["FAC-6", "Write the changelog"]);
    const backlog = readTask(project, "FAC-6");
    expect(backlog.frontMatter).toMatchObject({ id: "FAC-6", status: "backlog", dependsOn: [] });
    expect(backlog.body).toBe("Write the changelog\n");

    view.keys.pressKey("n");
    await view.shows("the form", (text) => text.includes("New task"));
    await view.keys.typeText("Publish the changelog");
    view.keys.pressEnter();
    view.keys.pressEnter();
    await view.keys.typeText("Copy it to the release page.");
    view.keys.pressTab();
    await view.shows("the cursor on the switch", (text) => text.includes("> Ready"));
    await view.keys.typeText(" ");
    view.keys.pressTab();
    await view.shows("the cursor on the ids", (text) => text.includes("> Depends on"));
    await view.keys.typeText("FAC-1, FAC-6");
    const form = await view.shows("the form with each field", (text) => text.includes("FAC-1, FAC-6"));
    expect(form).toContain("  Ready        [x] on: the new task is Ready");
    view.keys.pressKey("s", { ctrl: true });

    const second = await view.shows("the board with the second task", (text) => text.includes("Ready 6"));
    expect(_card(second, "FAC-7")).toEqual(["FAC-7", "Publish the changelog", "⊘ Blocked by FAC-1, FAC-6"]);
    const ready = readTask(project, "FAC-7");
    expect(ready.frontMatter).toMatchObject({ id: "FAC-7", status: "ready", dependsOn: ["FAC-1", "FAC-6"] });
    expect(ready.body).toBe("Publish the changelog\n\nCopy it to the release page.\n");
    project.pass();
  });

  test("a form that the tracker refuses stays, makes no task file, and the bottom line has the message", async () => {
    project = await makeProject({ name: "tracker-ui-refused", tasks: FIXTURES });
    view = await _open(120, 40);
    await view.shows("the cards", (text) => text.includes("FAC-5"));

    view.keys.pressKey("n");
    await view.shows("the form", (text) => text.includes("New task"));
    view.keys.pressKey("s", { ctrl: true });
    const empty = await view.shows("the message of the tracker", (text) => text.includes("Cannot create the task"));
    expect(empty.split("\n").at(-1)).toBe("Cannot create the task, field 'desc': the text is empty. Its first line is the title of the task.");

    await view.keys.typeText("Write the changelog");
    view.keys.pressTab();
    view.keys.pressTab();
    await view.shows("the cursor on the ids", (text) => text.includes("> Depends on"));
    await view.keys.typeText("FAC-1 FAC-99");
    await view.shows("the ids", (text) => text.includes("FAC-1 FAC-99"));
    view.keys.pressKey("s", { ctrl: true });
    const unknown = await view.shows("the message about the id", (text) => text.includes("FAC-99'"));
    expect(unknown.split("\n").at(-1)).toBe("No task has the id 'FAC-99'. The task ids are: FAC-1, FAC-2, FAC-3, FAC-4, FAC-5.");
    expect(unknown).toContain("New task");
    expect(existsSync(join(project.trackerDir, "FAC-6.md"))).toBe(false);

    view.keys.pressEscape();
    const board = await view.shows("the board", (text) => text.includes("Backlog 0"));
    expect(board.split("\n").at(-1)).toStartWith("Arrows or h j k l: move");
    project.pass();
  });
});

describe("the screen", () => {
  test("an error of a read shows in the bottom line with its message, the tasks stay, and the keys come back after a good read", async () => {
    project = await makeProject({ name: "tracker-ui-read-error", tasks: FIXTURES });
    view = await _open(120, 40);
    await view.shows("the cards", (text) => text.includes("FAC-5"));
    const away = `${project.trackerDir}-away`;

    renameSync(project.trackerDir, away);
    const failed = await view.shows("the message of the tracker", (text) => text.includes("Cannot read the task directory"), 3000);
    renameSync(away, project.trackerDir);

    expect(failed).toContain(`Cannot read the task directory '${project.trackerDir}'`);
    expect(failed).toContain("FAC-5");
    expect(view.quits).toBe(0);
    const good = await view.shows("the key line", (text) => text.includes("q: quit"), 3000);
    expect(good).not.toContain("Cannot read");
    project.pass();
  });

  test("q ends the UI from the board, from the task view, and from the list of the statuses", async () => {
    project = await makeProject({ name: "tracker-ui-quit", tasks: FIXTURES });
    view = await _open(120, 40);
    await view.shows("the cards", (text) => text.includes("FAC-5"));
    const title = (await view.shows("the title", (text) => text.includes("Tasks of"))).split("\n")[0];
    expect(title).toBe("Tasks of tracker-ui-quit");

    view.keys.pressKey("q");
    await until(() => view?.quits === 1, { ms: KEY_LIMIT_MS, what: "q on the board ends the UI" });
    await _openTask(view, "FAC-1");
    view.keys.pressKey("q");
    await until(() => view?.quits === 2, { ms: KEY_LIMIT_MS, what: "q in the task view ends the UI" });
    view.keys.pressKey("s");
    await view.shows("the list of the statuses", (text) => text.includes("Status of FAC-1"));
    view.keys.pressKey("q");
    await until(() => view?.quits === 3, { ms: KEY_LIMIT_MS, what: "q in the list of the statuses ends the UI" });
    project.pass();
  });
});

const CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

interface View extends Pick<Screen, "keys" | "close"> {
  readonly quits: number;
  shows(what: string, condition: (frame: string) => boolean, limitMs?: number): Promise<string>;
}

async function _open(width: number, height: number): Promise<View> {
  const tracker = createFileTracker({ dir: project.trackerDir, idPrefix: "FAC" }, nullLogger);
  let quits = 0;
  const screen = await openScreen(<App tracker={tracker} project={project.name} onQuit={() => quits++} />, { width, height });
  return {
    keys: screen.keys,
    close: screen.close,
    get quits() {
      return quits;
    },
    async shows(what, condition, limitMs = KEY_LIMIT_MS) {
      let last = "";
      try {
        return await until(
          async () => {
            last = await screen.frame();
            return condition(last) ? last : null;
          },
          { ms: limitMs, what },
        );
      } catch (error) {
        project.fail();
        throw new Error(`the screen did not show ${what} in ${limitMs} ms. The screen:\n${last}`, { cause: error });
      }
    },
  };
}

async function _openTask(opened: View, id: (typeof FIXTURES)[number]): Promise<string> {
  await opened.shows("the cards", (text) => text.includes("Ready 5"));
  opened.keys.pressKey("l");
  for (let moves = 0; moves < FIXTURES.indexOf(id); moves++) opened.keys.pressKey("j");
  opened.keys.pressEnter();
  return await opened.shows(`the task view of ${id}`, (text) => text.split("\n")[1] === id && text.includes("  Status"));
}

function _localDay(timestamp: string): string {
  return new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function _localClock(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString("en-GB", { hour12: false });
}

function _setStatus(name: string, status: string): void {
  editTask(project, name, (text) => text.replace("status: ready", `status: ${status}`));
}

function _lineWith(frame: string, text: string): string {
  const line = frame.split("\n").find((candidate) => candidate.includes(text));
  if (line === undefined) throw new Error(`no line of the screen has ${JSON.stringify(text)}:\n${frame}`);
  return line;
}

function _card(frame: string, id: string): string[] {
  const lines = frame.split("\n");
  const idLine = new RegExp(`[│┃] ${id} +[│┃]`);
  const start = lines.findIndex((line) => idLine.test(line));
  const found = idLine.exec(lines[start] ?? "");
  if (found === null) throw new Error(`the screen has no card of ${id}:\n${frame}`);
  const [left, right] = [found.index, found.index + found[0].length - 1];
  const card: string[] = [];
  for (const line of lines.slice(start)) {
    if (!"│┃".includes(line[left] ?? " ")) break;
    card.push(line.slice(left + 2, right).trimEnd());
  }
  return card;
}

function _cursorCard(frame: string): string | undefined {
  return /┃ (\S+) +┃/.exec(frame)?.[1];
}
