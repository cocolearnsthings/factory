import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Fails, and changes nothing, when the process that wrote the lock runs.
 * `release` removes the lock file, if this process still holds it.
 */
export async function acquireDaemonLock(stateDir: string): Promise<{ release(): Promise<void> }> {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const file = join(stateDir, "daemon.lock");
  const ownStart = startOf(process.pid);
  if (ownStart === null) throw new Error(`cannot read the start of this process (${process.pid}). The lock ${file} needs it.`);
  const own = `${process.pid} ${ownStart}\n`;

  const draft = `${file}.${process.pid}.draft`;
  writeFileSync(draft, own, { mode: 0o600 });
  try {
    while (!createWithItsContentInOneStep(file, draft)) {
      const found = read(file);
      if (found === null) continue;
      const [, holder, holderStart] = /^([1-9]\d*) (.+)\n$/.exec(found) ?? [];
      if (holder === undefined || holderStart === undefined) {
        throw new Error(
          `the lock file ${file} holds ${JSON.stringify(found.slice(0, 80))}, which is not a process ID and the start ` +
            "of that process. If no factory process of this project runs, remove the file.",
        );
      }
      if (startOf(Number(holder)) === holderStart) {
        throw new Error(
          `a factory process runs already for the state directory ${stateDir} (process ${holder}). One factory ` +
            "process serves one state directory. Stop that process first.",
        );
      }
      moveAwayThenRemoveStaleLock(file, found);
    }
  } finally {
    rmSync(draft, { force: true });
  }

  return {
    async release() {
      if (read(file) === own) rmSync(file, { force: true });
    },
  };
}

function statFieldsAfterProgramName(stat: string): string[] {
  const endOfProgramNameInBrackets = stat.lastIndexOf(")");
  return stat.slice(endOfProgramNameInBrackets + 2).split(" ");
}

function createWithItsContentInOneStep(file: string, draftWithTheContent: string): boolean {
  try {
    linkSync(draftWithTheContent, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

function moveAwayThenRemoveStaleLock(file: string, staleContent: string): void {
  const movedAwayByThisProcessOnly = `${file}.${process.pid}.stale`;
  try {
    renameSync(file, movedAwayByThisProcessOnly);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const movedTheLockOfANewFactoryProcess = read(movedAwayByThisProcessOnly) !== staleContent;
  if (movedTheLockOfANewFactoryProcess) renameSync(movedAwayByThisProcessOnly, file);
  else rmSync(movedAwayByThisProcessOnly);
}

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function startOf(pid: number): string | null {
  if (existsSync("/proc/self/stat")) {
    // Linux. Do NOT use the `lstart` of `ps` here: it comes from the clock of the machine, and a
    // correction of that clock changes it while the process runs. The lock of a factory process that
    // runs then looks stale. The kernel counts the start time in clock ticks from the boot, so the
    // text also needs the ID of the boot.
    let stat: string;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ESRCH") return null;
      throw error;
    }
    const firstFieldAfterProgramName = 3;
    const startTimeField = 22;
    const startTicks = statFieldsAfterProgramName(stat)[startTimeField - firstFieldAfterProgramName];
    const bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return `boot ${bootId} tick ${startTicks}`;
  }
  const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    stderr: "ignore",
  });
  const start = ps.stdout.toString().trim();
  return ps.exitCode === 0 && start !== "" ? `started ${start}` : null;
}
