import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { KEPT_DIR, makeProject, PACKAGE_ROOT, type Project } from "./project.ts";

let project: Project | null = null;
let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "factory-project-test-"));
});

afterEach(async () => {
  await project?.close();
  project = null;
  rmSync(scratch, { recursive: true, force: true });
});

describe("makeProject", () => {
  test("builds a repository with one commit on main, and `git worktree add` from main works in it", async () => {
    project = await makeProject({ name: "rig-project", tasks: [] });
    const worktree = join(project.stateDir, "workspaces", "FAC-1");

    project.git(project.projectDir, "worktree", "add", "--quiet", "-b", "factory/FAC-1", worktree, "main");

    expect(readFileSync(join(worktree, "greet.sh"), "utf8")).toContain('echo "hello"');
    expect(Bun.spawnSync(["sh", "check.sh"], { cwd: worktree }).exitCode).toBe(0);
    expect(project.gitStatus(project.projectDir, "rev-parse", "--verify", "--quiet", "refs/heads/factory/FAC-1")).toBe(0);
    expect(project.gitStatus(project.projectDir, "diff", "--quiet", "main", "factory/FAC-1")).toBe(0);
    expect(project.gitStatus(project.projectDir, "diff", "--quiet", "HEAD")).toBe(0);
    project.pass();
  });

  test("puts each part in a temporary directory outside this repository", async () => {
    const taskFile = _writeTaskFile("FAC-7.md");
    project = await makeProject({ name: "rig-project", tasks: [taskFile] });

    expect(project.root.startsWith(PACKAGE_ROOT)).toBe(false);
    expect(project.root.startsWith(tmpdir())).toBe(true);
    expect<string>(project.projectDir).toBe(join(project.root, "rig-project"));
    expect(readdirSync(project.trackerDir)).toEqual(["FAC-7.md"]);
    expect(readFileSync(join(project.trackerDir, "FAC-7.md"), "utf8")).toBe(readFileSync(taskFile, "utf8"));
    expect(project.trackerDir.startsWith(project.projectDir)).toBe(false);
    expect(readFileSync(project.promptFile, "utf8")).not.toBe("");
    expect(project.env.XDG_STATE_HOME).toBe(join(project.root, "state"));
    expect<string>(project.stateDir).toBe(join(project.root, "state", "factory", "rig-project"));
    expect(project.env.HOME).toBe(process.env.HOME!);
    project.pass();
  });

  test("writes a factory.yaml with each key, and the config keys of the test replace the keys of makeProject", async () => {
    project = await makeProject({
      name: "rig-project",
      tasks: [],
      config: { slots: 1, schedule: [{ name: "clean-up", everyMs: 1000, promptFile: ".factory/implementer.md" }] },
    });

    expect(parse(readFileSync(project.configFile, "utf8"))).toEqual({
      project: "rig-project",
      slots: 1,
      pollIntervalMs: 200,
      maxRetries: 3,
      retryDelayMs: 200,
      tracker: { dir: project.trackerDir, idPrefix: "FAC" },
      workspace: { type: "worktree", repo: ".", baseBranch: "main" },
      harness: { type: "claude", command: ["claude"] },
      agent: { model: "haiku", promptFile: ".factory/implementer.md", tools: [] },
      workspaceFiles: { blueprints: [], agents: [], skills: [] },
      schedule: [{ name: "clean-up", everyMs: 1000, promptFile: ".factory/implementer.md" }],
      logger: { type: "file" },
    });
    expect(project.promptFile).toBe(join(project.projectDir, ".factory", "implementer.md"));
    project.pass();
  });

  test("uses the harness command of the test when it gives one", async () => {
    project = await makeProject({ name: "rig-project", tasks: [], config: { harness: { type: "claude", command: ["claude", "--strict-mcp-config"] } } });

    expect(parse(readFileSync(project.configFile, "utf8")).harness).toEqual({ type: "claude", command: ["claude", "--strict-mcp-config"] });
    project.pass();
  });

  test("does not change the variables of the test process", async () => {
    const before = { ...process.env };

    project = await makeProject({ name: "rig-project", tasks: [] });

    expect({ ...process.env }).toEqual(before);
    expect(project.env.XDG_STATE_HOME).not.toBe(process.env.XDG_STATE_HOME);
    project.pass();
  });

  test("no git command of the rig uses a repository that a git variable of the caller names", async () => {
    const victim = await makeProject({ name: "rig-victim", tasks: [] });
    const head = (): string => readFileSync(join(victim.projectDir, ".git", "refs", "heads", "main"), "utf8");
    const before = head();
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
    process.env.GIT_DIR = join(victim.projectDir, ".git");
    process.env.GIT_WORK_TREE = victim.projectDir;
    process.env.GIT_INDEX_FILE = join(victim.projectDir, ".git", "index");
    try {
      project = await makeProject({ name: "rig-project", tasks: [] });
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }

    expect(head()).toBe(before);
    expect(project.gitStatus(project.projectDir, "rev-parse", "--verify", "--quiet", "main")).toBe(0);
    expect(Object.keys(project.env).filter((name) => ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"].includes(name))).toEqual([]);
    victim.pass();
    await victim.close();
    project.pass();
  });

  test("fails for a task fixture or a name that does not exist or is not valid", async () => {
    await expect(makeProject({ name: "rig-project", tasks: ["FAC-999"] })).rejects.toThrow(
      `no task fixture 'FAC-999' (${join(PACKAGE_ROOT, "tests", "fixtures", "tasks", "FAC-999.md")}). tests/fixtures/tasks/ has: `,
    );
    await expect(makeProject({ name: "rig-project", tasks: [join(scratch, "absent.md")] })).rejects.toThrow("no task fixture");
    await expect(makeProject({ name: "../rig", tasks: [] })).rejects.toThrow('the name "../rig" must have only the characters');
  });
});

describe("Project.close", () => {
  test("removes the directory of a test that passed", async () => {
    const passed = await makeProject({ name: "rig-close-passed", tasks: [] });
    passed.pass();

    await _withKeepSwitch(undefined, () => passed.close());

    expect(existsSync(passed.root)).toBe(false);
    expect(existsSync(join(KEPT_DIR, "rig-close-passed"))).toBe(false);
  });

  test("keeps the directory of a test that did not pass in tests/.kept/<name>/ and prints the path", async () => {
    const failed = await makeProject({ name: "rig-close-failed", tasks: [_writeTaskFile("FAC-1.md")] });
    const kept = join(KEPT_DIR, "rig-close-failed");

    const printed = await _withKeepSwitch(undefined, () => _printedBy(() => failed.close()));

    try {
      expect(kept).toBe(join(PACKAGE_ROOT, "tests", ".kept", "rig-close-failed"));
      expect(printed).toEqual([`[kept] project rig-close-failed (did not pass): ${kept}`]);
      expect(existsSync(failed.root)).toBe(false);
      expect(existsSync(join(kept, "tasks", "FAC-1.md"))).toBe(true);
      expect(existsSync(join(kept, "rig-close-failed", "factory.yaml"))).toBe(true);
    } finally {
      rmSync(kept, { recursive: true, force: true });
    }
  });

  test("keeps the directory after `fail`, also when the test called `pass`", async () => {
    const failed = await makeProject({ name: "rig-close-fail-call", tasks: [] });
    failed.pass();
    failed.fail();
    failed.pass();
    const kept = join(KEPT_DIR, "rig-close-fail-call");

    const printed = await _printedBy(() => failed.close());

    try {
      expect(printed).toEqual([`[kept] project rig-close-fail-call (did not pass): ${kept}`]);
    } finally {
      rmSync(kept, { recursive: true, force: true });
    }
  });

  test("with FACTORY_TEST_KEEP=1, keeps the directory of a test that passed", async () => {
    const passed = await makeProject({ name: "rig-close-keep", tasks: [] });
    passed.pass();
    const kept = join(KEPT_DIR, "rig-close-keep");

    const printed = await _withKeepSwitch("1", () => _printedBy(() => passed.close()));

    try {
      expect(printed).toEqual([`[kept] project rig-close-keep: ${kept}`]);
      expect(existsSync(join(kept, "rig-close-keep", "greet.sh"))).toBe(true);
    } finally {
      rmSync(kept, { recursive: true, force: true });
    }
  });

  test("runs each step of onClose in reverse order", async () => {
    const closing = await makeProject({ name: "rig-close-steps", tasks: [] });
    const steps: string[] = [];
    closing.onClose(() => void steps.push("first"));
    closing.onClose(async () => void steps.push("second"));
    closing.pass();

    await _withKeepSwitch(undefined, () => closing.close());

    expect(steps).toEqual(["second", "first"]);
  });
});

function _writeTaskFile(name: string): string {
  const file = join(scratch, name);
  writeFileSync(file, "---\nid: FAC-7\nstatus: ready\n---\nAdd a farewell to greet.sh\n");
  return file;
}

async function _withKeepSwitch<T>(value: "1" | undefined, action: () => Promise<T>): Promise<T> {
  const before = process.env.FACTORY_TEST_KEEP;
  if (value === undefined) delete process.env.FACTORY_TEST_KEEP;
  else process.env.FACTORY_TEST_KEEP = value;
  try {
    return await action();
  } finally {
    if (before === undefined) delete process.env.FACTORY_TEST_KEEP;
    else process.env.FACTORY_TEST_KEEP = before;
  }
}

async function _printedBy(action: () => Promise<void>): Promise<string[]> {
  const printed: string[] = [];
  const log = console.log;
  console.log = (...values: unknown[]) => void printed.push(values.join(" "));
  try {
    await action();
  } finally {
    console.log = log;
  }
  return printed;
}
