import { closeSync, existsSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { connectProject } from "../../src/server/client.ts";
import type { ProjectServer } from "../../src/server/types.ts";
import { STOP_LIMIT_MS } from "../../src/stop-limit.ts";
import { FACTORY_EXECUTABLE, PACKAGE_ROOT, type Project } from "./project.ts";
import { until } from "./wait.ts";

export async function startFactoryProcess(project: Project, build: Build = FACTORY_BUILD): Promise<FactoryProcess> {
  assertFresh(build);
  const logFile = join(project.root, "factory.log");
  const log = openSync(logFile, "a");
  const child = Bun.spawn([build.executable, "run", "--project", project.projectDir], {
    cwd: project.projectDir,
    env: project.env,
    stdin: "ignore",
    stdout: log,
    stderr: log,
  });
  closeSync(log);
  const factory = new FactoryProcess(project, child, logFile, build.endLimitMs);
  project.onClose(() => factory.kill());

  const file = join(project.stateDir, "endpoint.json");
  const thisProcessWroteTheEndpointFile = (): boolean => {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `the factory process ended with the status ${child.exitCode ?? child.signalCode} before it wrote ${file}. ` +
          `Its output (${logFile}):\n${factory.log().slice(-2000)}`,
      );
    }
    const look = lookAtEndpointFile(file);
    return typeof look === "object" && look.pid === child.pid;
  };
  try {
    await until(thisProcessWroteTheEndpointFile, { ms: build.startLimitMs, what: `the factory process writes ${file}` });
  } catch (error) {
    if (child.exitCode !== null || child.signalCode !== null) throw error;
    const look = lookAtEndpointFile(file);
    const saw = typeof look === "object" ? `a file with the process ID ${JSON.stringify(look.pid)}` : look;
    throw new Error(
      `the factory process ${child.pid} did not write its ${file} in ${build.startLimitMs} ms. ` +
        `The last look saw: ${saw}. Its output: ${logFile}`,
    );
  }
  return factory;
}

type EndpointLookWithoutToken = { pid: unknown } | "the file does not exist" | "a file that is not JSON";

function lookAtEndpointFile(file: string): EndpointLookWithoutToken {
  if (!existsSync(file)) return "the file does not exist";
  try {
    const endpoint = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown } | null;
    return { pid: endpoint?.pid };
  } catch {
    return "a file that is not JSON";
  }
}

export class FactoryProcess {
  readonly client: ProjectServer;

  constructor(
    private readonly project: Project,
    private readonly child: Bun.Subprocess,
    readonly logFile: string,
    private readonly endLimitMs: number,
  ) {
    this.client = connectProject(project.stateDir);
  }

  get pid(): number {
    return this.child.pid;
  }

  log(): string {
    return readFileSync(this.logFile, "utf8");
  }

  async stop(): Promise<number> {
    return await this.end("SIGTERM");
  }

  async kill(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) await this.end("SIGKILL");
  }

  private async end(signal: "SIGTERM" | "SIGKILL"): Promise<number> {
    this.child.kill(signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), this.endLimitMs);
    });
    const first = await Promise.race([this.child.exited, late]);
    clearTimeout(timer);
    if (first === "late") {
      this.child.kill("SIGKILL");
      await this.child.exited;
      throw new Error(
        `the factory process of ${this.project.name} (process ${this.child.pid}) did not end in ${this.endLimitMs} ms ` +
          `after ${signal}. Its output: ${this.logFile}`,
      );
    }
    return first;
  }
}

export interface Build {
  executable: string;
  sourceDir: string;
  startLimitMs: number;
  endLimitMs: number;
}

const FACTORY_BUILD: Build = {
  executable: FACTORY_EXECUTABLE,
  sourceDir: join(PACKAGE_ROOT, "src"),
  startLimitMs: 15_000,
  endLimitMs: STOP_LIMIT_MS + 5_000,
};

function assertFresh({ executable, sourceDir }: Build): void {
  if (!existsSync(executable)) throw new Error(`${executable} does not exist. Run './dev build' at the repository root first.`);
  const builtAt = statSync(executable).mtimeMs;
  const notInProgram = /(\.test\.tsx?|\.snap)$/;
  const newer = readdirSync(sourceDir, { recursive: true, withFileTypes: true }).find(
    (entry) => entry.isFile() && !notInProgram.test(entry.name) && statSync(join(entry.parentPath, entry.name)).mtimeMs > builtAt,
  );
  if (newer !== undefined) {
    throw new Error(
      `${executable} is older than ${join(newer.parentPath, newer.name)}. Run './dev build' at the repository root first: ` +
        "a test of the executable must test the current source.",
    );
  }
}
