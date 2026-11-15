import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The default state directory of a project with the name `project`. */
export function defaultStateDir(project: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  if (env.XDG_STATE_HOME) return join(absolute("XDG_STATE_HOME", env.XDG_STATE_HOME), "factory", project);
  if (env.HOME) return join(absolute("HOME", env.HOME), ".local", "state", "factory", project);
  throw new Error(
    "stateDir: the variables XDG_STATE_HOME and HOME are not set. " +
      "Set one of them to an absolute path. Factory keeps the state of each project below it.",
  );

  function absolute(variable: string, value: string): string {
    if (!isAbsolute(value)) {
      throw new Error(`stateDir: the variable ${variable} is ${JSON.stringify(value)}. It must be an absolute path.`);
    }
    return value;
  }
}

/**
 * The project directory that owns the state directory, or `null` when no
 * project owns it. A project directory that holds no `factory.yaml` owns
 * nothing.
 */
export function ownerOf(stateDir: string): string | null {
  const file = ownerFile(stateDir);
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let owner: unknown;
  try {
    owner = (JSON.parse(content) as { projectDir?: unknown }).projectDir;
  } catch {
    owner = undefined;
  }
  if (typeof owner !== "string" || !isAbsolute(owner)) {
    throw new Error(
      `the file ${file} holds ${JSON.stringify(content.slice(0, 80))}, which is not \`{"projectDir": "<absolute path>"}\`. ` +
        "The file names the project that owns the state directory. Remove the file. The next `factory run` writes it again.",
    );
  }
  return existsSync(join(owner, "factory.yaml")) ? owner : null;
}

/** True when the project in `projectDir` can use the state directory: the project owns it, or no project owns it. */
export function isFreeFor(projectDir: string, stateDir: string): boolean {
  const owner = ownerOf(stateDir);
  return owner === null || owner === realpathSync(projectDir);
}

/** Makes the project in `projectDir` the owner of the state directory. Throws when a different project owns it. */
export function claimStateDir(stateDir: string, projectDir: string): void {
  const owner = ownerOf(stateDir);
  const claimant = realpathSync(projectDir);
  if (owner === claimant) return;
  if (owner !== null) {
    throw new Error(
      `the project in ${owner} owns the state directory ${stateDir}. One state directory serves one project. Start the command again.`,
    );
  }
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const draft = `${ownerFile(stateDir)}.${process.pid}`;
  writeFileSync(draft, `${JSON.stringify({ projectDir: claimant })}\n`, { mode: 0o600 });
  renameSync(draft, ownerFile(stateDir));
}

/** A project name that no project in a different directory gets: `<name>-<8 hexadecimal digits>`. The same directory gives the same name. */
export function uniqueProjectName(name: string, projectDir: string): string {
  return `${name}-${createHash("sha256").update(realpathSync(projectDir)).digest("hex").slice(0, 8)}`;
}

function ownerFile(stateDir: string): string {
  return join(stateDir, "project.json");
}
