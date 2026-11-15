import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startMcpClient } from "../../tests/support/mcp-client.ts";
import { FACTORY_EXECUTABLE, makeProject, type Project } from "../../tests/support/project.ts";
import { readTask } from "../../tests/support/tasks.ts";
import { TOOLS } from "./tools.ts";

const PLUGIN_DIR = join(import.meta.dir, "..", "..", "..", "plugin");
const SKILLS_DIR = join(PLUGIN_DIR, "skills");
const SESSION_LIMIT_MS = 120_000;

const projects: Project[] = [];

afterEach(async () => {
  for (const project of projects.splice(0)) await project.close();
});

test("each tool name in plugin/skills/*/SKILL.md is a name of TOOLS", () => {
  const skills = readdirSync(SKILLS_DIR).sort();
  expect(skills).toEqual(["plan", "status"]);

  for (const skill of skills) {
    const file = join(SKILLS_DIR, skill, "SKILL.md");
    const named = [...new Set(readFileSync(file, "utf8").match(/\bfactory_[a-z_]+\b/g))];
    const unknown = named.filter((name) => !Object.hasOwn(TOOLS, name));

    expect(named, `${file} names no tool of the factory`).not.toEqual([]);
    expect(unknown, `${file} names a tool that TOOLS does not have. TOOLS has: ${Object.keys(TOOLS).join(", ")}`).toEqual([]);
  }
});

test("the command of plugin/.mcp.json, with `factory` on PATH and a project directory as the current directory, serves the tools of TOOLS", async () => {
  const project = await _makeProject("plugin-mcp-command");
  const { mcpServers } = JSON.parse(readFileSync(join(PLUGIN_DIR, ".mcp.json"), "utf8")) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  expect(Object.keys(mcpServers)).toEqual(["factory"]);
  const { command, args } = mcpServers.factory!;
  const program = Bun.which(command, { PATH: dirname(FACTORY_EXECUTABLE) });
  expect(program, `the command '${command}' of plugin/.mcp.json is not the name of the executable`).toBe(FACTORY_EXECUTABLE);

  const { client, protocolErrors } = await startMcpClient(project, [program!, ...args]);

  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(TOOLS).sort());
  expect(protocolErrors).toEqual([]);
  project.pass();
});

test(
  "a Claude Code session with the plugin connects the server of plugin/.mcp.json and calls factory_create_task: the tracker has the new task",
  async () => {
    const project = await _makeProject("plugin-session");
    const prompt =
      'Call the tool factory_create_task of the factory plugin with desc "Create bye.txt", ready false, and dependsOn []. ' +
      "Then reply with the id of the new task.";
    const claude = Bun.spawn(
      [
        ...["claude", "--plugin-dir", PLUGIN_DIR, "--setting-sources", "project", "--model", "haiku"],
        ...["--permission-mode", "bypassPermissions", "-p", "--output-format", "stream-json", "--verbose", prompt],
      ],
      {
        cwd: project.projectDir,
        env: { ...project.env, PATH: `${dirname(FACTORY_EXECUTABLE)}:${project.env.PATH}` },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    project.onClose(() => claude.kill("SIGKILL"));

    const [stdout, stderr, status] = await Promise.all([new Response(claude.stdout).text(), new Response(claude.stderr).text(), claude.exited]);

    expect(status, `claude ended with the status ${status}. Its stderr: ${stderr}`).toBe(0);
    const lines = stdout.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
    const init = lines.find((line) => line.type === "system" && line.subtype === "init") as
      | { mcp_servers: { name: string; status: string }[]; tools: string[] }
      | undefined;
    expect(init?.mcp_servers.filter((server) => server.name.includes("factory"))).toEqual([
      expect.objectContaining({ name: "plugin:factory:factory", status: "connected" }),
    ]);
    expect(init?.tools.filter((tool) => tool.includes("factory")).sort()).toEqual(
      Object.keys(TOOLS).map((name) => `mcp__plugin_factory_factory__${name}`).sort(),
    );
    const task = readTask(project, "FAC-2");
    expect(task.frontMatter).toMatchObject({ id: "FAC-2", status: "backlog" });
    expect(task.body).toContain("Create bye.txt");
    project.pass();
  },
  SESSION_LIMIT_MS,
);

async function _makeProject(name: string): Promise<Project> {
  const project = await makeProject({ name, tasks: ["FAC-1"] });
  projects.push(project);
  return project;
}
