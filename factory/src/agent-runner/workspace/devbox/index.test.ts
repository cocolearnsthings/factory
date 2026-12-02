import { describe, expect, test } from "bun:test";
import { absolutePath, type McpHttpServer, type Spec, type WorkspaceSpec } from "../../../config/types.ts";
import { nullLogger } from "../../../logger/index.ts";
import { LaunchException, type Workspace } from "../../types.ts";
import { createDevboxEnvironment, workspaceOnDevbox } from "./index.ts";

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
