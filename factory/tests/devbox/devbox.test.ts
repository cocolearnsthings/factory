import { describe, expect, test } from "bun:test";
import { hostname } from "node:os";
import type { Spec, WorkspaceSpec } from "../../src/config/types.ts";
import { nullLogger } from "../../src/logger/index.ts";
import { LaunchException, type Workspace, type WorkspaceEnvironment } from "../../src/agent-runner/types.ts";
import { deleteArgs } from "../../src/agent-runner/workspace/devbox/coder-cli.ts";
import { type CoderEnv, coderEnvOf } from "../../src/agent-runner/workspace/devbox/coder-env.ts";
import { createDevboxEnvironment } from "../../src/agent-runner/workspace/devbox/index.ts";
import { devboxNamePrefix } from "../../src/agent-runner/workspace/devbox/pool.ts";

describe("the devbox environment on a real Coder deployment", () => {
  test(
    "a key gets a devbox with the repository of the spec on its branch, reaches a port of this machine from it, keeps it, and gives it back to the pool with no change of the key for the next key",
    async () => {
      const { coderEnv, workspaceSpec } = _deployment();
      const environment = createDevboxEnvironment({ project: PROJECT, env: ENV, coderEnv, logger: nullLogger });
      const run = crypto.randomUUID().slice(0, 8);
      const firstKey = `devbox-test-${run}-1`;
      const secondKey = `devbox-test-${run}-2`;
      const given = new Set<string>();
      try {
        await environment.setup(_specOf(workspaceSpec));
        await environment.setup(_specOf(workspaceSpec));

        const first = await environment.prepare(firstKey, workspaceSpec);
        given.add(first.key);
        expect(first).toMatchObject({
          type: "devbox",
          branch: `factory/${firstKey}`,
          workingDir: workspaceSpec.repo,
        });
        expect(first.key).toMatch(/^factory-[0-9a-f]{6}-(0|[1-9][0-9]*)$/);
        expect(await _run(environment, first, ["git", "symbolic-ref", "--short", "HEAD"])).toEqual({
          stdout: `${first.branch}\n`,
          exitCode: 0,
        });
        expect(await _run(environment, first, ["git", "rev-parse", "--show-toplevel"])).toEqual({
          stdout: `${workspaceSpec.repo}\n`,
          exitCode: 0,
        });
        expect(
          await _run(environment, first, ["git", "rev-list", "--count", `HEAD...refs/remotes/origin/${workspaceSpec.baseBranch}`]),
        ).toEqual({ stdout: "0\n", exitCode: 0 });
        expect(await _run(environment, first, ["sh", "-c", 'pwd; echo "$FACTORY_DEVBOX_TEST"; echo work > work.txt'])).toEqual({
          stdout: `${first.workingDir}\nit's set\n`,
          exitCode: 0,
        });
        expect((await _runCommand(environment, first, first.getWorkspaceHealthCommand())).exitCode).toBe(0);
        expect((await _run(environment, first, ["sh", "-c", "exit 3"])).exitCode).toBe(3);

        const onThisMachine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("the factory machine\n") });
        try {
          const port = new URL(onThisMachine.url).port;
          const curl = ["curl", "--silent", "--show-error", "--max-time", "30", `http://127.0.0.1:${port}/`];
          const command = { argv: curl, cwd: first.workingDir, entireEnv: ENV, timeoutMs: 120_000 };
          expect(await _runCommand(environment, first, { ...command, loopbackPortsOfFactoryMachine: [Number(port)] })).toEqual({
            stdout: "the factory machine\n",
            exitCode: 0,
          });
          expect((await _runCommand(environment, first, { ...command, loopbackPortsOfFactoryMachine: [] })).exitCode).not.toBe(0);
        } finally {
          await onThisMachine.stop(true);
        }

        const again = await environment.prepare(firstKey, workspaceSpec);
        expect(again.key).toBe(first.key);
        expect(await _run(environment, again, ["cat", "work.txt"])).toEqual({ stdout: "work\n", exitCode: 0 });

        await environment.teardown(first);
        await environment.teardown(first);

        const second = await environment.prepare(secondKey, workspaceSpec);
        given.add(second.key);
        expect(second.key).toBe(first.key);
        expect(second).toMatchObject({ branch: `factory/${secondKey}`, workingDir: workspaceSpec.repo });
        expect(await _run(environment, second, ["sh", "-c", "git symbolic-ref --short HEAD; git status --porcelain; test ! -e work.txt"])).toEqual({
          stdout: `${second.branch}\n`,
          exitCode: 0,
        });
        expect(await _run(environment, second, ["git", "for-each-ref", "--format=%(refname:short)", "refs/heads/factory"])).toEqual({
          stdout: `${second.branch}\n`,
          exitCode: 0,
        });
        expect((await _runCommand(environment, second, second.getWorkspaceHealthCommand())).exitCode).toBe(0);

        await environment.teardown(second);
      } finally {
        for (const name of given) await _coder(coderEnv, deleteArgs(name));
        if (given.size === 0) {
          const prefix = devboxNamePrefix(hostname(), PROJECT, workspaceSpec.template, workspaceSpec.preset);
          console.warn(
            `[devbox test] The test got no devbox. Coder can have a devbox with a name that starts with '${prefix}'. ` +
              "Look at 'coder list', and delete it with 'coder delete --yes <name>'.",
          );
        }
      }
    },
    4 * 60 * 60 * 1000,
  );

  test("setup fails with the command and the answer of coder when the deployment does not answer", async () => {
    const token = "factory-devbox-test-not-a-token";
    const coderUrl = "http://127.0.0.1:1";
    const environment = createDevboxEnvironment({
      project: PROJECT,
      env: {},
      coderEnv: coderEnvOf(coderUrl, { PATH: process.env.PATH, CODER_API_TOKEN: token }),
      logger: nullLogger,
    });

    const error = await environment
      .setup(
        _specOf({
          type: "devbox",
          coderUrl,
          repo: "/home/coder/work/demo",
          baseBranch: "main",
          setupCommand: null,
          template: "devbox",
          preset: "large",
          maxWorkspaces: 1,
          poolSize: 1,
        }),
      )
      .then(() => null, (thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(LaunchException);
    expect((error as LaunchException).reason).toBe("failed");
    expect((error as LaunchException).message).toContain(
      "cannot read the devboxes of the Coder user: 'coder list --output json' ended with the status 1",
    );
    expect((error as LaunchException).message).toContain("127.0.0.1:1");
    expect((error as LaunchException).message).not.toContain(token);
  });
});

const PROJECT = "factory-devbox-test";

const ENV = { FACTORY_DEVBOX_TEST: "it's set" };

type DevboxSpec = Extract<WorkspaceSpec, { type: "devbox" }>;

function _deployment(): { coderEnv: CoderEnv; workspaceSpec: DevboxSpec } {
  const needed = [
    "FACTORY_TEST_DEVBOX_CODER_URL",
    "FACTORY_TEST_DEVBOX_TEMPLATE",
    "FACTORY_TEST_DEVBOX_PRESET",
    "FACTORY_TEST_DEVBOX_REPO",
    "FACTORY_TEST_DEVBOX_BASE_BRANCH",
  ] as const;
  const missing = needed.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(
      `the devbox test needs the variable ${missing.join(" and the variable ")} in its environment. ` +
        "'The tests' in README.md says what each variable is.",
    );
  }
  const value = (name: (typeof needed)[number]): string => process.env[name] as string;
  return {
    coderEnv: coderEnvOf(value("FACTORY_TEST_DEVBOX_CODER_URL"), process.env),
    workspaceSpec: {
      type: "devbox",
      coderUrl: value("FACTORY_TEST_DEVBOX_CODER_URL"),
      repo: value("FACTORY_TEST_DEVBOX_REPO"),
      baseBranch: value("FACTORY_TEST_DEVBOX_BASE_BRANCH"),
      setupCommand: null,
      template: value("FACTORY_TEST_DEVBOX_TEMPLATE"),
      preset: value("FACTORY_TEST_DEVBOX_PRESET"),
      maxWorkspaces: 1,
      poolSize: 1,
    },
  };
}

function _specOf(workspace: DevboxSpec): Spec {
  return {
    workspace,
    harness: { type: "claude", command: ["claude"] },
    agent: { model: "haiku", promptFile: "/unused/implementer.md", tools: [] },
  };
}

interface CommandResult {
  stdout: string;
  exitCode: number | null;
}

function _run(environment: WorkspaceEnvironment, workspace: Workspace, argv: string[]): Promise<CommandResult> {
  return _runCommand(environment, workspace, { argv, cwd: workspace.workingDir, entireEnv: ENV, timeoutMs: 120_000, loopbackPortsOfFactoryMachine: [] });
}

async function _runCommand(
  environment: WorkspaceEnvironment,
  workspace: Workspace,
  command: Parameters<WorkspaceEnvironment["exec"]>[1],
): Promise<CommandResult> {
  const connection = await environment.exec(workspace, command);
  await connection.writable.close();
  const [stdout, , end] = await Promise.all([
    new Response(connection.readable).text(),
    new Response(connection.log).text(),
    connection.ended(),
  ]);
  return { stdout, exitCode: end.exitCode };
}

async function _coder(coderEnv: CoderEnv, args: string[]): Promise<void> {
  const child = Bun.spawn({ cmd: ["coder", ...args], env: coderEnv, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const [stderr, status] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (status !== 0) throw new Error(`'coder ${args.join(" ")}' ended with the status ${status}: ${stderr.trim()}`);
}
