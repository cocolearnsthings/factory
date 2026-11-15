import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { TrackerError } from "../types.ts";
import { type FileContent, readFileIfPresent, withLockedFile } from "./files.ts";
import { editTaskFile, InvalidTaskFile, parseTaskFile, type TaskFile, type TaskFileEdit } from "./task-file.ts";

export type ReadTaskFile = TaskFile | InvalidTaskFile;

export async function readTaskFile(path: string): Promise<ReadTaskFile | null> {
  let content: FileContent | null;
  try {
    content = await readFileIfPresent(path);
  } catch (error) {
    return new InvalidTaskFile(path, basename(path, ".md"), "file", (error as Error).message);
  }
  if (content === null) return null;
  try {
    return parseTaskFile(path, content.text, content.created);
  } catch (error) {
    if (error instanceof InvalidTaskFile) return error;
    throw error;
  }
}

export async function readTaskFiles(directory: string): Promise<ReadTaskFile[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: Error) => {
    throw new Error(`cannot read the task directory '${directory}': ${error.message}`, { cause: error });
  });
  const namesOfMarkdownFilesAndSymbolicLinks = entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".md") && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
  const files = await Promise.all(namesOfMarkdownFilesAndSymbolicLinks.map((name) => readTaskFile(join(directory, name))));
  return files.filter((file) => file !== null);
}

export async function rewriteTaskFile(path: string, change: (file: TaskFile) => TaskFileEdit): Promise<TaskFile> {
  return withLockedFile(path, async (locked) => {
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
      const file = await readTaskFile(path);
      if (file === null) throw new TrackerError("notFound", `the task file '${path}' does not exist now`);
      if (file instanceof InvalidTaskFile) throw file;
      const edited = editTaskFile(file, change(file));
      if (edited.text === file.text || (await locked.replace(edited.text, { textIs: file.text }))) return edited;
    }
    throw new Error(`the task file '${path}' changed during each of the ${WRITE_ATTEMPTS} attempts to write it`);
  });
}

const WRITE_ATTEMPTS = 5;
