import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Build, startFactoryProcess } from "./factory-process.ts";
import { makeProject, type Project } from "./project.ts";
import { until } from "./wait.ts";

let project: Project;

afterEach(async () => {
  await project.close();
});

test("startFactoryProcess gives a client of the real factory process and its log, and `stop` gives the exit status 0", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });

  const factory = await startFactoryProcess(project);

  expect(await factory.client.listTasks()).toEqual([]);
  expect(factory.log()).toContain(`the factory process ${factory.pid} of the project 'rig-factory' runs`);
  expect(await factory.stop()).toBe(0);
  expect(factory.log()).toContain("the factory process of the project 'rig-factory' stops");
  project.pass();
}, 60_000);

test("startFactoryProcess fails when the executable is older than a file of the source directory", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const build = _makeBuild(project, "exit 0");
  const newer = join(build.sourceDir, "server", "http.ts");
  const future = new Date(Date.now() + 60_000);
  utimesSync(newer, future, future);

  await expect(startFactoryProcess(project, build)).rejects.toThrow(`${build.executable} is older than ${newer}. Run './dev build' at the repository root first`);
  project.pass();
});

test("a newer test file or snapshot file of the source directory does not make the executable stale", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const build = _makeBuild(project, _writeEndpoint(project, '{"pid":$$}'));
  const future = new Date(Date.now() + 60_000);
  mkdirSync(join(build.sourceDir, "ui", "__snapshots__"), { recursive: true });
  for (const file of ["server/http.test.ts", "ui/view.test.tsx", "ui/__snapshots__/view.test.tsx.snap"]) {
    writeFileSync(join(build.sourceDir, file), "");
    utimesSync(join(build.sourceDir, file), future, future);
  }

  const factory = await startFactoryProcess(project, build);

  expect(factory.pid).toBeGreaterThan(0);
  project.pass();
});

test("startFactoryProcess fails when the executable does not exist", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const build = { ..._makeBuild(project, "exit 0"), executable: join(project.root, "no-such-file") };

  await expect(startFactoryProcess(project, build)).rejects.toThrow(`${build.executable} does not exist. Run './dev build' at the repository root first.`);
  project.pass();
});

test.each([
  ["", "a file that is not JSON"],
  ['{"url":"http://127.0.0.1:9"', "a file that is not JSON"],
  ['{"url":"http://127.0.0.1:9","token":"t"}', "a file with the process ID undefined"],
  ['{"url":"http://127.0.0.1:9","token":"t","pid":1}', "a file with the process ID 1"],
])("startFactoryProcess does not accept the endpoint.json %j: it fails at the start limit and says what it saw", async (text, seen) => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const endpoint = join(project.stateDir, "endpoint.json");
  const build = { ..._makeBuild(project, _writeEndpoint(project, text)), startLimitMs: 400 };

  const failure = await startFactoryProcess(project, build).catch((error: Error) => error.message);

  expect(failure).toMatch(new RegExp(`^the factory process \\d+ did not write its ${endpoint.replaceAll(".", "\\.")} in 400 ms\\. `));
  expect(failure).toContain(`The last look saw: ${seen}. Its output: ${join(project.root, "factory.log")}`);
  project.pass();
});

test("startFactoryProcess waits for the endpoint.json of the process when the process writes the file in two steps", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const endpoint = join(project.stateDir, "endpoint.json");
  const gate = join(project.root, "gate");
  const script = `mkdir -p "${dirname(endpoint)}"; : > "${endpoint}"; while [ ! -e "${gate}" ]; do sleep 0.05; done; echo '{"pid":'$$'}' > "${endpoint}"; exec sleep 600`;
  let started = false;

  const starting = startFactoryProcess(project, _makeBuild(project, script)).then((factory) => {
    started = true;
    return factory;
  });
  await until(() => existsSync(endpoint), { ms: 5000, what: "the empty endpoint.json exists" });
  expect(started).toBe(false);
  writeFileSync(gate, "");

  expect((await starting).pid).toBeGreaterThan(0);
  project.pass();
});

test("startFactoryProcess fails with the status and the output when the process ends before endpoint.json", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const build = _makeBuild(project, 'echo "factory run: bad key maxTurns ($1 $2)" >&2; exit 3');

  await expect(startFactoryProcess(project, build)).rejects.toThrow(
    /the factory process ended with the status 3 before it wrote .*endpoint\.json\. Its output \(.*factory\.log\):\nfactory run: bad key maxTurns \(run --project\)/,
  );
  project.pass();
});

test("`log` gives the stdout and the stderr of the process until now", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const script = `echo "on stdout"; echo "on stderr" >&2; ${_writeEndpoint(project, '{"pid":$$}')}`;

  const factory = await startFactoryProcess(project, _makeBuild(project, script));

  expect(factory.log()).toBe("on stdout\non stderr\n");
  expect(factory.logFile).toBe(join(project.root, "factory.log"));
  project.pass();
});

test("`stop` fails with the process and the log file when the process does not end after SIGTERM", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const endpoint = join(project.stateDir, "endpoint.json");
  const script = `trap '' TERM; mkdir -p "${dirname(endpoint)}"; echo '{"pid":'$$'}' > "${endpoint}"; while :; do sleep 0.1; done`;
  const factory = await startFactoryProcess(project, { ..._makeBuild(project, script), endLimitMs: 300 });
  const pid = factory.pid;

  await expect(factory.stop()).rejects.toThrow(
    `the factory process of rig-factory (process ${pid}) did not end in 300 ms after SIGTERM. Its output: ${factory.logFile}`,
  );
  expect(() => process.kill(pid, 0)).toThrow();
  project.pass();
});

test("`kill` ends a process that does not end at SIGTERM, and it does nothing after the process ended", async () => {
  project = await makeProject({ name: "rig-factory", tasks: [] });
  const endpoint = join(project.stateDir, "endpoint.json");
  const script = `trap '' TERM; mkdir -p "${dirname(endpoint)}"; echo '{"pid":'$$'}' > "${endpoint}"; while :; do sleep 0.1; done`;
  const factory = await startFactoryProcess(project, _makeBuild(project, script));
  const pid = factory.pid;

  await factory.kill();

  expect(() => process.kill(pid, 0)).toThrow();
  await factory.kill();
  project.pass();
});

function _makeBuild(owner: Project, script: string): Build {
  const sourceDir = join(owner.root, "build", "src");
  mkdirSync(join(sourceDir, "server"), { recursive: true });
  writeFileSync(join(sourceDir, "server", "http.ts"), "");
  const executable = join(owner.root, "build", "factory");
  writeFileSync(executable, `#!/bin/sh\n${script}\n`);
  chmodSync(executable, 0o755);
  return { executable, sourceDir, startLimitMs: 10_000, endLimitMs: 10_000 };
}

function _writeEndpoint(owner: Project, text: string): string {
  const endpoint = join(owner.stateDir, "endpoint.json");
  const quoted = `'${text.replaceAll("$$", () => "'$$'")}'`;
  return `mkdir -p "${dirname(endpoint)}"; printf '%s' ${quoted} > "${endpoint}"; exec sleep 600`;
}
