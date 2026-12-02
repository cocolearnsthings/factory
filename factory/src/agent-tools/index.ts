import { randomBytes } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { RequestedStatus, TrackerToolAccess, TrackerToolSession } from "../agent-runner/types.ts";
import type { Logger } from "../logger/types.ts";
import type { TrackerClient } from "../tracker/types.ts";
import { LIMITS, nameOf, TRACKER_TOOL_SERVER_NAME, trackerTools } from "./tools.ts";

/** Listens on a free port of the loopback interface. `stop` ends the listener and the access of each session. */
export async function startTrackerToolServer(
  tracker: TrackerClient,
  logger: Logger,
): Promise<TrackerToolAccess & { stop(): Promise<void> }> {
  const sessionOfToken = new Map<string, TrackerToolSession>();
  const requestedStatusOf = new Map<string, RequestedStatus>();
  const isSame = (one: TrackerToolSession, other: TrackerToolSession): boolean =>
    "task" in one ? "task" in other && one.task === other.task : "scheduledJob" in other && one.scheduledJob === other.scheduledJob;
  let stopped = false;
  const path = "/mcp";
  const loopbackBecauseHttpDoesNotEncryptTheToken = "127.0.0.1";

  const listener = Bun.serve({
    hostname: loopbackBecauseHttpDoesNotEncryptTheToken,
    port: 0,
    async fetch(request) {
      const token = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
      const session = token === undefined ? undefined : sessionOfToken.get(token);
      if (session === undefined) {
        return new Response("The request has no token of an open session.\n", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      }
      if (new URL(request.url).pathname !== path) return new Response(null, { status: 404 });
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

      // A transport of the MCP SDK with no session serves one request.
      const server = trackerTools(session, tracker, (taskId, status) => requestedStatusOf.set(taskId, status), logger);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: LIMITS.httpBodyBytes,
      });
      await server.connect(transport);
      try {
        return await transport.handleRequest(request);
      } finally {
        await server.close();
      }
    },
  });
  const url = `http://${loopbackBecauseHttpDoesNotEncryptTheToken}:${listener.port}${path}`;

  return {
    open(session) {
      if (stopped) throw new Error(`the tracker tool server stopped; it cannot open the tools of ${nameOf(session)}`);
      const openToken = [...sessionOfToken].find(([, open]) => isSame(open, session))?.[0];
      const token = openToken ?? randomBytes(32).toString("base64url");
      sessionOfToken.set(token, session);
      return { name: TRACKER_TOOL_SERVER_NAME, url, headers: { authorization: `Bearer ${token}` } };
    },

    requestedStatus: (taskId) => requestedStatusOf.get(taskId) ?? null,

    closeAndForgetRequestedStatus(session) {
      for (const [token, open] of sessionOfToken) {
        if (isSame(open, session)) sessionOfToken.delete(token);
      }
      if ("task" in session) requestedStatusOf.delete(session.task);
    },

    async stop() {
      stopped = true;
      sessionOfToken.clear();
      requestedStatusOf.clear();
      await listener.stop(true);
    },
  };
}
