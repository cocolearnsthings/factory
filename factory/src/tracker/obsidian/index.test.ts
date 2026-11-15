import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { chmod, cp, link, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { newTaskUpdate, type Owner, STATUSES, type Status, type Task, type TaskUpdate, type TrackerClient } from "../types.ts";
import { rewriteTaskFile } from "./disk.ts";
import { LOCK_WAIT_MS, readFileIfPresent, withLockedFile } from "./files.ts";
import { createFileTracker } from "./index.ts";
import { type NewTask, newTaskFile, parseTaskFile, type TaskFileEdit, verifyEditByYamlRead, verifyNewTaskByYamlRead } from "./task-file.ts";

describe("file tracker: the three methods", () => {
  test("createTask gives a task with the description, the status, and the dependencies of the call", async () => {
    const { tracker } = await _makeTracker();
    const desc = "Add retry\n\n## Acceptance criteria\n\n- Three attempts.";

    const task = await tracker.createTask(desc, false, ["FAC-7", "a task with no file"]);

    expect(task).toEqual({ id: "FAC-1", desc, status: "backlog", owner: null, dependsOn: ["FAC-7", "a task with no file"], updates: [] });
    expect(await tracker.getTasks("backlog")).toEqual([task]);
  });

  test("createTask with ready: false gives backlog, and with ready: true gives ready", async () => {
    const { tracker } = await _makeTracker();

    const backlog = await tracker.createTask("Not ready", false, []);
    const ready = await tracker.createTask("Ready", true, []);

    expect([backlog.status, ready.status]).toEqual(["backlog", "ready"]);
    expect(await tracker.getTasks("backlog")).toEqual([backlog]);
    expect(await tracker.getTasks("ready")).toEqual([ready]);
  });

  test("createTask gives each task a different id: the next free number of the id prefix", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-3"]);
    await writeFile(join(dir, "OTHER-40.md"), "---\nid: OTHER-40\nstatus: backlog\n---\nA different prefix\n");

    const first = await tracker.createTask("The first task", true, []);
    const second = await tracker.createTask("The second task", true, []);

    expect([first.id, second.id]).toEqual(["FAC-4", "FAC-5"]);
    expect((await readdir(dir)).sort()).toEqual(["FAC-1.md", "FAC-3.md", "FAC-4.md", "FAC-5.md", "OTHER-40.md", "Tasks.base"]);
  });

  test("createTask calls at the same time give a different id to each task", async () => {
    const { dir, tracker } = await _makeTracker();
    const second = createFileTracker({ dir, idPrefix: "FAC" });

    const tasks = await Promise.all(
      [1, 2, 3, 4, 5, 6, 7, 8].map((number) => (number % 2 === 0 ? tracker : second).createTask(`Task ${number}`, true, [])),
    );

    expect(tasks.map((task) => task.id).sort()).toEqual(["FAC-1", "FAC-2", "FAC-3", "FAC-4", "FAC-5", "FAC-6", "FAC-7", "FAC-8"]);
    const stored = await tracker.getTasks("ready");
    expect(stored.map((task) => task.desc).sort()).toEqual(tasks.map((task) => task.desc).sort());
    for (const task of tasks) expect(stored).toContainEqual(task);
    expect(await readdir(dir)).toHaveLength(9);
  });

  test("getTasks gives only the tasks of the status, in the order of creation", async () => {
    const { dir, tracker } = await _makeTracker();
    const files: Array<[id: string, status: Status, created: string]> = [
      ["FAC-2", "ready", "2026-12-01T10:00:00.000Z"],
      ["FAC-4", "backlog", "2026-12-01T07:00:00.000Z"],
      ["FAC-9", "ready", "2026-12-01T09:00:00.000Z"],
      ["FAC-10", "ready", "2026-12-01T09:00:00.000Z"],
      ["FAC-30", "ready", "2026-12-01T08:00:00.000Z"],
    ];
    for (const [id, status, created] of files) {
      await writeFile(join(dir, `${id}.md`), `---\nid: ${id}\nstatus: ${status}\ncreated: ${created}\n---\nThe task ${id}\n`);
    }

    const ready = await tracker.getTasks("ready");
    const backlog = await tracker.getTasks("backlog");

    expect(ready.map((task) => task.id)).toEqual(["FAC-30", "FAC-9", "FAC-10", "FAC-2"]);
    expect(backlog.map((task) => task.id)).toEqual(["FAC-4"]);
    for (const status of ["inProgress", "needsInput", "done", "cancelled"] as const) expect(await tracker.getTasks(status)).toEqual([]);
  });

  test("updateTask with only the task id gives the current task and changes no file", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-5"]);
    const fixture = await readFile(join(FIXTURES, "FAC-5.md"), "utf8");

    const task = await tracker.updateTask("FAC-5");

    expect(task).toEqual((await tracker.getTasks("ready"))[0]!);
    expect(task).toMatchObject({ id: "FAC-5", status: "ready", owner: null });
    expect(await readFile(join(dir, "FAC-5.md"), "utf8")).toBe(fixture);
  });

  test("updateTask with a status moves the task, and nothing else changes", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-2"]);
    const before = await tracker.updateTask("FAC-2");

    const moved = await tracker.updateTask("FAC-2", "needsInput");

    expect(moved).toEqual({ ...before, status: "needsInput" });
    expect(await tracker.getTasks("needsInput")).toEqual([moved]);
    expect((await tracker.getTasks("ready")).map((task) => task.id)).toEqual(["FAC-1"]);
    const text = await readFile(join(dir, "FAC-2.md"), "utf8");
    const notAStatus = await _rejection(tracker.updateTask("FAC-2", "in_progress" as Status));
    expect(notAStatus).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(notAStatus.message).toContain(
      "field 'newStatus': 'in_progress' is not a status. The valid values are: backlog, ready, inProgress, needsInput, done, cancelled.",
    );
    expect(await readFile(join(dir, "FAC-2.md"), "utf8")).toBe(text);
  });

  test("updateTask with owner sets the owner, and with owner: null removes it", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const path = join(dir, "FAC-1.md");

    const owned = await tracker.updateTask("FAC-1", undefined, undefined, { ownerName: "demo" });
    const ownedFile = await _readFrontMatter(path);
    const moved = await tracker.updateTask("FAC-1", "inProgress");
    const noName = await _rejection(tracker.updateTask("FAC-1", undefined, undefined, { ownerName: "" }));
    const free = await tracker.updateTask("FAC-1", undefined, undefined, null);

    expect(owned).toMatchObject({ status: "ready", owner: { ownerName: "demo" } });
    expect(ownedFile).toMatchObject({ status: "ready", owner: "demo" });
    expect(moved).toMatchObject({ status: "inProgress", owner: { ownerName: "demo" } });
    expect(noName).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(noName.message).toContain("field 'owner': the owner name is empty");
    expect(free).toMatchObject({ status: "inProgress", owner: null });
    expect(await _readFrontMatter(path)).toMatchObject({ status: "inProgress", owner: null });
  });

  test("updateTask appends each update, and the task gives the oldest first", async () => {
    const { tracker } = await _makeTracker();
    const task = await tracker.createTask("A task", true, []);
    const [first, second, third] = [
      newTaskUpdate("Question: which port?"),
      newTaskUpdate("The run failed 3 times: exit status 1"),
      newTaskUpdate("The port is 8080.\n\nUse it for each request."),
    ];

    const one = await tracker.updateTask(task.id, undefined, [first]);
    const three = await tracker.updateTask(task.id, undefined, [second, third]);

    expect(one.updates).toEqual([first]);
    expect(three.updates).toEqual([first, second, third]);
    expect((await tracker.getTasks("ready"))[0]).toEqual({ ...task, updates: [first, second, third] });
  });

  test("updateTask with the same update two times keeps one update", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const update = newTaskUpdate("The session ended.");

    const once = await tracker.updateTask("FAC-1", "needsInput", [update]);
    const text = await readFile(join(dir, "FAC-1.md"), "utf8");
    const twice = await tracker.updateTask("FAC-1", "needsInput", [update, update]);
    const sameId = await tracker.updateTask("FAC-1", undefined, [{ ...update, comment: "A different text with the same id." }]);

    expect(once.updates).toEqual([update]);
    expect(twice).toEqual(once);
    expect(sameId).toEqual(once);
    expect(await readFile(join(dir, "FAC-1.md"), "utf8")).toBe(text);
  });

  test("updateTask refuses an update that a task file cannot hold, and writes nothing", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const fixture = await readFile(join(FIXTURES, "FAC-1.md"), "utf8");

    const spaceInId = await _rejection(tracker.updateTask("FAC-1", "done", [{ ...newTaskUpdate("A note."), id: "u 1" }]));
    const noTime = await _rejection(tracker.updateTask("FAC-1", "done", [{ ...newTaskUpdate("A note."), created: "yesterday" }]));

    expect(spaceInId).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(spaceInId.message).toContain(`cannot update task FAC-1, field 'updates': the id "u 1" of an update must have one character or more, and no space`);
    expect(noTime).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(noTime.message).toContain("the value 'yesterday' of 'created'");
    expect(await readFile(join(dir, "FAC-1.md"), "utf8")).toBe(fixture);
  });

  test("updateTask fails with notFound when no file has the task id", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);

    const error = await _rejection(tracker.updateTask("ABSENT-999999", "done", [newTaskUpdate("text")], null));

    expect(error).toMatchObject({ name: "TrackerError", kind: "notFound" });
    expect(error.message).toBe(`task ABSENT-999999 does not exist in '${dir}'`);
    expect((await readdir(dir)).sort()).toEqual(["FAC-1.md", "Tasks.base"]);
  });
});

describe("file tracker: the task files", () => {
  test("gives the task of each fixture file", async () => {
    const { tracker } = await _makeTracker(FIXTURE_NAMES);

    const tasks = await tracker.getTasks("ready");

    expect(tasks.map((task) => task.id)).toEqual(["FAC-1", "FAC-2", "FAC-3", "FAC-4", "FAC-5"]);
    expect(tasks[1]).toEqual({
      id: "FAC-2",
      desc:
        "Add a farewell option to the greeting script\n\n`sh greet.sh --farewell` must print `goodbye`.\n\n## Acceptance criteria\n\n" +
        "- `sh greet.sh` prints `hello`, as before.\n- `sh greet.sh --farewell` prints `goodbye`.\n- `sh check.sh` passes.",
      status: "ready",
      owner: null,
      dependsOn: ["FAC-1"],
      updates: [],
    });
    expect(tasks.map((task) => task.desc.split("\n")[0])).toEqual([
      "Create hello.txt",
      "Add a farewell option to the greeting script",
      "Add a usage line to the README",
      "Plan the two greeting tasks",
      "Print the greeting in upper case",
    ]);
  });

  test("the updates are not part of the description, and the task gives them oldest first", async () => {
    const { tracker } = await _makeTracker(["FAC-5"]);

    const task = await tracker.updateTask("FAC-5");

    expect(task.desc).toBe(
      "Print the greeting in upper case\n\n`sh greet.sh --upper` must print `HELLO`.\n\n## Acceptance criteria\n\n" +
        "- `sh greet.sh --upper` prints `HELLO`.\n- `sh check.sh` passes.",
    );
    expect(task.updates).toEqual([
      { id: "u-5a01c3e2", created: "2026-12-01T09:14:00.000Z", comment: "Question: must `--upper` also change the farewell text?" },
      { id: "u-9b7d04f1", created: "2026-12-01T09:40:00.000Z", comment: "No. Change only the greeting." },
    ]);
  });

  test("the full life of the example task file changes single lines only, and the body and the created line stay", async () => {
    const { dir, tracker } = await _makeTracker();
    const path = join(dir, "FAC-12.md");
    await writeFile(path, EXAMPLE_TASK_FILE);
    const lines = EXAMPLE_TASK_FILE.split("\n");

    const [ready] = await tracker.getTasks("ready");
    expect(await readFile(path, "utf8")).toBe(EXAMPLE_TASK_FILE);
    expect(ready).toEqual({
      id: "FAC-12",
      desc: "Add retry with backoff to the upload client\n\n- The upload client tries again 3 times on a 5xx response.",
      status: "ready",
      owner: null,
      dependsOn: ["FAC-11"],
      updates: [{ id: "u-4f2a", created: "2026-12-01T09:14:00.000Z", comment: "Question: which status codes count?" }],
    });

    const claimed = await tracker.updateTask("FAC-12", "inProgress", undefined, { ownerName: "demo" });
    const claimedLines = lines.with(2, "status: inProgress").with(3, "owner: demo");
    expect(claimed).toEqual({ ...ready!, status: "inProgress", owner: { ownerName: "demo" } });
    expect(await _readLines(path)).toEqual(claimedLines);

    const update: TaskUpdate = { id: "u-77aa", created: "2026-12-01T10:00:00.000Z", comment: "Tests pass.\n\nThe branch holds the change." };
    const added = "\n### 2026-12-01T10:00:00.000Z u-77aa\n\nTests pass.\n\nThe branch holds the change.\n";
    const withUpdate = await tracker.updateTask("FAC-12", undefined, [update]);
    expect(withUpdate.updates).toEqual([...ready!.updates, update]);
    expect(await readFile(path, "utf8")).toBe(claimedLines.join("\n") + added);

    const done = await tracker.updateTask("FAC-12", "done", undefined, null);
    expect(done).toEqual({ ...ready!, status: "done", updates: [...ready!.updates, update] });
    expect(await readFile(path, "utf8")).toBe(lines.with(2, "status: done").join("\n") + added);
    expect((await readdir(dir)).sort()).toEqual(["FAC-12.md", "Tasks.base"]);
  });

  test("a file with the line ends of Windows keeps them through each write", async () => {
    const { dir, tracker } = await _makeTracker();
    const path = join(dir, "FAC-5.md");
    const fixture = await readFile(join(FIXTURES, "FAC-5.md"), "utf8");
    await writeFile(path, fixture.replaceAll("\n", "\r\n"));
    const update = _update("u-3", "Line one.\nLine two.");

    const [read] = await tracker.getTasks("ready");
    await tracker.updateTask("FAC-5", "inProgress", undefined, { ownerName: "demo" });
    const moved = await tracker.updateTask("FAC-5", "needsInput", [update], null);

    const text = await readFile(path, "utf8");
    expect(text.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(text.replaceAll("\r\n", "\n")).toBe(
      `${fixture.replace("status: ready", "status: needsInput")}\n### ${update.created} u-3\n\nLine one.\nLine two.\n`,
    );
    expect(read?.desc).not.toContain("\r");
    expect(moved).toEqual({ ...read!, status: "needsInput", updates: [...read!.updates, update] });
  });

  test("a dependsOn list with one entry on each line, as Obsidian writes it, and wikilinks in dependsOn", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-3", "FAC-4", "FAC-5"]);
    const path = join(dir, "FAC-20.md");
    const text = [
      "---",
      "id: FAC-20",
      "status: ready",
      "dependsOn:",
      '  - "[[FAC-1]]"',
      "  - [[FAC-3]]",
      "  - FAC-4",
      '  - "[[tasks/FAC-5|the upper case task]]"',
      "aliases: []",
      "---",
      "A task: with a list",
      "",
      "The description.",
      "",
    ];
    await writeFile(path, text.join("\n"));

    const task = await tracker.updateTask("FAC-20");
    await tracker.updateTask("FAC-20", undefined, undefined, { ownerName: "demo" });

    expect(task).toMatchObject({ desc: "A task: with a list\n\nThe description.", dependsOn: ["FAC-1", "FAC-3", "FAC-4", "FAC-5"] });
    const created = (await _readFrontMatter(path)).created as string;
    expect(created).toMatch(ISO_TIME);
    expect(await _readLines(path)).toEqual(text.toSpliced(9, 0, "owner: demo", `created: ${created}`));
  });

  test("an update on a file with no updates adds the heading, and a line of the comment in the form of an update heading stays in the comment", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const fixture = await readFile(join(FIXTURES, "FAC-1.md"), "utf8");
    const comment =
      "The earlier note was:\n### 2026-12-01T09:14:00.000Z u-4f2a\nQuestion: which port?\nA\r### 2026-12-01T09:14:00.000Z u-4f2a";

    const before = await tracker.updateTask("FAC-1");
    await tracker.updateTask("FAC-1", undefined, [_update("u-1", comment)]);
    const after = await tracker.updateTask("FAC-1", undefined, [
      _update("u-2", "\nSpaces at the line end stay.  \r\nThe file keeps its one line end.  \n\n"),
    ]);

    const text = await readFile(join(dir, "FAC-1.md"), "utf8");
    expect(text.startsWith(`${fixture}\n## Updates\n\n### `)).toBe(true);
    expect(text).not.toContain("\r\n");
    expect(after.updates.map((update) => [update.id, update.comment])).toEqual([
      ["u-1", comment],
      ["u-2", "Spaces at the line end stay.  \nThe file keeps its one line end.  "],
    ]);
    expect(after.desc).toBe(before.desc);
  });
});

describe("file tracker: a human edits the files", () => {
  test("a status move that a human wrote in the file after the read of the factory is not lost by a later updateTask that sets only an update", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const path = join(dir, "FAC-1.md");
    await tracker.getTasks("ready");
    await tracker.updateTask("FAC-1", "inProgress", undefined, { ownerName: "demo" });

    await _edit(path, (text) =>
      text.replace("status: inProgress", "status: cancelled").replace("Create hello.txt\n", "Create hello.txt today\n"),
    );
    const edited = await readFile(path, "utf8");
    const update = _update("u-1", "The session ended.");
    const task = await tracker.updateTask("FAC-1", undefined, [update]);

    expect(task).toMatchObject({ status: "cancelled", owner: { ownerName: "demo" }, updates: [update] });
    expect(task.desc).toStartWith("Create hello.txt today\n");
    expect(await readFile(path, "utf8")).toBe(`${edited}\n## Updates\n\n### ${update.created} u-1\n\nThe session ended.\n`);
    expect(await tracker.getTasks("cancelled")).toEqual([task]);
  });

  test("a bad task file gives one warning with the file, the field, and the value, and each other task is still in the result", async () => {
    const { dir, tracker } = await _makeTracker(FIXTURE_NAMES);
    const warnings = _captureWarnings();
    await _edit(join(dir, "FAC-2.md"), (text) => text.replace("dependsOn: [FAC-1]", "dependsOn: 12"));

    const tasks = await tracker.getTasks("ready");

    expect(tasks.map((task) => task.id)).toEqual(["FAC-1", "FAC-3", "FAC-4", "FAC-5"]);
    expect(warnings()).toEqual([
      `file tracker: left a file out of the task list: task FAC-2 (file '${join(dir, "FAC-2.md")}'), field 'dependsOn': the value 12 is not a list`,
    ]);
  });

  test("a file that does not obey the form is not in the result, each getTasks logs a warning, and updateTask fails with invalid", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-3"]);
    const warnings = _captureWarnings();
    await _edit(join(dir, "FAC-3.md"), (text) => text.replace("status: ready", "status: doing"));
    await writeFile(join(dir, "broken.md"), "---\nid: FAC-8\nstatus: [unclosed\n---\nA broken file\n");
    await writeFile(join(dir, "notes.md"), "A note with no front matter.\n");
    await writeFile(join(dir, "empty.md"), "---\nid: FAC-9\nstatus: ready\n---\n");

    const tasks = await tracker.getTasks("ready");
    expect(tasks.map((task) => task.id)).toEqual(["FAC-1"]);
    expect(warnings().sort()).toEqual([
      expect.stringMatching(
        /left a file out.*FAC-3\.md'\), field 'status': the value "doing" is not a status\. The valid values are: backlog, ready, inProgress, needsInput, done, cancelled\./,
      ),
      expect.stringMatching(/left a file out.*empty\.md'\), field 'desc': the file has no text below the front matter/),
      expect.stringMatching(/left a file out.*broken\.md'\), field 'front matter': it is not valid YAML/),
      expect.stringMatching(/left a file out.*notes\.md'\), field 'front matter': the file must start with/),
    ]);
    await tracker.getTasks("ready");
    expect(warnings()).toHaveLength(8);

    const error = await _rejection(tracker.updateTask("FAC-3", "done"));
    expect(error).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(error.message).toContain(`task FAC-3 (file '${join(dir, "FAC-3.md")}'), field 'status'`);
    expect(await _rejection(tracker.updateTask("broken"))).toMatchObject({ kind: "invalid" });

    await _edit(join(dir, "FAC-3.md"), (text) => text.replace("status: doing", "status: backlog"));
    expect(await tracker.updateTask("FAC-3")).toMatchObject({ id: "FAC-3", status: "backlog" });
  });

  test("two files with one id are invalid, the two of them, until one file goes", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-3"]);
    const warnings = _captureWarnings();
    expect((await tracker.updateTask("FAC-1")).id).toBe("FAC-1");
    const copy = join(dir, "FAC-1 (conflict copy).md");
    await cp(join(dir, "FAC-1.md"), copy);

    const tasks = await tracker.getTasks("ready");

    expect(tasks.map((task) => task.id)).toEqual(["FAC-3"]);
    expect(warnings()).toHaveLength(2);
    expect(warnings().join("\n")).toContain(`(file '${copy}'), field 'id': 2 files have this id`);
    expect(warnings().join("\n")).toContain(`(file '${join(dir, "FAC-1.md")}'), field 'id': 2 files have this id`);
    const error = await _rejection(tracker.updateTask("FAC-1"));
    expect(error).toMatchObject({ kind: "invalid" });
    expect(error.message).toContain("FAC-1.md'");
    expect(error.message).toContain("FAC-1 (conflict copy).md'");

    await rm(copy);
    expect((await tracker.updateTask("FAC-1")).id).toBe("FAC-1");
  });

  test("a dependsOn entry that names no task is kept as text", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-2"]);
    const warnings = _captureWarnings();
    await _edit(join(dir, "FAC-2.md"), (text) => text.replace("dependsOn: [FAC-1]", 'dependsOn: [FAC-1, the release of the API, "[[No such note]]"]'));

    const tasks = await tracker.getTasks("ready");

    expect(tasks).toMatchObject([{ id: "FAC-2", dependsOn: ["FAC-1", "the release of the API", "No such note"] }]);
    expect(warnings()).toEqual([]);
  });

  test("a file with no id gets the next id in one new line, and createTask gives the id after it", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-5"]);
    const path = join(dir, "Fix the login.md");
    await writeFile(join(dir, "OTHER-40.md"), "---\nid: OTHER-40\nstatus: backlog\ncreated: 2026-12-01T08:00:00.000Z\n---\nA different prefix\n");
    await writeFile(path, "---\nstatus: backlog\n---\nFix the login\n\nThe login fails.\n");

    const tasks = await tracker.getTasks("backlog");
    const withId = await readFile(path, "utf8");
    await tracker.getTasks("backlog");
    const created = await tracker.createTask("Fix: the `a: b` case\n\nThe description.", true, ["FAC-6"]);

    expect(tasks.map((task) => [task.id, task.desc])).toEqual([
      ["OTHER-40", "A different prefix"],
      ["FAC-6", "Fix the login\n\nThe login fails."],
    ]);
    const createdLine = (await _readFrontMatter(path)).created as string;
    expect(createdLine).toMatch(ISO_TIME);
    expect(Date.now() - Date.parse(createdLine)).toBeLessThan(120_000);
    expect(withId).toBe(`---\nid: FAC-6\nstatus: backlog\ncreated: ${createdLine}\n---\nFix the login\n\nThe login fails.\n`);
    expect(await readFile(path, "utf8")).toBe(withId);
    expect(created).toEqual({
      id: "FAC-7",
      desc: "Fix: the `a: b` case\n\nThe description.",
      status: "ready",
      owner: null,
      dependsOn: ["FAC-6"],
      updates: [],
    });
    const frontMatter = await _readFrontMatter(join(dir, "FAC-7.md"));
    expect(Object.keys(frontMatter)).toEqual(["id", "status", "owner", "dependsOn", "created"]);
    expect(Object.values(frontMatter).flat().every((value) => value === null || typeof value !== "object")).toBe(true);
  });

  test("createTask refuses a task that makes an invalid file, and writes no file", async () => {
    const { dir, tracker } = await _makeTracker();

    const noText = await _rejection(tracker.createTask(" \n", false, []));
    const openFence = await _rejection(tracker.createTask("Run this:\n\n```sh\nsh check.sh", false, []));
    const wikilink = await _rejection(tracker.createTask("A task", false, ["[[FAC-6]]"]));

    expect(noText).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(noText.message).toContain("field 'desc': the text is empty");
    expect(openFence).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(openFence.message).toContain("field 'desc': the code fence '```sh' has no closing line");
    expect(wikilink).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(wikilink.message).toContain("field 'dependsOn': the tracker cannot write this task, and it did not write a file");
    expect(await readdir(dir)).toEqual(["Tasks.base"]);
  });

  test("updateTask finds a task after a human gives its file a different name", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    await tracker.getTasks("ready");

    await rename(join(dir, "FAC-1.md"), join(dir, "Create hello.md"));

    expect(await tracker.updateTask("FAC-1", "inProgress", undefined, { ownerName: "demo" })).toMatchObject({
      id: "FAC-1",
      status: "inProgress",
      owner: { ownerName: "demo" },
    });
    expect((await _readFrontMatter(join(dir, "Create hello.md"))).owner).toBe("demo");
  });
});

describe("file tracker: the updates heading", () => {
  test("a '## Updates' line in a code fence of the description does not start the updates", async () => {
    const { dir, tracker } = await _makeTracker();
    _captureWarnings();
    const path = join(dir, "FAC-1.md");
    const desc =
      "Document the task file\n\nAdd this example to the README:\n\n```markdown\n## Updates\n\n### 2026-12-01T09:14:00.000Z u-4f2a\n\nQuestion: ...\n```\n\nThe end of the description.";
    const text = `---\nid: FAC-1\nstatus: ready\ncreated: 2026-12-01T08:00:00.000Z\n---\n${desc}\n`;
    await writeFile(path, text);
    await writeFile(join(dir, "FAC-2.md"), "---\nid: FAC-2\nstatus: ready\n---\nAn open fence\n\n```\n## Updates\n");
    const update = _update("u-1", "A note.");

    const before = await tracker.updateTask("FAC-1");
    const after = await tracker.updateTask("FAC-1", undefined, [update]);

    expect(before).toMatchObject({ desc, updates: [] });
    expect(await readFile(path, "utf8")).toBe(`${text}\n## Updates\n\n### ${update.created} u-1\n\nA note.\n`);
    expect(after).toMatchObject({ desc, updates: [update] });
    const openFence = await _rejection(tracker.updateTask("FAC-2"));
    expect(openFence).toMatchObject({ kind: "invalid" });
    expect(openFence.message).toContain("field 'desc': the code fence '```' has no closing line");
  });

  test("createTask keeps a description that holds '## Updates' lines, and an update below it does not change it", async () => {
    const { dir, tracker } = await _makeTracker();
    const desc =
      "Use two sections.\n\n## Updates\n\nText below the heading.\n\n~~~\n## Updates\n~~~\n\n\\## Updates\n\n## Updates \nThe end.";
    const comment = "A note with a line of its own:\n## Updates\nThe end.";

    const created = await tracker.createTask(desc, true, []);
    const after = await tracker.updateTask(created.id, undefined, [_update("u-1", comment)]);

    expect(created.desc).toBe(desc);
    expect(after.desc).toBe(desc);
    expect(after.updates.map((update) => update.comment)).toEqual([comment]);
    const text = await readFile(join(dir, `${created.id}.md`), "utf8");
    expect(text).toContain(
      "\n\\## Updates\n\nText below the heading.\n\n~~~\n## Updates\n~~~\n\n\\\\## Updates\n\n## Updates \nThe end.\n\n## Updates\n\n### ",
    );
  });
});

describe("file tracker: the notes of the human stay safe", () => {
  test("a symbolic link with the name of the temporary file does not send the write out of the task directory", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const outside = join(await _makeDir(), "outside.txt");
    await writeFile(outside, "outside\n");
    await symlink(outside, join(dir, ".FAC-1.md.tmp"));

    await tracker.updateTask("FAC-1", "inProgress", undefined, { ownerName: "demo" });

    expect(await readFile(outside, "utf8")).toBe("outside\n");
    expect((await lstat(join(dir, "FAC-1.md"))).isFile()).toBe(true);
    expect(await _readFrontMatter(join(dir, "FAC-1.md"))).toMatchObject({ status: "inProgress", owner: "demo" });
    expect((await readdir(dir)).sort()).toEqual(["FAC-1.md", "Tasks.base"]);
  });

  test("a task file that is a symbolic link is invalid, and no write goes through the link", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const warnings = _captureWarnings();
    await tracker.getTasks("ready");
    const path = join(dir, "FAC-1.md");
    const outside = join(await _makeDir(), "FAC-1.md");
    await rename(path, outside);
    await symlink(outside, path);
    const target = await readFile(outside, "utf8");

    const update = await _rejection(tracker.updateTask("FAC-1", "inProgress"));
    const write = await _rejection(withLockedFile(path, (locked) => locked.replace("from the tracker\n", { textIs: target })));

    for (const error of [update, write]) {
      expect(error).toMatchObject({ name: "TrackerError", kind: "invalid" });
      expect(error.message).toContain(`'${path}' is a symbolic link, or it is not a file`);
    }
    expect(await tracker.getTasks("ready")).toEqual([]);
    expect(warnings()).toEqual([expect.stringContaining(`(file '${path}'), field 'file': '${path}' is a symbolic link`)]);
    expect(await readFile(outside, "utf8")).toBe(target);
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["FAC-1.md", "Tasks.base"]);
  });

  test("a file with a byte that is not UTF-8 is invalid, and the tracker does not write it", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-3"]);
    const warnings = _captureWarnings();
    const path = join(dir, "FAC-1.md");
    const bytes = Buffer.concat([await readFile(join(FIXTURES, "FAC-1.md")), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])]);
    await writeFile(path, bytes);

    const tasks = await tracker.getTasks("ready");

    expect(tasks.map((task) => task.id)).toEqual(["FAC-3"]);
    expect(warnings()).toEqual([expect.stringContaining(`(file '${path}'), field 'file': the file '${path}' is not UTF-8 text`)]);
    expect(await _rejection(tracker.updateTask("FAC-1", "inProgress"))).toMatchObject({ kind: "invalid" });
    expect((await readFile(path)).equals(bytes)).toBe(true);
  });

  test("a file with no read permission is not in the result, and each other task stays", async () => {
    if (process.getuid?.() === 0) {
      throw new Error("this test needs a user that is not root: root reads a file that has no read permission");
    }
    const { dir, tracker } = await _makeTracker(["FAC-1", "FAC-3"]);
    const warnings = _captureWarnings();
    await chmod(join(dir, "FAC-3.md"), 0o000);

    const tasks = await tracker.getTasks("ready");

    expect(tasks.map((task) => task.id)).toEqual(["FAC-1"]);
    expect(warnings()).toEqual([
      expect.stringContaining(`task FAC-3 (file '${join(dir, "FAC-3.md")}'), field 'file': cannot read the file`),
    ]);
    expect(await _rejection(tracker.updateTask("FAC-3"))).toMatchObject({ kind: "invalid" });
  });

  test("the replace of a locked file writes nothing when the file changed after the read", async () => {
    const dir = await _makeDir();
    const path = join(dir, "FAC-1.md");
    await writeFile(path, "first\n");
    const read = await readFileIfPresent(path);
    await _edit(path, () => "edited by a human\n");

    expect(await withLockedFile(path, (locked) => locked.replace("from the tracker\n", { textIs: read!.text }))).toBe(false);
    expect(await withLockedFile(path, (locked) => locked.replace("from the tracker\n", "fileDoesNotExist"))).toBe(false);
    expect(await readFile(path, "utf8")).toBe("edited by a human\n");
    expect(await readdir(dir)).toEqual(["FAC-1.md"]);

    expect(await withLockedFile(path, (locked) => locked.replace("from the tracker\n", { textIs: "edited by a human\n" }))).toBe(true);
    expect(await readFile(path, "utf8")).toBe("from the tracker\n");
    expect(await readdir(dir)).toEqual(["FAC-1.md"]);
  });

  test("a change reads the file again and applies again when a human edits the file during the write", async () => {
    const { dir } = await _makeTracker(["FAC-1"]);
    const path = join(dir, "FAC-1.md");
    let calls = 0;

    const edited = await rewriteTaskFile(path, (file) => {
      calls += 1;
      if (calls === 1) writeFileSync(path, file.text.replace("Create hello.txt\n", "Edited during the write\n"));
      return { fields: { status: "backlog" } };
    });

    expect(calls).toBe(2);
    expect(edited).toMatchObject({ status: "backlog", desc: expect.stringMatching(/^Edited during the write\n/) });
    expect(await readFile(path, "utf8")).toBe(edited.text);
    expect(await _readFrontMatter(path)).toMatchObject({ status: "backlog" });
    expect((await readdir(dir)).sort()).toEqual(["FAC-1.md", "Tasks.base"]);
  });

  test("a write replaces the file with a rename: a hard link to the old file keeps the old content", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const fixture = await readFile(join(FIXTURES, "FAC-1.md"), "utf8");
    const old = join(await _makeDir(), "old.md");
    await link(join(dir, "FAC-1.md"), old);

    await tracker.updateTask("FAC-1", "inProgress", undefined, { ownerName: "demo" });

    expect(await readFile(old, "utf8")).toBe(fixture);
    expect(await _readFrontMatter(join(dir, "FAC-1.md"))).toMatchObject({ status: "inProgress", owner: "demo" });
  });

  test("a temporary name that the tracker cannot remove makes updateTask fail, the error names the file, and the task file stays", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    const fixture = await readFile(join(FIXTURES, "FAC-1.md"), "utf8");
    await mkdir(join(dir, ".FAC-1.md.tmp"));

    const error = await _rejection(tracker.updateTask("FAC-1", "inProgress"));

    expect(error.message).toContain(`cannot write the file '${join(dir, "FAC-1.md")}'`);
    expect(await readFile(join(dir, "FAC-1.md"), "utf8")).toBe(fixture);
  });

  test("a write keeps the permission bits of the file", async () => {
    const { dir, tracker } = await _makeTracker(["FAC-1"]);
    await chmod(join(dir, "FAC-1.md"), 0o666);

    await tracker.updateTask("FAC-1", "inProgress");

    expect((await stat(join(dir, "FAC-1.md"))).mode & 0o777).toBe(0o666);
  });

  test("a YAML comment on a changed line stays", async () => {
    const { dir, tracker } = await _makeTracker();
    const path = join(dir, "FAC-1.md");
    const lines = [
      "---",
      "id: FAC-1",
      'status: "ready"   # approved by me',
      "owner:   # none yet",
      "dependsOn: []   # the tasks before this one",
      "created: 2026-12-01T08:00:00.000Z",
      "---",
      "The comments stay",
      "",
    ];
    await writeFile(path, lines.join("\n"));

    await tracker.updateTask("FAC-1", "inProgress", undefined, { ownerName: "demo" });
    expect(await _readLines(path)).toEqual(lines.with(2, "status: inProgress   # approved by me").with(3, "owner: demo   # none yet"));

    await tracker.updateTask("FAC-1", "done", undefined, null);
    expect(await _readLines(path)).toEqual(lines.with(2, "status: done   # approved by me"));
  });
});

describe("file tracker: each edit changes only what it owns", () => {
  test("each fixture file, with each line end", async () => {
    for (const lineEnd of ["\n", "\r\n"]) {
      for (const name of FIXTURE_NAMES) {
        const { dir, tracker } = await _makeTracker(FIXTURE_NAMES);
        const path = join(dir, `${name}.md`);
        await _edit(path, (text) => text.replaceAll("\n", lineEnd));

        await _checkEachEdit(tracker, path, name, `${name}.md with the line end ${JSON.stringify(lineEnd)}`);
      }
    }
  });

  const FORMS = ["", " ~", " null", ' ""', " []", " |", " >", " >-", " |+"];
  const ENDS = ["", "   # a note of the human", "   "];
  const NO_TEXT = ["", " ~", " null", ' ""'];
  const EMPTY_FORMS: Record<string, string[]> = {
    id: NO_TEXT,
    status: [],
    owner: NO_TEXT,
    dependsOn: [...NO_TEXT, " []", " |", " >", " >-", " |+"],
    created: NO_TEXT,
  };

  for (const key of Object.keys(EMPTY_FORMS)) {
    test(`${key}: each form of an empty value, with and without a YAML comment, with each line end`, async () => {
      for (const [form, end, lineEnd] of FORMS.flatMap((form) => ENDS.flatMap((end) => ["\n", "\r\n"].map((lineEnd) => [form, end, lineEnd] as const)))) {
        const { dir, tracker } = await _makeTracker();
        _captureWarnings();
        const path = join(dir, "task.md");
        const fields: Record<string, string> = {
          id: "id: FAC-1",
          status: "status: ready",
          owner: "owner:",
          dependsOn: "dependsOn: [FAC-9]",
          created: "created: 2026-12-01T08:00:00.000Z",
          aliases: "aliases: [a task]   # not a field of the tracker",
        };
        fields[key] = `${key}:${form}${end}`;
        const text = ["---", ...Object.values(fields), "---", "A task", "", "The description.", ""].join(lineEnd);
        await writeFile(path, text);
        const where = `the line '${fields[key]}' with the line end ${JSON.stringify(lineEnd)}`;

        if (!EMPTY_FORMS[key]!.includes(form)) {
          const id = key === "id" ? "task" : "FAC-1";
          expect(await _allTasks(tracker), where).toEqual([]);
          const calls = [
            () => tracker.updateTask(id),
            () => tracker.updateTask(id, "inProgress", undefined, { ownerName: "demo" }),
            () => tracker.updateTask(id, undefined, [_update("u-1", "A note.")]),
            () => tracker.updateTask(id, "done", undefined, null),
          ];
          for (const call of calls) expect(await _rejection(call()), where).toMatchObject({ kind: "invalid" });
          expect(await readFile(path, "utf8"), where).toBe(text);
          continue;
        }

        await _checkEachEdit(tracker, path, "FAC-1", where);

        const line = (await _readLines(path)).find((candidate) => candidate.startsWith(`${key}:`));
        expect(line?.replace(/\r$/, "").endsWith(end), where).toBe(true);
        expect(await tracker.updateTask("FAC-1"), where).toMatchObject({
          id: "FAC-1",
          status: "done",
          owner: null,
          dependsOn: key === "dependsOn" ? [] : ["FAC-9"],
        });
      }
    });
  }

  test("a line in a form that the tracker cannot change: the write does not occur, and the error names the file and the field", async () => {
    const { dir, tracker } = await _makeTracker();
    const path = join(dir, "FAC-1.md");
    const text = "---\nid: FAC-1\nstatus: ready\nowner: !!str\ncreated: 2026-12-01T08:00:00.000Z\n---\nA task\n";
    await writeFile(path, text);

    const read = await tracker.updateTask("FAC-1");
    const error = await _rejection(tracker.updateTask("FAC-1", undefined, undefined, { ownerName: "demo" }));

    expect(read).toMatchObject({ status: "ready", owner: null });
    expect(error).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(error.message).toContain(`task FAC-1 (file '${path}'), field 'owner': the tracker cannot change this file, and it did not write it`);
    expect(await readFile(path, "utf8")).toBe(text);
    expect((await readdir(dir)).sort()).toEqual(["FAC-1.md", "Tasks.base"]);
  });

  test("verifyEditByYamlRead refuses each text that is not the file with the edit and no other change", () => {
    const text = [
      "---",
      "id: FAC-1",
      "status: inProgress   # the note of the human",
      "owner:   # none yet",
      "dependsOn: [FAC-9]",
      "created: 2026-12-01T08:00:00.000Z",
      "---",
      "A task",
      "",
      "The description.",
      "",
      "## Updates",
      "",
      "### 2026-12-01T09:14:00.000Z u-1",
      "",
      "A reply.",
      "",
    ].join("\n");
    const path = "/tasks/FAC-1.md";
    const file = parseTaskFile(path, text, new Date(0));
    const claim: TaskFileEdit = { fields: { owner: "demo" } };
    const note: TaskFileEdit = { updates: [{ id: "u-2", created: "2026-12-02T10:00:00Z", comment: "A note.\n" }] };
    const claimed = text.replace("owner:", "owner: demo");
    const noted = `${text}\n### 2026-12-02T10:00:00.000Z u-2\n\nA note.\n`;
    const refusal = (edit: TaskFileEdit, result: string, of = file): string => {
      try {
        verifyEditByYamlRead(of, edit, result);
      } catch (error) {
        expect(error).toMatchObject({ name: "TrackerError", kind: "invalid" });
        return (error as Error).message;
      }
      return "no refusal";
    };

    expect(refusal(claim, claimed)).toBe("no refusal");
    expect(refusal(note, noted)).toBe("no refusal");
    expect(refusal({ ...claim, ...note }, noted.replace("owner:", "owner: demo"))).toBe("no refusal");
    expect(verifyEditByYamlRead(file, note, noted)).toMatchObject({ text: noted, owner: null, updates: [{ id: "u-1" }, { id: "u-2", comment: "A note." }] });
    expect(refusal(claim, text.replace("owner:   # none yet\n", "owner: demo"))).toContain(`(file '${path}'), field 'owner': the tracker cannot change this file`);
    expect(refusal(claim, text.replace("owner:", "owner: demo ~"))).toContain(`field 'owner': the tracker cannot change this file, and it did not write it: the result has the value "demo ~"`);
    expect(refusal(claim, text)).toContain("field 'owner'");
    expect(refusal(claim, claimed.replace("dependsOn: [FAC-9]", "dependsOn: [FAC-8]"))).toContain("field 'dependsOn'");
    expect(refusal(claim, claimed.replace("dependsOn: [FAC-9]\n", ""))).toContain("field 'dependsOn'");
    const notTheValue = "a change in the front matter that is not the value of the edit";
    expect(refusal(claim, claimed.replace("   # the note of the human", ""))).toContain(notTheValue);
    expect(refusal(claim, claimed.replace("   # none yet", ""))).toContain(notTheValue);
    expect(refusal(claim, claimed.replace("owner: demo   # none yet\ndependsOn: [FAC-9]\n", "dependsOn: [FAC-9]\nowner: demo   # none yet\n"))).toContain(notTheValue);
    expect(refusal(claim, claimed.replace("created: 2026-12-01T08:00:00.000Z", "created:  2026-12-01T08:00:00.000Z"))).toContain(notTheValue);
    const windows = parseTaskFile(path, text.replaceAll("\n", "\r\n"), new Date(0));
    const windowsClaimed = claimed.replaceAll("\n", "\r\n");
    expect(refusal(claim, windowsClaimed, windows)).toBe("no refusal");
    expect(refusal(claim, windowsClaimed.replace("---\r\nA task", "---\nA task"), windows)).toContain(notTheValue);
    expect(refusal(claim, claimed.replace("A reply.", "A reply"))).toContain("a change in the text below the front matter");
    expect(refusal(claim, `${claimed}\n`)).toContain("a change in the text below the front matter");
    expect(refusal(note, noted.replace("A reply.", "A reply"))).toContain("field 'updates'");
    expect(refusal(note, noted.replace("The description.", "The description"))).toContain("field 'updates'");
    expect(refusal(note, noted.replace("A note.", "A different note."))).toContain("field 'updates'");
    expect(refusal(note, noted.replace("u-2", "u-3"))).toContain("field 'updates'");
    expect(refusal(note, noted.replace("10:00:00.000Z u-2", "10:00:01.000Z u-2"))).toContain("field 'updates'");
    expect(refusal(note, noted.replace("dependsOn: [FAC-9]", "dependsOn: []"))).toContain("field 'dependsOn'");
    expect(refusal(note, text)).toContain("field 'updates'");
  });
});

describe("file tracker: the check of a new task file", () => {
  test("verifyNewTaskByYamlRead refuses each text that does not give the task", () => {
    const path = "/tasks/FAC-7.md";
    const created = new Date("2026-12-01T08:00:00.000Z");
    const task: NewTask = {
      desc: "Fix: the `a: b` case\n\nThe description.\n\n## Updates\n\nMore text.",
      status: "ready",
      dependsOn: ["FAC-6", "a: b"],
    };
    const { text } = newTaskFile(path, "FAC-7", task, created);
    const refusal = (result: string): string => {
      try {
        verifyNewTaskByYamlRead(path, "FAC-7", task, created, result);
      } catch (error) {
        expect(error).toMatchObject({ name: "TrackerError", kind: "invalid" });
        expect((error as Error).message).toContain(`task FAC-7 (file '${path}'), field '`);
        expect((error as Error).message).toContain("the tracker cannot write this task, and it did not write a file");
        return (error as Error).message;
      }
      return "no refusal";
    };

    expect(() => newTaskFile(path, "FAC-7", { ...task, dependsOn: ["[[FAC-6]]"] }, created)).toThrow(
      `task FAC-7 (file '${path}'), field 'dependsOn': the tracker cannot write this task, and it did not write a file`,
    );
    expect(() => newTaskFile(path, "FAC-7", { ...task, desc: "\n" }, created)).toThrow("field 'desc'");

    expect(text).toBe(
      '---\nid: FAC-7\nstatus: ready\nowner:\ndependsOn: [FAC-6, "a: b"]\ncreated: 2026-12-01T08:00:00.000Z\n---\n' +
        "Fix: the `a: b` case\n\nThe description.\n\n\\## Updates\n\nMore text.\n",
    );
    expect(refusal(text)).toBe("no refusal");
    expect(refusal(text.replace("status: ready", "status: [ready"))).toContain("field 'front matter'");
    expect(refusal(text.replace('"a: b"', "a: b"))).toContain("field 'dependsOn'");
    expect(refusal(text.replace("[FAC-6,", "[FAC-5,"))).toContain(
      `field 'dependsOn': the tracker cannot write this task, and it did not write a file: a read of the new file gives ["FAC-5","a: b"]`,
    );
    expect(refusal(text.replace("id: FAC-7", "id: FAC-8"))).toContain("field 'id'");
    expect(refusal(text.replace("status: ready", "status: backlog"))).toContain("field 'status'");
    expect(refusal(text.replace("owner:", "owner: demo"))).toContain("field 'owner'");
    expect(refusal(text.replace("created: 2026-12-01T08:00:00.000Z", "created: 2026-12-01T08:00:01.000Z"))).toContain("field 'created'");
    expect(refusal(text.replace("\\## Updates", "## Updates"))).toContain("field 'updates'");
    expect(refusal(text.replace("More text.", "More text"))).toContain("field 'desc'");
    expect(refusal(`${text}\n## Updates\n\n### 2026-12-01T09:14:00.000Z u-1\n\nAn update.\n`)).toContain("field 'updates'");
  });
});

describe("file tracker: two writers", () => {
  test("two processes change one task at the same time, and the file holds both changes", async () => {
    const { dir, tracker } = await _makeTracker(FIXTURE_NAMES);

    for (const id of FIXTURE_NAMES) {
      const before = await tracker.updateTask(id);
      const [first, second] = [_update(`u-first-${id}`, "From the first process."), _update(`u-second-${id}`, "From the second process.")];
      const programs = await Promise.all([
        _startUpdate(dir, id, { newStatus: "inProgress", owner: { ownerName: "first" }, updates: [first] }),
        _startUpdate(dir, id, { updates: [second] }),
      ]);
      const results = await Promise.all(programs.map((program) => program.finish()));

      expect(results.map((result) => result.error)).toEqual([undefined, undefined]);
      const after = await tracker.updateTask(id);
      expect(after).toMatchObject({ id, status: "inProgress", owner: { ownerName: "first" }, desc: before.desc });
      expect(after.updates.slice(0, before.updates.length)).toEqual(before.updates);
      expect(after.updates.slice(before.updates.length).sort((left, right) => left.id.localeCompare(right.id))).toEqual([first, second]);
    }
    expect((await readdir(dir)).sort()).toEqual([...FIXTURE_NAMES.map((name) => `${name}.md`), "Tasks.base"]);
  });

  test(
    "a lock file that stays makes updateTask fail, and the error names the file",
    async () => {
      const { dir, tracker } = await _makeTracker(["FAC-1"]);
      const lock = join(dir, ".FAC-1.md.lock");
      await writeFile(lock, "0\n");
      const fixture = await readFile(join(FIXTURES, "FAC-1.md"), "utf8");

      const error = await _rejection(tracker.updateTask("FAC-1", "inProgress"));

      expect(error.message).toContain(`the lock file '${lock}' stayed for more than ${LOCK_WAIT_MS} ms`);
      expect(error.message).toContain("If no process writes to the task directory, delete the file.");
      expect(await readFile(join(dir, "FAC-1.md"), "utf8")).toBe(fixture);
    },
    LOCK_WAIT_MS + 5000,
  );

  test(
    "a lock file of the file of the next task that stays makes createTask fail, and the tracker writes no task file",
    async () => {
      const { dir, tracker } = await _makeTracker();
      const lock = join(dir, ".FAC-1.md.lock");
      await writeFile(lock, "0\n");

      const error = await _rejection(tracker.createTask("A task", true, []));

      expect(error.message).toContain(`the lock file '${lock}' stayed for more than ${LOCK_WAIT_MS} ms`);
      expect((await readdir(dir)).sort()).toEqual([".FAC-1.md.lock", "Tasks.base"]);
    },
    LOCK_WAIT_MS + 5000,
  );
});

describe("file tracker: creation", () => {
  test("writes Tasks.base with documented top-level keys only and a column for each front matter key, and the tracker does not list it", async () => {
    const { dir, tracker } = await _makeTracker();

    const base = parse(await readFile(join(dir, "Tasks.base"), "utf8"));

    expect(DOCUMENTED_BASE_KEYS).toEqual(expect.arrayContaining(Object.keys(base)));
    expect(base.views).toEqual([
      {
        type: "table",
        name: "Tasks",
        groupBy: { property: "note.status", direction: "ASC" },
        order: ["file.name", "note.id", "note.status", "note.owner", "note.dependsOn", "note.created"],
      },
    ]);
    expect(await _allTasks(tracker)).toEqual([]);
    const task = await tracker.createTask("A task", true, []);
    const keys = Object.keys(await _readFrontMatter(join(dir, `${task.id}.md`)));
    expect(base.views[0].order.slice(1)).toEqual(keys.map((key) => `note.${key}`));
  });

  test("does not change a Tasks.base that exists", async () => {
    const dir = await _makeDir();
    await writeFile(join(dir, "Tasks.base"), "views: []\n");

    createFileTracker({ dir, idPrefix: "FAC" });

    expect(await readFile(join(dir, "Tasks.base"), "utf8")).toBe("views: []\n");
  });

  test("fails for a path that is not a directory, and for an id prefix that is not valid", async () => {
    const dir = await _makeDir();
    const failure = (options: { dir: string; idPrefix: string }): Error => {
      try {
        createFileTracker(options);
      } catch (error) {
        return error as Error;
      }
      throw new Error("createFileTracker did not fail");
    };

    const noDirectory = failure({ dir: join(dir, "absent"), idPrefix: "FAC" });
    const badPrefix = failure({ dir, idPrefix: "a/b" });
    const hiddenPrefix = failure({ dir, idPrefix: ".FAC" });

    expect(noDirectory).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(noDirectory.message).toContain(`the tracker directory '${join(dir, "absent")}' is not a directory`);
    expect(badPrefix).toMatchObject({ name: "TrackerError", kind: "invalid" });
    expect(badPrefix.message).toContain("the id prefix 'a/b' of the tracker is not valid");
    expect(hiddenPrefix.message).toContain("the id prefix '.FAC' of the tracker is not valid");
    expect(await readdir(dir)).toEqual([]);
  });
});

const FIXTURES = join(import.meta.dir, "..", "..", "..", "tests", "fixtures", "tasks");
const FIXTURE_NAMES = ["FAC-1", "FAC-2", "FAC-3", "FAC-4", "FAC-5"];
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const DOCUMENTED_BASE_KEYS = ["filters", "formulas", "properties", "summaries", "views"];

const EXAMPLE_TASK_FILE = `---
id: FAC-12
status: ready
owner:
dependsOn: [FAC-11]
created: 2026-12-01T09:00:00.000Z
---
Add retry with backoff to the upload client

- The upload client tries again 3 times on a 5xx response.

## Updates

### 2026-12-01T09:14:00.000Z u-4f2a

Question: which status codes count?
`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function _makeTracker(fixtures: string[] = []): Promise<{ dir: string; tracker: TrackerClient }> {
  const dir = await _makeDir();
  for (const name of fixtures) await cp(join(FIXTURES, `${name}.md`), join(dir, `${name}.md`));
  return { dir, tracker: createFileTracker({ dir, idPrefix: "FAC" }) };
}

async function _makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "factory-file-tracker-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function _update(id: string, comment: string): TaskUpdate {
  return { id, created: "2026-12-02T10:00:00.000Z", comment };
}

async function _edit(path: string, change: (text: string) => string): Promise<void> {
  await writeFile(path, change(await readFile(path, "utf8")));
}

async function _allTasks(tracker: TrackerClient): Promise<Task[]> {
  const tasks: Task[] = [];
  for (const status of STATUSES) tasks.push(...(await tracker.getTasks(status)));
  return tasks;
}

async function _checkEachEdit(tracker: TrackerClient, path: string, id: string, where: string): Promise<void> {
  const steps: Array<{ run: () => Promise<unknown>; changes: Record<string, unknown>; grows?: boolean }> = [
    { run: () => tracker.getTasks("ready"), changes: { id } },
    { run: () => tracker.updateTask(id, "inProgress", undefined, { ownerName: "demo" }), changes: { status: "inProgress", owner: "demo" } },
    { run: () => tracker.updateTask(id, undefined, [_update("u-each-edit", "A note.\n\nWith two lines.")]), changes: {}, grows: true },
    { run: () => tracker.updateTask(id, "done", undefined, null), changes: { status: "done", owner: null } },
  ];
  const partsOf = (text: string) => {
    const lines = text.split("\n");
    const close = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
    const frontMatter: Record<string, unknown> = parse(`${lines.slice(1, close).join("\n")}\n`) ?? {};
    return { frontMatter, fieldLines: lines.slice(1, close), closing: lines[close], body: lines.slice(close + 1).join("\n") };
  };

  for (const [index, step] of steps.entries()) {
    const stepWhere = `${where}, edit ${index + 1}`;
    const before = await readFile(path, "utf8");
    await step.run();
    const after = await readFile(path, "utf8");
    const [old, now] = [partsOf(before), partsOf(after)];

    const expected = { ...old.frontMatter, ...step.changes };
    if (after !== before && !old.frontMatter.created) {
      expect(now.frontMatter.created, stepWhere).toMatch(ISO_TIME);
      expected.created = now.frontMatter.created;
    }
    expect(now.frontMatter, stepWhere).toEqual(expected);

    const keys = [...Object.keys(step.changes), "created"];
    const outside = (lines: string[]) => lines.filter((line) => !keys.some((key) => line.startsWith(`${key}:`)));
    expect(outside(now.fieldLines), stepWhere).toEqual(outside(old.fieldLines));
    expect(now.closing, stepWhere).toBe(old.closing);
    if (step.grows) {
      expect(now.body.startsWith(old.body) && now.body.length > old.body.length, stepWhere).toBe(true);
    } else {
      expect(now.body, stepWhere).toBe(old.body);
    }
    if (before.includes("\r\n")) expect(after.replaceAll("\r\n", ""), stepWhere).not.toMatch(/[\r\n]/);
  }
}

async function _readLines(path: string): Promise<string[]> {
  return (await readFile(path, "utf8")).split("\n");
}

async function _readFrontMatter(path: string): Promise<Record<string, unknown>> {
  const text = await readFile(path, "utf8");
  return parse(text.slice(4, text.indexOf("\n---", 4)));
}

function _captureWarnings(): () => string[] {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  cleanups.push(() => warn.mockRestore());
  return () => warn.mock.calls.map((call) => String(call[0]));
}

async function _rejection(call: Promise<unknown>): Promise<Error> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof Error)) throw new Error("the call did not fail");
  return error;
}

async function _startUpdate(
  dir: string,
  id: string,
  args: { newStatus?: Status; updates?: TaskUpdate[]; owner?: Owner | null },
): Promise<{ finish(): Promise<{ task?: Task; error?: string }> }> {
  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "test-programs", "update.ts"), dir, id, JSON.stringify(args)],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  const readUntil = async (isComplete: () => boolean): Promise<void> => {
    while (!isComplete()) {
      const { value, done } = await reader.read();
      if (done) return;
      output += decoder.decode(value, { stream: true });
    }
  };
  await readUntil(() => output.includes("ready\n"));
  return {
    async finish() {
      await child.stdin.end();
      await readUntil(() => false);
      const status = await child.exited;
      if (status !== 0) throw new Error(`the update program of task ${id} ended with the status ${status}: ${output}`);
      return JSON.parse(output.slice(output.indexOf("ready\n") + "ready\n".length));
    },
  };
}
