import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { type FileHandle, open, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { TrackerError } from "../types.ts";

export interface FileContent {
  text: string;
  created: Date;
  mode: number;
}

export async function readFileIfPresent(path: string): Promise<FileContent | null> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | DO_NOT_WAIT_FOR_WRITER_OF_NAMED_PIPE);
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) throw notRegularFile(path);
      const content = await handle.readFile();
      if (!isUtf8(content)) {
        throw new TrackerError("invalid", `the file '${path}' is not UTF-8 text. Save the file with the encoding UTF-8.`);
      }
      return { text: content.toString("utf8"), created: stats.birthtime, mode: stats.mode };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    if (codeOf(error) === "ELOOP") throw notRegularFile(path);
    throw failure(`read the file '${path}'`, error);
  }
}

export interface LockedFile {
  replace(text: string, onlyIf: { textIs: string } | "fileDoesNotExist"): Promise<boolean>;
}

export async function withLockedFile<T>(path: string, work: (file: LockedFile) => Promise<T>): Promise<T> {
  return withLock(hiddenSiblingThatNoScanReads(path, ".lock"), () =>
    work({ replace: (text, onlyIf) => replaceFile(path, text, onlyIf === "fileDoesNotExist" ? null : onlyIf.textIs) }),
  );
}

async function replaceFile(path: string, text: string, textBeforeRename: string | null): Promise<boolean> {
  const temporary = hiddenSiblingThatNoScanReads(path, ".tmp");
  try {
    const handle = await openNewFileNeverThroughALink(temporary);
    try {
      await handle.writeFile(text);
      // Do NOT remove `sync`, and do NOT move it after the rename. The
      // data of the temporary file must be on the disk before the rename.
      // If not, the file system can keep the rename and lose the data in a crash of the machine. The result is an
      // empty task file. No test can show this order.
      await handle.sync();
      const current = await readFileIfPresent(path);
      if ((current?.text ?? null) !== textBeforeRename) return false;
      if (current !== null) await handle.chmod(current.mode);
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    return true;
  } catch (error) {
    throw failure(`write the file '${path}'`, error);
  } finally {
    await removeAndKeepTheErrorOfTheWrite(temporary);
  }
}

async function openNewFileNeverThroughALink(path: string): Promise<FileHandle> {
  await rm(path, { force: true });
  return open(path, "wx");
}

async function removeAndKeepTheErrorOfTheWrite(temporary: string): Promise<void> {
  await rm(temporary, { force: true }).catch(() => {});
}

function hiddenSiblingThatNoScanReads(path: string, suffixThatIsNotMd: ".lock" | ".tmp"): string {
  return join(dirname(path), `.${basename(path)}${suffixThatIsNotMd}`);
}

export async function withLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await writeFile(path, `${process.pid}\n`, { flag: "wx" });
      break;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw failure(`create the lock file '${path}'`, error);
      if (Date.now() >= deadline) {
        throw new Error(
          `the lock file '${path}' stayed for more than ${LOCK_WAIT_MS} ms. A process that stops during a write ` +
            "leaves its lock file. If no process writes to the task directory, delete the file.",
        );
      }
      await Bun.sleep(LOCK_POLL_MS);
    }
  }
  try {
    return await work();
  } finally {
    await rm(path, { force: true });
  }
}

export const LOCK_WAIT_MS = 5000;

const LOCK_POLL_MS = 10;

const DO_NOT_WAIT_FOR_WRITER_OF_NAMED_PIPE = constants.O_NONBLOCK;

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function notRegularFile(path: string): TrackerError {
  return new TrackerError(
    "invalid",
    `'${path}' is a symbolic link, or it is not a file. The tracker reads and writes only a regular file in the task directory.`,
  );
}

function failure(action: string, error: unknown): Error {
  if (error instanceof TrackerError) return error;
  return new Error(`cannot ${action}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}
