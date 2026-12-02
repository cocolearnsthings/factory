import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../../tests/support/wait.ts";
import { absolutePath, type McpHttpServer, type Spec, type WorkspaceSpec } from "../../../config/types.ts";
import { memoryLogger, nullLogger } from "../../../logger/index.ts";
import { LaunchException, type Workspace } from "../../types.ts";
import { createDevboxEnvironment, workspaceOnDevbox } from "./index.ts";
import { BRANCH_ABSENT_STATUS } from "./remote.ts";

describe("setup", () => {
  test("setup and prepare fail for a workspace spec of a different type and name the type", async () => {
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: CODER_ENV, logger: nullLogger });
    const worktree: WorkspaceSpec = { type: "worktree", repo: "/repo", baseBranch: "main", setupCommand: null, root: "/root" };

    for (const call of [() => environment.setup({ ...SPEC, workspace: worktree }), () => environment.prepare("FAC-1", worktree)]) {
      const error = await _rejection(call());

      expect(error.reason).toBe("failed");
      expect(error.message).toContain("'worktree'");
      expect(error.message).toContain("'devbox'");
    }
  });
});

describe("before setup", () => {
  test("prepare and teardown fail before setup and say that setup comes first", async () => {
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: CODER_ENV, logger: nullLogger });

    for (const call of [() => environment.prepare("FAC-1", DEVBOX), () => environment.teardown(WORKSPACE)]) {
      const error = await _rejection(call());

      expect(error.reason).toBe("failed");
      expect(error.message).toContain("Call setup first.");
    }
  });

  test("exec fails for a workspace that prepare did not give, and names the devbox and the program", async () => {
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: CODER_ENV, logger: nullLogger });

    const error = await _rejection(
      environment.exec(WORKSPACE, { argv: ["git", "status"], cwd: WORKSPACE.workingDir, entireEnv: {}, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }),
    );

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("'git'");
    expect(error.message).toContain("'factory-ab12cd-0'");
    expect(error.message).toContain("Call prepare first.");
  });

  test("exec fails for a command with an empty argv", async () => {
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: CODER_ENV, logger: nullLogger });

    const error = await _rejection(environment.exec(WORKSPACE, { argv: [], cwd: WORKSPACE.workingDir, entireEnv: {}, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("empty argv");
  });
});

describe("the workspace of a key on a devbox", () => {
  test("the workspace has the devbox name as its key, the branch of the key, and the repository of the spec as its directory", () => {
    const workspace = workspaceOnDevbox("factory-ab12cd-0", "FAC-1", REPO, { HOME: "/home/coder" });

    expect(workspace).toMatchObject({
      type: "devbox",
      key: "factory-ab12cd-0",
      branch: "factory/FAC-1",
      workingDir: REPO,
    });
    expect(workspace.startHarnessCommand(SPEC)).toEqual({
      argv: ["claude"],
      cwd: WORKING_DIR,
      entireEnv: { HOME: "/home/coder" },
      timeoutMs: null,
      loopbackPortsOfFactoryMachine: [],
    });
  });

  test("the harness command has the port of each tool server at 127.0.0.1 one time, and no port of a tool server on a different machine", () => {
    const workspace = workspaceOnDevbox("factory-ab12cd-0", "FAC-1", REPO, {});
    const tools: McpHttpServer[] = [
      { name: "search", url: "https://tools.example.com:8443/mcp", headers: {} },
      { name: "tracker", url: "http://127.0.0.1:41001/mcp", headers: { Authorization: `Bearer ${TOKEN}` } },
      { name: "notes", url: "http://127.0.0.1:41001/notes", headers: {} },
      { name: "shortForm", url: "http://127.1:41002/mcp", headers: {} },
      { name: "noPortHttp", url: "http://127.0.0.1/mcp", headers: {} },
      { name: "noPortHttps", url: "https://127.0.0.1/mcp", headers: {} },
      { name: "queryOnly", url: "http://10.0.0.7:8080/mcp?from=127.0.0.1", headers: {} },
    ];

    const command = workspace.startHarnessCommand({ ...SPEC, agent: { ...SPEC.agent, tools } });

    expect(command.argv).toEqual(["claude"]);
    expect(command.loopbackPortsOfFactoryMachine).toEqual([41001, 41002, 80, 443]);
  });

  test.each(["http://localhost:41001/mcp", "http://tools.localhost/mcp", "http://[::1]:41001/mcp", "http://127.0.0.2:41001/mcp"])(
    "the harness command fails for a tool server on the factory machine with a host that is not 127.0.0.1, and names the tool server and its address (%s)",
    (url) => {
      const workspace = workspaceOnDevbox("factory-ab12cd-0", "FAC-1", REPO, {});
      const reachable = { name: "search", url: "https://tools.example.com/mcp", headers: {} };
      const local = { name: "notes", url, headers: { Authorization: `Bearer ${TOKEN}` } };

      const error = _thrown(() => workspace.startHarnessCommand({ ...SPEC, agent: { ...SPEC.agent, tools: [reachable, local] } }));

      expect(error.reason).toBe("failed");
      expect(error.message).toContain("the devbox 'factory-ab12cd-0'");
      expect(error.message).toContain("the tool server 'notes'");
      expect(error.message).toContain(`'${new URL(url).host}'`);
      expect(error.message).toContain("Write the address of the tool server with the host '127.0.0.1'");
      expect(error.message).not.toContain(TOKEN);
    },
  );
});

describe("the log of the devbox environment", () => {
  test("prepare records a new workspace, then the workspace of an earlier prepare, and teardown records the removal", async () => {
    const coder = _makeFakeCoder();
    const logger = memoryLogger();
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: coder.env, logger });
    await environment.setup({ ...SPEC, workspace: NO_FREE_DEVBOX });

    const workspace = await environment.prepare("FAC-1", NO_FREE_DEVBOX);
    await environment.prepare("FAC-1", NO_FREE_DEVBOX);
    await environment.teardown(workspace);

    const ofDevbox = { workspace: workspace.key, type: "devbox" };
    expect(logger.records).toEqual([
      { event: "workspace.created", fields: { task: "FAC-1", ...ofDevbox, branch: "factory/FAC-1", durationMs: expect.any(Number) } },
      { event: "workspace.reused", fields: { task: "FAC-1", ...ofDevbox } },
      { event: "workspace.removed", fields: { ...ofDevbox, durationMs: expect.any(Number) } },
    ]);
  });

  test("a prepare that fails records the error of the `coder` program without the API token", async () => {
    const coder = _makeFakeCoder();
    const logger = memoryLogger();
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: coder.env, logger });
    await environment.setup({ ...SPEC, workspace: NO_FREE_DEVBOX });
    coder.refuseEachCreate();

    const error = await _rejection(environment.prepare("FAC-1", NO_FREE_DEVBOX));

    expect(logger.records).toEqual([
      { event: "workspace.create.failed", fields: { task: "FAC-1", type: "devbox", error: error.message, durationMs: expect.any(Number) } },
    ]);
    expect(error.message).toContain("the token <CODER_API_TOKEN> has no quota");
    expect(error.message).not.toContain(TOKEN);
  });

  test("a free devbox that the `coder` program does not create gives one warning without the API token", async () => {
    const coder = _makeFakeCoder();
    const logger = memoryLogger();
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: coder.env, logger });
    coder.refuseEachCreate();

    await environment.setup(SPEC);
    await until(() => logger.records.length > 0, { ms: 10_000, what: "the environment gives a warning" });

    expect(logger.records).toEqual([
      {
        event: "workspace.devbox.warning",
        fields: {
          workspace: expect.stringMatching(/^factory-[0-9a-f]+-0$/),
          message: expect.stringMatching(/the token <CODER_API_TOKEN> has no quota\. The pool has one ready devbox less\./),
        },
      },
    ]);
    expect(JSON.stringify(logger.records)).not.toContain(TOKEN);
  });

  test("a program whose processes the `coder` program does not stop gives one warning without the API token", async () => {
    const coder = _makeFakeCoder();
    const logger = memoryLogger();
    const environment = createDevboxEnvironment({ project: "demo", env: {}, coderEnv: coder.env, logger });
    await environment.setup({ ...SPEC, workspace: NO_FREE_DEVBOX });
    const workspace = await environment.prepare("FAC-1", NO_FREE_DEVBOX);
    coder.refuseEachKill();

    const connection = await environment.exec(workspace, workspace.getWorkspaceHealthCommand());
    await connection.ended();

    expect(logger.records.filter(({ event }) => event === "workspace.devbox.warning")).toEqual([
      {
        event: "workspace.devbox.warning",
        fields: {
          workspace: workspace.key,
          message: expect.stringMatching(
            /the token <CODER_API_TOKEN> cannot stop a process\. A process of the program can run on the devbox until the next prepare or teardown\./,
          ),
        },
      },
    ]);
    expect(JSON.stringify(logger.records)).not.toContain(TOKEN);
  });
});

const fakeCoderDirs: string[] = [];
afterEach(() => {
  for (const directory of fakeCoderDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/**
 * A `coder` program that keeps the status of each devbox in a file. A devbox
 * has the branch of a key after the remote command that makes the branch.
 */
function _makeFakeCoder(): { env: typeof CODER_ENV; refuseEachCreate(): void; refuseEachKill(): void } {
  const directory = mkdtempSync(join(tmpdir(), "factory-fake-coder-"));
  fakeCoderDirs.push(directory);
  const program = `#!/bin/sh
state='${directory}'
for last; do :; done
case "$1" in
  list)
    separator=''
    printf '['
    for file in "$state"/devbox-*; do
      [ -e "$file" ] || continue
      printf '%s{"name":"%s","latest_build":{"status":"%s"}}' "$separator" "\${file##*/devbox-}" "$(cat "$file")"
      separator=','
    done
    printf ']' ;;
  create)
    if [ -e "$state/refuse-create" ]; then echo "the token $CODER_SESSION_TOKEN has no quota" >&2; exit 1; fi
    echo running > "$state/devbox-$last" ;;
  start) echo running > "$state/devbox-$last" ;;
  stop) echo stopped > "$state/devbox-$last" ;;
  ssh)
    case "$last" in
      *kill?-KILL*)
        if [ -e "$state/refuse-kill" ]; then echo "the token $CODER_SESSION_TOKEN cannot stop a process" >&2; exit 1; fi ;;
      *show-ref*) [ -e "$state/branch" ] || exit ${BRANCH_ABSENT_STATUS} ;;
      *--no-track*) touch "$state/branch" ;;
      *update-ref*) rm -f "$state/branch" ;;
    esac ;;
  *) echo "the fake coder program does not have the command '$1'" >&2; exit 2 ;;
esac
`;
  writeFileSync(join(directory, "coder"), program);
  chmodSync(join(directory, "coder"), 0o755);
  return {
    env: { ...CODER_ENV, PATH: `${directory}:${CODER_ENV.PATH}` },
    refuseEachCreate: () => writeFileSync(join(directory, "refuse-create"), ""),
    refuseEachKill: () => writeFileSync(join(directory, "refuse-kill"), ""),
  };
}

const TOKEN = "not-a-real-token";
const CODER_ENV = { PATH: process.env.PATH ?? "", CODER_URL: "https://coder.example.invalid", CODER_SESSION_TOKEN: TOKEN };
const REPO = "/home/coder/work/demo";
const DEVBOX: WorkspaceSpec = {
  type: "devbox",
  coderUrl: CODER_ENV.CODER_URL,
  repo: REPO,
  baseBranch: "main",
  setupCommand: null,
  template: "devbox",
  preset: "large",
  maxWorkspaces: 2,
  poolSize: 1,
};
const NO_FREE_DEVBOX: WorkspaceSpec = { ...DEVBOX, poolSize: 0 };
const SPEC: Spec = {
  workspace: DEVBOX,
  harness: { type: "claude", command: ["claude"] },
  agent: { model: "haiku", promptFile: "/project/.factory/implementer.md", tools: [] },
};
const WORKING_DIR = absolutePath(REPO);
const WORKSPACE: Workspace = {
  type: "devbox",
  key: "factory-ab12cd-0",
  branch: "factory/FAC-1",
  workingDir: WORKING_DIR,
  startHarnessCommand: () => ({ argv: ["claude"], cwd: WORKING_DIR, entireEnv: {}, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }),
  getWorkspaceHealthCommand: () => ({ argv: ["true"], cwd: WORKING_DIR, entireEnv: {}, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }),
  setupCommand: (argv) => ({ argv, cwd: WORKING_DIR, entireEnv: {}, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }),
};

function _thrown(call: () => unknown): LaunchException {
  try {
    call();
  } catch (error) {
    if (error instanceof LaunchException) return error;
    throw error;
  }
  throw new Error("the call did not fail");
}

async function _rejection(call: Promise<unknown>): Promise<LaunchException> {
  try {
    await call;
  } catch (error) {
    if (error instanceof LaunchException) return error;
    throw error;
  }
  throw new Error("the call did not fail");
}
