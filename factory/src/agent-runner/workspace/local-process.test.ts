import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { until } from "../../../tests/support/wait.ts";
import { absolutePath } from "../../config/types.ts";
import { type Command, type Connection, LaunchException } from "../types.ts";
import { startLocalProcess } from "./local-process.ts";

describe("startLocalProcess", () => {
  test("readable gives the stdout of the process, log gives its stderr, and ended gives its exit status", async () => {
    const connection = startLocalProcess(_sh("echo to-stdout; echo to-stderr >&2; exit 3"));

    const [stdout, stderr, end] = await Promise.all([_text(connection.readable), _text(connection.log), connection.ended()]);

    expect(stdout).toBe("to-stdout\n");
    expect(stderr).toBe("to-stderr\n");
    expect(end).toEqual({ exitCode: 3, signal: null });
  });

  test("the process reads the bytes of writable on its stdin, and close of writable ends its stdin", async () => {
    const connection = startLocalProcess(_sh("cat"));
    const writer = connection.writable.getWriter();

    await writer.write(new TextEncoder().encode("first\n"));
    await writer.write(new TextEncoder().encode("second\n"));
    await writer.close();

    expect(await _text(connection.readable)).toBe("first\nsecond\n");
    expect(await connection.ended()).toEqual({ exitCode: 0, signal: null });
  });

  test("the process runs in cwd and gets the variables of env, and no variable of the test process", async () => {
    const cwd = absolutePath(realpathSync(tmpdir()));
    const connection = startLocalProcess({
      ..._sh('pwd; echo "home: [${HOME-absent}] only: [$ONLY]"'),
      cwd,
      entireEnv: { PATH: process.env.PATH!, ONLY: "yes" },
    });

    expect(process.env.HOME).toBeDefined();
    expect(await _text(connection.readable)).toBe(`${cwd}\nhome: [absent] only: [yes]\n`);
  });

  test("a process that runs longer than timeoutMs gets SIGTERM", async () => {
    const connection = startLocalProcess({ ..._sh("sleep 60"), timeoutMs: 100 });

    expect(await connection.ended()).toEqual({ exitCode: null, signal: "SIGTERM" });
  });

  test("terminate stops the process and the child process that it started", async () => {
    const connection = startLocalProcess(_sh("sleep 60 & echo $!; wait"));
    const child = Number.parseInt(await _firstLine(connection));
    expect(_isRunning(child)).toBe(true);

    await connection.terminate(5000);

    expect(await connection.ended()).toEqual({ exitCode: null, signal: "SIGTERM" });
    await until(() => !_isRunning(child), { ms: 5000, what: `the child process ${child} ends` });
  });

  test("terminate sends SIGKILL after the grace time to a process that ignores SIGTERM", async () => {
    const connection = startLocalProcess(_sh("trap '' TERM; echo ready; sleep 60"));
    expect(await _firstLine(connection)).toBe("ready");

    await connection.terminate(100);

    expect(await connection.ended()).toEqual({ exitCode: null, signal: "SIGKILL" });
  });

  test("a child process that the process left in the background ends when the process ends", async () => {
    const connection = startLocalProcess(_sh("sleep 60 & echo $!"));
    const child = Number.parseInt(await _firstLine(connection));

    expect(await connection.ended()).toEqual({ exitCode: 0, signal: null });
    await until(() => !_isRunning(child), { ms: 5000, what: `the child process ${child} ends` });
  });

  test("terminate after the end of the process does nothing", async () => {
    const connection = startLocalProcess(_sh("exit 0"));
    await connection.ended();

    await connection.terminate(100);

    expect(await connection.ended()).toEqual({ exitCode: 0, signal: null });
  });

  test("a program that does not exist throws LaunchException with harnessMissing and the name of the program", () => {
    const failure = _failureOf(() => startLocalProcess({ ..._sh(""), argv: ["no-such-program-of-factory", "--flag"] }));

    expect(failure).toBeInstanceOf(LaunchException);
    expect(failure.reason).toBe("harnessMissing");
    expect(failure.message).toContain("cannot start the program 'no-such-program-of-factory'");
  });

  test("a cwd that does not exist throws LaunchException with failed and the path", () => {
    const failure = _failureOf(() => startLocalProcess({ ..._sh("exit 0"), cwd: absolutePath("/no/such/directory/of/factory") }));

    expect(failure).toBeInstanceOf(LaunchException);
    expect(failure.reason).toBe("failed");
    expect(failure.message).toContain("the directory '/no/such/directory/of/factory' does not exist");
  });

  test("an empty argv throws LaunchException with failed", () => {
    const failure = _failureOf(() => startLocalProcess({ ..._sh(""), argv: [] }));

    expect(failure.reason).toBe("failed");
    expect(failure.message).toContain("empty argv");
  });
});

function _sh(script: string): Command {
  return { argv: ["sh", "-c", script], cwd: absolutePath(tmpdir()), entireEnv: { PATH: process.env.PATH! }, timeoutMs: null, loopbackPortsOfFactoryMachine: [] };
}

async function _text(stream: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(stream).text();
}

async function _firstLine(connection: Connection): Promise<string> {
  const reader = connection.readable.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`stdout ended before a full line: ${JSON.stringify(text)}`);
    text += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  return text.slice(0, text.indexOf("\n"));
}

function _isRunning(pid: number): boolean {
  const stat = `/proc/${pid}/stat`;
  if (!existsSync(stat)) return false;
  try {
    return readFileSync(stat, "utf8").split(") ").at(-1)?.[0] !== "Z";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function _failureOf(action: () => unknown): LaunchException {
  try {
    action();
  } catch (error) {
    return error as LaunchException;
  }
  throw new Error("the action did not throw");
}
