import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { startMcpClient } from "./mcp-client.ts";
import { makeProject, type Project } from "./project.ts";
import { until } from "./wait.ts";

const SERVER = [process.execPath, join(import.meta.dir, "test-programs", "mcp-stdio-server.ts")];

let project: Project | null = null;

afterEach(async () => {
  await project?.close();
  project = null;
});

test("startMcpClient connects the SDK client to the stdio of a server, with the environment of the project", async () => {
  project = await makeProject({ name: "rig-mcp", tasks: [] });

  const { client, protocolErrors } = await startMcpClient(project, SERVER);
  const tools = await client.listTools();
  const answer = await client.callTool({ name: "echo", arguments: { text: "hello" } });

  expect(tools.tools.map((tool) => tool.name)).toEqual(["echo"]);
  expect(answer.content).toEqual([{ type: "text", text: `hello (state: ${project.env.XDG_STATE_HOME})` }]);
  expect(protocolErrors).toEqual([]);
  project.pass();
});

test("a line on stdout that is not a protocol message gives a protocol error", async () => {
  project = await makeProject({ name: "rig-mcp", tasks: [] });

  const { client, protocolErrors } = await startMcpClient(project, [...SERVER, "--noise"]);
  await client.listTools();

  await until(() => protocolErrors.length > 0, { ms: 5000, what: "the client reports the line" });
  project.pass();
});
