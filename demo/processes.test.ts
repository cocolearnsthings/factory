import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProcesses } from "./processes.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("readProcesses", () => {
  test("of /proc, it gives this process with its parent, its group, its working directory, and its program, and it does not fail on a process of a different user", () => {
    const own = readProcesses().find((found) => found.pid === process.pid);

    expect(own).toEqual({
      pid: process.pid,
      parent: process.ppid,
      group: expect.any(Number),
      cwd: process.cwd(),
      programWithoutArguments: process.argv0,
    });
  });

  test("it gives a process whose program name holds a space and a bracket", () => {
    const procDir = _makeProcDir();
    _writeProcess(procDir, 41, { stat: "41 (a program) with)) S 7 40 40 0 -1", cwd: "/work", cmdline: "/bin/program\0--flag\0" });

    expect(readProcesses(procDir)).toEqual([{ pid: 41, parent: 7, group: 40, cwd: "/work", programWithoutArguments: "/bin/program" }]);
  });

  test("it leaves out a process that ended during the read: the directory of the process has no file", () => {
    const procDir = _makeProcDir();
    _writeProcess(procDir, 41, { stat: "41 (sh) S 7 40 40 0 -1", cwd: "/work", cmdline: "sh\0" });
    mkdirSync(join(procDir, "42"));

    expect(readProcesses(procDir).map((found) => found.pid)).toEqual([41]);
  });

  test("it fails on an error that is not ENOENT, ESRCH, or EACCES, and the error names the process and the directory", () => {
    const procDir = _makeProcDir();
    _writeProcess(procDir, 41, { stat: "41 (sh) S 7 40 40 0 -1", cwd: "/work", cmdline: "sh\0" });
    mkdirSync(join(procDir, "42", "stat"), { recursive: true });

    expect(() => readProcesses(procDir)).toThrow(`cannot read the process 42 in ${procDir}: EISDIR`);
  });
});

function _makeProcDir(): string {
  const procDir = mkdtempSync(join(tmpdir(), "factory-demo-proc-"));
  directories.push(procDir);
  writeFileSync(join(procDir, "uptime"), "1.00 1.00\n");
  return procDir;
}

function _writeProcess(procDir: string, pid: number, files: { stat: string; cwd: string; cmdline: string }): void {
  const directory = join(procDir, String(pid));
  mkdirSync(directory);
  writeFileSync(join(directory, "stat"), `${files.stat}\n`);
  symlinkSync(files.cwd, join(directory, "cwd"));
  writeFileSync(join(directory, "cmdline"), files.cmdline);
}
