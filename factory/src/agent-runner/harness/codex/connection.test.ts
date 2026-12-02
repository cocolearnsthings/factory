import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeProject, type Project } from "../../../../tests/support/project.ts";
import type { Connection } from "../../types.ts";
import { startLocalProcess } from "../../workspace/local-process.ts";
import { JsonRpcConnection, parseLine } from "./connection.ts";
import { handshake } from "./session.ts";
import { CODEX_COMMAND, drainSoThatAFullPipeDoesNotStopTheProgram, requireCodex } from "./testing.ts";

const ANSWER_LIMIT_MS = 30_000;

let project: Project | null = null;

afterEach(async () => {
  await project?.close();
  project = null;
});

describe("codex connection: the lines of the app-server", () => {
  test("reads the request, the two answers, and the notification of the Codex documentation", () => {
    expect(parseLine('{ "method": "thread/start", "id": 10, "params": { "model": "gpt-6.1-sol" } }')).toEqual({
      kind: "request",
      id: 10,
      method: "thread/start",
      params: { model: "gpt-6.1-sol" },
    });
    expect(parseLine('{ "id": 10, "result": { "thread": { "id": "thr_123" } } }')).toEqual({
      kind: "result",
      id: 10,
      result: { thread: { id: "thr_123" } },
    });
    expect(parseLine('{ "id": 10, "error": { "code": 123, "message": "Something went wrong" } }')).toEqual({
      kind: "error",
      id: 10,
      error: { code: 123, message: "Something went wrong" },
    });
    expect(parseLine('{ "method": "turn/started", "params": { "turn": { "id": "turn_456" } } }')).toEqual({
      kind: "notification",
      method: "turn/started",
      params: { turn: { id: "turn_456" } },
    });
  });

  test("a line that is not a JSON-RPC message is malformed, and the reason has no text of the line", () => {
    const secret = "the-content-of-a-message";

    const reasons = [`${secret} is not JSON`, `["${secret}"]`, `{"id": 1, "note": "${secret}"}`, `{"id": 1, "error": "${secret}"}`].map(parseLine);

    expect(reasons.map((reason) => reason.kind)).toEqual(["malformed", "malformed", "malformed", "malformed"]);
    expect(JSON.stringify(reasons)).not.toContain(secret);
  });
});

describe("codex connection: the real `codex app-server`", () => {
  test(
    "the handshake gets the answer of the installed codex: its user agent holds the version that `codex --version` prints",
    async () => {
      const server = await _startAppServer("codex-handshake");

      const answer = await handshake(server.link, ANSWER_LIMIT_MS);

      const printed = Bun.spawnSync([requireCodex(), "--version"], { env: server.project.env }).stdout.toString();
      const version = /\d+\.\d+\.\d+/.exec(printed)?.[0];
      expect(version).toBeDefined();
      expect(answer).toMatchObject({ userAgent: expect.stringContaining(`/${version} `) });
      server.project.pass();
    },
    ANSWER_LIMIT_MS,
  );

  test(
    "an answer with an error fails the call with the method, the error code, and the text of the app-server",
    async () => {
      const server = await _startAppServer("codex-error-answer");
      await handshake(server.link, ANSWER_LIMIT_MS);

      const refused = server.link.callAndDropNotifications({ method: "thread/resume", params: { threadId: ABSENT_THREAD } }, ANSWER_LIMIT_MS);

      await expect(refused).rejects.toThrow(/^the Codex app-server refused the request 'thread\/resume' with the error -?\d+: /);
      await expect(refused).rejects.toThrow(ABSENT_THREAD);
      server.project.pass();
    },
    ANSWER_LIMIT_MS,
  );

  test(
    "after the program ended, next gives each line that the program wrote and then null, and a call fails with the name of its method",
    async () => {
      const server = await _startAppServer("codex-program-end");
      await handshake(server.link, ANSWER_LIMIT_MS);

      await server.program.terminate(5_000);
      const written: string[] = [];
      for (let message = await server.link.next(); message !== null; message = await server.link.next()) written.push(message.kind);

      expect(written.every((kind) => kind === "notification")).toBe(true);
      expect(await server.link.next()).toBeNull();
      await expect(server.link.callAndDropNotifications({ method: "thread/loaded/list", params: {} }, ANSWER_LIMIT_MS)).rejects.toThrow(
        "the Codex app-server ended before it answered 'thread/loaded/list'",
      );
      server.project.pass();
    },
    ANSWER_LIMIT_MS,
  );

  test(
    "the connection has one reader: next fails while a call is open, the call gets its answer, and next reads again after it",
    async () => {
      const server = await _startAppServer("codex-one-reader");
      await handshake(server.link, ANSWER_LIMIT_MS);

      const openCall = server.link.callAndDropNotifications({ method: "thread/loaded/list", params: {} }, ANSWER_LIMIT_MS);
      const secondRead = server.link.next();

      await expect(secondRead).rejects.toThrow(
        "the connection has one reader: next started while the call 'thread/loaded/list' is open. Wait for the end of the earlier read.",
      );
      expect(await openCall).toBeDefined();
      const readAfterTheCall = server.link.next();
      await server.program.terminate(5_000);
      await expect(readAfterTheCall).resolves.toBeDefined();
      server.project.pass();
    },
    ANSWER_LIMIT_MS,
  );
});

const ABSENT_THREAD = "019a0000-0000-7000-8000-000000000000";

async function _startAppServer(name: string): Promise<{ project: Project; program: Connection; link: JsonRpcConnection }> {
  requireCodex();
  project = await makeProject({ name, tasks: [] });
  const codexHome = join(project.root, "codex-home");
  mkdirSync(codexHome);
  const env = { ...project.env, CODEX_HOME: codexHome };
  const program = startLocalProcess({ argv: CODEX_COMMAND, cwd: project.projectDir, entireEnv: env, timeoutMs: 4 * ANSWER_LIMIT_MS, loopbackPortsOfFactoryMachine: [] });
  project.onClose(() => program.terminate(2_000));
  drainSoThatAFullPipeDoesNotStopTheProgram(program.log);
  return { project, program, link: new JsonRpcConnection(program, () => {}) };
}
