import { afterEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES_DIR, makeProject, type Project } from "./project.ts";
import { editTask, readTask, writeTask } from "./tasks.ts";

let project: Project | null = null;

afterEach(async () => {
  await project?.close();
  project = null;
});

test("writeTask, editTask, and readTask change a task file as an editor does", async () => {
  project = await makeProject({ name: "support-tasks", tasks: ["FAC-1"] });

  writeTask(project, "FAC-9", "---\nid: FAC-9\nstatus: backlog\n---\nA new task\n\nThe body.\n");
  editTask(project, "FAC-9", (text) => text.replace("status: backlog", "status: ready"));
  editTask(project, "FAC-1", (text) => `${text}\nOne more line.\n`);

  expect(readTask(project, "FAC-9")).toEqual({
    text: "---\nid: FAC-9\nstatus: ready\n---\nA new task\n\nThe body.\n",
    frontMatter: { id: "FAC-9", status: "ready" },
    body: "A new task\n\nThe body.\n",
  });
  expect(readTask(project, "FAC-1").body).toStartWith("Create hello.txt\n\n");
  expect(readTask(project, "FAC-1").body).toEndWith("- `sh check.sh` passes.\n\nOne more line.\n");
  expect(readdirSync(project.trackerDir).sort()).toEqual(["FAC-1.md", "FAC-9.md"]);
  project.pass();
});

test("readTask fails for a file with no front matter", async () => {
  project = await makeProject({ name: "support-tasks", tasks: [] });
  writeTask(project, "FAC-9", "no front matter\n");

  expect(() => readTask(project!, "FAC-9")).toThrow("FAC-9.md has no front matter between two '---' lines");
  project.pass();
});

test("each task fixture has the front matter keys of a task file, and its file name is its id", async () => {
  const names = readdirSync(join(FIXTURES_DIR, "tasks")).map((file) => file.replace(/\.md$/, ""));
  project = await makeProject({ name: "support-tasks", tasks: names });

  expect(names.sort()).toEqual(["FAC-1", "FAC-2", "FAC-3", "FAC-4", "FAC-5"]);
  for (const name of names) {
    const { frontMatter } = readTask(project, name);
    expect(Object.keys(frontMatter)).toEqual(["id", "status", "owner", "dependsOn", "created"]);
    expect(frontMatter).toMatchObject({ id: name, status: "ready", owner: null });
  }
  project.pass();
});
