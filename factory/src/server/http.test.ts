import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect as connectSocket, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { until } from "../../tests/support/wait.ts";
import { makeRig, type Rig, type RigOptions } from "../orchestrator/test-programs/rig.ts";
import type { EventDto, FactoryEventDto, SessionEventDto } from "../storage/dto.ts";
import { connectProject } from "./client.ts";
import { sseMessages } from "./client-event-stream.ts";
import { readEndpoint } from "./endpoint.ts";
import { serveProject } from "./http.ts";
import { createProjectServer } from "./project-server.ts";
import type { ProjectServer } from "./types.ts";

let openRig: Rig | undefined;
afterEach(async () => {
  await openRig?.project.close();
  openRig = undefined;
});

describe("the listener and endpoint.json", () => {
  test("endpoint.json holds the address, the token, and the process ID, only the user can read it, the client accepts it, and `close` removes it", async () => {
    const { rig, stateDir, listener } = await _serve({ name: "http-endpoint", tasks: ["FAC-1"] });
    const file = join(stateDir, "endpoint.json");

    const content = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(Object.keys(content).sort()).toEqual(["pid", "token", "url"]);
    expect(content.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(content.url).toBe(listener.url);
    expect(content.pid).toBe(process.pid);
    expect((content.token as string).length).toBeGreaterThanOrEqual(43);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await connectProject(stateDir).listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);

    await listener.close();

    expect(existsSync(file)).toBe(false);
    await expect(fetch(`${listener.url}/api/v1/tasks`)).rejects.toThrow();
    rig.project.pass();
  });

  test("a file of an earlier factory process that each user can read gets the mode of the user only, and each listener makes a new token", async () => {
    const { rig, server, stateDir } = await _makeServer({ name: "http-endpoint-mode", tasks: [] });
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "endpoint.json"), JSON.stringify({ url: "http://127.0.0.1:1", token: "old", pid: 1 }), { mode: 0o644 });

    const first = await _listen(rig, server);
    expect(statSync(join(stateDir, "endpoint.json")).mode & 0o777).toBe(0o600);
    await first.close();
    const second = await _listen(rig, server);

    expect(second.token).not.toBe(first.token);
    expect((await fetch(`${second.url}/api/v1/tasks`, { headers: _bearer(first.token) })).status).toBe(401);
    rig.project.pass();
  });

  test("the `close` of a listener keeps the endpoint.json of a second listener of the state directory", async () => {
    const { rig, server, stateDir } = await _makeServer({ name: "http-endpoint-second", tasks: ["FAC-1"] });
    const first = await _listen(rig, server);
    const second = await _listen(rig, server);

    await first.close();

    expect(_endpointWithToken(stateDir)).toEqual({ url: second.url, token: second.token, pid: process.pid });
    expect((await connectProject(stateDir).listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);
    await second.close();
    expect(existsSync(join(stateDir, "endpoint.json"))).toBe(false);
    rig.project.pass();
  });

  test("a `close` that cannot read endpoint.json fails with that error and closes the listener", async () => {
    const { rig, stateDir, listener } = await _serve({ name: "http-endpoint-unreadable", tasks: [] });
    const file = join(stateDir, "endpoint.json");
    rmSync(file);
    mkdirSync(file);

    const failure = await listener.close().catch((error: unknown) => error);
    rmSync(file, { recursive: true });

    expect((failure as NodeJS.ErrnoException).code).toBe("EISDIR");
    await expect(listener.fetch("/api/v1/tasks")).rejects.toThrow();
    rig.project.pass();
  });

  test("a process that reads endpoint.json during many starts sees no file or the complete file", async () => {
    const { rig, server, stateDir } = await _makeServer({ name: "http-endpoint-reader", tasks: [] });
    const readyFile = join(rig.project.root, "reader-is-ready");
    const stopFile = join(rig.project.root, "stop-the-reader");
    const readerInASecondProcess = Bun.spawn([process.execPath, "-e", ENDPOINT_READER], {
      env: { ...process.env, ENDPOINT_FILE: join(stateDir, "endpoint.json"), READY_FILE: readyFile, STOP_FILE: stopFile },
      stdout: "pipe",
      stderr: "inherit",
    });
    rig.project.onClose(() => writeFileSync(stopFile, ""));
    await until(() => existsSync(readyFile), { ms: 10_000, what: "the reader process reads" });

    const starts = 300;
    let earlier: { close(): Promise<void> } | null = null;
    for (let start = 0; start < starts; start += 1) {
      const served = await serveProject(server, { stateDir, logger: rig.logger });
      rig.project.onClose(() => served.close());
      if (start % 2 === 0) {
        await served.close();
      } else {
        await earlier?.close();
        earlier = served;
      }
    }
    await earlier?.close();
    writeFileSync(stopFile, "");
    const reads = JSON.parse(await new Response(readerInASecondProcess.stdout).text()) as { complete: number; absent: number; partial: number };

    expect(await readerInASecondProcess.exited).toBe(0);
    expect(reads.partial).toBe(0);
    expect(reads.complete).toBeGreaterThan(starts);
    expect(reads.absent).toBeGreaterThan(0);
    expect(_endpointFiles(stateDir)).toEqual([]);
    rig.project.pass();
  }, 60_000);

  test("a start that cannot write endpoint.json fails and leaves no listener", async () => {
    const { rig, server, stateDir } = await _makeServer({ name: "http-endpoint-no-write", tasks: [] });
    mkdirSync(join(stateDir, "endpoint.json"), { recursive: true });
    writeFileSync(join(stateDir, "endpoint.json", "a-file"), "");
    const served = spyOn(Bun, "serve");
    rig.project.onClose(() => served.mockRestore());

    await expect(serveProject(server, { stateDir, logger: rig.logger })).rejects.toThrow();

    const listener = served.mock.results[0]?.value as { port: number };
    await expect(fetch(`http://127.0.0.1:${listener.port}/api/v1/tasks`)).rejects.toThrow();
    expect(_endpointFiles(stateDir)).toEqual(["endpoint.json"]);
    rig.project.pass();
  });

  test("a symbolic link with the name endpoint.json is replaced and not followed", async () => {
    const { rig, server, stateDir } = await _makeServer({ name: "http-endpoint-link", tasks: [] });
    const file = join(stateDir, "endpoint.json");
    const target = join(rig.project.root, "a-file-of-the-user");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(target, "keep", { mode: 0o644 });
    symlinkSync(target, file);

    const listener = await _listen(rig, server);

    expect(readFileSync(target, "utf8")).toBe("keep");
    expect(lstatSync(file).isFile()).toBe(true);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(_endpointWithToken(stateDir)).toEqual({ url: listener.url, token: listener.token, pid: process.pid });
    expect(_endpointFiles(stateDir)).toEqual(["endpoint.json"]);
    rig.project.pass();
  });

  test("the listener binds the loopback interface only", async () => {
    const { rig, listener } = await _serve({ name: "http-loopback", tasks: [] });
    const port = new URL(listener.url).port;
    const others = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter((address) => !address.internal)
      .map((address) => (address.family === "IPv6" ? `[${address.address.replace(/%.*$/, "")}]` : address.address));
    if (others.length === 0) console.log("[not checked] this machine has no interface other than loopback.");

    for (const host of [...others, "[::1]"]) {
      const answer = await fetch(`http://${host}:${port}/api/v1/tasks`, {
        headers: _bearer(listener.token),
        signal: AbortSignal.timeout(2000),
      }).catch((error: unknown) => error);
      expect(answer, host).toBeInstanceOf(Error);
    }
    expect((await listener.fetch("/api/v1/tasks")).status).toBe(200);
    rig.project.pass();
  });
});

describe("the token", () => {
  test("a print of the endpoint that readEndpoint gives does not hold the token: only `reveal` gives it", async () => {
    const { rig, stateDir, listener } = await _serve({ name: "http-token-print", tasks: [] });
    const endpoint = readEndpoint(stateDir)!;

    for (const print of [String(endpoint.token), `${endpoint.token}`, JSON.stringify(endpoint), Bun.inspect(endpoint), Bun.inspect(endpoint.token)]) {
      expect(print.includes(listener.token), print).toBe(false);
    }
    expect(JSON.stringify(endpoint)).toContain("<secret>");
    expect(endpoint.token.reveal()).toBe(listener.token);
    rig.project.pass();
  });

  test("each route answers 401 and no data without the token, and no command runs", async () => {
    const { rig, listener } = await _serve({ name: "http-token-absent", tasks: ["FAC-1"] });

    for (const [method, path] of [...ROUTES, ["GET", "/no/such/route"]]) {
      const answer = await fetch(`${listener.url}${path}`, { method });

      expect(answer.status, `${method} ${path}`).toBe(401);
      expect(answer.headers.get("www-authenticate")).toBe("Bearer");
      expect(await answer.json()).toEqual({
        kind: "unauthorized",
        message: "the request has no valid token. Send the token of `endpoint.json` as `Authorization: Bearer <token>`.",
      });
    }
    expect(rig.orchestrator.state).toBe("stopped");
    expect(await rig.factoryEvents()).toEqual([]);
    rig.project.pass();
  });

  test("only the full token in the `Authorization` header of the kind `Bearer` is valid", async () => {
    const { rig, listener } = await _serve({ name: "http-token-full", tasks: [] });
    const { token } = listener;
    const flipped = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const refused: Record<string, string>[] = [
      { Authorization: `Bearer ${flipped}` },
      { Authorization: `Bearer ${token.slice(0, -1)}` },
      { Authorization: `Bearer ${token}x` },
      { Authorization: "Bearer " },
      { Authorization: `Basic ${token}` },
      { Authorization: token },
      { Cookie: `token=${token}` },
    ];

    for (const [index, headers] of refused.entries()) {
      expect((await fetch(`${listener.url}/api/v1/tasks`, { headers })).status, `the headers ${index}`).toBe(401);
    }
    expect((await fetch(`${listener.url}/api/v1/tasks?token=${token}`)).status).toBe(401);
    expect((await fetch(`${listener.url}/api/v1/tasks`, { headers: { Authorization: `bearer ${token}` } })).status).toBe(200);
    rig.project.pass();
  });

  test("the token is in no answer of an error and in no file of the store", async () => {
    const { rig, stateDir, listener } = await _serve({ name: "http-token-secret", tasks: ["FAC-1"] });

    const answers = [
      await fetch(`${listener.url}/api/v1/tasks`),
      await fetch(`${listener.url}/api/v1/tasks`, { headers: { Authorization: `Bearer ${listener.token}x` } }),
      await listener.fetch("/api/v1/tasks", { headers: { Host: "evil.example" } }),
      await listener.fetch("/api/v1/tasks", { headers: { Origin: "https://evil.example" } }),
      await listener.fetch("/api/v1/state"),
      await listener.fetch("/api/v1/tasks", { method: "DELETE" }),
      await listener.fetch("/api/v1/project/pause", { method: "POST" }),
      await listener.fetch("/api/v1/feed", { headers: { "Last-Event-ID": "no-such-event" } }),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([401, 401, 403, 403, 404, 405, 500, 200]);
    for (const [index, answer] of answers.entries()) {
      const text = `${JSON.stringify([...answer.headers])}${await answer.text()}`;
      expect(text.includes(listener.token), `the answer ${index} holds the token`).toBe(false);
    }

    await listener.fetch("/api/v1/project/start", { method: "POST" });
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));
    const stored = readdirSync(stateDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== "endpoint.json")
      .map((entry) => join(entry.parentPath, entry.name));
    expect(stored.length).toBeGreaterThanOrEqual(2);
    for (const file of stored) expect(readFileSync(file, "utf8").includes(listener.token), file).toBe(false);
    expect(rig.logger.records.some(({ event }) => event === "api.request.refused")).toBe(true);
    expect(JSON.stringify(rig.logger.records)).not.toContain(listener.token);
    rig.project.pass();
  });
});

describe("a request with no token", () => {
  test("a request with an address that is not a URL gets 400", async () => {
    const { rig, listener } = await _serve({ name: "http-no-url", tasks: [] });
    const requests = [
      "GET /api/v1/tasks HTTP/1.1\r\nHost: localhost:65536\r\n",
      "GET /api/v1/tasks HTTP/1.1\r\nHost: [::1]:99999\r\n",
      "POST /api/v1/project/start HTTP/1.1\r\nHost: 127.0.0.1:70000\r\n",
      "CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1\r\n",
      `CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${listener.token}\r\n`,
    ];

    for (const [index, request] of requests.entries()) {
      const answer = await _rawRequest(listener, `${request}Connection: close\r\n\r\n`);

      expect(answer.status, `the request ${index}`).toBe(400);
      expect(answer.text.includes('{"kind":"invalid","message":"the request has no valid address"}'), `the request ${index}`).toBe(true);
    }
    expect(rig.orchestrator.state).toBe("stopped");
    rig.project.pass();
  });

  test("no request with no token gets 500, and no command runs", async () => {
    const { rig, listener } = await _serve({ name: "http-no-500", tasks: ["FAC-1"] });
    const lines = [
      "OPTIONS * HTTP/1.1",
      "FOO /api/v1/tasks HTTP/1.1",
      "GET  HTTP/1.1",
      "GET api/v1/tasks HTTP/1.1",
      "GET ftp://x/y HTTP/1.1",
      "GET ? HTTP/1.1",
      "GET \\\\evil HTTP/1.1",
      "GET /api/v1/tasks/%zz/feed HTTP/1.1",
      "GET /api/v1/tasks/%ff%fe/feed HTTP/1.1",
      "GET /api/v1/tasks/%00/feed HTTP/1.1",
      `GET /api/v1/tasks/${"a".repeat(5000)}/feed HTTP/1.1`,
      "GET /api/v1/tasks/FAC-1/feed HTTP/1.1",
      "GET /api/v1/feed HTTP/1.1",
      "POST /api/v1/project/start HTTP/1.1",
      "POST /api/v1/project/%zz HTTP/1.1",
      "DELETE /api/v1/tasks HTTP/1.1",
      "GET /api/v1/tasks HTTP/0.9",
    ];
    const hosts = ["127.0.0.1", "localhost:0", "localhost:00000", "[::1]:65535"];

    for (const line of lines) {
      for (const host of hosts) {
        const answer = await _rawRequest(listener, `${line}\r\nHost: ${host}\r\nLast-Event-ID: x\r\nConnection: close\r\n\r\n`);

        expect(answer.status, `${line.slice(0, 60)} (${host}): ${answer.head}`).not.toBe(500);
      }
    }
    expect(rig.orchestrator.state).toBe("stopped");
    expect(await rig.factoryEvents()).toEqual([]);
    rig.project.pass();
  });

  test("the listener closes the connection after its idle time, also after a complete answer to a request with the token", async () => {
    const { rig, listener } = await _serve({ name: "http-idle", tasks: [] }, { idleTimeoutSeconds: 1 });
    const auth = `Authorization: Bearer ${listener.token}\r\n`;
    const requests = [
      "GET /api/v1/tasks HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
      "POST /api/v1/project/start HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer wrong\r\n\r\n",
      "GET /api/v1/feed HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
      `GET /api/v1/tasks HTTP/1.1\r\nHost: 127.0.0.1\r\n${auth}\r\n`,
      `POST /api/v1/project/stop HTTP/1.1\r\nHost: 127.0.0.1\r\n${auth}\r\n`,
      `POST /api/v1/project/pause HTTP/1.1\r\nHost: 127.0.0.1\r\n${auth}\r\n`,
      `GET /api/v1/state HTTP/1.1\r\nHost: 127.0.0.1\r\n${auth}\r\n`,
    ];

    const answers = await Promise.all(
      requests.map(async (request) => {
        const socket = await _openSocket(rig, listener);
        let text = "";
        socket.on("data", (chunk: Buffer) => {
          text += chunk.toString("latin1");
        });
        socket.write(request);
        await _closedByListener(socket);
        return Number(text.split(" ")[1]);
      }),
    );

    expect(answers).toEqual([401, 401, 401, 200, 204, 500, 404]);
    rig.project.pass();
  }, 30_000);
});

describe("a web page of a different site", () => {
  test("DNS rebinding: a request for a host that is not loopback gets 403, also with the token", async () => {
    const { rig, listener } = await _serve({ name: "http-rebinding", tasks: [] });
    const port = new URL(listener.url).port;

    for (const host of ["evil.example", `evil.example:${port}`, `127.0.0.1.evil.example:${port}`, "127.0.0.1@evil.example"]) {
      const answer = await listener.fetch("/api/v1/project/start", { method: "POST", headers: { Host: host } });

      expect(answer.status, host).toBe(403);
      expect(((await answer.json()) as { kind: string }).kind).toBe("forbidden");
    }
    const auth = `Authorization: Bearer ${listener.token}\r\nConnection: close\r\n\r\n`;
    const noHost = await _rawRequest(listener, `GET /api/v1/tasks HTTP/1.0\r\n${auth}`);
    const twoHosts = await _rawRequest(listener, `GET /api/v1/tasks HTTP/1.1\r\nHost: 127.0.0.1\r\nHost: evil.example\r\n${auth}`);
    const absoluteForm = await _rawRequest(listener, `GET http://127.0.0.1:${port}/api/v1/tasks HTTP/1.1\r\nHost: evil.example\r\n${auth}`);
    expect([noHost.status, twoHosts.status, absoluteForm.status]).toEqual([403, 403, 403]);
    expect(rig.orchestrator.state).toBe("stopped");

    for (const host of [`127.0.0.1:${port}`, "localhost:8080", "LOCALHOST", "[::1]:9000"]) {
      expect((await listener.fetch("/api/v1/tasks", { headers: { Host: host } })).status, host).toBe(200);
    }
    rig.project.pass();
  });

  test("a request across sites gets 403, also with the token, and the answer permits no origin", async () => {
    const { rig, listener } = await _serve({ name: "http-cross-site", tasks: [] });
    const port = new URL(listener.url).port;

    for (const origin of ["https://evil.example", "null", `http://localhost:${port}`, `https://127.0.0.1:${port}`, "http://127.0.0.1:1"]) {
      const answer = await listener.fetch("/api/v1/project/start", { method: "POST", headers: { Origin: origin } });

      expect(answer.status, origin).toBe(403);
      expect(((await answer.json()) as { kind: string }).kind).toBe("forbidden");
      expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    }
    const preflight = await fetch(`${listener.url}/api/v1/project/start`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.headers.get("access-control-allow-headers")).toBeNull();
    expect(rig.orchestrator.state).toBe("stopped");

    const sameOrigin = await listener.fetch("/api/v1/project/start", { method: "POST", headers: { Origin: listener.url } });
    expect(sameOrigin.status).toBe(204);
    expect(rig.orchestrator.state).toBe("running");
    rig.project.pass();
  });
});

describe("the routes", () => {
  test("each of the four project routes changes the loop state, and the factory feed shows `started`, `paused`, `resumed`, `stopped`", async () => {
    const { rig, listener } = await _serve({ name: "http-project-routes", tasks: [] });

    const states: string[] = [];
    for (const route of ["start", "pause", "resume", "stop"]) {
      const answer = await listener.fetch(`/api/v1/project/${route}`, { method: "POST" });
      expect([route, answer.status, await answer.text()]).toEqual([route, 204, ""]);
      states.push(rig.orchestrator.state);
    }

    expect(states).toEqual(["running", "paused", "running", "stopped"]);
    const events = await _readFeed<FactoryEventDto>(listener, "/api/v1/feed", 4);
    expect(events.map((event) => [event.kind, "action" in event && event.action])).toEqual([
      ["orchestrator", "started"],
      ["orchestrator", "paused"],
      ["orchestrator", "resumed"],
      ["orchestrator", "stopped"],
    ]);
    rig.project.pass();
  });

  test("`GET /api/v1/project` gives the loop state after each project route", async () => {
    const { rig, listener } = await _serve({ name: "http-loop-state", tasks: [] });
    const state = async () => (await listener.fetch("/api/v1/project")).json();

    const states: unknown[] = [await state()];
    for (const route of ["start", "pause", "resume", "stop"]) {
      await listener.fetch(`/api/v1/project/${route}`, { method: "POST" });
      states.push(await state());
    }

    expect(states).toEqual([{ state: "stopped" }, { state: "running" }, { state: "paused" }, { state: "running" }, { state: "stopped" }]);
    rig.project.pass();
  });

  test("the routes that the listener names are the routes of the table in `docs/design-docs/server.md`", async () => {
    const { rig, listener } = await _serve({ name: "http-routes-doc", tasks: ["FAC-1"] });
    const document = readFileSync(join(import.meta.dir, "../../../docs/design-docs/server.md"), "utf8");
    const withoutParameterName = (route: string): string => route.replace(/:\w+|<\w+>/g, "<>");

    const inDocument = [...document.matchAll(/^\| `((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^`]*)` \|/gm)].map(([, route]) => withoutParameterName(route ?? ""));
    const { message } = (await (await listener.fetch("/api/v1/no-route")).json()) as { message: string };
    const served = (/The routes are: (.*)\.$/.exec(message)?.[1] ?? "").split(", ").map(withoutParameterName);

    expect(inDocument.length).toBeGreaterThan(0);
    expect(served.sort()).toEqual(inDocument.sort());
    const notServed: string[] = [];
    for (const route of inDocument) {
      const [method = "", path = ""] = route.split(" ");
      const answer = await listener.fetch(path.replace("<>", "FAC-1"), { method });
      if (answer.status === 404 || answer.status === 405) notServed.push(`${route} gives ${answer.status}`);
      await answer.body?.cancel();
    }
    expect(notServed).toEqual([]);
    rig.project.pass();
  });

  test("`GET /api/v1/tasks` gives a `TaskInfo` for a running task with its session and workspace, for a retrying task with `nextAttempt` and the error, and for a blocked task with its reason", async () => {
    const { rig, server, listener } = await _serve({
      name: "http-tasks",
      tasks: ["FAC-1", "FAC-2", "FAC-3"],
      config: { retryDelayMs: 600_000 },
      script: { plan: (key) => (key === "FAC-3" ? "failLaunch" : "hang") },
    });
    await server.startProject();
    await until(async () => {
      const infos = await server.listTasks();
      return infos.some(({ session }) => session?.turns === 1) && infos.some(({ live }) => live?.status === "awaitingRetry");
    }, _limit("the session of FAC-1 had one turn, and FAC-3 waits for a retry"));

    const answer = await listener.fetch("/api/v1/tasks");
    const infos = (await answer.json()) as { task: { id: string } }[];

    expect([answer.status, answer.headers.get("content-type")]).toEqual([200, "application/json;charset=utf-8"]);
    expect(infos).toEqual(JSON.parse(JSON.stringify(await server.listTasks())));
    const infoOf = (id: string): unknown => infos.find(({ task }) => task.id === id);
    expect(infoOf("FAC-1")).toEqual({
      task: expect.objectContaining({ id: "FAC-1", status: "inProgress", owner: { ownerName: "http-tasks" } }),
      live: { status: "running", retries: 0 },
      session: {
        sessionId: rig.taskDriver.sessions.get("FAC-1")?.sessionId,
        harness: "claude",
        model: "haiku",
        turns: 1,
        tokensIn: 10,
        tokensOut: 5,
        lastEvent: "turnCompleted",
      },
      workspace: { type: "worktree", key: "FAC-1" },
    });
    expect(infoOf("FAC-2")).toEqual({ task: expect.objectContaining({ id: "FAC-2", status: "ready" }), blockedReason: "dependsOn" });
    expect(infoOf("FAC-3")).toMatchObject({
      task: { id: "FAC-3", status: "inProgress" },
      live: {
        status: "awaitingRetry",
        retries: 0,
        nextAttempt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        error: expect.stringContaining("fake agent runtime: cannot launch the harness in the workspace 'FAC-3'"),
      },
    });
    rig.project.pass();
  });

  test("the task feed of a finished task gives each stored `SessionEventDto`", async () => {
    const { rig, server, listener } = await _serve({ name: "http-task-feed", tasks: ["FAC-1"] });
    await server.startProject();
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));

    const events = await _readFeed<SessionEventDto>(listener, "/api/v1/tasks/FAC-1/feed", 4);

    expect(events.map((event) => event.type)).toEqual(["agentStarted", "turnStarted", "turnCompleted", "agentFinished"]);
    expect(events).toEqual(await rig.sessionEvents("FAC-1"));
    rig.project.pass();
  });

  test("a feed with `Last-Event-ID` starts after that event", async () => {
    const { rig, server, listener } = await _serve({ name: "http-feed-after", tasks: ["FAC-1"] });
    await server.startProject();
    await until(async () => (await rig.statusOf("FAC-1")) === "done", _limit("the task FAC-1 is done"));
    const ofTask = await rig.sessionEvents("FAC-1");
    const ofFactory = await rig.factoryEvents();

    const laterOfTask = await _readFeed(listener, "/api/v1/tasks/FAC-1/feed", 2, ofTask[1]?.eventId);
    const laterOfFactory = await _readFeed(listener, "/api/v1/feed", ofFactory.length - 1, ofFactory[0]?.eventId);

    expect(laterOfTask).toEqual(ofTask.slice(2));
    expect(laterOfFactory).toEqual(ofFactory.slice(1));
    rig.project.pass();
  });
});

describe("the answer of an error", () => {
  test("an error of a `ProjectServer` method gives 500 with the message of the error", async () => {
    const { rig, server, listener } = await _serve({ name: "http-error-500", tasks: [] });
    const failure = (await server.pauseProject().catch((error: unknown) => error)) as Error;

    const answer = await listener.fetch("/api/v1/project/pause", { method: "POST" });

    expect(failure.message).toBe("cannot pause the polling loop: the loop is stopped. Call `start` first.");
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ kind: "internal", message: failure.message });
    rig.project.pass();
  });

  test("the log gets `api.request.failed` for an answer 500, `api.request.refused` for a refusal, and `api.request` for each request", async () => {
    const { rig, listener } = await _serve({ name: "http-log-records", tasks: [] });

    await listener.fetch("/api/v1/project/pause", { method: "POST" });
    await listener.fetch("/api/v2/tasks");
    await listener.fetch("/api/v1/tasks/FAC-1/feed", { method: "DELETE" });
    await listener.fetch("/api/v1/tasks");

    const pause = "POST /api/v1/project/pause";
    const duration = { durationMs: expect.any(Number) };
    expect(rig.logger.records.filter(({ event }) => event.startsWith("api."))).toEqual([
      { event: "api.listening", fields: { url: listener.url } },
      { event: "api.command", fields: { action: "pause" } },
      { event: "api.request.failed", fields: { route: pause, error: "cannot pause the polling loop: the loop is stopped. Call `start` first." } },
      { event: "api.request", fields: { route: pause, status: 500, ...duration } },
      { event: "api.request.refused", fields: { route: "none", status: 404, kind: "not_found" } },
      { event: "api.request", fields: { route: "none", status: 404, ...duration } },
      { event: "api.request.refused", fields: { route: "none", status: 405, kind: "method_not_allowed" } },
      { event: "api.request", fields: { route: "none", status: 405, ...duration } },
      { event: "api.request", fields: { route: "GET /api/v1/tasks", status: 200, ...duration } },
    ]);
    rig.project.pass();
  });

  test("a path of no route gives 404, and a different method on the path of a route gives 405 with the methods", async () => {
    const { rig, listener } = await _serve({ name: "http-error-404", tasks: [] });

    const noRoute = await listener.fetch("/api/v2/tasks");
    const noTaskId = await listener.fetch("/api/v1/tasks//feed");
    const wrongMethod = await listener.fetch("/api/v1/project/pause");
    const wrongMethodOfFeed = await listener.fetch("/api/v1/tasks/FAC-1/feed", { method: "DELETE" });

    expect(noRoute.status).toBe(404);
    expect(await noRoute.json()).toEqual({
      kind: "not_found",
      message: `the API has no route \`/api/v2/tasks\`. The routes are: ${ROUTES.map(([method, path]) => `${method} ${path}`).join(", ").replace("FAC-1", ":taskId")}.`,
    });
    expect(noTaskId.status).toBe(404);
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");
    expect(await wrongMethod.json()).toEqual({
      kind: "method_not_allowed",
      message: "`/api/v1/project/pause` does not accept the method `GET`. It accepts POST.",
    });
    expect([wrongMethodOfFeed.status, wrongMethodOfFeed.headers.get("allow")]).toEqual([405, "GET"]);
    expect(rig.orchestrator.state).toBe("stopped");
    rig.project.pass();
  });

  test("a body with a `Content-Length` above the limit gives 413, and no command runs", async () => {
    const { rig, listener } = await _serve({ name: "http-error-413", tasks: [] });

    const above = await listener.fetch("/api/v1/project/start", { method: "POST", body: "x".repeat(1025) });
    expect(above.status).toBe(413);
    expect(rig.orchestrator.state).toBe("stopped");

    const atLimit = await listener.fetch("/api/v1/project/start", { method: "POST", body: "x".repeat(1024) });
    expect(atLimit.status).toBe(204);
    expect(rig.orchestrator.state).toBe("running");
    rig.project.pass();
  });
});

describe("GET /api/v1/feed and GET /api/v1/tasks/<id>/feed", () => {
  test("plain fetch: 200 with one message for each event, with the `eventId` as its `id` and the event as its `data`", async () => {
    const { rig, server, listener } = await _serve({ name: "http-feed-messages", tasks: [] });
    await server.startProject();
    await server.pauseProject();
    const [first, second] = await rig.factoryEvents();
    const abort = new AbortController();
    rig.project.onClose(() => abort.abort());

    const answer = await listener.fetch("/api/v1/feed", { signal: abort.signal });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of answer.body ?? []) {
      text += decoder.decode(chunk, { stream: true });
      if (text.includes(`id: ${second?.eventId}\n`) && text.endsWith("\n\n")) break;
    }

    expect(text).toBe(
      `: open\n\nid: ${first?.eventId}\ndata: ${JSON.stringify(first)}\n\nid: ${second?.eventId}\ndata: ${JSON.stringify(second)}\n\n`,
    );
    rig.project.pass();
  });

  test("a `Last-Event-ID` that the store does not hold gives one `error` message, and the body ends", async () => {
    const { rig, server, stateDir, listener } = await _serve({ name: "http-feed-unknown", tasks: [] });
    await server.startProject();

    const answer = await listener.fetch("/api/v1/feed", { headers: { "Last-Event-ID": "no-such-event" } });

    expect(answer.status).toBe(200);
    const message = `${join(stateDir, "events.jsonl")} holds no event with the eventId 'no-such-event'`;
    expect(await answer.text()).toBe(`: open\n\nevent: error\ndata: ${JSON.stringify({ message })}\n\n`);
    rig.project.pass();
  });

  test("events that arrive while a client connects come one time, in order, for each `Last-Event-ID`", async () => {
    const { rig, server, listener, watch } = await _serve({ name: "http-feed-connect", tasks: [] });
    await server.startProject();
    for (let count = 0; count < 50; count += 1) {
      await server.pauseProject();
      await server.resumeProject();
    }
    const stored = await rig.factoryEvents();
    expect(stored.length).toBe(101);
    let publishing = true;
    const publisher = (async () => {
      while (publishing) {
        await server.pauseProject();
        await server.resumeProject();
        await _nextTurn();
      }
    })();

    const afters = [undefined, stored[0]?.eventId, stored[50]?.eventId, stored[99]?.eventId, stored[100]?.eventId];
    const abort = new AbortController();
    const readers = afters.map((after) => _follow(listener, "/api/v1/feed", after, abort.signal));
    await until(() => watch.openFeeds === afters.length, _limit("each client has a feed"));
    const countAtLastConnection = (await rig.factoryEvents()).length;
    await until(async () => (await rig.factoryEvents()).length > countAtLastConnection + 20, _limit("events arrived after the last connection"));
    publishing = false;
    await publisher;
    const all = (await rig.factoryEvents()).map((event) => event.eventId);
    await until(() => readers.every((reader) => reader.eventIds.at(-1) === all.at(-1)), _limit("each client has the last event"));
    abort.abort();
    await Promise.all(readers.map((reader) => reader.done));

    expect(all.length).toBeGreaterThan(121);
    for (const [index, reader] of readers.entries()) {
      const after = afters[index];
      expect(reader.eventIds, `the reader ${index}`).toEqual(all.slice(after === undefined ? 0 : all.indexOf(after) + 1));
    }
    rig.project.pass();
  });

  test("the listener reads a feed only as fast as its client, and a client that reads again gets each event one time", async () => {
    const { rig, stateDir, listener, watch } = await _serve({ name: "http-feed-slow", tasks: [] });
    const count = MORE_EVENTS_THAN_THE_BUFFERS_OF_A_CONNECTION_TAKE;
    for (let number = 1; number <= count; number += 1) {
      await rig.store.append({
        factoryId: "http-feed-slow",
        eventId: `event-${number}`,
        currentTime: "2026-12-01T09:00:00.000Z",
        kind: "session",
        taskId: "FAC-1",
        sessionId: "session-1",
        type: "agentErrored",
        agent: "lead",
        error: String(number).padEnd(EVENT_BYTES, "x"),
      });
    }
    const socket = await _openSocket(rig, listener);
    socket.pause();
    socket.write(`GET /api/v1/tasks/FAC-1/feed HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${listener.token}\r\n\r\n`);
    await until(() => watch.openFeeds === 1, _limit("the feed of the slow client is open"));

    let givenToFast = 0;
    for await (const event of connectProject(stateDir).getTaskFeed("FAC-1")) {
      givenToFast += 1;
      if (event.eventId === `event-${count}`) break;
    }
    expect(givenToFast).toBe(count);
    expect(watch.givenEvents - count).toBeLessThan(count / 2);

    const numbers: number[] = [];
    let rest = "";
    socket.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk.toString("latin1")).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const number = /^id: event-(\d+)$/.exec(line)?.[1];
        if (number !== undefined) numbers.push(Number(number));
      }
    });
    socket.resume();
    await until(() => numbers.at(-1) === count, { ms: 20_000, what: "the slow client has the last event" });

    expect(numbers).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    rig.project.pass();
  }, 60_000);

  test("a feed whose client closes the request, and each feed at `close` of the listener, ends the feed of the `ProjectServer`", async () => {
    const { rig, server, listener, watch } = await _serve({ name: "http-feed-end", tasks: [] });
    await server.startProject();
    const aborts = [new AbortController(), new AbortController(), new AbortController()];
    const readers = aborts.map((abort) => _follow(listener, "/api/v1/feed", undefined, abort.signal));
    await until(() => watch.openFeeds === 3 && readers.every((reader) => reader.eventIds.length === 1), _limit("the three feeds are open"));

    aborts[0]?.abort();
    await until(() => watch.openFeeds === 2, _limit("the feed of the closed request ended"));
    await listener.close();

    await until(() => watch.openFeeds === 0, _limit("each feed ended"));
    const ends = await Promise.all(readers.slice(1).map((reader) => reader.done.then(() => "ended", () => "lost")));
    expect(ends).toEqual(["lost", "lost"]);
    rig.project.pass();
  });

  test("a silent feed and a slow command stay open for longer than the idle time of the listener", async () => {
    const { rig, server, stateDir, listener, watch } = await _serve({ name: "http-feed-silent", tasks: [] }, { idleTimeoutSeconds: 1 });
    await server.startProject();
    const client = connectProject(stateDir);
    const abort = new AbortController();
    rig.project.onClose(() => abort.abort());
    const actions: string[] = [];
    const feed = (async () => {
      for await (const event of client.getFactoryFeed({ signal: abort.signal })) actions.push("action" in event ? event.action : event.kind);
    })();
    await until(() => actions.length === 1, _limit("the client has the stored event"));
    const release = watch.holdPause();
    const pause = client.pauseProject();
    await until(() => watch.pauseWaits === 1, _limit("the command waits"));

    const idle = await _openSocket(rig, listener);
    idle.write("GET /api/v1/tasks HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
    await _closedByListener(idle);
    release();

    await pause;
    expect(rig.orchestrator.state).toBe("paused");
    await until(() => actions.length === 2, _limit("the client has the event of the command"));
    expect(actions).toEqual(["started", "paused"]);
    expect(watch.openedFeeds).toBe(1);
    abort.abort();
    await feed;
    rig.project.pass();
  }, 30_000);
});

const ROUTES: [string, string][] = [
  ["POST", "/api/v1/project/start"],
  ["POST", "/api/v1/project/stop"],
  ["POST", "/api/v1/project/pause"],
  ["POST", "/api/v1/project/resume"],
  ["GET", "/api/v1/project"],
  ["GET", "/api/v1/tasks"],
  ["GET", "/api/v1/tasks/FAC-1/feed"],
  ["GET", "/api/v1/feed"],
];

const EVENT_BYTES = 4_000;
const MORE_EVENTS_THAN_THE_BUFFERS_OF_A_CONNECTION_TAKE = 12_000;

const ENDPOINT_READER = `
  const { existsSync, readFileSync, writeFileSync } = require("node:fs");
  const { ENDPOINT_FILE, READY_FILE, STOP_FILE } = process.env;
  const reads = { complete: 0, absent: 0, partial: 0 };
  writeFileSync(READY_FILE, "");
  while (!existsSync(STOP_FILE)) {
    for (let count = 0; count < 100; count += 1) {
      let text;
      try {
        text = readFileSync(ENDPOINT_FILE, "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        reads.absent += 1;
        continue;
      }
      try {
        const { url, token, pid } = JSON.parse(text);
        if (typeof url !== "string" || typeof token !== "string" || typeof pid !== "number") throw new Error("not an endpoint");
        reads.complete += 1;
      } catch {
        reads.partial += 1;
      }
    }
  }
  console.log(JSON.stringify(reads));
`;

interface Listener {
  url: string;
  token: string;
  close(): Promise<void>;
  fetch(path: string, init?: Omit<RequestInit, "headers"> & { headers?: Record<string, string> }): Promise<Response>;
}

interface Watch {
  server: ProjectServer;
  openFeeds: number;
  openedFeeds: number;
  givenEvents: number;
  pauseWaits: number;
  holdPause(): () => void;
}

async function _makeServer(options: RigOptions): Promise<{ rig: Rig; server: ProjectServer; stateDir: string }> {
  const rig = await makeRig(options);
  openRig = rig;
  const { orchestrator, taskDriver, store, config } = rig;
  return { rig, server: createProjectServer({ orchestrator, taskDriver, store, config }), stateDir: config.stateDir };
}

async function _listen(rig: Rig, server: ProjectServer, idleTimeoutSeconds?: number): Promise<Listener> {
  const { stateDir } = rig.config;
  const served = await serveProject(server, { stateDir, logger: rig.logger }, idleTimeoutSeconds);
  rig.project.onClose(() => served.close());
  const token = readEndpoint(stateDir)?.token.reveal() ?? "";
  return {
    url: served.url,
    token,
    close: () => served.close(),
    fetch: (path, init = {}) => fetch(`${served.url}${path}`, { ...init, headers: { ..._bearer(token), ...init.headers } }),
  };
}

async function _serve(
  options: RigOptions,
  listenerOptions: { idleTimeoutSeconds?: number } = {},
): Promise<{ rig: Rig; server: ProjectServer; stateDir: string; listener: Listener; watch: Watch }> {
  const made = await _makeServer(options);
  const watch = _watch(made.server);
  return { ...made, watch, listener: await _listen(made.rig, watch.server, listenerOptions.idleTimeoutSeconds) };
}

function _watch(server: ProjectServer): Watch {
  let held: Promise<void> | undefined;
  async function* watched<Event extends EventDto>(feed: AsyncIterable<Event>): AsyncGenerator<Event> {
    watch.openFeeds += 1;
    watch.openedFeeds += 1;
    try {
      for await (const event of feed) {
        watch.givenEvents += 1;
        yield event;
      }
    } finally {
      watch.openFeeds -= 1;
    }
  }
  const watch: Watch = {
    openFeeds: 0,
    openedFeeds: 0,
    givenEvents: 0,
    pauseWaits: 0,
    holdPause() {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;
      return resolve;
    },
    server: {
      ...server,
      async pauseProject() {
        if (held !== undefined) {
          watch.pauseWaits += 1;
          await held;
        }
        await server.pauseProject();
      },
      getTaskFeed: (taskId, options) => watched(server.getTaskFeed(taskId, options)),
      getFactoryFeed: (options) => watched(server.getFactoryFeed(options)),
    },
  };
  return watch;
}

async function _readFeed<Event extends EventDto>(listener: Listener, path: string, count: number, lastEventId?: string): Promise<Event[]> {
  const abort = new AbortController();
  const reader = _follow(listener, path, lastEventId, abort.signal);
  try {
    await until(() => reader.eventIds.length >= count, _limit(`the feed ${path} gave ${count} event(s)`));
  } finally {
    abort.abort();
  }
  await reader.done;
  return reader.events as Event[];
}

function _follow(listener: Listener, path: string, lastEventId: string | undefined, signal: AbortSignal) {
  const events: EventDto[] = [];
  const eventIds: string[] = [];
  const done = (async () => {
    try {
      const answer = await listener.fetch(path, { signal, headers: lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId } });
      if (answer.status !== 200 || answer.body === null) throw new Error(`GET ${path} gave the status ${answer.status}`);
      for await (const message of sseMessages(answer.body)) {
        const event = JSON.parse(message.data) as EventDto;
        events.push(event);
        eventIds.push(event.eventId);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
      return;
    }
    throw new Error(`the body of GET ${path} ended, and the test did not close the request`);
  })();
  return { events, eventIds, done: _handledLater(done) };
}

function _handledLater<Value>(promise: Promise<Value>): Promise<Value> {
  promise.catch(() => {});
  return promise;
}

async function _openSocket(rig: Rig, listener: Listener): Promise<Socket> {
  const socket = connectSocket(Number(new URL(listener.url).port), "127.0.0.1");
  rig.project.onClose(() => {
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return socket;
}

function _closedByListener(socket: Socket): Promise<void> {
  socket.resume();
  return new Promise<void>((resolve, reject) => {
    socket.on("close", () => resolve());
    AbortSignal.timeout(20_000).addEventListener("abort", () => reject(new Error("the listener did not close the connection in 20 s")));
  });
}

async function _rawRequest(listener: Listener, request: string): Promise<{ status: number; head: string; text: string }> {
  const socket = connectSocket(Number(new URL(listener.url).port), "127.0.0.1");
  let text = "";
  socket.on("data", (chunk: Buffer) => {
    text += chunk.toString("latin1");
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    socket.write(request);
    await new Promise<void>((resolve) => socket.once("close", () => resolve()));
  } finally {
    socket.destroy();
  }
  const head = text.split("\r\n")[0] ?? "";
  return { status: Number(head.split(" ")[1]), head, text };
}

function _endpointFiles(stateDir: string): string[] {
  return readdirSync(stateDir).filter((name) => name.startsWith("endpoint"));
}

function _endpointWithToken(stateDir: string): { url: string; token: string; pid: number } | null {
  const endpoint = readEndpoint(stateDir);
  return endpoint && { ...endpoint, token: endpoint.token.reveal() };
}

function _bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function _limit(what: string): { ms: number; what: string } {
  return { ms: 10_000, what };
}

function _nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
