import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

if (process.argv.includes("--noise")) console.log("a log line on stdout");

const server = new McpServer({ name: "rig-echo", version: "0.0.0" });
server.registerTool("echo", { description: "Gives the text back.", inputSchema: { text: z.string() } }, ({ text }) => ({
  content: [{ type: "text", text: `${text} (state: ${process.env.XDG_STATE_HOME})` }],
}));
await server.connect(new StdioServerTransport());
