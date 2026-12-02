import { readFile, stat } from "node:fs/promises";
import { basename, join, posix, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { LOGGER_TYPES } from "../logger/types.ts";
import { defaultStateDir, isFreeFor, ownerOf, uniqueProjectName } from "./state-dir.ts";
import { absolutePath, type Config, type HarnessType, PATH_PART_PATTERN, type WorkspaceFiles } from "./types.ts";

/**
 * Each path of the result is absolute. Fails with a `ConfigError` when
 * `factory.yaml` is absent or not valid, or when a prompt file is absent.
 * Only a test passes `env`.
 */
export async function loadConfig(
  projectDir: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Config> {
  const directory = resolve(projectDir);
  const file = join(directory, "factory.yaml");
  const content = await readYaml(file);
  const form = FACTORY_YAML.safeParse(content);
  if (!form.success) {
    throw new ConfigError(form.error.issues.flatMap((issue) => problemsOf(file, content, issue)).join("\n"));
  }
  const settings = form.data;

  const absolute = (path: string): string => resolve(directory, path);
  const { project, state } = projectAndStateDir();
  const promptFiles: [key: string, written: string][] = [
    ["agent.promptFile", settings.agent.promptFile],
    ...settings.schedule.map((entry, index): [string, string] => [`schedule[${index}].promptFile`, entry.promptFile]),
  ];
  const absentPromptFiles: string[] = [];
  for (const [key, written] of promptFiles) {
    const isFile = await stat(absolute(written)).then(
      (found) => found.isFile(),
      () => false,
    );
    if (!isFile) {
      absentPromptFiles.push(`${file}: \`${key}\` is ${JSON.stringify(written)}. Factory finds no file at ${absolute(written)}.`);
    }
  }
  const workspaceFiles = {
    blueprints: settings.workspaceFiles.blueprints.map(absolute),
    agents: settings.workspaceFiles.agents.map(absolute),
    skills: settings.workspaceFiles.skills.map(absolute),
  };
  const problems = [
    ...duplicateNames(file, "agent.tools", settings.agent.tools),
    ...duplicateNames(file, "schedule", settings.schedule),
    ...absentPromptFiles,
    ...(await workspaceFileProblems(file, settings.workspaceFiles, absolute, settings.harness.type)),
  ];
  if (problems.length > 0) throw new ConfigError(problems.join("\n"));

  return {
    ...settings,
    project,
    projectDir: absolutePath(directory),
    stateDir: absolutePath(state),
    tracker: { ...settings.tracker, dir: absolute(settings.tracker.dir) },
    workspace:
      settings.workspace.type === "worktree"
        ? {
            ...settings.workspace,
            repo: absolute(settings.workspace.repo),
            root: absolute(settings.workspace.root ?? join(state, "workspaces")),
          }
        : { ...settings.workspace, repo: posix.resolve(settings.workspace.repo) },
    agent: { ...settings.agent, promptFile: absolute(settings.agent.promptFile) },
    workspaceFiles,
    schedule: settings.schedule.map((entry) => ({ ...entry, promptFile: absolute(entry.promptFile) })),
  };

  function projectAndStateDir(): { project: string; state: string } {
    const directoryName = basename(directory);
    if (settings.project === undefined && !PATH_PART_PATTERN.test(directoryName)) {
      throw new ConfigError(
        `${file}: \`project\` is not set, and the name of the project directory, ${JSON.stringify(directoryName)}, ` +
          `is not a valid project name. Set \`project\`. ${PATH_PART_RULE}`,
      );
    }
    const name = settings.project ?? directoryName;

    if (settings.project === undefined && settings.stateDir === undefined) {
      const uniqueName = uniqueProjectName(name, directory);
      const usedTheUniqueNameBefore = ownerOf(defaultStateDir(uniqueName, env)) !== null;
      const project = usedTheUniqueNameBefore || !isFreeFor(directory, defaultStateDir(name, env)) ? uniqueName : name;
      return { project, state: defaultStateDir(project, env) };
    }

    const key = settings.stateDir === undefined ? "project" : "stateDir";
    const state = settings.stateDir === undefined ? defaultStateDir(name, env) : absolute(settings.stateDir);
    if (!isFreeFor(directory, state)) {
      throw new ConfigError(
        `${file}: \`${key}\` is ${JSON.stringify(settings[key])}. The project in ${ownerOf(state)} owns the state directory ${state}. ` +
          `One state directory serves one project. Set a different \`${key}\`.`,
      );
    }
    return { project: name, state };
  }
}

export class ConfigError extends Error {}

const PATH_PART_RULE =
  "A name has only the characters [A-Za-z0-9._-]. It starts with a letter or a digit. " +
  "It has no `..`, and it does not end with `.` or `.lock`.";
const MAP_RULE = "It must be a map of keys to values.";

const FACTORY_YAML = map({
  project: pathPart().optional(),
  slots: integerFrom(1).default(3),
  pollIntervalMs: integerFrom(1).default(30_000),
  maxRetries: integerFrom(1).default(3),
  retryDelayMs: integerFrom(1).default(10_000),
  stateDir: path().optional(),
  tracker: map({ dir: path().default(".factory/tasks"), idPrefix: text().default("TASK") }).prefault({}),
  workspace: z
    .discriminatedUnion(
        "type",
        [
          map({
            type: z.literal("worktree"),
            repo: path().default("."),
            baseBranch: text().default("main"),
            setupCommand: command().nullable().default(null),
            root: path().optional(),
          }),
          map({
            type: z.literal("devbox"),
            coderUrl: httpUrl(),
            repo: text().refine(
              (path) => path.startsWith("/"),
              "It must be the absolute path of the repository on a devbox, for example `/home/coder/<repo>`. " +
                "Factory does not expand `~`.",
            ),
            baseBranch: text().default("main"),
            setupCommand: command().nullable().default(null),
            template: text(),
            preset: text(),
            maxWorkspaces: integerFrom(1),
            poolSize: integerFrom(0),
          }),
        ],
        { error: (issue) => (issue.code === "invalid_union" ? "The valid values are: worktree, devbox." : MAP_RULE) },
    )
    .prefault({ type: "worktree" }),
  harness: map({
    type: z.enum(["claude", "codex"], "The valid values are: claude, codex."),
    command: command(),
  }).prefault({ type: "claude", command: ["claude"] }),
  agent: map({
    model: text(),
    promptFile: path(),
    tools: listOf(
      map({
        name: text().refine(
          (name) => name !== "tracker",
          "Factory uses the name `tracker` for the tool server of the tracker. Use a different name.",
        ),
        url: httpUrl(),
        headers: z.record(z.string(), z.string("It must be a text value."), "It must be a map of header names to text values."),
      }),
    ).default([]),
  }),
  workspaceFiles: map({
    blueprints: listOf(path()).default([]),
    agents: listOf(path()).default([]),
    skills: listOf(path()).default([]),
  }).default({ blueprints: [], agents: [], skills: [] }),
  schedule: listOf(map({ name: pathPart(), everyMs: integerFrom(1), promptFile: path() })).default([]),
  logger: z
    .discriminatedUnion(
      "type",
      [
        map({ type: z.literal("file") }),
        map({ type: z.literal("stderr") }),
        map({ type: z.literal("jsonl") }),
        map({
          type: z.literal("otlp"),
          endpoint: httpUrl().refine(
            (url) => !holdsUserOrPasswordOfHttp(url),
            "It must have no user and no password, because Factory prints the endpoint. Send to a collector on this machine that adds the credential.",
          ),
        }),
      ],
      { error: (issue) => (issue.code === "invalid_union" ? `The valid values are: ${LOGGER_TYPES.join(", ")}.` : MAP_RULE) },
    )
    .prefault({ type: "file" }),
});

function map<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === "unrecognized_keys" ? `The valid keys are: ${Object.keys(shape).join(", ")}.` : MAP_RULE,
  });
}

function listOf<Item extends z.ZodType>(item: Item) {
  return z.array(item, "It must be a list.");
}

function command() {
  return listOf(text()).min(1, "It must be a list of one word or more: the program, then its arguments.");
}

function text() {
  const rule = "It must be a text value that is not empty.";
  return z.string(rule).refine((value) => value.trim() !== "", rule);
}

function httpUrl() {
  return text().refine((url) => /^https?:\/\//.test(url) && URL.canParse(url), "It must be a URL that starts with http:// or https://.");
}

function path() {
  return text().refine(
    (value) => !/^~(\/|$)/.test(value),
    "Factory does not expand `~`. Write an absolute path, or a path that is relative to the project directory.",
  );
}

function pathPart() {
  return z.string(PATH_PART_RULE).regex(PATH_PART_PATTERN, PATH_PART_RULE);
}

function integerFrom(min: number) {
  const rule = `It must be an integer of ${min} or more.`;
  return z.number(rule).refine((value) => Number.isInteger(value) && value >= min, rule);
}

async function readYaml(file: string): Promise<unknown> {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    const reason =
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "the file does not exist. Factory reads the config of a project from `factory.yaml` in the project directory."
        : `Factory cannot read the file. ${(error as Error).message}`;
    throw new ConfigError(`${file}: ${reason}`, { cause: error });
  }
  try {
    return parse(content);
  } catch (error) {
    throw new ConfigError(`${file}: the file is not valid YAML. ${(error as Error).message}`, { cause: error });
  }
}

function problemsOf(file: string, content: unknown, issue: z.core.$ZodIssue): string[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => `${file}: \`${keyOf([...issue.path, key])}\` is not a known key. ${issue.message}`);
  }
  const subject = issue.path.length === 0 ? "the content" : `\`${keyOf(issue.path)}\``;
  return [`${file}: ${subject} ${stateOf(content, issue.path)}. ${issue.message}`];
}

function keyOf(path: readonly PropertyKey[]): string {
  return path
    .map((part, index) => (typeof part === "number" ? `[${part}]` : index === 0 ? String(part) : `.${String(part)}`))
    .join("");
}

function stateOf(content: unknown, path: readonly PropertyKey[]): string {
  const value = path.reduce<unknown>(
    (parent, part) => (typeof parent === "object" && parent !== null ? (parent as Record<PropertyKey, unknown>)[part] : undefined),
    content,
  );
  if (value === undefined) return "is not set";
  const looksLikeUrlWithUserOrPassword = (text: string): boolean => /[a-z][a-z0-9+.-]*:[/\\]{2}[^/\\?#\s]*@/i.test(text);
  const holdsCredential = path.includes("headers") || (typeof value === "string" && looksLikeUrlWithUserOrPassword(value));
  if (holdsCredential) return "is not valid";
  if (Array.isArray(value)) return value.length === 0 ? "is an empty list" : "is a list";
  if (typeof value === "object" && value !== null) return "is a map";
  return `is ${JSON.stringify(value)}`;
}

function holdsUserOrPasswordOfHttp(address: string): boolean {
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) return false;
  const { username, password } = new URL(address);
  return username !== "" || password !== "";
}

async function workspaceFileProblems(
  file: string,
  written: WorkspaceFiles,
  absolute: (path: string) => string,
  harness: HarnessType,
): Promise<string[]> {
  const kinds = ["blueprints", "agents", "skills"] as const;
  if (harness !== "claude") {
    return kinds
      .filter((kind) => written[kind].length > 0)
      .map(
        (kind) =>
          `${file}: \`workspaceFiles.${kind}\` has ${written[kind].length} entries, and \`harness.type\` is ${JSON.stringify(harness)}. ` +
          "Factory copies workspace files for the harness `claude` only. Remove the entries, or set `harness.type` to claude.",
      );
  }
  const problems: string[] = [];
  for (const kind of kinds) {
    const form = kind === "skills" ? "a directory that holds `SKILL.md`" : "a file with a name that ends with `.md`";
    for (const [index, path] of written[kind].entries()) {
      const key = `\`workspaceFiles.${kind}[${index}]\``;
      const marker = kind === "skills" ? join(absolute(path), "SKILL.md") : absolute(path);
      const isFile = await stat(marker).then(
        (found) => found.isFile(),
        () => false,
      );
      if (!isFile || (kind !== "skills" && !path.endsWith(".md"))) {
        problems.push(`${file}: ${key} is ${JSON.stringify(path)}. It must be ${form}. Factory finds no such entry at ${absolute(path)}.`);
      }
      const first = written[kind].findIndex((other) => basename(absolute(other)) === basename(absolute(path)));
      if (first !== index) {
        problems.push(
          `${file}: ${key} is ${JSON.stringify(path)}. \`workspaceFiles.${kind}[${first}]\` has the same last part, ` +
            `${JSON.stringify(basename(absolute(path)))}. The two entries get the same path in the workspace. Remove one, or rename one.`,
        );
      }
    }
  }
  return problems;
}

function duplicateNames(file: string, key: string, entries: readonly { name: string }[]): string[] {
  return entries.flatMap((entry, index) => {
    const first = entries.findIndex((other) => other.name === entry.name);
    if (first === index) return [];
    return [
      `${file}: \`${key}[${index}].name\` is ${JSON.stringify(entry.name)}. ` +
        `\`${key}[${first}]\` has the same name. A name can be in \`${key}\` one time only.`,
    ];
  });
}
