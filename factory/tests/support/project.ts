import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { stringify } from "yaml";
import { type AbsolutePath, absolutePath, type Config, PATH_PART_PATTERN } from "../../src/config/types.ts";

export const PACKAGE_ROOT = join(import.meta.dir, "..", "..");
export const FACTORY_EXECUTABLE = join(PACKAGE_ROOT, "dist", "factory");
export const FIXTURES_DIR = join(PACKAGE_ROOT, "tests", "fixtures");
export const KEPT_DIR = join(PACKAGE_ROOT, "tests", ".kept");

export interface ProjectOptions {
  name: string;
  tasks: readonly string[];
  config?: Readonly<Partial<Record<FactoryYamlKey, unknown>>>;
}

export type FactoryYamlKey = Exclude<keyof Config, "project" | "projectDir" | "stateDir">;

export async function makeProject(options: ProjectOptions): Promise<Project> {
  if (!PATH_PART_PATTERN.test(options.name)) {
    throw new Error(`makeProject: the name ${JSON.stringify(options.name)} must have only the characters [A-Za-z0-9._-]`);
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-test-")));
  const project = new Project(options.name, root);
  try {
    buildProject(project, options);
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return project;
}

export class Project {
  readonly projectDir: AbsolutePath;
  readonly configFile: string;
  readonly promptFile: string;
  readonly trackerDir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stateHome: string;
  readonly stateDir: AbsolutePath;

  private outcome: "open" | "passed" | "failed" = "open";
  private readonly cleanups: (() => Promise<void> | void)[] = [];

  constructor(
    readonly name: string,
    readonly root: string,
  ) {
    this.projectDir = absolutePath(join(root, name));
    this.configFile = join(this.projectDir, "factory.yaml");
    this.promptFile = join(this.projectDir, ".factory", "implementer.md");
    this.trackerDir = join(root, "tasks");
    this.stateHome = join(root, "state");
    this.stateDir = absolutePath(join(this.stateHome, "factory", name));
    const identity = { name: "Factory Test", email: "factory-test@example.invalid" };
    this.env = {
      ...withoutVariablesThatPointGitAtARepository(process.env as Record<string, string>),
      XDG_STATE_HOME: this.stateHome,
      GIT_AUTHOR_NAME: identity.name,
      GIT_AUTHOR_EMAIL: identity.email,
      GIT_COMMITTER_NAME: identity.name,
      GIT_COMMITTER_EMAIL: identity.email,
    };
  }

  git(cwd: string, ...args: string[]): void {
    const result = Bun.spawnSync(["git", ...args], { cwd, env: this.env, stdout: "ignore", stderr: "pipe" });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} (in ${cwd}) ended with the status ${result.exitCode}:\n${result.stderr.toString()}`);
    }
  }

  gitStatus(cwd: string, ...args: string[]): number {
    return Bun.spawnSync(["git", ...args], { cwd, env: this.env, stdout: "ignore", stderr: "ignore" }).exitCode;
  }

  onClose(cleanup: () => Promise<void> | void): void {
    this.cleanups.push(cleanup);
  }

  pass(): void {
    if (this.outcome === "open") this.outcome = "passed";
  }

  fail(): void {
    this.outcome = "failed";
  }

  async close(): Promise<void> {
    const errors: unknown[] = [];
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    const passed = this.outcome === "passed" && errors.length === 0;
    if (passed && process.env.FACTORY_TEST_KEEP !== "1") {
      rmSync(this.root, { recursive: true, force: true });
    } else {
      const kept = join(KEPT_DIR, this.name);
      rmSync(kept, { recursive: true, force: true });
      mkdirSync(KEPT_DIR, { recursive: true });
      cpSync(this.root, kept, { recursive: true });
      rmSync(this.root, { recursive: true, force: true });
      console.log(`[kept] project ${this.name}${passed ? "" : " (did not pass)"}: ${kept}`);
    }
    if (errors.length > 0) throw new AggregateError(errors, `close of the project ${this.name} failed: ${errors.join("; ")}`);
  }
}

function withoutVariablesThatPointGitAtARepository(env: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !VARIABLES_OF_GIT_REV_PARSE_LOCAL_ENV_VARS.includes(name) && !/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name),
    ),
  );
}

const VARIABLES_OF_GIT_REV_PARSE_LOCAL_ENV_VARS = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
];

function buildProject(project: Project, options: ProjectOptions): void {
  mkdirSync(project.trackerDir);
  for (const task of options.tasks) {
    const tasksDir = join(FIXTURES_DIR, "tasks");
    const file = isAbsolute(task) ? task : join(tasksDir, `${task}.md`);
    if (!existsSync(file)) {
      const fixtures = existsSync(tasksDir)
        ? readdirSync(tasksDir)
            .map((name) => name.replace(/\.md$/, ""))
            .sort()
            .join(", ")
        : "no file";
      throw new Error(`makeProject: no task fixture '${task}' (${file}). tests/fixtures/tasks/ has: ${fixtures}`);
    }
    cpSync(file, join(project.trackerDir, basename(file)));
  }

  cpSync(join(FIXTURES_DIR, "repo"), project.projectDir, { recursive: true });
  mkdirSync(join(project.projectDir, ".factory"));
  writeFileSync(project.promptFile, "Do the task in the working directory. Commit the change on the current branch.\n");
  const config: Record<"project" | FactoryYamlKey, unknown> = {
    project: project.name,
    slots: 3,
    pollIntervalMs: 200,
    maxRetries: 3,
    retryDelayMs: 200,
    tracker: { dir: project.trackerDir, idPrefix: "FAC" },
    workspace: { type: "worktree", repo: ".", baseBranch: "main" },
    harness: { type: "claude", command: ["claude"] },
    agent: { model: "haiku", promptFile: ".factory/implementer.md", tools: [] },
    workspaceFiles: { blueprints: [], agents: [], skills: [] },
    schedule: [],
    logger: { type: "file" },
    ...options.config,
  };
  writeFileSync(project.configFile, stringify(config));

  project.git(project.projectDir, "init", "--quiet", "--initial-branch", "main");
  project.git(project.projectDir, "add", "--all");
  project.git(project.projectDir, "commit", "--quiet", "--message", "Initial commit");
  const origin = join(project.root, "origin.git");
  project.git(project.root, "clone", "--quiet", "--bare", project.projectDir, origin);
  project.git(project.projectDir, "remote", "add", "origin", origin);
  project.git(project.projectDir, "fetch", "--quiet", "origin");
}
