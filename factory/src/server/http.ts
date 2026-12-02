import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Logger } from "../logger/types.ts";
import type { EventDto } from "../storage/dto.ts";
import { type Endpoint, removeEndpoint, Secret, writeEndpoint } from "./endpoint.ts";
import { EVENT_STREAM, eventStream } from "./event-stream.ts";
import type { FeedOptions, ProjectServer } from "./types.ts";

/**
 * `close` removes the `endpoint.json` of this listener and closes the
 * listener with each connection. The listener closes a connection that is
 * idle for `idleTimeoutSeconds`. A command that runs and a feed keep their
 * connection.
 */
export async function serveProject(
  server: ProjectServer,
  options: { stateDir: string; logger: Logger },
  idleTimeoutSeconds = 10,
): Promise<{ url: string; close(): Promise<void> }> {
  const { logger } = options;
  const token = randomBytes(32).toString("base64url");
  const refuseRequestWithoutToken = (request: Request): void => {
    const given = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (given !== undefined && equalInConstantTime(given, token)) return;
    throw new Refusal(
      401,
      "unauthorized",
      "the request has no valid token. Send the token of `endpoint.json` as `Authorization: Bearer <token>`.",
      { "WWW-Authenticate": "Bearer" },
    );
  };
  const removeIdleLimitOfAuthorizedRequest = (request: Request): void => listener.timeout(request, 0);
  const bodyLimitWhileNoRouteReadsABody = 1024;
  const answerOfError = (error: unknown, route: string): Response => {
    if (error instanceof Refusal) logger.emit("api.request.refused", { route, status: error.status, kind: error.kind });
    else logger.emit("api.request.failed", { route, error: error instanceof Error ? error.message : String(error) });
    return errorAnswer(error);
  };

  const listener = Bun.serve({
    hostname: LOOPBACK_ONLY,
    port: 0,
    development: false,
    idleTimeout: idleTimeoutSeconds,
    maxRequestBodySize: bodyLimitWhileNoRouteReadsABody,
    error: (error) => answerOfError(error, NO_ROUTE),

    async fetch(request) {
      const startMs = performance.now();
      let routeName = NO_ROUTE;
      let answer: Response;
      try {
        refuseDnsRebindingAndCrossSiteRequests(request);
        // Bun gives an address that is not a URL for a port above 65535 and for the method `CONNECT`.
        if (!URL.canParse(request.url)) throw new Refusal(400, "invalid", "the request has no valid address");
        refuseRequestWithoutToken(request);
        const { route, params } = findRoute(request.method, new URL(request.url).pathname);
        routeName = `${route.method} ${route.path}`;
        if (route.command !== undefined) logger.emit("api.command", { action: route.command });
        removeIdleLimitOfAuthorizedRequest(request);
        let isSilent = false;
        try {
          answer = await route.handle(server, request, ...params);
          isSilent = answer.headers.get("content-type") === EVENT_STREAM;
        } finally {
          if (!isSilent) listener.timeout(request, idleTimeoutSeconds);
        }
      } catch (error) {
        answer = answerOfError(error, routeName);
      }
      logger.emit("api.request", { route: routeName, status: answer.status, durationMs: Math.round(performance.now() - startMs) });
      return answer;
    },
  });

  const url = `http://${LOOPBACK_ONLY}:${listener.port}`;
  const endpoint: Endpoint = { url, token: new Secret(token), pid: process.pid };
  try {
    writeEndpoint(options.stateDir, endpoint);
  } catch (error) {
    await listener.stop(true);
    throw error;
  }
  logger.emit("api.listening", { url });

  return {
    url,
    async close() {
      try {
        removeEndpoint(options.stateDir, endpoint);
      } finally {
        await listener.stop(true);
      }
    },
  };
}

const ROUTES: readonly Route[] = [
  { method: "POST", path: "/api/v1/project/start", command: "start", handle: (server) => command(server.startProject()) },
  { method: "POST", path: "/api/v1/project/stop", command: "stop", handle: (server) => command(server.stopProject()) },
  { method: "POST", path: "/api/v1/project/pause", command: "pause", handle: (server) => command(server.pauseProject()) },
  { method: "POST", path: "/api/v1/project/resume", command: "resume", handle: (server) => command(server.resumeProject()) },
  { method: "GET", path: "/api/v1/project", handle: async (server) => json(200, { state: await server.getLoopState() }) },
  { method: "GET", path: "/api/v1/tasks", handle: async (server) => json(200, await server.listTasks()) },
  {
    method: "GET",
    path: "/api/v1/tasks/:taskId/feed",
    handle: (server, request, taskId) => feed(request, (options) => server.getTaskFeed(taskId, options)),
  },
  { method: "GET", path: "/api/v1/feed", handle: (server, request) => feed(request, (options) => server.getFactoryFeed(options)) },
];

interface Route {
  method: "GET" | "POST";
  path: string;
  command?: "start" | "stop" | "pause" | "resume";
  handle(server: ProjectServer, request: Request, ...params: string[]): Response | Promise<Response>;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly kind: string,
    message: string,
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "Refusal";
  }
}

async function command(done: Promise<void>): Promise<Response> {
  await done;
  return new Response(null, { status: 204 });
}

function feed(request: Request, open: (options: FeedOptions) => AsyncIterable<EventDto>): Response {
  const afterEventId = request.headers.get("last-event-id") ?? undefined;
  return new Response(eventStream(open({ afterEventId, signal: request.signal })), {
    headers: { "Content-Type": EVENT_STREAM, "Cache-Control": "no-store" },
  });
}

function refuseDnsRebindingAndCrossSiteRequests(request: Request): void {
  const loopbackHostWithAnyPort = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;
  const host = request.headers.get("host") ?? "";
  if (!loopbackHostWithAnyPort.test(host)) {
    throw new Refusal(
      403,
      "forbidden",
      `the request has the \`Host\` header \`${host}\`. The factory process answers only for the host 127.0.0.1, localhost, or [::1].`,
    );
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin.toLowerCase() !== `http://${host.toLowerCase()}`) {
    throw new Refusal(
      403,
      "forbidden",
      `the request has the \`Origin\` header \`${origin}\`. The factory process answers a web page only when it served the page.`,
    );
  }
}

function findRoute(method: string, pathname: string): { route: Route; params: string[] } {
  const encodedParts = pathname.split("/");
  const allowed: string[] = [];
  for (const route of ROUTES) {
    const params = match(route.path.split("/"));
    if (params === null) continue;
    if (route.method === method) return { route, params };
    allowed.push(route.method);
  }
  if (allowed.length > 0) {
    throw new Refusal(
      405,
      "method_not_allowed",
      `\`${pathname}\` does not accept the method \`${method}\`. It accepts ${allowed.join(", ")}.`,
      { Allow: allowed.join(", ") },
    );
  }
  const routes = ROUTES.map((route) => `${route.method} ${route.path}`).join(", ");
  throw new Refusal(404, "not_found", `the API has no route \`${pathname}\`. The routes are: ${routes}.`);

  function match(pattern: string[]): string[] | null {
    if (encodedParts.length !== pattern.length) return null;
    const params: string[] = [];
    for (const [index, name] of pattern.entries()) {
      const encodedPart = encodedParts[index] ?? "";
      if (!name.startsWith(":")) {
        if (encodedPart !== name) return null;
        continue;
      }
      let param: string;
      try {
        param = decodeURIComponent(encodedPart);
      } catch {
        return null;
      }
      if (param === "") return null;
      params.push(param);
    }
    return params;
  }
}

function errorAnswer(error: unknown): Response {
  if (error instanceof Refusal) return json(error.status, { kind: error.kind, message: error.message }, error.headers);
  return json(500, { kind: "internal", message: error instanceof Error ? error.message : String(error) });
}

function json(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

function equalInConstantTime(a: string, b: string): boolean {
  const digestOfTheSameLength = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digestOfTheSameLength(a), digestOfTheSameLength(b));
}

const LOOPBACK_ONLY = "127.0.0.1";

const NO_ROUTE = "none";
