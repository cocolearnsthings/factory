import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimStateDir, defaultStateDir, isFreeFor, ownerOf, uniqueProjectName } from "./state-dir.ts";

test("the state directory follows XDG_STATE_HOME when the variable is set", () => {
  expect(defaultStateDir("demo", { XDG_STATE_HOME: "/scenario/state", HOME: "/home/user" })).toBe("/scenario/state/factory/demo");
});

test("the state directory is <HOME>/.local/state/factory/<project> when XDG_STATE_HOME is absent or empty", () => {
  expect(defaultStateDir("demo", { HOME: "/home/user" })).toBe("/home/user/.local/state/factory/demo");
  expect(defaultStateDir("demo", { XDG_STATE_HOME: "", HOME: "/home/user" })).toBe("/home/user/.local/state/factory/demo");
});

test("two projects have two state directories below one state root", () => {
  const env = { XDG_STATE_HOME: "/scenario/state" };

  expect(defaultStateDir("first", env)).toBe("/scenario/state/factory/first");
  expect(defaultStateDir("second", env)).toBe("/scenario/state/factory/second");
});

test("with no `env`, the state directory follows the variables of the process", () => {
  expect(defaultStateDir("demo")).toBe(defaultStateDir("demo", process.env));
});

test("a variable that is not an absolute path fails with the variable and the value", () => {
  expect(() => defaultStateDir("demo", { XDG_STATE_HOME: "state", HOME: "/home/user" })).toThrow(
    'stateDir: the variable XDG_STATE_HOME is "state". It must be an absolute path.',
  );
  expect(() => defaultStateDir("demo", { HOME: "user" })).toThrow('stateDir: the variable HOME is "user". It must be an absolute path.');
});

test("an environment with no XDG_STATE_HOME and no HOME fails with the two names", () => {
  expect(() => defaultStateDir("demo", {})).toThrow("stateDir: the variables XDG_STATE_HOME and HOME are not set.");
});

test("a state directory that no project claimed has no owner, and each project can use it", () => {
  const { stateDir, projectDir } = _makeStateDirAndProjects();

  expect(ownerOf(stateDir)).toBeNull();
  expect(isFreeFor(projectDir.first, stateDir)).toBe(true);
  expect(isFreeFor(projectDir.second, stateDir)).toBe(true);
});

test("the project that claims a state directory owns it, and a second claim of the same project changes nothing", () => {
  const { stateDir, projectDir } = _makeStateDirAndProjects();

  claimStateDir(stateDir, projectDir.first);
  claimStateDir(stateDir, projectDir.first);

  expect(ownerOf(stateDir)).toBe(projectDir.first);
  expect(isFreeFor(projectDir.first, stateDir)).toBe(true);
  expect(isFreeFor(projectDir.second, stateDir)).toBe(false);
});

test("a claim of a state directory that a different project owns fails with the owner, and the owner stays", () => {
  const { stateDir, projectDir } = _makeStateDirAndProjects();
  claimStateDir(stateDir, projectDir.first);

  expect(() => claimStateDir(stateDir, projectDir.second)).toThrow(
    `the project in ${projectDir.first} owns the state directory ${stateDir}. One state directory serves one project. Start the command again.`,
  );
  expect(ownerOf(stateDir)).toBe(projectDir.first);
});

test("a project directory with no `factory.yaml` owns nothing, and a different project can claim its state directory", () => {
  const { stateDir, projectDir } = _makeStateDirAndProjects();
  claimStateDir(stateDir, projectDir.first);
  rmSync(join(projectDir.first, "factory.yaml"));

  expect(ownerOf(stateDir)).toBeNull();
  claimStateDir(stateDir, projectDir.second);
  expect(ownerOf(stateDir)).toBe(projectDir.second);
});

test("an owner file that does not name a project directory fails with the file and what to do", () => {
  const { stateDir } = _makeStateDirAndProjects();
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "project.json"), "{}\n");

  expect(() => ownerOf(stateDir)).toThrow(
    `the file ${join(stateDir, "project.json")} holds "{}\\n", which is not \`{"projectDir": "<absolute path>"}\`. ` +
      "The file names the project that owns the state directory. Remove the file. The next `factory run` writes it again.",
  );
});

test("the unique name of a project is its name and 8 hexadecimal digits: one directory gives one name, and two directories give two names", () => {
  const { projectDir } = _makeStateDirAndProjects();

  const name = uniqueProjectName("demo", projectDir.first);

  expect(name).toMatch(/^demo-[0-9a-f]{8}$/);
  expect(uniqueProjectName("demo", projectDir.first)).toBe(name);
  expect(uniqueProjectName("demo", projectDir.second)).not.toBe(name);
});

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function _makeStateDirAndProjects(): { stateDir: string; projectDir: { first: string; second: string } } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-state-dir-")));
  roots.push(root);
  const projectDir = { first: join(root, "first", "demo"), second: join(root, "second", "demo") };
  for (const directory of Object.values(projectDir)) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "factory.yaml"), "");
  }
  return { stateDir: join(root, "state", "factory", "demo"), projectDir };
}
