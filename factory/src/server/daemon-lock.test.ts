import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDaemonLock } from "./daemon-lock.ts";

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

test("the lock is a file with the process ID of the factory process and the start of that process, and `release` removes it", async () => {
  const stateDir = join(_makeDirectory(), "state", "demo");

  const lock = await acquireDaemonLock(stateDir);

  expect(readdirSync(stateDir)).toEqual(["daemon.lock"]);
  expect(readFileSync(join(stateDir, "daemon.lock"), "utf8")).toMatch(new RegExp(`^${process.pid} \\S.*\\n$`));
  await lock.release();
  expect(readdirSync(stateDir)).toEqual([]);
});

test("a second factory process of one state directory fails with the process ID of the first, and changes nothing", async () => {
  const stateDir = _makeDirectory();
  const first = await _makeHolder(stateDir);
  const lockOfFirst = readFileSync(join(stateDir, "daemon.lock"), "utf8");

  await expect(acquireDaemonLock(stateDir)).rejects.toThrow(
    `a factory process runs already for the state directory ${stateDir} (process ${first.pid}). One factory process serves one state directory.`,
  );

  expect(readdirSync(stateDir)).toEqual(["daemon.lock"]);
  expect(readFileSync(join(stateDir, "daemon.lock"), "utf8")).toBe(lockOfFirst);
});

test("a factory process replaces the lock of a factory process that got SIGKILL", async () => {
  const stateDir = _makeDirectory();
  const killed = await _makeHolder(stateDir);
  killed.kill("SIGKILL");
  await killed.exited;

  await acquireDaemonLock(stateDir);

  expect(readdirSync(stateDir)).toEqual(["daemon.lock"]);
  expect(readFileSync(join(stateDir, "daemon.lock"), "utf8")).toStartWith(`${process.pid} `);
});

test("a factory process replaces a stale lock whose process ID a different program has now", async () => {
  const stateDir = _makeDirectory();
  const file = join(stateDir, "daemon.lock");
  const killed = await _makeHolder(stateDir);
  killed.kill("SIGKILL");
  await killed.exited;
  writeFileSync(file, readFileSync(file, "utf8").replace(/^\d+/, String(process.ppid)));

  await acquireDaemonLock(stateDir);

  expect(readFileSync(file, "utf8")).toStartWith(`${process.pid} `);
});

test("a factory process replaces a stale lock with its own process ID: an earlier factory process had the same ID", async () => {
  const stateDir = _makeDirectory();
  writeFileSync(join(stateDir, "daemon.lock"), `${process.pid} the start of an earlier process\n`);

  const lock = await acquireDaemonLock(stateDir);

  await lock.release();
  expect(readdirSync(stateDir)).toEqual([]);
});

test.each(["", "not a number\n", "-5 a start\n", "12\n"])(
  "a lock file with the content %j is an error that names the file and the content",
  async (content) => {
    const stateDir = _makeDirectory();
    const file = join(stateDir, "daemon.lock");
    writeFileSync(file, content);

    await expect(acquireDaemonLock(stateDir)).rejects.toThrow(
      `the lock file ${file} holds ${JSON.stringify(content)}, which is not a process ID and the start of that process`,
    );

    expect(readFileSync(file, "utf8")).toBe(content);
    expect(readdirSync(stateDir)).toEqual(["daemon.lock"]);
  },
);

test("`release` does not remove the lock of a later factory process", async () => {
  const stateDir = _makeDirectory();
  const lock = await acquireDaemonLock(stateDir);
  writeFileSync(join(stateDir, "daemon.lock"), "12 the start of a later factory process\n");

  await lock.release();

  expect(existsSync(join(stateDir, "daemon.lock"))).toBe(true);
});

function _makeDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "factory-lock-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function _makeHolder(stateDir: string): Promise<Bun.Subprocess<"ignore", "pipe", "inherit">> {
  const script = `
    import { acquireDaemonLock } from ${JSON.stringify(join(import.meta.dir, "daemon-lock.ts"))};
    await acquireDaemonLock(process.env.FACTORY_TEST_STATE_DIR);
    console.log("held");
    await Bun.sleep(60_000);
  `;
  const holder = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env, FACTORY_TEST_STATE_DIR: stateDir },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  cleanups.push(() => holder.kill("SIGKILL"));
  for await (const chunk of holder.stdout) {
    if (new TextDecoder().decode(chunk).includes("held")) return holder;
  }
  throw new Error("the process that must hold the lock ended before it took the lock");
}
