import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export interface ProcessInfo {
  pid: number;
  parent: number;
  group: number;
  cwd: string;
  programWithoutArguments: string;
}

export function readProcesses(procDir = "/proc"): ProcessInfo[] {
  return readdirSync(procDir).flatMap((name) => {
    if (!/^\d+$/.test(name)) return [];
    try {
      const stat = readFileSync(join(procDir, name, "stat"), "utf8");
      const endOfProgramNameInBrackets = stat.lastIndexOf(")");
      const [_state, parent, group] = stat.slice(endOfProgramNameInBrackets + 2).split(" ");
      return [
        {
          pid: Number(name),
          parent: Number(parent),
          group: Number(group),
          cwd: readlinkSync(join(procDir, name, "cwd")),
          programWithoutArguments: readFileSync(join(procDir, name, "cmdline"), "utf8").split("\0")[0] ?? "",
        },
      ];
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const endedDuringTheRead = code === "ENOENT" || code === "ESRCH";
      const isOwnedByADifferentUser = code === "EACCES";
      if (endedDuringTheRead || isOwnedByADifferentUser) return [];
      throw new Error(`cannot read the process ${name} in ${procDir}: ${(error as Error).message}`, { cause: error });
    }
  });
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const isOwnedByADifferentUser = (error as NodeJS.ErrnoException).code === "EPERM";
    return isOwnedByADifferentUser;
  }
}
