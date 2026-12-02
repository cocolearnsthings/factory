import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { absolutePath, PATH_PART_PATTERN, type Spec, type WorkspaceSpec } from "../../config/types.ts";
import { memoryLogger, nullLogger } from "../../logger/index.ts";
import { type Command, type Connection, LaunchException, type Workspace, type WorkspaceEnvironment } from "../types.ts";
import { workspaceKey } from "./key.ts";
import { createWorktreeEnvironment } from "./worktree.ts";

describe("setup", () => {
  test("setup creates the root, and a second call changes nothing", async () => {
    const { repo, root, spec } = await _makeRepo();
    const environment = createWorktreeEnvironment({ env: ENV, logger: nullLogger });
    const refs = _refs(repo);

    await environment.setup(spec);
    await writeFile(join(root, "made-after-setup"), "marker");
    await environment.setup(spec);

    expect(await readdir(root)).toEqual(["made-after-setup"]);
    expect(_refs(repo)).toBe(refs);
  });

  test("setup on a directory that is not a repository fails with the path", async () => {
    const { outside, root, spec, workspaceSpec } = await _makeRepo();
    const environment = createWorktreeEnvironment({ env: ENV, logger: nullLogger });

    const error = await _rejection(environment.setup({ ...spec, workspace: { ...workspaceSpec, repo: outside } }));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain(`'${outside}'`);
    expect(error.message).toContain(`git -C ${outside} rev-parse --git-dir`);
    expect(error.message).toContain("not a git repository");
    expect(existsSync(root)).toBe(false);
  });

  test("setup with a base branch that `origin` does not have fails with the branch and the repository", async () => {
    const { repo, root, spec, workspaceSpec } = await _makeRepo();
    const environment = createWorktreeEnvironment({ env: ENV, logger: nullLogger });
    _git(repo, ["branch", "only-local"]);

    const error = await _rejection(environment.setup({ ...spec, workspace: { ...workspaceSpec, baseBranch: "only-local" } }));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("the base branch 'only-local' from the remote 'origin'");
    expect(error.message).toContain(`'${repo}'`);
    expect(existsSync(root)).toBe(false);
  });

  test("setup on a repository with no remote `origin` fails and gives the command that adds the remote", async () => {
    const { repo, root, spec } = await _makeRepo();
    const environment = createWorktreeEnvironment({ env: ENV, logger: nullLogger });
    _git(repo, ["remote", "remove", "origin"]);

    const error = await _rejection(environment.setup(spec));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain(`the repository '${repo}' has no remote 'origin'`);
    expect(error.message).toContain(`git -C ${repo} remote add origin <address>`);
    expect(error.message).toContain("push the branch 'main'");
    expect(existsSync(root)).toBe(false);
  });

  test("setup and prepare fail for a workspace spec of a different type and name the type", async () => {
    const { environment, spec } = await _makeProject();
    const devbox: WorkspaceSpec = {
      type: "devbox",
      coderUrl: "https://coder.example.invalid",
      repo: "/home/coder/work/demo",
      baseBranch: "main",
      setupCommand: null,
      template: "t",
      preset: "p",
      maxWorkspaces: 1,
      poolSize: 0,
    };

    for (const call of [environment.setup({ ...spec, workspace: devbox }), environment.prepare("FAC-1", devbox)]) {
      const error = await _rejection(call);

      expect(error.reason).toBe("failed");
      expect(error.message).toContain("'devbox'");
      expect(error.message).toContain("'worktree'");
    }
  });
});

describe("prepare", () => {
  test("prepare of a new key gives a worktree below root, on the new branch factory/<key>, at the commit that `origin` has for the base branch", async () => {
    const { environment, dir, origin, repo, root, workspaceSpec } = await _makeProject();
    _pushCommitToMainOf(origin, join(dir, "clone-of-a-different-machine"));

    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    expect(workspace).toMatchObject({
      type: "worktree",
      key: "FAC-1",
      branch: "factory/FAC-1",
      workingDir: join(root, "FAC-1"),
    });
    expect(await readdir(root)).toEqual(["FAC-1"]);
    expect(existsSync(join(workspace.workingDir, "README.md"))).toBe(true);
    expect(_gitOutput(workspace.workingDir, ["symbolic-ref", "HEAD"])).toBe("refs/heads/factory/FAC-1");
    expect(_gitOutput(workspace.workingDir, ["rev-parse", "HEAD"])).toBe(_gitOutput(origin, ["rev-parse", "main"]));
    expect(_gitOutput(workspace.workingDir, ["rev-parse", "HEAD"])).not.toBe(_gitOutput(repo, ["rev-parse", "main"]));
  });

  test("the setup command of a workspace has the working directory and the environment of the harness command", async () => {
    const { environment, spec, workspaceSpec } = await _makeProject();

    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const { cwd, entireEnv } = workspace.startHarnessCommand(spec);

    expect(workspace.setupCommand(["sh", "-c", "bun install"])).toMatchObject({ argv: ["sh", "-c", "bun install"], cwd, entireEnv });
  });

  test("a second prepare of one key gives the same workspace and keeps its files", async () => {
    const { environment, repo, root, workspaceSpec } = await _makeProject();

    const first = await environment.prepare("FAC-1", workspaceSpec);
    await writeFile(join(first.workingDir, "made-after-prepare"), "marker");
    const second = await environment.prepare("FAC-1", workspaceSpec);
    const other = await environment.prepare("FAC-2", workspaceSpec);

    expect(_dataOf(second)).toEqual(_dataOf(first));
    expect(await readFile(join(second.workingDir, "made-after-prepare"), "utf8")).toBe("marker");
    expect(other.workingDir).not.toBe(first.workingDir);
    expect((await readdir(root)).sort()).toEqual(["FAC-1", "FAC-2"]);
    expect((await readdir(join(repo, ".git", "worktrees"))).sort()).toEqual(["FAC-1", "FAC-2"]);
  });

  test("a second prepare of one key works for a root that is a symbolic link", async () => {
    const { environment, dir, root, workspaceSpec } = await _makeProject();
    const link = join(dir, "link-to-root");
    await symlink(root, link);
    const throughLink: WorkspaceSpec = { ...workspaceSpec, root: link };

    const first = await environment.prepare("FAC-1", throughLink);
    const second = await environment.prepare("FAC-1", throughLink);

    expect<string>(first.workingDir).toBe(join(root, "FAC-1"));
    expect(_dataOf(second)).toEqual(_dataOf(first));
  });

  test("a second prepare of one key uses the worktree after the agent checked out a branch of its own", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const first = await environment.prepare("FAC-1", workspaceSpec);
    _git(first.workingDir, ["checkout", "--quiet", "-b", "branch-of-agent"]);

    const second = await environment.prepare("FAC-1", workspaceSpec);

    expect(_dataOf(second)).toEqual(_dataOf(first));
    expect(_gitOutput(second.workingDir, ["symbolic-ref", "HEAD"])).toBe("refs/heads/branch-of-agent");
  });

  test("8 prepare calls for 8 keys at the same time on one repository all succeed", async () => {
    for (let round = 1; round <= 20; round++) {
      const { environment, root, workspaceSpec } = await _makeProject();
      const keys = Array.from({ length: 8 }, (_, index) => `FAC-${index + 1}`);

      const results = await Promise.allSettled(keys.map((key) => environment.prepare(key, workspaceSpec)));

      expect({ round, failures: _failuresOf(results) }).toEqual({ round, failures: [] });
      for (const key of keys) {
        expect(_gitOutput(join(root, key), ["symbolic-ref", "HEAD"])).toBe(`refs/heads/factory/${key}`);
      }
    }
  }, 120_000);

  test("prepare calls and teardown calls at the same time on one repository all succeed", async () => {
    for (let round = 1; round <= 20; round++) {
      const { environment, root, workspaceSpec } = await _makeProject();
      const old = await Promise.all(["OLD-1", "OLD-2", "OLD-3", "OLD-4"].map((key) => environment.prepare(key, workspaceSpec)));
      const keys = ["FAC-1", "FAC-2", "FAC-3", "FAC-4"];

      const results = await Promise.allSettled([
        ...old.map((workspace) => environment.teardown(workspace)),
        ...keys.map((key) => environment.prepare(key, workspaceSpec)),
      ]);

      expect({ round, failures: _failuresOf(results) }).toEqual({ round, failures: [] });
      expect((await readdir(root)).sort()).toEqual(keys);
    }
  }, 120_000);

  test("two prepare calls for one key at the same time give one worktree", async () => {
    const { environment, repo, workspaceSpec } = await _makeProject();

    const [first, second] = await Promise.all([
      environment.prepare("FAC-1", workspaceSpec),
      environment.prepare("FAC-1", workspaceSpec),
    ]);

    expect(_dataOf(second)).toEqual(_dataOf(first));
    expect(await readdir(join(repo, ".git", "worktrees"))).toEqual(["FAC-1"]);
  });

  test("prepare succeeds for a key whose branch exists and whose worktree does not", async () => {
    const { environment, repo, workspaceSpec } = await _makeProject();
    _commit(repo, "second commit");
    _git(repo, ["branch", "--quiet", "factory/FAC-1", "main~1"]);

    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    expect(_gitOutput(workspace.workingDir, ["symbolic-ref", "HEAD"])).toBe("refs/heads/factory/FAC-1");
    expect(_gitOutput(workspace.workingDir, ["rev-parse", "HEAD"])).toBe(_gitOutput(repo, ["rev-parse", "main~1"]));
  });

  test("a git failure in prepare gives the command and its output, and a later prepare of the same key succeeds", async () => {
    const { environment, repo, root, workspaceSpec } = await _makeProject();
    const path = join(root, "FAC-1");
    await mkdir(path);
    await writeFile(join(path, "in-the-way"), "not a worktree");

    const error = await _rejection(environment.prepare("FAC-1", workspaceSpec));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain(`'git -C ${repo} worktree add --no-track -b factory/FAC-1 -- ${path} refs/remotes/origin/main' ended with the status 128`);
    expect(error.message).toContain("already exists");
    expect(_branchExists(repo, "factory/FAC-1")).toBe(true);

    await rm(path, { recursive: true });
    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    expect<string>(workspace.workingDir).toBe(path);
    expect(_gitOutput(path, ["symbolic-ref", "HEAD"])).toBe("refs/heads/factory/FAC-1");
  });

  test("prepare after teardown gives the worktree on the kept branch, with the commit that the first workspace made", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const first = await environment.prepare("FAC-1", workspaceSpec);
    await writeFile(join(first.workingDir, "result.txt"), "work of the agent\n");
    _git(first.workingDir, ["add", "result.txt"]);
    _commit(first.workingDir, "work of the agent");
    const commit = _gitOutput(first.workingDir, ["rev-parse", "HEAD"]);
    await environment.teardown(first);

    const second = await environment.prepare("FAC-1", workspaceSpec);

    expect(_dataOf(second)).toEqual(_dataOf(first));
    expect(_gitOutput(second.workingDir, ["symbolic-ref", "HEAD"])).toBe("refs/heads/factory/FAC-1");
    expect(_gitOutput(second.workingDir, ["rev-parse", "HEAD"])).toBe(commit);
    expect(await readFile(join(second.workingDir, "result.txt"), "utf8")).toBe("work of the agent\n");
  });

  test("prepare gives a new worktree on the kept branch after a human removed the directory", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const first = await environment.prepare("FAC-1", workspaceSpec);
    await rm(first.workingDir, { recursive: true });

    const second = await environment.prepare("FAC-1", workspaceSpec);

    expect(_dataOf(second)).toEqual(_dataOf(first));
    expect(_gitOutput(second.workingDir, ["symbolic-ref", "HEAD"])).toBe("refs/heads/factory/FAC-1");
  });

  test("prepare gives the new branch no upstream", async () => {
    const { environment, repo, workspaceSpec } = await _makeProject();

    await environment.prepare("FAC-1", workspaceSpec);

    expect(_branchExists(repo, "factory/FAC-1")).toBe(true);
    expect(_gitStatus(repo, ["config", "--get", "branch.factory/FAC-1.merge"])).toBe(1);
  });

  test("a key `../a b` gives a worktree below root", async () => {
    const { environment, dir, root, workspaceSpec } = await _makeProject();

    const workspace = await environment.prepare("../a b", workspaceSpec);

    expect(workspace.key).toBe(workspaceKey("../a b"));
    expect<string>(workspace.workingDir).toBe(join(root, workspace.key));
    expect(existsSync(join(workspace.workingDir, "README.md"))).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["origin.git", "outside", "repo", "workspaces"]);
  });

  test("a key that PATH_PART_PATTERN refuses gives a worktree below root on a branch with the mapped key", async () => {
    const { environment, repo, root, workspaceSpec } = await _makeProject();
    const main = _gitOutput(repo, ["rev-parse", "main"]);
    const keys = ["-D", "-f", "-", "a..b", "x.lock", "x.", ".hidden", "..", ".", "a/b", "FAC-1;x"];

    for (const key of keys) {
      const workspace = await environment.prepare(key, workspaceSpec);

      expect(PATH_PART_PATTERN.test(key)).toBe(false);
      expect(workspace.key).toMatch(PATH_PART_PATTERN);
      expect(workspace.branch).toBe(`factory/${workspace.key}`);
      expect(dirname(workspace.workingDir)).toBe(root);
      expect(_gitOutput(workspace.workingDir, ["symbolic-ref", "HEAD"])).toBe(`refs/heads/${workspace.branch}`);
    }
    expect(await readdir(root)).toHaveLength(keys.length);
    expect(_gitOutput(repo, ["rev-parse", "main"])).toBe(main);
    expect(_gitOutput(repo, ["symbolic-ref", "HEAD"])).toBe("refs/heads/main");
  });

  test("prepare fails for an empty key", async () => {
    const { environment, root, workspaceSpec } = await _makeProject();

    await expect(environment.prepare("", workspaceSpec)).rejects.toThrow("the text is empty");
    expect(await readdir(root)).toEqual([]);
  });

  test("prepare before setup fails and names the root", async () => {
    const { root, workspaceSpec } = await _makeRepo();
    const environment = createWorktreeEnvironment({ env: ENV, logger: nullLogger });

    const error = await _rejection(environment.prepare("FAC-1", workspaceSpec));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain(`'${root}'`);
    expect(error.message).toContain("setup");
  });
});

describe("the workspace", () => {
  test("startHarnessCommand gives the harness command in the worktree with the variables of the environment", async () => {
    const { spec, workspaceSpec } = await _makeRepo();
    const env = { PATH: ENV.PATH, OF_ENVIRONMENT: "yes" };
    const environment = createWorktreeEnvironment({ env, logger: nullLogger });
    await environment.setup(spec);

    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    expect(workspace.startHarnessCommand(spec)).toEqual({
      argv: spec.harness.command,
      cwd: workspace.workingDir,
      entireEnv: env,
      timeoutMs: null,
      loopbackPortsOfFactoryMachine: [],
    });
  });

  test("the health command exits with 0 in a new workspace and with a status other than 0 when the directory is not a worktree", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const health = workspace.getWorkspaceHealthCommand();

    expect(health.argv).toEqual(["git", "-C", workspace.workingDir, "rev-parse", "--is-inside-work-tree"]);
    expect(health.timeoutMs).toBeGreaterThan(0);
    expect((await _result(await environment.exec(workspace, health))).exitCode).toBe(0);

    await rm(join(workspace.workingDir, ".git"));

    expect((await _result(await environment.exec(workspace, health))).exitCode).not.toBe(0);
  });

  test("the health command cannot start after the directory is removed, and exec names the directory", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    await rm(workspace.workingDir, { recursive: true });

    const error = await _rejection(environment.exec(workspace, workspace.getWorkspaceHealthCommand()));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain(`'${workspace.workingDir}'`);
  });
});

describe("exec", () => {
  test("exec runs each process in the workspace", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    await _run(environment, workspace, ["sh", "-c", "printf marker > made-by-exec"]);
    const read = await _run(environment, workspace, ["cat", "made-by-exec"]);

    expect(read).toEqual({ stdout: "marker", stderr: "", exitCode: 0, signal: null });
    expect(await readFile(join(workspace.workingDir, "made-by-exec"), "utf8")).toBe("marker");
  });

  test("exec sends the bytes of writable to the process and gives readable, log, and the exit status separately", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const bytes = new Uint8Array([0, 104, 105, 10, 255]);

    const connection = await environment.exec(workspace, _makeCommand(workspace, ["sh", "-c", "cat; echo err >&2; exit 7"]));
    const writer = connection.writable.getWriter();
    await writer.write(bytes.subarray(0, 2));
    await writer.write(bytes.subarray(2));
    await writer.close();
    const [stdout, stderr, end] = await Promise.all([
      new Response(connection.readable).arrayBuffer(),
      new Response(connection.log).text(),
      connection.ended(),
    ]);

    expect(new Uint8Array(stdout)).toEqual(bytes);
    expect(stderr).toBe("err\n");
    expect(end).toEqual({ exitCode: 7, signal: null });
  });

  test("exec gives the process no terminal", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const script = "if [ -t 0 ] || [ -t 1 ] || [ -t 2 ]; then echo terminal; else echo none; fi";

    const result = await _run(environment, workspace, ["sh", "-c", script]);

    expect(result.stdout).toBe("none\n");
  });

  test("exec passes the argument vector with no shell between", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const argument = "a b'c\"d $PATH; echo x && `id` *";

    const result = await _run(environment, workspace, ["printf", "%s", argument]);

    expect(result).toEqual({ stdout: argument, stderr: "", exitCode: 0, signal: null });
  });

  test("exec gives the process the variables of the command and no variable of the caller", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const script = 'printf "%s %s" "$OF_COMMAND" "${HOME-absent}"';

    const connection = await environment.exec(workspace, {
      ..._makeCommand(workspace, ["sh", "-c", script]),
      entireEnv: { ...ENV, OF_COMMAND: "given" },
    });

    expect(process.env.HOME).toBeDefined();
    expect((await _result(connection)).stdout).toBe("given absent");
  });

  test("exec accepts a working directory below the workspace", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const below = join(workspace.workingDir, "sub", "dir");
    await mkdir(below, { recursive: true });

    const connection = await environment.exec(workspace, { ..._makeCommand(workspace, ["pwd"]), cwd: absolutePath(below) });

    expect((await _result(connection)).stdout).toBe(`${below}\n`);
  });

  test("exec fails for a cwd outside the workspace, also through a symbolic link, and names it", async () => {
    const { environment, outside, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const sibling = await environment.prepare("FAC-12", workspaceSpec);
    const link = join(workspace.workingDir, "link-out");
    await symlink(outside, link);
    const absent = join(workspace.workingDir, "absent");

    for (const cwd of ["/", outside, link, join(link, "below"), join(workspace.workingDir, ".."), sibling.workingDir, absent]) {
      const error = await _rejection(environment.exec(workspace, { ..._makeCommand(workspace, ["pwd"]), cwd: absolutePath(cwd) }));

      expect(error.reason).toBe("failed");
      expect(error.message).toContain(`'${cwd}'`);
      expect(error.message).toContain(`'${workspace.workingDir}'`);
    }
  });

  test("exec of a program that does not exist fails with harnessMissing and the name of the program", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    const error = await _rejection(environment.exec(workspace, _makeCommand(workspace, ["no-such-program-of-factory", "--version"])));

    expect(error.reason).toBe("harnessMissing");
    expect(error.message).toContain("'no-such-program-of-factory'");
  });

  test("exec stops a process at its time limit", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    const connection = await environment.exec(workspace, { ..._makeCommand(workspace, ["sleep", "600"]), timeoutMs: 200 });

    expect(await connection.ended()).toEqual({ exitCode: null, signal: "SIGTERM" });
  });

  test("terminate stops a process", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const connection = await environment.exec(workspace, _makeCommand(workspace, ["sleep", "600"]));

    await connection.terminate(5000);

    expect(await connection.ended()).toEqual({ exitCode: null, signal: "SIGTERM" });
  });

  test("terminate stops with force, after the grace time, each process of a command that ignores the request", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const connection = await environment.exec(
      workspace,
      _makeCommand(workspace, ["sh", "-c", 'trap "" TERM; (trap "" TERM; echo ready; exec sleep 600) & wait']),
    );
    const reader = connection.readable.getReader();
    await reader.read();

    await connection.terminate(100);

    expect(await connection.ended()).toEqual({ exitCode: null, signal: "SIGKILL" });
    expect((await reader.read()).done).toBe(true);
  });
});

describe("the log", () => {
  test("the log gets `workspace.created` with a duration, `workspace.reused` for the second prepare, and `workspace.removed`", async () => {
    const { spec, workspaceSpec } = await _makeRepo();
    const logger = memoryLogger();
    const environment = createWorktreeEnvironment({ env: ENV, logger });
    await environment.setup(spec);

    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    await environment.prepare("FAC-1", workspaceSpec);
    await environment.teardown(workspace);
    await environment.teardown(workspace);

    expect(logger.records).toEqual([
      {
        event: "workspace.created",
        fields: { task: "FAC-1", workspace: "FAC-1", type: "worktree", branch: "factory/FAC-1", durationMs: expect.any(Number) },
      },
      { event: "workspace.reused", fields: { task: "FAC-1", workspace: "FAC-1", type: "worktree" } },
      { event: "workspace.removed", fields: { workspace: "FAC-1", type: "worktree", durationMs: expect.any(Number) } },
    ]);
  });

  test("the log gets `workspace.create.failed` with the error when prepare fails", async () => {
    const { workspaceSpec } = await _makeRepo();
    const logger = memoryLogger();
    const environment = createWorktreeEnvironment({ env: ENV, logger });

    const error = await _rejection(environment.prepare("FAC-1", workspaceSpec));

    expect(logger.records).toEqual([
      { event: "workspace.create.failed", fields: { task: "FAC-1", type: "worktree", error: error.message, durationMs: expect.any(Number) } },
    ]);
  });
});

describe("teardown", () => {
  test("teardown removes the directory and the worktree record, and keeps the branch", async () => {
    const { environment, repo, root, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    await writeFile(join(workspace.workingDir, "not-committed"), "work of the agent");

    await environment.teardown(workspace);

    expect(await readdir(root)).toEqual([]);
    expect(await readdir(join(repo, ".git", "worktrees")).catch(() => [])).toEqual([]);
    expect(_branchExists(repo, "factory/FAC-1")).toBe(true);
  });

  test("teardown of a workspace that does not exist is not an error", async () => {
    const { environment, repo, root, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const neverPrepared = { ...workspace, key: "FAC-2", branch: "factory/FAC-2", workingDir: absolutePath(join(root, "FAC-2")) };

    await environment.teardown(workspace);
    await environment.teardown(workspace);
    await environment.teardown(neverPrepared);

    expect(await readdir(root)).toEqual([]);
    expect(_branchExists(repo, "factory/FAC-1")).toBe(true);
  });

  test("teardown removes the worktree record of a directory that a human removed", async () => {
    const { environment, repo, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    await rm(workspace.workingDir, { recursive: true });

    await environment.teardown(workspace);

    expect(await readdir(join(repo, ".git", "worktrees")).catch(() => [])).toEqual([]);
    expect(_branchExists(repo, "factory/FAC-1")).toBe(true);
  });

  test("teardown removes the worktree when the agent removed its branch", async () => {
    const { environment, repo, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    _git(workspace.workingDir, ["checkout", "--quiet", "--detach"]);
    _git(repo, ["branch", "--quiet", "-D", "factory/FAC-1"]);

    await environment.teardown(workspace);

    expect(existsSync(workspace.workingDir)).toBe(false);
  });

  test("teardown removes a worktree that is locked", async () => {
    const { environment, repo, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    _git(repo, ["worktree", "lock", workspace.workingDir]);

    await environment.teardown(workspace);

    expect(existsSync(workspace.workingDir)).toBe(false);
    expect(_branchExists(repo, "factory/FAC-1")).toBe(true);
  });

  test("teardown of a new environment removes the worktree that an earlier environment prepared", async () => {
    const { environment, repo, spec, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const afterRestart = createWorktreeEnvironment({ env: ENV, logger: nullLogger });
    await afterRestart.setup(spec);

    await afterRestart.teardown(workspace);
    await afterRestart.teardown(workspace);

    expect(existsSync(workspace.workingDir)).toBe(false);
    expect(await readdir(join(repo, ".git", "worktrees")).catch(() => [])).toEqual([]);
  });

  test("teardown before setup fails and removes nothing", async () => {
    const { environment, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);

    const error = await _rejection(createWorktreeEnvironment({ env: ENV, logger: nullLogger }).teardown(workspace));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("setup");
    expect(existsSync(join(workspace.workingDir, "README.md"))).toBe(true);
  });

  test("teardown keeps a directory at the path of the key that is not a worktree", async () => {
    const { environment, root, workspaceSpec } = await _makeProject();
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    const notAWorktree = { ...workspace, key: "FAC-2", branch: "factory/FAC-2", workingDir: absolutePath(join(root, "FAC-2")) };
    await mkdir(notAWorktree.workingDir);
    await writeFile(join(notAWorktree.workingDir, "of-a-human"), "kept");

    await environment.teardown(notAWorktree);

    expect(await readFile(join(notAWorktree.workingDir, "of-a-human"), "utf8")).toBe("kept");
  });

  test("teardown fails for a symbolic link in the place of the worktree, names the path, and removes nothing", async () => {
    const { environment, dir, repo, workspaceSpec } = await _makeProject();
    const ofUser = join(dir, "worktree-of-user");
    _git(repo, ["worktree", "add", "--quiet", "-b", "branch-of-user", "--", ofUser, "main"]);
    await writeFile(join(ofUser, "not-committed"), "work of the user");
    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    await rm(workspace.workingDir, { recursive: true });
    await symlink(ofUser, workspace.workingDir);

    const error = await _rejection(environment.teardown(workspace));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain(`'${workspace.workingDir}'`);
    expect(error.message).toContain(`git -C ${repo} worktree remove --force --force ${workspace.workingDir}`);
    expect(await readFile(join(ofUser, "not-committed"), "utf8")).toBe("work of the user");
    expect(_gitStatus(ofUser, ["rev-parse", "--verify", "--quiet", "HEAD"])).toBe(0);
  });

  test("prepare and teardown keep the worktree record of a different path whose directory is absent", async () => {
    const { environment, dir, repo, workspaceSpec } = await _makeProject();
    const ofUser = join(dir, "worktree-of-user");
    _git(repo, ["worktree", "add", "--quiet", "-b", "branch-of-user", "--", ofUser, "main"]);
    await rename(ofUser, `${ofUser}-away`);

    const workspace = await environment.prepare("FAC-1", workspaceSpec);
    await rm(workspace.workingDir, { recursive: true });
    await environment.prepare("FAC-1", workspaceSpec);
    await environment.teardown(workspace);

    await rename(`${ofUser}-away`, ofUser);
    expect(_gitStatus(ofUser, ["rev-parse", "--verify", "--quiet", "HEAD"])).toBe(0);
    expect(_branchExists(repo, "branch-of-user")).toBe(true);
  });
});

const ENV = { PATH: process.env.PATH ?? "/usr/bin:/bin" };

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function _makeRepo() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "factory-worktree-")));
  dirs.push(dir);
  const repo = join(dir, "repo");
  const origin = join(dir, "origin.git");
  const root = join(dir, "workspaces");
  const outside = join(dir, "outside");
  await mkdir(join(outside, "below"), { recursive: true });

  await mkdir(repo);
  _git(repo, ["init", "--quiet", "--initial-branch", "main"]);
  await writeFile(join(repo, "README.md"), "The repository of a test.\n");
  _git(repo, ["add", "README.md"]);
  _commit(repo, "first commit");
  _git(dir, ["clone", "--quiet", "--bare", repo, origin]);
  _git(repo, ["remote", "add", "origin", origin]);

  const workspaceSpec = { type: "worktree", repo, baseBranch: "main", setupCommand: null, root } as const satisfies WorkspaceSpec;
  const spec: Spec = {
    workspace: workspaceSpec,
    harness: { type: "claude", command: ["claude", "--from-the-spec"] },
    agent: { model: "haiku", promptFile: join(dir, "prompt.md"), tools: [] },
  };
  return { dir, repo, origin, root, outside, spec, workspaceSpec };
}

async function _makeProject() {
  const made = await _makeRepo();
  const environment = createWorktreeEnvironment({ env: ENV, logger: nullLogger });
  await environment.setup(made.spec);
  return { ...made, environment };
}

function _makeCommand(workspace: Workspace, argv: string[]): Command {
  return { argv, cwd: workspace.workingDir, entireEnv: ENV, timeoutMs: null, loopbackPortsOfFactoryMachine: [] };
}

async function _run(environment: WorkspaceEnvironment, workspace: Workspace, argv: string[]) {
  return _result(await environment.exec(workspace, _makeCommand(workspace, argv)));
}

async function _result(connection: Connection) {
  await connection.writable.close();
  const [stdout, stderr, end] = await Promise.all([
    new Response(connection.readable).text(),
    new Response(connection.log).text(),
    connection.ended(),
  ]);
  return { stdout, stderr, ...end };
}

function _dataOf({ type, key, branch, workingDir }: Workspace) {
  return { type, key, branch, workingDir };
}

function _failuresOf(results: readonly PromiseSettledResult<unknown>[]): string[] {
  return results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
}

async function _rejection(call: Promise<unknown>): Promise<LaunchException> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof LaunchException)) throw new Error(`the call did not fail with a LaunchException: ${String(error)}`);
  return error;
}

function _commit(repo: string, message: string): void {
  const identity = ["user.name=factory-test", "user.email=factory-test@example.invalid", "commit.gpgsign=false"];
  _git(repo, [...identity.flatMap((setting) => ["-c", setting]), "commit", "--quiet", "--allow-empty", "-m", message]);
}

function _pushCommitToMainOf(origin: string, clone: string): void {
  _git(dirname(origin), ["clone", "--quiet", origin, clone]);
  _commit(clone, "a commit that the repository of the factory does not have");
  _git(clone, ["push", "--quiet", "origin", "main"]);
}

function _refs(repo: string): string {
  return `${_gitOutput(repo, ["symbolic-ref", "HEAD"])}\n${_gitOutput(repo, ["for-each-ref", "refs/heads"])}`;
}

function _branchExists(repo: string, branch: string): boolean {
  return _gitStatus(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]) === 0;
}

function _git(cwd: string, args: string[]): void {
  _gitOutput(cwd, args);
}

function _gitStatus(cwd: string, args: string[]): number {
  return Bun.spawnSync(["git", ...args], { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exitCode;
}

function _gitOutput(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`'git ${args.join(" ")}' in '${cwd}' ended with the status ${result.exitCode}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trimEnd();
}
