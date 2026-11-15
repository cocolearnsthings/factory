/**
 * Do NOT write to stdout in a process that calls `runMcpServer`. In MCP
 * over stdio, stdout holds only the messages of the protocol, and one
 * other line breaks the session of the client.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { version } from "../../package.json";
import { TOOLS, type Tool, type ToolDeps } from "./tools.ts";

/** Completes when the client closes stdin. */
export async function runMcpServer(deps: ToolDeps): Promise<void> {
  const server = createMcpServer(deps);
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = resolve;
  });
  // The stdio transport of the MCP SDK does not read the end of stdin as the end of the connection.
  process.stdin.once("end", () => void server.close());
  await server.connect(new StdioServerTransport());
  await closed;
}

export function createMcpServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: "factory", version });
  for (const [name, tool] of Object.entries<Tool>(TOOLS)) {
    server.registerTool(name, { description: tool.description, inputSchema: tool.input }, async (input) => {
      try {
        const { text, structured } = await tool.run(deps, input as never);
        return { content: [{ type: "text", text }], ...(structured !== undefined && { structuredContent: structured }) };
      } catch (error) {
        const text = `${name} failed: ${error instanceof Error ? error.message : String(error)}`;
        return { isError: true, content: [{ type: "text", text }] };
      }
    });
  }
  return server;
}
