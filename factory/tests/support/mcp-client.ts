import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FACTORY_EXECUTABLE, type Project } from "./project.ts";

export async function startMcpClient(
  project: Project,
  command: readonly string[] = [FACTORY_EXECUTABLE, "mcp", "--project", project.projectDir],
): Promise<McpSession> {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("startMcpClient: the command is empty");
  const client = new Client({ name: "factory-test", version: "0.0.0" });
  const protocolErrors: Error[] = [];
  client.onerror = (error) => protocolErrors.push(error);
  project.onClose(() => client.close());
  await client.connect(
    new StdioClientTransport({ command: program, args, env: { ...project.env }, cwd: project.projectDir, stderr: "inherit" }),
  );
  return { client, protocolErrors };
}

export interface McpSession {
  client: Client;
  protocolErrors: Error[];
}
