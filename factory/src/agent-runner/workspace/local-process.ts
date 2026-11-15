import { existsSync } from "node:fs";
import { type Command, type Connection, type ConnectionEnd, LaunchException } from "../types.ts";

export function startLocalProcess(command: Command): Connection {
  const program = command.argv[0];
  if (program === undefined) throw new LaunchException("failed", "cannot start a command with an empty argv");
  if (!existsSync(command.cwd)) {
    throw new LaunchException("failed", `cannot start the program '${program}': the directory '${command.cwd}' does not exist`);
  }
  let child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    child = Bun.spawn({
      cmd: [...command.argv],
      cwd: command.cwd,
      env: { ...command.entireEnv },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LaunchException("harnessMissing", `cannot start the program '${program}' in '${command.cwd}': ${reason}`, {
      cause: error,
    });
  }

  // Do NOT send a signal after `hasEnded` is true, except the one signal of
  // the `exited` handler: the kernel can give the ID of an empty group to
  // a different program.
  let hasEnded = false;
  const signalGroup = (signal: "SIGTERM" | "SIGKILL"): void => {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (!isEmptyProcessGroup(error)) throw error;
    }
  };
  const exited: Promise<ConnectionEnd> = child.exited.then(() => {
    hasEnded = true;
    signalGroup("SIGKILL");
    return {
      exitCode: child.signalCode === null ? child.exitCode : null,
      signal: child.signalCode === null ? null : String(child.signalCode),
    };
  });
  const terminate = async (graceMs: number): Promise<void> => {
    if (hasEnded) return;
    signalGroup("SIGTERM");
    const force = setTimeout(() => {
      if (!hasEnded) signalGroup("SIGKILL");
    }, graceMs);
    await exited;
    clearTimeout(force);
  };
  if (command.timeoutMs !== null) {
    const graceAfterTimeLimitMs = 1000;
    const limit = setTimeout(() => void terminate(graceAfterTimeLimitMs), command.timeoutMs);
    void exited.then(() => clearTimeout(limit));
  }

  return {
    writable: new WritableStream<Uint8Array>({
      async write(bytes) {
        child.stdin.write(bytes);
        await child.stdin.flush();
      },
      async close() {
        await child.stdin.end();
      },
      async abort() {
        await child.stdin.end();
      },
    }),
    readable: child.stdout,
    log: child.stderr,
    ended: () => exited,
    terminate,
  };
}

function isEmptyProcessGroup(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ESRCH";
}
