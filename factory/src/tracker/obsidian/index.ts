import { statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Logger } from "../../logger/types.ts";
import { type Owner, STATUSES, type Status, type Task, type TaskUpdate, type TrackerClient, TrackerError } from "../types.ts";
import { type ReadTaskFile, readTaskFile, readTaskFiles, rewriteTaskFile } from "./disk.ts";
import { withLock, withLockedFile } from "./files.ts";
import { descProblem, fitsInUpdateHeading, InvalidTaskFile, newTaskFile, type TaskFile } from "./task-file.ts";

/**
 * Writes the Obsidian view `Tasks.base` into `dir` if `dir` does not have
 * that file. Fails with `invalid` if `dir` is not a directory.
 */
export function createFileTracker(options: { dir: string; idPrefix: string }, logger: Logger): TrackerClient {
  const { dir, idPrefix } = options;
  const startOfATaskFileName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  if (!startOfATaskFileName.test(idPrefix)) {
    throw new TrackerError("invalid", `the id prefix '${idPrefix}' of the tracker is not valid; it must agree with ${startOfATaskFileName}`);
  }
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new TrackerError("invalid", `the tracker directory '${dir}' is not a directory. Create the directory of the task files.`);
  }
  const baseFile = join(dir, "Tasks.base");
  try {
    writeFileSync(baseFile, TASKS_BASE, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw new Error(`cannot write the Obsidian view '${baseFile}': ${(error as Error).message}`, { cause: error });
    }
  }
  return new FileTracker(dir, idPrefix, logger);
}

class FileTracker implements TrackerClient {
  private pathOfIdAtLastScan = new Map<string, string>();

  constructor(
    private readonly dir: string,
    private readonly idPrefix: string,
    private readonly logger: Logger,
  ) {}

  async getTasks(status: Status): Promise<Task[]> {
    const numberOf = (id: string): number => Number(/(\d+)$/.exec(id)?.[1] ?? 0);
    return [...(await this.scan()).values()]
      .filter(isTask)
      .filter((file) => file.status === status)
      .sort(
        (left, right) =>
          Date.parse(left.created) - Date.parse(right.created) ||
          numberOf(left.id) - numberOf(right.id) ||
          left.id.localeCompare(right.id),
      )
      .map(toTask);
  }

  async updateTask(taskId: string, newStatus?: Status, updates?: TaskUpdate[], owner?: Owner | null): Promise<Task> {
    const refuse: (field: string, problem: string) => never = (field, problem) => {
      throw new TrackerError("invalid", `cannot update task ${taskId}, field '${field}': ${problem}`);
    };
    if (newStatus !== undefined && !STATUSES.includes(newStatus)) {
      refuse("newStatus", `'${newStatus}' is not a status. The valid values are: ${STATUSES.join(", ")}.`);
    }
    for (const update of updates ?? []) {
      if (!fitsInUpdateHeading(update.id)) {
        refuse("updates", `the id ${JSON.stringify(update.id)} of an update must have one character or more, and no space`);
      }
      if (Number.isNaN(Date.parse(update.created))) {
        refuse(
          "updates",
          `the value '${update.created}' of 'created' of the update ${update.id} is not a time in ISO 8601 form, ` +
            "for example 2026-12-01T09:14:00.000Z",
        );
      }
    }
    if (owner != null && owner.ownerName === "") refuse("owner", "the owner name is empty. Give `null` to remove the owner.");

    const { path } = await this.require(taskId);
    const file = await rewriteTaskFile(path, (current) => {
      if (current.id !== taskId) throw new TrackerError("notFound", `the file '${path}' does not hold the task ${taskId} now`);
      return {
        fields: {
          ...(newStatus !== undefined && { status: newStatus }),
          ...(owner !== undefined && { owner: owner?.ownerName ?? null }),
        },
        updates,
      };
    });
    return toTask({ ...file, id: taskId });
  }

  async createTask(desc: string, ready: boolean, dependsOn: string[]): Promise<Task> {
    const problem = descProblem(desc);
    if (problem !== null) throw new TrackerError("invalid", `cannot create the task, field 'desc': ${problem}`);
    return this.withNextNumber(async (_files, number) => {
      const id = `${this.idPrefix}-${number}`;
      const path = join(this.dir, `${id}.md`);
      const file = newTaskFile(path, id, { desc, status: ready ? "ready" : "backlog", dependsOn }, new Date());
      if (!(await withLockedFile(path, (locked) => locked.replace(file.text, "fileDoesNotExist")))) {
        throw new Error(`cannot create the task ${id}: a different program created the file '${path}'`);
      }
      this.pathOfIdAtLastScan.set(id, path);
      return toTask({ ...file, id });
    });
  }

  private async require(id: string): Promise<IdentifiedTaskFile> {
    const file = await this.load(id);
    if (file === null) throw new TrackerError("notFound", `task ${id} does not exist in '${this.dir}'`);
    return file;
  }

  private async load(id: string): Promise<IdentifiedTaskFile | null> {
    const path = this.pathOfIdAtLastScan.get(id);
    if (path !== undefined) {
      const file = await readTaskFile(path);
      if (file instanceof InvalidTaskFile) throw file;
      if (file !== null && isTask(file) && file.id === id) return file;
    }
    const entry = (await this.scan()).get(id) ?? null;
    if (entry instanceof InvalidTaskFile) throw entry;
    return entry;
  }

  private async scan(): Promise<Map<string, IdentifiedTaskFile | InvalidTaskFile>> {
    let files = await readTaskFiles(this.dir);
    if (files.some((file) => !(file instanceof InvalidTaskFile) && file.id === null)) {
      files = await this.withNextNumber(async (current) => current);
    }

    const entries = new Map<string, IdentifiedTaskFile | InvalidTaskFile>();
    const problems = files.filter((file) => file instanceof InvalidTaskFile);
    for (const problem of problems) entries.set(problem.id, problem);
    for (const [id, sameId] of Map.groupBy(files.filter(isTask), (file) => file.id)) {
      const [only, ...others] = sameId;
      if (only !== undefined && others.length === 0) {
        entries.set(id, only);
        continue;
      }
      const paths = sameId.map((file) => `'${file.path}'`).join(", ");
      for (const file of sameId) {
        const duplicate = new InvalidTaskFile(file.path, id, "id", `${sameId.length} files have this id: ${paths}`);
        problems.push(duplicate);
        entries.set(id, duplicate);
      }
    }
    for (const problem of problems) this.logger.emit("tracker.file.skipped", { file: problem.path, error: problem.message });

    this.pathOfIdAtLastScan = new Map(
      [...entries].flatMap(([id, entry]) => (entry instanceof InvalidTaskFile ? [] : [[id, entry.path] as const])),
    );
    return entries;
  }

  private async withNextNumber<T>(work: (files: ReadTaskFile[], number: number) => Promise<T>): Promise<T> {
    const prefix = `${this.idPrefix}-`;
    return withLock(join(this.dir, ".next-id.lock"), async () => {
      const files = await readTaskFiles(this.dir);
      const idsAndFileNames = files.flatMap((file) => [file.id ?? "", basename(file.path, ".md")]);
      const numbers = idsAndFileNames.map((name) => (name.startsWith(prefix) ? name.slice(prefix.length) : ""));
      let number = 1 + Math.max(0, ...numbers.map((digits) => (/^\d+$/.test(digits) ? Number(digits) : 0)));

      for (const [position, file] of files.entries()) {
        if (file instanceof InvalidTaskFile || file.id !== null) continue;
        const id = `${prefix}${number}`;
        number += 1;
        await rewriteTaskFile(file.path, (current) => ({ fields: current.id === null ? { id } : {} })).catch(
          (error: unknown) => {
            const aHumanChangedTheFileAfterTheRead = error instanceof TrackerError;
            if (!aHumanChangedTheFileAfterTheRead) throw error;
          },
        );
        files[position] = (await readTaskFile(file.path)) ?? file;
      }
      return work(files, number);
    });
  }
}

type IdentifiedTaskFile = TaskFile & { id: string };

function isTask(file: ReadTaskFile): file is IdentifiedTaskFile {
  return !(file instanceof InvalidTaskFile) && file.id !== null;
}

function toTask(file: IdentifiedTaskFile): Task {
  return {
    id: file.id,
    desc: file.desc,
    status: file.status,
    owner: file.owner === null ? null : { ownerName: file.owner },
    dependsOn: file.dependsOn,
    updates: file.updates,
  };
}

const TASKS_BASE = `filters:
  and:
    - file.inFolder(this.file.folder)
    - file.ext == "md"
views:
  - type: table
    name: Tasks
    groupBy:
      property: note.status
      direction: ASC
    order:
      - file.name
      - note.id
      - note.status
      - note.owner
      - note.dependsOn
      - note.created
`;
