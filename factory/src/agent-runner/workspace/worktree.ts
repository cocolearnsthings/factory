import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { absolutePath, type WorkspaceSpec } from "../../config/types.ts";
import type { Logger } from "../../logger/types.ts";
import { LaunchException, SETUP_COMMAND_LIMIT_MS, type Workspace, type WorkspaceEnvironment } from "../types.ts";
import { workspaceKey } from "./key.ts";
import { startLocalProcess } from "./local-process.ts";

/**
 * The branch of a new key starts from the base branch on the remote `origin`
 * of the repository. `prepare` does not change the branch that a worktree of
 * the key has checked out. `teardown` keeps the branch, and it removes only a
 * worktree of the repository that `setup` got. Each failure is a
 * `LaunchException` with the reason `failed`, except a harness program that
 * does not exist.
 */
export function createWorktreeEnvironment(options: { env: Readonly<Record<string, string>>; logger: Logger }): WorkspaceEnvironment {
  const { logger } = options;
  let repoOfSetup: string | null = null;

  // Do NOT run two `git worktree add` or `git worktree remove` commands at
  // the same time. `git worktree add` reads the record of each worktree of
  // the repository. A record that a second `git worktree add` has not
  // completed makes the first one fail after it created its branch.
  let lastChange: Promise<unknown> = Promise.resolve();
  const inSequence = <T>(change: () => Promise<T>): Promise<T> => {
    const result = lastChange.then(change);
    lastChange = result.catch(() => undefined);
    return result;
  };

  return {
    async setup(spec) {
      const { repo, baseBranch, root } = worktreeSpec(spec.workspace);
      await git(repo, ["rev-parse", "--git-dir"], `use '${repo}' as the repository of the worktrees`);
      if ((await runGit(repo, ["remote", "get-url", "origin"])).status !== 0) {
        throw new LaunchException(
          "failed",
          `the repository '${repo}' has no remote 'origin'. The branch of each task starts from the base branch ` +
            `'${baseBranch}' on 'origin', and a merge pushes to 'origin'. Add the remote with ` +
            `'git -C ${repo} remote add origin <address>'. Then push the branch '${baseBranch}' to it.`,
        );
      }
      await fetchBaseBranch(repo, baseBranch);
      await mkdir(root, { recursive: true }).catch((error: unknown) => {
        throw new LaunchException("failed", `cannot create the workspace root '${root}': ${reasonOf(error)}`, { cause: error });
      });
      repoOfSetup = repo;
    },

    async prepare(key, workspaceSpec) {
      const startMs = performance.now();
      const durationMs = (): number => Math.round(performance.now() - startMs);
      try {
        const { workspace, isNew } = await prepareWorktree(key, workspaceSpec);
        const { key: name, branch } = workspace;
        if (isNew) logger.emit("workspace.created", { task: key, workspace: name, type: "worktree", branch, durationMs: durationMs() });
        else logger.emit("workspace.reused", { task: key, workspace: name, type: "worktree" });
        return workspace;
      } catch (error) {
        logger.emit("workspace.create.failed", { task: key, type: "worktree", error: reasonOf(error), durationMs: durationMs() });
        throw error;
      }
    },

    async exec(workspace, command) {
      const cwd = await realpath(command.cwd).catch(() => null);
      if (cwd === null || !(cwd === workspace.workingDir || cwd.startsWith(workspace.workingDir + sep))) {
        throw new LaunchException(
          "failed",
          `cannot start the program '${command.argv[0]}': the working directory '${command.cwd}' does not exist ` +
            `or is not inside the workspace '${workspace.workingDir}'`,
        );
      }
      return startLocalProcess(command);
    },

    async teardown(workspace) {
      if (repoOfSetup === null) {
        throw new LaunchException(
          "failed",
          `cannot remove the workspace '${workspace.key}': the environment has no repository. Call setup first.`,
        );
      }
      const repo = repoOfSetup;
      const startMs = performance.now();
      const removed = await inSequence(async () => {
        if (!(await hasWorktreeRecord(repo, workspace.workingDir))) return false;
        await removeWorktree(repo, workspace.workingDir);
        return true;
      });
      if (removed) {
        logger.emit("workspace.removed", { workspace: workspace.key, type: "worktree", durationMs: Math.round(performance.now() - startMs) });
      }
    },
  };

  async function prepareWorktree(key: string, workspaceSpec: WorkspaceSpec): Promise<{ workspace: Workspace; isNew: boolean }> {
    const { repo, baseBranch, root } = worktreeSpec(workspaceSpec);
    const name = workspaceKey(key);
    const branch = `factory/${name}`;
    const rootAsGitWorktreeListGivesIt = await realpath(root).catch((error: unknown) => {
      throw new LaunchException(
        "failed",
        `cannot prepare the workspace '${name}': the workspace root '${root}' does not exist. Call setup first. It creates the root.`,
        { cause: error },
      );
    });
    const workingDir = absolutePath(join(rootAsGitWorktreeListGivesIt, name));

    const isNew = await inSequence(async () => {
      const isRecorded = await hasWorktreeRecord(repo, workingDir);
      if (isRecorded && existsSync(workingDir)) return false;
      // Do NOT use `git worktree prune` for a record with no directory.
      // It also removes the records of worktrees that the factory did
      // not make.
      if (isRecorded) await removeWorktree(repo, workingDir);
      // Do NOT refuse a branch that has no worktree. A `git worktree add
      // -b` that failed leaves its branch.
      const branchExists = (await runGit(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).status === 0;
      if (branchExists) {
        await git(repo, ["worktree", "add", "--", workingDir, branch], `create the worktree '${workingDir}' on the branch '${branch}'`);
        return true;
      }
      await git(
        repo,
        ["worktree", "add", "--no-track", "-b", branch, "--", workingDir, await fetchBaseBranch(repo, baseBranch)],
        `create the worktree '${workingDir}' on the new branch '${branch}' from the base branch '${baseBranch}' of 'origin'`,
      );
      return true;
    });

    const workspace: Workspace = {
      type: "worktree",
      key: name,
      branch,
      workingDir,
      startHarnessCommand: (spec) => ({ argv: spec.harness.command, cwd: workingDir, entireEnv: options.env, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }),
      getWorkspaceHealthCommand: () => ({
        argv: ["git", "-C", workingDir, "rev-parse", "--is-inside-work-tree"],
        cwd: workingDir,
        entireEnv: options.env,
        timeoutMs: 10_000,
        loopbackPortsOfFactoryMachine: [],
      }),
      setupCommand: (argv) => ({ argv, cwd: workingDir, entireEnv: options.env, timeoutMs: SETUP_COMMAND_LIMIT_MS, loopbackPortsOfFactoryMachine: [] }),
    };
    return { workspace, isNew };
  }
}

/** Gives the ref of the base branch as `origin` has it now. */
async function fetchBaseBranch(repo: string, baseBranch: string): Promise<string> {
  const refOfOrigin = `refs/remotes/origin/${baseBranch}`;
  await git(
    repo,
    ["fetch", "--quiet", "origin", `+refs/heads/${baseBranch}:${refOfOrigin}`],
    `get the base branch '${baseBranch}' from the remote 'origin' of the repository '${repo}'`,
  );
  return refOfOrigin;
}

async function removeWorktree(repo: string, path: string): Promise<void> {
  // The second `--force` of `git worktree remove` removes a worktree that is locked.
  await git(repo, ["worktree", "remove", "--force", "--force", path], `remove the worktree '${path}'`);
}

type WorktreeSpec = Extract<WorkspaceSpec, { type: "worktree" }>;

function worktreeSpec(spec: WorkspaceSpec): WorktreeSpec {
  if (spec.type !== "worktree") {
    throw new LaunchException(
      "failed",
      `the worktree environment got a workspace spec of the type '${spec.type}'. It accepts only the type 'worktree'.`,
    );
  }
  return spec;
}

async function hasWorktreeRecord(repo: string, path: string): Promise<boolean> {
  const list = await git(repo, ["worktree", "list", "--porcelain", "-z"], `read the worktrees of the repository '${repo}'`);
  return list.split("\0").includes(`worktree ${path}`);
}

async function git(repo: string, args: readonly string[], purpose: string): Promise<string> {
  const { status, stdout, stderr } = await runGit(repo, args);
  if (status !== 0) {
    const output = [stderr.trim(), stdout.trim()].filter((text) => text !== "").join("\n");
    throw new LaunchException("failed", `cannot ${purpose}: 'git -C ${repo} ${args.join(" ")}' ended with the status ${status}: ${output}`);
  }
  return stdout;
}

async function runGit(repo: string, args: readonly string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    child = Bun.spawn({ cmd: ["git", "-C", repo, ...args], stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    throw new LaunchException("failed", `cannot start 'git' for the repository '${repo}': ${reasonOf(error)}`, { cause: error });
  }
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, stdout, stderr };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
