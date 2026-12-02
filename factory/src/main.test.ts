import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFactoryProcess } from "../tests/support/factory-process.ts";
import { startMcpClient } from "../tests/support/mcp-client.ts";
import { FACTORY_EXECUTABLE, makeProject, PACKAGE_ROOT, type Project } from "../tests/support/project.ts";
import { readTask, writeTask } from "../tests/support/tasks.ts";
import { Terminal } from "../tests/support/terminal.ts";
import { until } from "../tests/support/wait.ts";
import type { LoggerSpec } from "./logger/types.ts";
import { connectProject } from "./server/client.ts";
import { createFileStore } from "./storage/file-store.ts";

const COMMANDS = ["run", "ui", "tracker", "mcp"];
const TEST_LIMIT_MS = 60_000;
const SCREEN_LIMIT_MS = 15_000;
const UI_DRAWS_A_KEY_WITHIN_MS = 300;

const projects: Project[] = [];

afterEach(() => _closeNewestFirst(projects));

describe("factory", () => {
  test("--help prints the four commands", async () => {
    const { stdout, status } = await _factory(["--help"]);

    expect(status).toBe(0);
    for (const command of COMMANDS) expect(stdout).toMatch(new RegExp(`^  ${command} `, "m"));
  });

  test("--version prints the version of package.json", async () => {
    const { version } = (await Bun.file(join(PACKAGE_ROOT, "package.json")).json()) as { version: string };

    expect(await _factory(["--version"])).toEqual({ status: 0, stdout: `${version}\n`, stderr: "" });
  });

  test.each(["bogus", "toString", "constructor", "hasOwnProperty", "__proto__"])(
    "the unknown command '%s' prints the valid commands and fails",
    async (command) => {
      const { stderr, status } = await _factory([command]);

      expect(status).toBe(2);
      expect(stderr).toContain(`unknown command '${command}'`);
      for (const valid of COMMANDS) expect(stderr).toMatch(new RegExp(`^  ${valid} `, "m"));
    },
  );

  test("no command prints the valid commands and fails", async () => {
    const { stderr, status } = await _factory([]);

    expect(status).toBe(2);
    expect(stderr).toContain("Usage: factory <command>");
  });

  test(
    "a copy of the executable runs alone: with no Bun on PATH and no node_modules, it shows the factory UI and serves a client",
    async () => {
      const project = await _makeProject("run-alone", "FAC-1");
      const dir = join(project.root, "alone");
      mkdirSync(dir);
      const executable = join(dir, "factory");
      copyFileSync(FACTORY_EXECUTABLE, executable);
      chmodSync(executable, 0o755);
      const env = { PATH: "/usr/bin:/bin", TERM: "xterm-256color", XDG_STATE_HOME: project.env.XDG_STATE_HOME! };
      expect(Bun.which("bun", { PATH: env.PATH }), `this test needs a PATH with no Bun, and ${env.PATH} has one`).toBeNull();

      const terminal = await Terminal.start([executable, "run", "--project", project.projectDir], {
        cols: 120,
        rows: 30,
        cwd: dir,
        env,
        exactEnv: true,
        artifactsDir: project.root,
      });
      project.onClose(() => terminal.close());

      await terminal.waitForText("loop running", SCREEN_LIMIT_MS);
      expect((await connectProject(project.stateDir).listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);
      await terminal.press("q");
      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
      expect(readdirSync(dir)).toEqual(["factory"]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );
});

describe("factory run", () => {
  test(
    "it writes endpoint.json for the user only, a client of the project gets the task list, and a request with no token gets 401",
    async () => {
      const project = await _makeProject("run-start", "FAC-1");

      const factory = await startFactoryProcess(project);

      const endpoint = join(project.stateDir, "endpoint.json");
      expect(statSync(endpoint).mode & 0o777).toBe(0o600);
      const tasks = await factory.client.listTasks();
      expect(tasks.map(({ task }) => [task.id, task.status])).toEqual([["FAC-1", "backlog"]]);
      expect(tasks[0]?.live).toBeUndefined();
      const { url } = JSON.parse(readFileSync(endpoint, "utf8")) as { url: string };
      expect(new URL(url).hostname).toBe("127.0.0.1");
      expect((await fetch(`${url}/api/v1/tasks`)).status).toBe(401);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "a factory.yaml with an unknown key ends it with the status 1 and the key in the output",
    async () => {
      const project = await _makeProject("run-bad-config", "FAC-1");
      appendFileSync(project.configFile, "\nlimits: { maxTurns: 3 }\n");

      const { status, stderr } = await _factory(["run", "--project", project.projectDir], project);

      expect(status).toBe(1);
      expect(stderr).toStartWith(`factory run: ${project.configFile}: \`limits\` is not a known key. The valid keys are: `);
      expect(existsSync(join(project.stateDir, "endpoint.json"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "a second `factory run` on the project ends with the status 1 and the process ID of the first, and the first continues",
    async () => {
      const project = await _makeProject("run-twice", "FAC-1");
      const first = await startFactoryProcess(project);

      const second = await _factory(["run", "--project", project.projectDir], project);

      expect(second.status).toBe(1);
      expect(second.stderr).toContain(`factory run: a factory process runs already for the state directory ${project.stateDir} (process ${first.pid}).`);
      expect(await first.client.getLoopState()).toBe("running");
      expect(await first.stop()).toBe(0);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "a second project in a directory with the same name runs at the same time, with the name `<name>-<8 hexadecimal digits>` and its own state directory",
    async () => {
      const first = await _makeProject("run-same-name", "FAC-1");
      const second = await _makeProject("run-same-name", "FAC-2");
      for (const { configFile } of [first, second]) writeFileSync(configFile, readFileSync(configFile, "utf8").replace(/^project: .*\n/, ""));
      const firstFactory = await startFactoryProcess(first);

      const secondFactory = Bun.spawn([FACTORY_EXECUTABLE, "run", "--project", second.projectDir], {
        env: { ...second.env, XDG_STATE_HOME: first.stateHome },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
      second.onClose(() => secondFactory.kill("SIGKILL"));
      const stateDirOfSecond = await until(
        () => {
          const name = readdirSync(join(first.stateHome, "factory")).find((entry) => /^run-same-name-[0-9a-f]{8}$/.test(entry));
          const directory = name === undefined ? undefined : join(first.stateHome, "factory", name);
          return directory !== undefined && existsSync(join(directory, "endpoint.json")) ? directory : undefined;
        },
        { ms: SCREEN_LIMIT_MS, what: "the second factory process writes endpoint.json in a state directory with a unique name" },
      );

      expect((await connectProject(stateDirOfSecond).listTasks()).map(({ task }) => task.id)).toEqual(["FAC-2"]);
      expect((await firstFactory.client.listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);
      secondFactory.kill("SIGTERM");
      expect(await secondFactory.exited).toBe(0);
      expect(await new Response(secondFactory.stderr).text()).toContain(`State directory: ${stateDirOfSecond}.`);
      expect(await firstFactory.stop()).toBe(0);
      first.pass();
      second.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "a `project` key with the name of a different project ends `factory run` with the status 1 and the directory of that project",
    async () => {
      const first = await _makeProject("run-same-key", "FAC-1");
      const second = await _makeProject("run-same-key", "FAC-2");
      const firstFactory = await startFactoryProcess(first);

      const run = await _factory(["run", "--project", second.projectDir], second, { ...second.env, XDG_STATE_HOME: first.stateHome });

      expect(run.status).toBe(1);
      expect(run.stderr).toContain(
        `${second.configFile}: \`project\` is "run-same-key". The project in ${first.projectDir} owns the state directory ${first.stateDir}. ` +
          "One state directory serves one project. Set a different `project`.",
      );
      expect(await firstFactory.stop()).toBe(0);
      first.pass();
      second.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "SIGTERM ends it with the status 0, endpoint.json and the lock are gone, and the stored factory feed holds `started` and `stopped`",
    async () => {
      const project = await _makeProject("run-stop", "FAC-1");
      const factory = await startFactoryProcess(project);
      expect(existsSync(join(project.stateDir, "daemon.lock"))).toBe(true);

      expect(await factory.stop()).toBe(0);

      expect(existsSync(join(project.stateDir, "endpoint.json"))).toBe(false);
      expect(existsSync(join(project.stateDir, "daemon.lock"))).toBe(false);
      const actions: string[] = [];
      for await (const event of createFileStore(project.stateDir).readFactory({ follow: false })) {
        if (event.kind === "orchestrator") actions.push(event.action);
      }
      expect(actions).toEqual(["started", "stopped"]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "SIGINT ends it as SIGTERM does: the status is 0, and endpoint.json and the lock are gone",
    async () => {
      const project = await _makeProject("run-sigint", "FAC-1");
      const factory = await startFactoryProcess(project);

      process.kill(factory.pid, "SIGINT");

      await until(() => !existsSync(join(project.stateDir, "daemon.lock")), { ms: SCREEN_LIMIT_MS, what: "the factory process releases its lock after SIGINT" });
      expect(await factory.stop()).toBe(0);
      expect(existsSync(join(project.stateDir, "endpoint.json"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "two factory processes run on two projects, and a client of each project gets the tasks of its own tracker",
    async () => {
      const one = await _makeProject("run-one", "FAC-1");
      const two = await _makeProject("run-two", "FAC-2");

      const [first, second] = await Promise.all([startFactoryProcess(one), startFactoryProcess(two)]);

      expect((await first.client.listTasks()).map(({ task }) => task.id)).toEqual(["FAC-1"]);
      expect((await second.client.listTasks()).map(({ task }) => task.id)).toEqual(["FAC-2"]);
      expect(await first.stop()).toBe(0);
      expect(await second.client.getLoopState()).toBe("running");
      one.pass();
      two.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "in a terminal it shows the factory UI, and `q` stops the factory process: the status is 0, endpoint.json and the lock are gone, and factory.log has the log",
    async () => {
      const project = await _makeProject("run-terminal", "FAC-1");

      const terminal = await _terminal(project, "run");

      await terminal.waitForText("loop running", SCREEN_LIMIT_MS);
      const screen = await terminal.text();
      expect(screen).toContain("factory  run-terminal");
      expect(screen).toContain("Streaming live");
      const endpoint = join(project.stateDir, "endpoint.json");
      const { pid } = JSON.parse(readFileSync(endpoint, "utf8")) as { pid: number };

      await terminal.press("q");

      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
      expect(existsSync(endpoint)).toBe(false);
      expect(existsSync(join(project.stateDir, "daemon.lock"))).toBe(false);
      const logFile = join(project.stateDir, "factory.log");
      expect(statSync(logFile).mode & 0o777).toBe(0o600);
      const log = readFileSync(logFile, "utf8").split("\n");
      expect(log).toContainEqual(
        expect.stringMatching(new RegExp(`^\\S+Z info factory\\.started pid=${pid} project=run-terminal logger=file url=http://127\\.0\\.0\\.1:\\d+$`)),
      );
      expect(log).toContainEqual(expect.stringMatching(new RegExp(`^\\S+Z info factory\\.stopped pid=${pid} durationMs=\\d+$`)));
      expect(await terminal.text()).toContain(`factory: the log of the factory process is ${logFile}`);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "the token of the API is on no screen of the factory UI or of the tracker UI, and in no line of factory.log",
    async () => {
      const project = await _makeProject("run-token", "FAC-1");
      const screens: string[] = [];
      const look = async (terminal: Terminal, ...keys: string[]): Promise<void> => {
        for (const key of keys) {
          await terminal.press(key);
          await Bun.sleep(UI_DRAWS_A_KEY_WITHIN_MS);
          screens.push(await terminal.text());
        }
      };

      const run = await _terminal(project, "run");
      await run.waitForText("loop running", SCREEN_LIMIT_MS);
      const { url, token } = JSON.parse(readFileSync(join(project.stateDir, "endpoint.json"), "utf8")) as { url: string; token: string };
      expect(token.length).toBeGreaterThanOrEqual(32);
      expect((await fetch(`${url}/api/v1/tasks`, { headers: { authorization: "Bearer not-the-token" } })).status).toBe(401);
      await look(run, "Tab", "Enter", "Escape", "p", "p", "s", "n");

      const ui = await _terminal(project, "ui");
      await ui.waitForText("loop running", SCREEN_LIMIT_MS);
      await look(ui, "Tab", "Enter", "Escape", "p", "p", "s", "n");

      const tracker = await _terminal(project, "tracker");
      await tracker.waitForText("Write the release notes", SCREEN_LIMIT_MS);
      await look(tracker, "Enter", "s", "Escape", "c", "Escape", "Escape", "n", "Escape");

      for (const terminal of [tracker, ui, run]) {
        await terminal.press("q");
        expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
        screens.push(await terminal.text());
      }
      const log = readFileSync(join(project.stateDir, "factory.log"), "utf8");
      expect(screens.filter((screen) => screen.includes("Tasks of run-token")).length).toBeGreaterThan(0);
      expect(screens.filter((screen) => screen.includes("factory  run-token")).length).toBeGreaterThan(0);
      expect(screens.filter((screen) => screen.includes(token))).toEqual([]);
      expect(log).toContain("info factory.started ");
      expect(log.split("\n").filter((line) => line.includes(token))).toEqual([]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "with no terminal and no `logger` key, the start line and the stop line are on the standard error, and factory.log has the records",
    async () => {
      const project = await _makeProject("run-log-file", "FAC-1");
      const factory = await startFactoryProcess(project);

      expect(await factory.stop()).toBe(0);

      const logFile = join(project.stateDir, "factory.log");
      const standardError = factory.log();
      expect(standardError).toContain(`factory: the factory process ${factory.pid} of the project 'run-log-file' runs.`);
      expect(standardError).toContain(`Log: ${logFile}.`);
      expect(standardError).toContain("factory: the factory process of the project 'run-log-file' stops.");
      expect(standardError).not.toContain("factory.started");
      const events = readFileSync(logFile, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => line.split(" ")[2]);
      expect(events).toContain("factory.started");
      expect(events.filter((event) => event !== "metrics").at(-1)).toBe("factory.stopped");
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "the logger `jsonl` writes factory.log.jsonl for the user only, with one JSON object for each line, and no factory.log",
    async () => {
      const project = await _makeProject("run-log-jsonl", "FAC-1", { type: "jsonl" });
      const factory = await startFactoryProcess(project);

      expect(await factory.stop()).toBe(0);

      const logFile = join(project.stateDir, "factory.log.jsonl");
      expect(statSync(logFile).mode & 0o777).toBe(0o600);
      const records = readFileSync(logFile, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(records).toContainEqual(expect.objectContaining({ level: "info", component: "factory", event: "factory.started", pid: factory.pid, logger: "jsonl" }));
      expect(records.filter((record) => record.level !== "metric").at(-1)).toMatchObject({ event: "factory.stopped", pid: factory.pid });
      expect(existsSync(join(project.stateDir, "factory.log"))).toBe(false);
      expect(factory.log()).toContain(`Log: ${logFile}.`);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "the logger `stderr` writes the records to the standard error and no log file",
    async () => {
      const project = await _makeProject("run-log-stderr", "FAC-1", { type: "stderr" });
      const factory = await startFactoryProcess(project);

      expect(await factory.stop()).toBe(0);

      const standardError = factory.log().split("\n");
      expect(standardError).toContainEqual(expect.stringMatching(new RegExp(`^\\S+Z info factory\\.started pid=${factory.pid} project=run-log-stderr logger=stderr `)));
      expect(standardError).toContainEqual(expect.stringMatching(/^\S+Z info factory\.stopped /));
      expect(standardError).toContainEqual(expect.stringContaining("the project 'run-log-stderr' runs."));
      expect(existsSync(join(project.stateDir, "factory.log"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "a stop that cannot store its event ends with the status 1, and the log has the part that failed and its error",
    async () => {
      if (process.getuid?.() === 0) throw new Error("this test changes the permission of a file. Run it as a user that is not root.");
      const project = await _makeProject("run-stop-fails", "FAC-1");
      const factory = await startFactoryProcess(project);
      const eventsFile = join(project.stateDir, "events.jsonl");
      await until(() => existsSync(eventsFile), { ms: SCREEN_LIMIT_MS, what: "the factory process stores the event of its start" });
      chmodSync(eventsFile, 0o400);
      project.onClose(() => chmodSync(eventsFile, 0o600));

      expect(await factory.stop()).toBe(1);

      const log = readFileSync(join(project.stateDir, "factory.log"), "utf8").split("\n");
      const failure = log.find((line) => line.includes(" error factory.stop.failed "));
      expect(failure).toMatch(/ error="the stop failed\. the polling loop and its sessions: .*events\.jsonl/);
      expect(log.filter((line) => line.includes(" factory.stopped "))).toEqual([]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "the logger `stderr` in a terminal fails before the UI takes the screen, and the error names the two ways out",
    async () => {
      const project = await _makeProject("run-log-stderr-terminal", "FAC-1", { type: "stderr" });

      const terminal = await _terminal(project, "run");

      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(1);
      const screen = (await terminal.text()).replaceAll(/\s+/g, " ");
      expect(screen).toContain("factory run: `logger.type` is stderr, and the UI uses the terminal of the standard error.");
      expect(screen).toContain("or set `logger.type` to file.");
      expect(existsSync(join(project.stateDir, "daemon.lock"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "in a terminal, SIGTERM stops the factory process as `q` does: the status is 0, and endpoint.json and the lock are gone",
    async () => {
      const project = await _makeProject("run-terminal-sigterm", "FAC-1");
      const terminal = await _terminal(project, "run");
      await terminal.waitForText("loop running", SCREEN_LIMIT_MS);
      const endpoint = join(project.stateDir, "endpoint.json");
      const { pid } = JSON.parse(readFileSync(endpoint, "utf8")) as { pid: number };

      process.kill(pid, "SIGTERM");

      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
      expect(existsSync(endpoint)).toBe(false);
      expect(existsSync(join(project.stateDir, "daemon.lock"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "in a terminal, SIGTERM during the start stops the factory process: the status is 0, and endpoint.json and the lock are gone",
    async () => {
      const project = await _makeProject("run-terminal-sigterm-start", "FAC-1");
      const endpoint = join(project.stateDir, "endpoint.json");
      const lock = join(project.stateDir, "daemon.lock");
      const fileThatTheStartWritesAfterItListensForSignals = join(project.trackerDir, "Tasks.base");
      const terminal = await _terminal(project, "run");
      while (!existsSync(fileThatTheStartWritesAfterItListensForSignals)) await Bun.sleep(1);
      const [pid] = readFileSync(lock, "utf8").split(" ").map(Number) as [number];

      process.kill(pid, "SIGSTOP");
      const startHadTheListener = existsSync(endpoint);
      process.kill(pid, "SIGTERM");
      process.kill(pid, "SIGCONT");

      expect({ startHadTheListener }).toEqual({ startHadTheListener: false });
      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
      expect(existsSync(endpoint)).toBe(false);
      expect(existsSync(lock)).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "on a devbox project, the `coder` program gets only PATH of the factory process, `workspace.coderUrl` as CODER_URL, and CODER_API_TOKEN as CODER_SESSION_TOKEN",
    async () => {
      const project = await _makeDevboxProject("run-devbox");
      const fakeCoder = _makeFakeCoderProgram(project);
      const env = {
        ...project.env,
        PATH: `${fakeCoder.directory}:/usr/bin:/bin`,
        CODER_URL: "https://coder-of-the-environment.invalid",
        CODER_API_TOKEN: "not-a-token",
        CODER_SSH_ENV: "FACTORY_TEST=1",
        FACTORY_TEST_MARKER: "1",
      };
      const child = Bun.spawn([FACTORY_EXECUTABLE, "run", "--project", project.projectDir], { env, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
      project.onClose(() => child.kill("SIGKILL"));

      await until(() => existsSync(join(project.stateDir, "endpoint.json")) || child.exitCode !== null, {
        ms: SCREEN_LIMIT_MS,
        what: "the factory process of the devbox project writes endpoint.json",
      });
      child.kill("SIGTERM");

      const stderr = await new Response(child.stderr).text();
      expect({ status: await child.exited, stderr }).toEqual({ status: 0, stderr: expect.stringContaining("runs.") });
      const variablesThatTheShellAddsItself = ["PWD", "OLDPWD", "SHLVL", "_"];
      const variables = readFileSync(fakeCoder.itsVariablesFile, "utf8")
        .split("\n")
        .filter((line) => line !== "" && !variablesThatTheShellAddsItself.includes(line.split("=")[0] as string));
      expect(variables.sort()).toEqual(["CODER_SESSION_TOKEN=not-a-token", "CODER_URL=https://coder.invalid", `PATH=${env.PATH}`]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "on a devbox project with no CODER_API_TOKEN, it ends with the status 1 and the name of the variable",
    async () => {
      const project = await _makeDevboxProject("run-devbox-no-login");
      const env = Object.fromEntries(Object.entries(project.env).filter(([name]) => name !== "CODER_API_TOKEN"));

      const { status, stderr } = await _factory(["run", "--project", project.projectDir], project, env);

      expect(status).toBe(1);
      expect(stderr).toContain("factory run: the workspace type 'devbox' needs the variable CODER_API_TOKEN, an API token ");
      expect(stderr).not.toContain("the variable PATH");
      expect(existsSync(join(project.stateDir, "daemon.lock"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );
});

describe("factory ui", () => {
  test(
    "with no factory process, it prints a message that names the project and ends with the status 1",
    async () => {
      const project = await _makeProject("ui-alone", "FAC-1");

      const { status, stderr } = await _factory(["ui", "--project", project.projectDir], project);

      expect(status).toBe(1);
      expect(stderr).toBe(
        `factory ui: project 'ui-alone': no factory process runs for this project (state directory ${project.stateDir}). ` +
          "Start it with `factory run`.\n",
      );
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "in a second terminal it shows the factory UI of the factory process, `p` pauses the polling loop, and `q` ends only the UI",
    async () => {
      const project = await _makeProject("ui-second", "FAC-1");
      const factory = await startFactoryProcess(project);

      const terminal = await _terminal(project, "ui");

      await terminal.waitForText("loop running", SCREEN_LIMIT_MS);
      expect(await terminal.text()).toContain("factory  ui-second");
      await terminal.press("p");
      await terminal.waitForText("loop paused", SCREEN_LIMIT_MS);
      expect(await factory.client.getLoopState()).toBe("paused");
      await terminal.press("q");
      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);

      expect(await factory.client.getLoopState()).toBe("paused");
      expect(await factory.stop()).toBe(0);
      project.pass();
    },
    TEST_LIMIT_MS,
  );
});

describe("factory tracker", () => {
  test(
    "in a terminal it shows the tasks of the tracker with no factory process, and `q` ends it with the status 0",
    async () => {
      const project = await _makeProject("tracker-terminal", "FAC-1");

      const terminal = await _terminal(project, "tracker");

      await terminal.waitForText("Write the release notes", SCREEN_LIMIT_MS);
      await terminal.press("q");
      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
      expect(existsSync(join(project.stateDir, "endpoint.json"))).toBe(false);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "with no terminal, it ends with the status 1 and says that the UI needs a terminal",
    async () => {
      const project = await _makeProject("tracker-no-terminal", "FAC-1");

      const { status, stderr } = await _factory(["tracker", "--project", project.projectDir], project);

      expect(status).toBe(1);
      expect(stderr).toBe(
        "factory tracker: the UI needs a terminal on its standard input and on its standard output. Start the command in a terminal.\n",
      );
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "the logger `stderr` in a terminal fails before the UI takes the screen, and the error names the two ways out",
    async () => {
      const project = await _makeProject("tracker-log-stderr-terminal", "FAC-1", { type: "stderr" });

      const terminal = await _terminal(project, "tracker");

      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(1);
      const screen = (await terminal.text()).replaceAll(/\s+/g, " ");
      expect(screen).toContain("factory tracker: `logger.type` is stderr, and the UI uses the terminal of the standard error.");
      expect(screen).toContain("or set `logger.type` to file.");
      expect(screen).not.toContain("Write the release notes");
      project.pass();
    },
    TEST_LIMIT_MS,
  );
});

describe("the end of a UI", () => {
  const ENDS = ["q", "Control+c", "SIGINT", "SIGTERM"] as const;
  const FIRST_SCREEN = { run: "loop running", ui: "loop running", tracker: "Write the release notes" };

  test.each((["run", "ui", "tracker"] as const).flatMap((command) => ENDS.map((end) => [command, end] as const)))(
    "`factory %s` ends with the status 0 at %s, and the terminal is in its normal mode with the screen of the shell",
    async (command, end) => {
      const project = await _makeProject(`end-${command}-${end.replace("+", "-").toLowerCase()}`, "FAC-1");
      const factory = command === "ui" ? await startFactoryProcess(project) : undefined;
      const { terminal, pid } = await _terminalWithShell(project, command);
      await terminal.waitForText(FIRST_SCREEN[command], SCREEN_LIMIT_MS);
      expect(await terminal.text()).toContain("q: quit");

      if (end === "SIGINT" || end === "SIGTERM") process.kill(pid(), end);
      else await terminal.press(end);

      expect(await terminal.waitForExit(SCREEN_LIMIT_MS)).toBe(0);
      const screen = await terminal.text();
      const modes = screen.split(/\s+/);
      expect(modes).toContain("icanon");
      expect(modes).toContain("echo");
      expect(modes).toContain("isig");
      expect(screen).not.toContain("q: quit");
      expect(existsSync(join(project.stateDir, "endpoint.json"))).toBe(command === "ui");
      if (factory !== undefined) {
        expect(await factory.client.getLoopState()).toBe("running");
        expect(await factory.stop()).toBe(0);
      }
      project.pass();
    },
    TEST_LIMIT_MS,
  );
});

describe("factory mcp", () => {
  test(
    "it lists the four tools on stdio",
    async () => {
      const project = await _makeProject("mcp-tools", "FAC-1");

      const { client, protocolErrors } = await startMcpClient(project);

      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(["factory_create_task", "factory_pause", "factory_resume", "factory_status"]);
      expect(protocolErrors).toEqual([]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "with no factory process, factory_status gives a tool error that names the project, and factory_create_task makes a task file",
    async () => {
      const project = await _makeProject("mcp-alone", "FAC-1");
      const { client, protocolErrors } = await startMcpClient(project);

      const status = await client.callTool({ name: "factory_status", arguments: {} });
      const created = await client.callTool({ name: "factory_create_task", arguments: { desc: "Create bye.txt", ready: false, dependsOn: [] } });

      expect(status.isError).toBe(true);
      expect(_text(status)).toBe(
        `factory_status failed: no factory process runs for this project (state directory ${project.stateDir}). Start it with \`factory run\`.`,
      );
      expect(_text(created)).toBe("The new task has the id FAC-2 and the status backlog.");
      expect(readTask(project, "FAC-2").frontMatter).toMatchObject({ id: "FAC-2", status: "backlog" });
      expect(protocolErrors).toEqual([]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );

  test(
    "with a factory process, factory_status gives the tasks, and factory_pause and factory_resume change the loop state that a client reads",
    async () => {
      const project = await _makeProject("mcp-with-factory", "FAC-1");
      const factory = await startFactoryProcess(project);
      const { client, protocolErrors } = await startMcpClient(project);

      const status = await client.callTool({ name: "factory_status", arguments: {} });
      expect(status.structuredContent).toMatchObject({ loop: "running", tasks: { backlog: 1, ready: 0, inProgress: 0 }, live: [] });

      expect((await client.callTool({ name: "factory_pause", arguments: {} })).isError).toBeFalsy();
      expect(await factory.client.getLoopState()).toBe("paused");
      expect((await client.callTool({ name: "factory_resume", arguments: {} })).isError).toBeFalsy();
      expect(await factory.client.getLoopState()).toBe("running");
      expect(protocolErrors).toEqual([]);
      project.pass();
    },
    TEST_LIMIT_MS,
  );
});

async function _closeNewestFirst(open: Project[]): Promise<void> {
  for (const project of open.splice(0).reverse()) await project.close();
}

async function _makeProject(name: string, taskId: string, logger: LoggerSpec = { type: "file" }): Promise<Project> {
  const project = await makeProject({ name, tasks: [], config: { logger } });
  projects.push(project);
  writeTask(
    project,
    taskId,
    `---\nid: ${taskId}\nstatus: backlog\nowner:\ndependsOn: []\ncreated: 2026-12-01T08:01:00.000Z\n---\nWrite the release notes\n\nList each change.\n`,
  );
  return project;
}

async function _makeDevboxProject(name: string): Promise<Project> {
  const workspace = { type: "devbox", coderUrl: "https://coder.invalid", repo: "/home/coder/work/demo", baseBranch: "main", template: "t", preset: "p", maxWorkspaces: 1, poolSize: 0 };
  const project = await makeProject({ name, tasks: [], config: { workspace } });
  projects.push(project);
  return project;
}

function _makeFakeCoderProgram(project: Project): { directory: string; itsVariablesFile: string } {
  const directory = join(project.root, "bin");
  const itsVariablesFile = join(project.root, "coder-variables");
  mkdirSync(directory);
  writeFileSync(join(directory, "coder"), `#!/bin/sh\nenv > "${itsVariablesFile}"\necho '[]'\n`);
  chmodSync(join(directory, "coder"), 0o755);
  return { directory, itsVariablesFile };
}

async function _factory(
  args: readonly string[],
  project?: Project,
  env: Readonly<Record<string, string>> | undefined = project?.env,
): Promise<{ status: number; stdout: string; stderr: string }> {
  const child = Bun.spawn([FACTORY_EXECUTABLE, ...args], { cwd: project?.projectDir ?? PACKAGE_ROOT, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  project?.onClose(() => child.kill("SIGKILL"));
  const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { status, stdout, stderr };
}

async function _terminal(project: Project, command: "run" | "ui" | "tracker"): Promise<Terminal> {
  const terminal = await Terminal.start([FACTORY_EXECUTABLE, command, "--project", project.projectDir], {
    cols: 120,
    rows: 30,
    cwd: project.projectDir,
    env: { ...project.env, TZ: "UTC" },
    artifactsDir: project.root,
  });
  project.onClose(() => terminal.close());
  return terminal;
}

async function _terminalWithShell(project: Project, command: "run" | "ui" | "tracker"): Promise<{ terminal: Terminal; pid: () => number }> {
  const pidFile = join(project.root, `${command}.pid`);
  const writePidThenBecomeTheCommand = `/bin/sh -c 'echo $$ > "$0"; exec "$@"' "$@"`;
  const script = `${writePidThenBecomeTheCommand}; status=$?; stty -a; exit $status`;
  const terminal = await Terminal.start(["/bin/sh", "-c", script, "sh", pidFile, FACTORY_EXECUTABLE, command, "--project", project.projectDir], {
    cols: 120,
    rows: 30,
    cwd: project.projectDir,
    env: { ...project.env, TZ: "UTC" },
    artifactsDir: project.root,
  });
  project.onClose(() => terminal.close());
  return { terminal, pid: () => Number(readFileSync(pidFile, "utf8")) };
}

function _text(result: Awaited<ReturnType<Awaited<ReturnType<typeof startMcpClient>>["client"]["callTool"]>>): string {
  const [first] = result.content as { type: string; text: string }[];
  if (first?.type !== "text") throw new Error(`the result of the tool has no text: ${JSON.stringify(result)}`);
  return first.text;
}
