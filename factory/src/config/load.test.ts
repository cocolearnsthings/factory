import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parse, stringify } from "yaml";
import { makeProject, type Project } from "../../tests/support/project.ts";
import { ConfigError, loadConfig } from "./load.ts";
import { claimStateDir, defaultStateDir } from "./state-dir.ts";
import { absolutePath, type Config, PATH_PART_PATTERN } from "./types.ts";

describe("loadConfig: a valid file", () => {
  test("the example of the module doc loads, and each path in the result is absolute", async () => {
    const { directory, file, env } = _makeProjectDir();
    writeFileSync(
      file,
      [
        "project: demo            # default: the base name of the project directory",
        "slots: 3                 # default 3",
        "pollIntervalMs: 30000    # default 30000",
        "maxRetries: 3            # default 3",
        "retryDelayMs: 10000      # default 10000",
        "stateDir: .factory/history   # default: <XDG_STATE_HOME or ~/.local/state>/factory/<project>",
        "tracker: { dir: tasks, idPrefix: FAC }",
        "workspace: { type: worktree, repo: ., baseBranch: main }   # defaults: repo is the project directory, baseBranch is main, root is <stateDir>/workspaces",
        '# or: { type: devbox, coderUrl: "https://coder.example.com", repo: /home/coder/work/demo, baseBranch: main, template: t, preset: p, maxWorkspaces: 4, poolSize: 1 }',
        "harness: { type: claude, command: [claude] }             # or type: codex, command: [codex, app-server]",
        "agent: { model: sonnet, promptFile: .factory/implementer.md, tools: [] }",
        '# an entry of tools: { name: docs, url: "https://example.com/mcp", headers: {} }',
        "schedule: []             # default []. An entry: { name, everyMs, promptFile }",
        'logger: { type: file }   # default. Or type: stderr, type: jsonl, or { type: otlp, endpoint: "http://127.0.0.1:4318" }',
        "",
      ].join("\n"),
    );

    expect(await loadConfig(directory, env)).toEqual({
      project: "demo",
      projectDir: absolutePath(directory),
      stateDir: absolutePath(join(directory, ".factory", "history")),
      slots: 3,
      pollIntervalMs: 30000,
      maxRetries: 3,
      retryDelayMs: 10000,
      tracker: { dir: join(directory, "tasks"), idPrefix: "FAC" },
      workspace: { type: "worktree", repo: directory, baseBranch: "main", setupCommand: null, root: join(directory, ".factory", "history", "workspaces") },
      harness: { type: "claude", command: ["claude"] },
      agent: { model: "sonnet", promptFile: join(directory, ".factory", "implementer.md"), tools: [] },
      workspaceFiles: { blueprints: [], agents: [], skills: [] },
      schedule: [],
      logger: { type: "file" },
    });
  });

  test("a file with only `agent.model` and `agent.promptFile` gets each default", async () => {
    const { directory, env, stateHome } = _makeProjectDir((settings) => {
      for (const key of Object.keys(settings)) delete settings[key];
      settings.agent = { model: "sonnet", promptFile: ".factory/implementer.md" };
    });

    expect(await loadConfig(directory, env)).toEqual({
      project: "demo",
      projectDir: absolutePath(directory),
      stateDir: absolutePath(join(stateHome, "factory", "demo")),
      slots: 3,
      pollIntervalMs: 30000,
      maxRetries: 3,
      retryDelayMs: 10000,
      tracker: { dir: join(directory, ".factory", "tasks"), idPrefix: "TASK" },
      workspace: { type: "worktree", repo: directory, baseBranch: "main", setupCommand: null, root: join(stateHome, "factory", "demo", "workspaces") },
      harness: { type: "claude", command: ["claude"] },
      agent: { model: "sonnet", promptFile: join(directory, ".factory", "implementer.md"), tools: [] },
      workspaceFiles: { blueprints: [], agents: [], skills: [] },
      schedule: [],
      logger: { type: "file" },
    });
  });

  test("a `tracker` with one key gets the default of the other key", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.tracker = { idPrefix: "FAC" };
    });

    expect((await loadConfig(directory, env)).tracker).toEqual({ dir: join(directory, ".factory", "tasks"), idPrefix: "FAC" });
  });

  test("with an `env` that sets XDG_STATE_HOME, `stateDir` of the result is below that directory", async () => {
    const { directory, stateHome } = _makeProjectDir((settings) => {
      settings.project = "other-name";
    });

    const config = await loadConfig(directory, { XDG_STATE_HOME: stateHome });

    expect<string>(config.stateDir).toBe(join(stateHome, "factory", "other-name"));
  });

  test("with no `env`, `stateDir` of the result follows the variables of the process", async () => {
    const nameThatNoProjectOfThisComputerHas = `demo-${randomUUID().slice(0, 8)}`;
    const { directory } = _makeProjectDir(() => {}, nameThatNoProjectOfThisComputerHas);

    expect<string>((await loadConfig(directory)).stateDir).toBe(defaultStateDir(nameThatNoProjectOfThisComputerHas, process.env));
  });

  test("a `stateDir` key gives that directory as `stateDir` of the result: a relative path is read from the project directory, and an absolute path stays", async () => {
    const withRelativePath = _makeProjectDir((settings) => {
      settings.stateDir = ".factory/history";
    });
    const withAbsolutePath = _makeProjectDir((settings, root) => {
      settings.stateDir = join(root, "history");
    });

    expect<string>((await loadConfig(withRelativePath.directory, withRelativePath.env)).stateDir).toBe(join(withRelativePath.directory, ".factory", "history"));
    expect<string>((await loadConfig(withAbsolutePath.directory, withAbsolutePath.env)).stateDir).toBe(join(withAbsolutePath.root, "history"));
  });

  test("a file with a `stateDir` key and no `workspace.root` gives the workspace root `<stateDir>/workspaces` below the directory of the key", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.stateDir = ".factory/history";
    });

    const config = await loadConfig(directory, env);

    expect(config.workspace).toMatchObject({ root: join(directory, ".factory", "history", "workspaces") });
  });

  test("a file with a `stateDir` key loads when XDG_STATE_HOME and HOME are not set", async () => {
    const { directory } = _makeProjectDir((settings) => {
      settings.stateDir = ".factory/history";
    });

    expect<string>((await loadConfig(directory, {})).stateDir).toBe(join(directory, ".factory", "history"));
  });

  test("resolves a relative path from the project directory, and keeps an absolute path", async () => {
    const relativePaths = _makeProjectDir((settings) => {
      settings.tracker.dir = "../tasks";
      settings.workspace = { type: "worktree", repo: "code", baseBranch: "main", setupCommand: null, root: "workspaces" };
      settings.schedule = [{ name: "clean-up", everyMs: 86400000, promptFile: ".factory/clean-up.md" }];
    });
    const absolutePaths = _makeProjectDir((settings, root) => {
      settings.tracker.dir = "/vault/tasks";
      settings.workspace = { type: "worktree", repo: "/code/demo", baseBranch: "main", setupCommand: null, root: "/work" };
      settings.agent.promptFile = join(root, "prompts", "implementer.md");
    });
    mkdirSync(join(absolutePaths.root, "prompts"));
    writeFileSync(join(absolutePaths.root, "prompts", "implementer.md"), "Do the task.\n");

    const fromRelative = await loadConfig(relativePaths.directory, relativePaths.env);
    const fromAbsolute = await loadConfig(absolutePaths.directory, absolutePaths.env);

    expect(fromRelative).toMatchObject({
      tracker: { dir: join(dirname(relativePaths.directory), "tasks") },
      workspace: { repo: join(relativePaths.directory, "code"), root: join(relativePaths.directory, "workspaces") },
      agent: { promptFile: join(relativePaths.directory, ".factory", "implementer.md") },
      schedule: [{ name: "clean-up", everyMs: 86400000, promptFile: join(relativePaths.directory, ".factory", "clean-up.md") }],
    });
    expect(fromAbsolute).toMatchObject({
      tracker: { dir: "/vault/tasks" },
      workspace: { repo: "/code/demo", root: "/work" },
      agent: { promptFile: join(absolutePaths.root, "prompts", "implementer.md") },
    });
  });

  test("a relative project directory gives an absolute `projectDir`", async () => {
    const { directory, env } = _makeProjectDir();

    const config = await loadConfig(relative(process.cwd(), directory), env);

    expect<string>(config.projectDir).toBe(directory);
    expect(config.agent.promptFile).toBe(join(directory, ".factory", "implementer.md"));
  });

  test("loads the `devbox` workspace, and its `repo` is the path of the file, which factory does not resolve against the project directory", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.workspace = _devbox(4, 1);
    });

    expect((await loadConfig(directory, env)).workspace).toEqual({
      type: "devbox",
      coderUrl: "https://coder.example.com",
      repo: "/home/coder/work/demo",
      baseBranch: "main",
      setupCommand: null,
      template: "devbox",
      preset: "small",
      maxWorkspaces: 4,
      poolSize: 1,
    });
  });

  test.each(["worktree", "devbox"] as const)("a `%s` workspace keeps its `setupCommand`, and with no `setupCommand` it has `null`", async (type) => {
    const workspace = type === "worktree" ? { type, repo: ".", baseBranch: "main" } : _devbox(4, 1);
    const setupCommand = ["sh", "-c", "cp ~/demo.env .env && bun install"];
    const withCommand = _makeProjectDir((settings) => {
      settings.workspace = { ...workspace, setupCommand };
    });
    const withNoCommand = _makeProjectDir((settings) => {
      settings.workspace = workspace;
    });

    expect((await loadConfig(withCommand.directory, withCommand.env)).workspace.setupCommand).toEqual(setupCommand);
    expect((await loadConfig(withNoCommand.directory, withNoCommand.env)).workspace.setupCommand).toBeNull();
  });

  test("a `devbox` workspace with no `baseBranch` starts each task from `main`", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.workspace = { ..._devbox(4, 1), baseBranch: undefined };
    });

    expect((await loadConfig(directory, env)).workspace).toMatchObject({ type: "devbox", baseBranch: "main" });
  });

  test("loads the `codex` harness with a command of two words", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.harness = { type: "codex", command: ["codex", "app-server"] };
    });

    expect((await loadConfig(directory, env)).harness).toEqual({ type: "codex", command: ["codex", "app-server"] });
  });

  test("loads each `logger.type`, and `otlp` with its `endpoint`", async () => {
    const loggers: Config["logger"][] = [{ type: "file" }, { type: "stderr" }, { type: "jsonl" }, { type: "otlp", endpoint: "http://127.0.0.1:4318" }];
    for (const logger of loggers) {
      const { directory, env } = _makeProjectDir((settings) => {
        settings.logger = logger;
      });

      expect((await loadConfig(directory, env)).logger).toEqual(logger);
    }
  });

  test("loads a harness program that is not installed", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.harness.command = ["factory-test-no-such-program"];
    });

    expect((await loadConfig(directory, env)).harness.command).toEqual(["factory-test-no-such-program"]);
  });

  test("loads a tool server with its name, its URL, and its headers", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.agent.tools = [{ name: "docs", url: "https://example.com/mcp", headers: { "X-Team": "factory" } }];
    });

    expect((await loadConfig(directory, env)).agent.tools).toEqual([
      { name: "docs", url: "https://example.com/mcp", headers: { "X-Team": "factory" } },
    ]);
  });

  test("the `factory.yaml` that `makeProject` writes loads with no error", async () => {
    project = await makeProject({ name: "config-of-make-project", tasks: [] });

    const config = await loadConfig(project.projectDir, project.env);

    expect(config).toEqual({
      project: "config-of-make-project",
      projectDir: project.projectDir,
      stateDir: project.stateDir,
      slots: 3,
      pollIntervalMs: 200,
      maxRetries: 3,
      retryDelayMs: 200,
      tracker: { dir: project.trackerDir, idPrefix: "FAC" },
      workspace: { type: "worktree", repo: project.projectDir, baseBranch: "main", setupCommand: null, root: join(project.stateDir, "workspaces") },
      harness: { type: "claude", command: ["claude"] },
      agent: { model: "haiku", promptFile: project.promptFile, tools: [] },
      workspaceFiles: { blueprints: [], agents: [], skills: [] },
      schedule: [],
      logger: { type: "file" },
    });
    project.pass();
  });
});

describe("loadConfig: a file that is not valid", () => {
  const map = "It must be a map of keys to values.";
  const text = "It must be a text value that is not empty.";
  const list = "It must be a list.";

  test.each([
    ["workspace.type", "The valid values are: worktree, devbox.", (settings: Settings) => delete settings.workspace.type],
    ["workspace.template", text, (settings: Settings) => (settings.workspace = { ..._devbox(4, 1), template: undefined })],
    ["workspace.repo", text, (settings: Settings) => (settings.workspace = { ..._devbox(4, 1), repo: undefined })],
    ["harness.type", "The valid values are: claude, codex.", (settings: Settings) => delete settings.harness.type],
    ["harness.command", list, (settings: Settings) => delete settings.harness.command],
    ["agent", map, (settings: Settings) => delete settings.agent],
    ["agent.model", text, (settings: Settings) => delete settings.agent.model],
    ["agent.promptFile", text, (settings: Settings) => delete settings.agent.promptFile],
    ["agent.tools[0].url", text, (settings: Settings) => (settings.agent.tools = [{ name: "docs", headers: {} }])],
    [
      "agent.tools[0].headers",
      "It must be a map of header names to text values.",
      (settings: Settings) => (settings.agent.tools = [{ name: "docs", url: "https://example.com/mcp" }]),
    ],
    [
      "schedule[0].everyMs",
      "It must be an integer of 1 or more.",
      (settings: Settings) => (settings.schedule = [{ name: "clean-up", promptFile: ".factory/clean-up.md" }]),
    ],
  ])("a setting with no default is required, and the error gives its rule: %s", async (key, rule, change) => {
    const { directory, file, env } = _makeProjectDir(change);

    expect(await _errorOf(directory, env)).toBe(`${file}: \`${key}\` is not set. ${rule}`);
  });

  test.each([
    ["slots", (settings: Settings) => (settings.slots = 0)],
    ["pollIntervalMs", (settings: Settings) => (settings.pollIntervalMs = 0)],
    ["maxRetries", (settings: Settings) => (settings.maxRetries = 0)],
    ["retryDelayMs", (settings: Settings) => (settings.retryDelayMs = 0)],
    ["workspace.maxWorkspaces", (settings: Settings) => (settings.workspace = _devbox(0, 0))],
    [
      "schedule[0].everyMs",
      (settings: Settings) => (settings.schedule = [{ name: "clean-up", everyMs: 0, promptFile: ".factory/clean-up.md" }]),
    ],
  ])("the lower bound is 1: %s", async (key, change) => {
    const { directory, file, env } = _makeProjectDir(change);

    expect(await _errorOf(directory, env)).toBe(`${file}: \`${key}\` is 0. It must be an integer of 1 or more.`);
  });

  test.each(["~/work/demo", "work/demo", ".", "https://git.example.com/demo.git"])(
    "a `repo` of a `devbox` that is not an absolute path fails with the rule: '%s'",
    async (repo) => {
      const { directory, file, env } = _makeProjectDir((settings) => {
        settings.workspace = { ..._devbox(4, 1), repo };
      });

      expect(await _errorOf(directory, env)).toBe(
        `${file}: \`workspace.repo\` is ${JSON.stringify(repo)}. It must be the absolute path of the repository on a devbox, ` +
          "for example `/home/coder/<repo>`. Factory does not expand `~`.",
      );
    },
  );

  test("a `devbox` workspace with no `coderUrl` fails and names the key", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.workspace = { ..._devbox(4, 1), coderUrl: undefined };
    });

    expect(await _errorOf(directory, env)).toBe(`${file}: \`workspace.coderUrl\` is not set. It must be a text value that is not empty.`);
  });

  test("a `coderUrl` that is not an http address fails with its value", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.workspace = { ..._devbox(4, 1), coderUrl: "coder.example.com" };
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`workspace.coderUrl\` is "coder.example.com". It must be a URL that starts with http:// or https://.`,
    );
  });

  test("a `repo` of a `devbox` loads with no `.`, no `..`, and no `/` at its end", async () => {
    const { directory, env } = _makeProjectDir((settings) => {
      settings.workspace = { ..._devbox(4, 1), repo: "/home/coder/./work/other/../demo/" };
    });

    expect((await loadConfig(directory, env)).workspace).toMatchObject({ type: "devbox", repo: "/home/coder/work/demo" });
  });

  test("the lower bound of `workspace.poolSize` is 0", async () => {
    const empty = _makeProjectDir((settings) => {
      settings.workspace = _devbox(4, 0);
    });
    const negative = _makeProjectDir((settings) => {
      settings.workspace = _devbox(4, -1);
    });

    expect((await loadConfig(empty.directory, empty.env)).workspace).toMatchObject({ poolSize: 0 });
    expect(await _errorOf(negative.directory, negative.env)).toBe(
      `${negative.file}: \`workspace.poolSize\` is -1. It must be an integer of 0 or more.`,
    );
  });

  test("a number that is not an integer, a text, and a key with no value are not an integer", async () => {
    const fraction = _makeProjectDir((settings) => {
      settings.slots = 1.5;
    });
    const word = _makeProjectDir((settings) => {
      settings.pollIntervalMs = "fast";
    });
    const noValue = _makeProjectDir((settings) => {
      settings.maxRetries = null;
    });

    expect(await _errorOf(fraction.directory, fraction.env)).toBe(
      `${fraction.file}: \`slots\` is 1.5. It must be an integer of 1 or more.`,
    );
    expect(await _errorOf(word.directory, word.env)).toBe(
      `${word.file}: \`pollIntervalMs\` is "fast". It must be an integer of 1 or more.`,
    );
    expect(await _errorOf(noValue.directory, noValue.env)).toBe(
      `${noValue.file}: \`maxRetries\` is null. It must be an integer of 1 or more.`,
    );
  });

  test("an unknown key fails with the key and the valid keys", async () => {
    const topLevel = _makeProjectDir((settings) => {
      settings.limits = { maxTurns: 4 };
    });
    const nested = _makeProjectDir((settings) => {
      settings.tracker.kind = "markdown_dir";
    });
    const ofOtherType = _makeProjectDir((settings) => {
      settings.workspace.template = "devbox";
    });

    expect(await _errorOf(topLevel.directory, topLevel.env)).toBe(
      `${topLevel.file}: \`limits\` is not a known key. The valid keys are: ` +
        "project, slots, pollIntervalMs, maxRetries, retryDelayMs, stateDir, tracker, workspace, harness, agent, workspaceFiles, schedule, logger.",
    );
    expect(await _errorOf(nested.directory, nested.env)).toBe(
      `${nested.file}: \`tracker.kind\` is not a known key. The valid keys are: dir, idPrefix.`,
    );
    expect(await _errorOf(ofOtherType.directory, ofOtherType.env)).toBe(
      `${ofOtherType.file}: \`workspace.template\` is not a known key. The valid keys are: type, repo, baseBranch, setupCommand, root.`,
    );
  });

  test("an unknown `workspace.type` fails with the value and the list `worktree, devbox`", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.workspace.type = "docker";
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`workspace.type\` is "docker". The valid values are: worktree, devbox.`,
    );
  });

  test("an unknown `harness.type` fails with the value and the list `claude, codex`", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.harness.type = "gemini";
    });

    expect(await _errorOf(directory, env)).toBe(`${file}: \`harness.type\` is "gemini". The valid values are: claude, codex.`);
  });

  test("an unknown `logger.type` fails with the value and the list `file, stderr, jsonl, otlp`", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.logger = { type: "nope" };
    });

    expect(await _errorOf(directory, env)).toBe(`${file}: \`logger.type\` is "nope". The valid values are: file, stderr, jsonl, otlp.`);
  });

  test.each(["https://collector:not-a-real-password@otel.example.com", "http://not-a-real-password@127.0.0.1:4318"])(
    "the logger `otlp` with a user or a password in `endpoint` fails, and the error does not have the endpoint (%s)",
    async (endpoint) => {
      const { directory, file, env } = _makeProjectDir((settings) => {
        settings.logger = { type: "otlp", endpoint };
      });

      expect(await _errorOf(directory, env)).toBe(
        `${file}: \`logger.endpoint\` is not valid. It must have no user and no password, because Factory prints the endpoint. ` +
          "Send to a collector on this machine that adds the credential.",
      );
    },
  );

  test.each<[string, (settings: Settings, url: string) => void]>([
    ["logger.endpoint", (settings, url) => void (settings.logger = { type: "otlp", endpoint: url })],
    ["workspace.coderUrl", (settings, url) => void (settings.workspace = { ..._devbox(4, 1), coderUrl: url })],
  ])("a URL with a user or a password that is not a valid URL fails, and the error does not have the value (%s)", async (key, edit) => {
    for (const url of ["http://collector:not-a-real-password@", " ftp://collector:not-a-real-password@otel.example.com", "http:\\\\collector:not-a-real-password@otel.example.com"]) {
      const { directory, file, env } = _makeProjectDir((settings) => edit(settings, url));

      expect(await _errorOf(directory, env)).toBe(`${file}: \`${key}\` is not valid. It must be a URL that starts with http:// or https://.`);
    }
  });

  test("the logger `otlp` with no `endpoint` fails and names the key, and a logger of a different type refuses the key", async () => {
    const none = _makeProjectDir((settings) => {
      settings.logger = { type: "otlp" };
    });
    const ofOtherType = _makeProjectDir((settings) => {
      settings.logger = { type: "file", endpoint: "http://127.0.0.1:4318" };
    });

    expect(await _errorOf(none.directory, none.env)).toBe(`${none.file}: \`logger.endpoint\` is not set. It must be a text value that is not empty.`);
    expect(await _errorOf(ofOtherType.directory, ofOtherType.env)).toBe(
      `${ofOtherType.file}: \`logger.endpoint\` is not a known key. The valid keys are: type.`,
    );
  });

  test("`harness.command` has one entry or more, and each entry is a text that is not empty", async () => {
    const empty = _makeProjectDir((settings) => {
      settings.harness.command = [];
    });
    const oneText = _makeProjectDir((settings) => {
      settings.harness.command = "claude";
    });
    const emptyWord = _makeProjectDir((settings) => {
      settings.harness.command = ["claude", ""];
    });

    expect(await _errorOf(empty.directory, empty.env)).toBe(
      `${empty.file}: \`harness.command\` is an empty list. It must be a list of one word or more: the program, then its arguments.`,
    );
    expect(await _errorOf(oneText.directory, oneText.env)).toBe(
      `${oneText.file}: \`harness.command\` is "claude". It must be a list.`,
    );
    expect(await _errorOf(emptyWord.directory, emptyWord.env)).toBe(
      `${emptyWord.file}: \`harness.command[1]\` is "". It must be a text value that is not empty.`,
    );
  });

  test("`workspace.setupCommand` has one entry or more, and each entry is a text that is not empty", async () => {
    const empty = _makeProjectDir((settings) => {
      settings.workspace.setupCommand = [];
    });
    const oneText = _makeProjectDir((settings) => {
      settings.workspace.setupCommand = "bun install";
    });

    expect(await _errorOf(empty.directory, empty.env)).toBe(
      `${empty.file}: \`workspace.setupCommand\` is an empty list. It must be a list of one word or more: the program, then its arguments.`,
    );
    expect(await _errorOf(oneText.directory, oneText.env)).toBe(
      `${oneText.file}: \`workspace.setupCommand\` is "bun install". It must be a list.`,
    );
  });

  test("a prompt file that does not exist fails with its path", async () => {
    const ofAgent = _makeProjectDir((settings) => {
      settings.agent.promptFile = ".factory/no-such-file.md";
    });
    const ofSchedule = _makeProjectDir((settings) => {
      settings.schedule = [
        { name: "clean-up", everyMs: 86400000, promptFile: ".factory/clean-up.md" },
        { name: "skills", everyMs: 86400000, promptFile: "no-such-directory/skills.md" },
      ];
    });
    const directoryAsFile = _makeProjectDir((settings) => {
      settings.agent.promptFile = ".factory";
    });

    expect(await _errorOf(ofAgent.directory, ofAgent.env)).toBe(
      `${ofAgent.file}: \`agent.promptFile\` is ".factory/no-such-file.md". ` +
        `Factory finds no file at ${join(ofAgent.directory, ".factory", "no-such-file.md")}.`,
    );
    expect(await _errorOf(ofSchedule.directory, ofSchedule.env)).toBe(
      `${ofSchedule.file}: \`schedule[1].promptFile\` is "no-such-directory/skills.md". ` +
        `Factory finds no file at ${join(ofSchedule.directory, "no-such-directory", "skills.md")}.`,
    );
    expect(await _errorOf(directoryAsFile.directory, directoryAsFile.env)).toBe(
      `${directoryAsFile.file}: \`agent.promptFile\` is ".factory". ` +
        `Factory finds no file at ${join(directoryAsFile.directory, ".factory")}.`,
    );
  });

  test("a path that starts with `~` fails, because Factory does not expand it", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.tracker.dir = "~/vault/tasks";
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`tracker.dir\` is "~/vault/tasks". Factory does not expand \`~\`. ` +
        "Write an absolute path, or a path that is relative to the project directory.",
    );
  });

  test("a tool server with the name `tracker` fails", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.agent.tools = [{ name: "tracker", url: "https://example.com/mcp", headers: {} }];
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`agent.tools[0].name\` is "tracker". ` +
        "Factory uses the name `tracker` for the tool server of the tracker. Use a different name.",
    );
  });

  test("a tool server with a URL that is not an HTTP URL fails with the URL", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.agent.tools = [{ name: "docs", url: "stdio://docs", headers: {} }];
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`agent.tools[0].url\` is "stdio://docs". It must be a URL that starts with http:// or https://.`,
    );
  });

  test("no error message shows the value of a header", async () => {
    const badHeader = _makeProjectDir((settings) => {
      settings.agent.tools = [{ name: "docs", url: "https://example.com/mcp", headers: { Authorization: 12345678 } }];
    });
    const toolsAsMap = _makeProjectDir((settings) => {
      settings.agent.tools = { name: "docs", url: "https://example.com/mcp", headers: { Authorization: "header-value-1" } };
    });
    const headersAsText = _makeProjectDir((settings) => {
      settings.agent.tools = [{ name: "docs", url: "https://example.com/mcp", headers: "header-value-2" }];
    });

    expect(await _errorOf(badHeader.directory, badHeader.env)).toBe(
      `${badHeader.file}: \`agent.tools[0].headers.Authorization\` is not valid. It must be a text value.`,
    );
    expect(await _errorOf(toolsAsMap.directory, toolsAsMap.env)).toBe(
      `${toolsAsMap.file}: \`agent.tools\` is a map. It must be a list.`,
    );
    expect(await _errorOf(headersAsText.directory, headersAsText.env)).toBe(
      `${headersAsText.file}: \`agent.tools[0].headers\` is not valid. It must be a map of header names to text values.`,
    );
  });

  test("two tool servers with one name fail", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.agent.tools = [
        { name: "docs", url: "https://example.com/mcp", headers: {} },
        { name: "docs", url: "https://example.org/mcp", headers: {} },
      ];
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`agent.tools[1].name\` is "docs". \`agent.tools[0]\` has the same name. ` +
        "A name can be in `agent.tools` one time only.",
    );
  });

  test("two schedule entries with one name fail", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.schedule = [
        { name: "clean-up", everyMs: 86400000, promptFile: ".factory/clean-up.md" },
        { name: "clean-up", everyMs: 3600000, promptFile: ".factory/clean-up.md" },
      ];
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`schedule[1].name\` is "clean-up". \`schedule[0]\` has the same name. A name can be in \`schedule\` one time only.`,
    );
  });

  const nameRule =
    "A name has only the characters [A-Za-z0-9._-]. It starts with a letter or a digit. " +
    "It has no `..`, and it does not end with `.` or `.lock`.";

  test.each(["demo", "fac-12-a1b2c3", "10042", "v1.2", "x.locked", "../demo", "a/b", "a b", "-D", ".hidden", "a..b", "x.", "x.lock", "é", ""])(
    "`project` and a schedule name are valid only when they have the form of a workspace key: '%s'",
    async (name) => {
      const asProject = _makeProjectDir((settings) => {
        settings.project = name;
      });
      const asScheduleName = _makeProjectDir((settings) => {
        settings.schedule = [{ name, everyMs: 86400000, promptFile: ".factory/clean-up.md" }];
      });

      if (PATH_PART_PATTERN.test(name)) {
        expect((await loadConfig(asProject.directory, asProject.env)).project).toBe(name);
        expect((await loadConfig(asScheduleName.directory, asScheduleName.env)).schedule[0]?.name).toBe(name);
      } else {
        expect(await _errorOf(asProject.directory, asProject.env)).toBe(
          `${asProject.file}: \`project\` is ${JSON.stringify(name)}. ${nameRule}`,
        );
        expect(await _errorOf(asScheduleName.directory, asScheduleName.env)).toBe(
          `${asScheduleName.file}: \`schedule[0].name\` is ${JSON.stringify(name)}. ${nameRule}`,
        );
      }
    },
  );

  test("a project directory with a name that is not a valid project name fails, and the error says to set `project`", async () => {
    const { directory, file, env } = _makeProjectDir(() => {}, "my project");

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`project\` is not set, and the name of the project directory, "my project", ` +
        `is not a valid project name. Set \`project\`. ${nameRule}`,
    );
  });

  test("a file with two problems fails with one line for each problem", async () => {
    const { directory, file, env } = _makeProjectDir((settings) => {
      settings.slots = 0;
      settings.harness.type = "gemini";
    });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`slots\` is 0. It must be an integer of 1 or more.\n` +
        `${file}: \`harness.type\` is "gemini". The valid values are: claude, codex.`,
    );
  });

  test("a missing `factory.yaml` fails with its path", async () => {
    const { directory, file, env } = _makeProjectDir();
    rmSync(file);

    expect(await _errorOf(directory, env)).toBe(
      `${file}: the file does not exist. Factory reads the config of a project from \`factory.yaml\` in the project directory.`,
    );
  });

  test("a `factory.yaml` that Factory cannot read fails with its path and the cause", async () => {
    const { directory, file, env } = _makeProjectDir();
    rmSync(file);
    mkdirSync(file);

    expect(await _errorOf(directory, env)).toStartWith(`${file}: Factory cannot read the file. EISDIR`);
  });

  test("a file that is not YAML fails with its path and the place of the error", async () => {
    const { directory, file, env } = _makeProjectDir();
    writeFileSync(file, "tracker: { dir: tasks\nslots: 3\n");

    const message = await _errorOf(directory, env);

    expect(message).toStartWith(`${file}: the file is not valid YAML. `);
    expect(message).toContain("line 2");
  });

  test("a file with one key two times fails", async () => {
    const { directory, file, env } = _makeProjectDir();
    writeFileSync(file, "slots: 3\nslots: 4\n");

    expect(await _errorOf(directory, env)).toStartWith(`${file}: the file is not valid YAML. `);
  });

  test("a file that is empty or that holds a list is not a map of keys", async () => {
    const empty = _makeProjectDir();
    writeFileSync(empty.file, "");
    const aList = _makeProjectDir();
    writeFileSync(aList.file, "- slots: 3\n");

    expect(await _errorOf(empty.directory, empty.env)).toBe(`${empty.file}: the content is null. ${map}`);
    expect(await _errorOf(aList.directory, aList.env)).toBe(`${aList.file}: the content is a list. ${map}`);
  });
});

describe("loadConfig: `workspaceFiles`", () => {
  const _withWorkspaceFiles = (workspaceFiles: Settings, harness = "claude"): ProjectDir =>
    _makeProjectDir((settings, root) => {
      mkdirSync(join(root, "demo", "kit", "roles"), { recursive: true });
      mkdirSync(join(root, "demo", "kit", "skills", "review"), { recursive: true });
      mkdirSync(join(root, "demo", "kit", "skills", "empty"), { recursive: true });
      mkdirSync(join(root, "demo", "kit", "other"), { recursive: true });
      for (const name of ["plan.md", "notes.txt", "roles/planner.md", "other/plan.md", "skills/review/SKILL.md"]) {
        writeFileSync(join(root, "demo", "kit", name), "text\n");
      }
      settings.harness = { type: harness, command: [harness] };
      settings.workspaceFiles = workspaceFiles;
    });

  test("each path of a blueprint, an agent, and a skill in the result is absolute", async () => {
    const { directory, env } = _withWorkspaceFiles({ blueprints: ["kit/plan.md"], agents: ["kit/roles/planner.md"], skills: ["kit/skills/review"] });

    expect((await loadConfig(directory, env)).workspaceFiles).toEqual({
      blueprints: [join(directory, "kit", "plan.md")],
      agents: [join(directory, "kit", "roles", "planner.md")],
      skills: [join(directory, "kit", "skills", "review")],
    });
  });

  test("a file with no `workspaceFiles`, and a `workspaceFiles` with one list, give an empty list for each other kind", async () => {
    const absent = _makeProjectDir();
    const oneList = _withWorkspaceFiles({ agents: ["kit/roles/planner.md"] });

    expect((await loadConfig(absent.directory, absent.env)).workspaceFiles).toEqual({ blueprints: [], agents: [], skills: [] });
    expect((await loadConfig(oneList.directory, oneList.env)).workspaceFiles).toEqual({
      blueprints: [],
      agents: [join(oneList.directory, "kit", "roles", "planner.md")],
      skills: [],
    });
  });

  test("an entry that is absent or has the wrong form is an error with the key, the value, the valid form, and the path", async () => {
    const { directory, file, env } = _withWorkspaceFiles({
      blueprints: ["kit/no-such.md", "kit/notes.txt"],
      agents: ["kit/roles"],
      skills: ["kit/skills/empty", "kit/skills/review"],
    });

    expect(await _errorOf(directory, env)).toBe(
      [
        `${file}: \`workspaceFiles.blueprints[0]\` is "kit/no-such.md". It must be a file with a name that ends with \`.md\`. Factory finds no such entry at ${join(directory, "kit/no-such.md")}.`,
        `${file}: \`workspaceFiles.blueprints[1]\` is "kit/notes.txt". It must be a file with a name that ends with \`.md\`. Factory finds no such entry at ${join(directory, "kit/notes.txt")}.`,
        `${file}: \`workspaceFiles.agents[0]\` is "kit/roles". It must be a file with a name that ends with \`.md\`. Factory finds no such entry at ${join(directory, "kit/roles")}.`,
        `${file}: \`workspaceFiles.skills[0]\` is "kit/skills/empty". It must be a directory that holds \`SKILL.md\`. Factory finds no such entry at ${join(directory, "kit/skills/empty")}.`,
      ].join("\n"),
    );
  });

  test("two entries of one kind with the same last part are an error, because they get the same path in the workspace", async () => {
    const { directory, file, env } = _withWorkspaceFiles({ blueprints: ["kit/plan.md", "kit/other/plan.md"] });

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`workspaceFiles.blueprints[1]\` is "kit/other/plan.md". \`workspaceFiles.blueprints[0]\` has the same last part, "plan.md". ` +
        "The two entries get the same path in the workspace. Remove one, or rename one.",
    );
  });

  test("an entry with the harness `codex` is an error, because Factory copies files for `claude` only", async () => {
    const { directory, file, env } = _withWorkspaceFiles({ blueprints: ["kit/plan.md"] }, "codex");

    expect(await _errorOf(directory, env)).toBe(
      `${file}: \`workspaceFiles.blueprints\` has 1 entries, and \`harness.type\` is "codex". ` +
        "Factory copies workspace files for the harness `claude` only. Remove the entries, or set `harness.type` to claude.",
    );
  });
});

describe("loadConfig: one state directory for each project", () => {
  test("a second project in a directory with the same name gets the name `<name>-<8 hexadecimal digits>` and its own state directory", async () => {
    const first = _makeProjectDir();
    const second = _makeProjectDir();
    const { env, stateHome } = first;
    _run(await loadConfig(first.directory, env));

    const config = await loadConfig(second.directory, env);

    expect(config.project).toMatch(/^demo-[0-9a-f]{8}$/);
    expect<string>(config.stateDir).toBe(join(stateHome, "factory", config.project));
    expect((await loadConfig(first.directory, env)).project).toBe("demo");
  });

  test("the second project keeps its name on each load, also after the first project is removed", async () => {
    const first = _makeProjectDir();
    const second = _makeProjectDir();
    const { env } = first;
    _run(await loadConfig(first.directory, env));
    const { project: name } = _run(await loadConfig(second.directory, env));

    expect((await loadConfig(second.directory, env)).project).toBe(name);
    rmSync(first.directory, { recursive: true });
    expect((await loadConfig(second.directory, env)).project).toBe(name);
  });

  test("a project gets the same name before and after its first `factory run`", async () => {
    const first = _makeProjectDir();
    const second = _makeProjectDir();
    const { env } = first;
    _run(await loadConfig(first.directory, env));

    const beforeTheRun = await loadConfig(second.directory, env);
    const afterTheRun = _run(await loadConfig(second.directory, env));

    expect(afterTheRun.project).toBe(beforeTheRun.project);
    expect((await loadConfig(second.directory, env)).stateDir).toBe(beforeTheRun.stateDir);
  });

  test("a `project` key with the name of a different project fails with the directory of that project", async () => {
    const first = _makeProjectDir();
    const second = _makeProjectDir((settings) => {
      settings.project = "demo";
    }, "other");
    const { env, stateHome } = first;
    _run(await loadConfig(first.directory, env));

    expect(await _errorOf(second.directory, env)).toBe(
      `${second.file}: \`project\` is "demo". The project in ${first.directory} owns the state directory ${join(stateHome, "factory", "demo")}. ` +
        "One state directory serves one project. Set a different `project`.",
    );
  });

  test("a project with no `project` key gets a unique name when a `project` key of a different project has the name of its directory", async () => {
    const withKey = _makeProjectDir((settings) => {
      settings.project = "demo";
    }, "other");
    const withNoKey = _makeProjectDir();
    const { env } = withKey;
    _run(await loadConfig(withKey.directory, env));

    expect((await loadConfig(withNoKey.directory, env)).project).toMatch(/^demo-[0-9a-f]{8}$/);
  });

  test("a `stateDir` key with the state directory of a different project fails with the directory of that project", async () => {
    const first = _makeProjectDir();
    const shared = join(first.root, "history");
    const second = _makeProjectDir((settings) => {
      settings.stateDir = shared;
    });
    writeFileSync(first.file, stringify({ ...parse(readFileSync(first.file, "utf8")), stateDir: shared }));
    _run(await loadConfig(first.directory, first.env));

    expect(await _errorOf(second.directory, second.env)).toBe(
      `${second.file}: \`stateDir\` is ${JSON.stringify(shared)}. The project in ${first.directory} owns the state directory ${shared}. ` +
        "One state directory serves one project. Set a different `stateDir`.",
    );
  });

  test("a project in a new directory with the same name gets the state directory of a project that is removed", async () => {
    const removed = _makeProjectDir();
    const next = _makeProjectDir();
    const { env } = removed;
    const { stateDir } = _run(await loadConfig(removed.directory, env));
    rmSync(removed.directory, { recursive: true });

    const config = await loadConfig(next.directory, env);

    expect(config.project).toBe("demo");
    expect(config.stateDir).toBe(stateDir);
  });

  function _run(config: Config): Config {
    claimStateDir(config.stateDir, config.projectDir);
    return config;
  }
});

type Settings = Record<string, any>;

interface ProjectDir {
  root: string;
  directory: string;
  file: string;
  stateHome: string;
  env: Readonly<Record<string, string>>;
}

const roots: string[] = [];
let project: Project | null = null;

afterEach(async () => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  await project?.close();
  project = null;
});

function _makeProjectDir(change: (settings: Settings, root: string) => void = () => {}, name = "demo"): ProjectDir {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-config-")));
  roots.push(root);
  const directory = join(root, name);
  mkdirSync(join(directory, ".factory"), { recursive: true });
  writeFileSync(join(directory, ".factory", "implementer.md"), "Do the task.\n");
  writeFileSync(join(directory, ".factory", "clean-up.md"), "Remove each document that is not true.\n");

  const settings: Settings = {
    tracker: { dir: "tasks", idPrefix: "FAC" },
    workspace: { type: "worktree", repo: ".", baseBranch: "main" },
    harness: { type: "claude", command: ["claude"] },
    agent: { model: "sonnet", promptFile: ".factory/implementer.md", tools: [] },
  };
  change(settings, root);
  const file = join(directory, "factory.yaml");
  writeFileSync(file, stringify(settings));
  const stateHome = join(root, "state");
  return { root, directory, file, stateHome, env: { XDG_STATE_HOME: stateHome } };
}

function _devbox(maxWorkspaces: number, poolSize: number): Settings {
  return { type: "devbox", coderUrl: "https://coder.example.com", repo: "/home/coder/work/demo", baseBranch: "main", template: "devbox", preset: "small", maxWorkspaces, poolSize };
}

async function _errorOf(directory: string, env: Readonly<Record<string, string>>): Promise<string> {
  const error = await loadConfig(directory, env).then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ConfigError);
  return (error as ConfigError).message;
}
