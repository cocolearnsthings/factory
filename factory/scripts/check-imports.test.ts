import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const packageRoot = join(import.meta.dir, "..");
const trees: string[] = [];
const SCRIPT_COPY_FILE_COUNT = 1;

afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true });
});

describe("check-imports", () => {
  test("a tree with no bad import passes the check", () => {
    const tree = _makeTree({
      "src/tracker/types.ts": "export type Status = 'ready';\n",
      "src/tracker/obsidian/index.ts": 'import type { Status } from "../types.ts";\nimport { read } from "./disk.ts";\nexport const status: Status = read();\n',
      "src/tracker/obsidian/disk.ts": 'import { readFileSync } from "node:fs";\nexport const read = () => readFileSync("/dev/null", "utf8") as "ready";\n',
      "src/main.ts": 'import { status } from "./tracker/obsidian/index.ts";\nimport { version } from "../package.json";\nconsole.log(status, version);\n',
    });

    const { output, exitCode } = _checkImports(tree);

    expect(output).toContain(`check-imports: ${4 + SCRIPT_COPY_FILE_COUNT} file(s), 0 error(s)`);
    expect(exitCode).toBe(0);
  });

  test("an import that the rule of the file does not permit fails the check, and the error names the file, the import, and the rule", () => {
    const tree = _makeTree({
      "src/tracker/obsidian/index.ts": "export const tracker = 1;\n",
      "src/server/http.ts": 'import { tracker } from "../tracker/obsidian/index.ts";\nexport const served = tracker;\n',
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain(
      "check-imports: src/server/http.ts imports '../tracker/obsidian/index.ts' (src/tracker/obsidian/index.ts). " +
        "The rule of 'server/' permits: a file of its own directory, orchestrator/types.ts, storage/dto.ts, storage/store.ts, tracker/types.ts, config/types.ts, logger/types.ts.",
    );
    expect(output).toContain(`check-imports: ${2 + SCRIPT_COPY_FILE_COUNT} file(s), 1 error(s)`);
  });

  test("a type-only import and an `export ... from` count as imports", () => {
    const tree = _makeTree({
      "src/storage/dto.ts": "export interface EventDto { eventId: string }\n",
      "src/ui/kit/text.ts": 'import type { EventDto } from "../../storage/dto.ts";\nexport type Shown = EventDto;\n',
      "src/config/types.ts": 'export type { EventDto } from "../storage/dto.ts";\n',
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("src/ui/kit/text.ts imports '../../storage/dto.ts'");
    expect(output).toContain("src/config/types.ts imports '../storage/dto.ts'");
    expect(output).toContain("2 error(s)");
  });

  test("a file of a subdirectory of agent-runner/ cannot import a file of a different subdirectory", () => {
    const tree = _makeTree({
      "src/agent-runner/workspace/key.ts": "export const key = 1;\n",
      "src/agent-runner/workspace/devbox/pool.ts": 'import { key } from "../key.ts";\nexport const pool = key;\n',
      "src/agent-runner/harness/claude/index.ts": 'import { key } from "../../workspace/key.ts";\nexport const claude = key;\n',
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("src/agent-runner/harness/claude/index.ts imports '../../workspace/key.ts'");
    expect(output).toContain("The rule of 'agent-runner/harness/' permits: a file of its own directory, agent-runner/types.ts, config/types.ts, logger/types.ts, agent-runner/harness/lines.ts.");
    expect(output).toContain("1 error(s)");
  });

  test("a test file and a file below test-programs/ can import each implementation and the test support", () => {
    const tree = _makeTree({
      "src/tracker/obsidian/index.ts": "export const tracker = 1;\n",
      "src/server/http.test.ts": 'import { tracker } from "../tracker/obsidian/index.ts";\nimport { until } from "../../tests/support/wait.ts";\nexport const used = [tracker, until];\n',
      "src/tracker/obsidian/test-programs/update.ts": 'import { tracker } from "../index.ts";\nconsole.log(tracker);\n',
      "tests/support/wait.ts": "export const until = 1;\n",
    });

    expect(_checkImports(tree).exitCode).toBe(0);
  });

  test("a file of src/ that is not a test file cannot import from tests/ or scripts/", () => {
    const tree = _makeTree({
      "src/server/http.ts": 'import { until } from "../../tests/support/wait.ts";\nexport const used = until;\n',
      "tests/support/wait.ts": "export const until = 1;\n",
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("src/server/http.ts imports '../../tests/support/wait.ts' (tests/support/wait.ts). Only a test file of src/ may import from tests/ or scripts/.");
  });

  test("an import that leaves the package root fails the check, also in a test file", () => {
    const tree = _makeTree({
      "tests/support/project.test.ts": 'import { taskPathPart } from "../../../src/contracts/paths.ts";\nexport const used = taskPathPart;\n',
      "scripts/tool.ts": 'import { shoot } from "../../scripts/tui-shot.ts";\nexport const used = shoot;\n',
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("tests/support/project.test.ts imports '../../../src/contracts/paths.ts', which is outside the package root.");
    expect(output).toContain("scripts/tool.ts imports '../../scripts/tui-shot.ts', which is outside the package root.");
  });

  test("a file of demo/ can import a file of demo/ and a package file of the demo list, and the check does not read demo/working/", () => {
    const tree = _makeTree({
      "../demo/run.ts": 'import { Terminal } from "../factory/tests/support/terminal.ts";\nimport { setUp } from "./setup.ts";\nconsole.log(Terminal, setUp);\n',
      "../demo/setup.ts": 'import type { Task } from "../factory/src/tracker/types.ts";\nexport const setUp = (task: Task) => task;\n',
      "../demo/working/tool.ts": 'import { parse } from "../../factory/src/config/parse.ts";\nconsole.log(parse);\n',
      "src/tracker/types.ts": "export type Task = { id: string };\n",
      "tests/support/terminal.ts": "export const Terminal = 1;\n",
    });

    const { output, exitCode } = _checkImports(tree);

    expect(output).toContain(`check-imports: ${4 + SCRIPT_COPY_FILE_COUNT} file(s), 0 error(s)`);
    expect(exitCode).toBe(0);
  });

  test("a file of demo/ that imports a different package file fails the check, and the error names the file, the import, and the list", () => {
    const tree = _makeTree({
      "../demo/run.ts": 'import { readEndpoint } from "../factory/src/server/endpoint.ts";\nconsole.log(readEndpoint);\n',
      "src/server/endpoint.ts": "export const readEndpoint = 1;\n",
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("check-imports: demo/run.ts imports '../factory/src/server/endpoint.ts'. A file of demo/ imports only a file of demo/ and these files of the package: src/agent-runner/types.ts,");
    expect(output).toContain("tests/support/terminal.ts. The demo uses each other part of factory through the built executable.");
    expect(output).toContain(`check-imports: ${2 + SCRIPT_COPY_FILE_COUNT} file(s), 1 error(s)`);
  });

  test("a file of the package cannot import a file of demo/", () => {
    const tree = _makeTree({
      "tests/support/demo.ts": 'import { setUp } from "../../../demo/setup.ts";\nexport const used = setUp;\n',
      "../demo/setup.ts": "export const setUp = 1;\n",
    });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("tests/support/demo.ts imports '../../../demo/setup.ts', which is outside the package root.");
  });

  test("a file of src/ with no row in the rules fails the check", () => {
    const tree = _makeTree({ "src/billing/index.ts": "export const price = 1;\n" });

    const { output, exitCode } = _checkImports(tree);

    expect(exitCode).toBe(1);
    expect(output).toContain("src/billing/index.ts has no row in IMPORT_RULES of scripts/check-imports.ts.");
  });
});

function _makeTree(files: Record<string, string>): string {
  const repository = mkdtempSync(join(tmpdir(), "factory-check-imports-"));
  trees.push(repository);
  const tree = join(repository, "factory");
  mkdirSync(join(tree, "scripts"), { recursive: true });
  cpSync(join(import.meta.dir, "check-imports.ts"), join(tree, "scripts", "check-imports.ts"));
  symlinkSync(join(packageRoot, "node_modules"), join(tree, "node_modules"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(tree, path, ".."), { recursive: true });
    writeFileSync(join(tree, path), content);
  }
  return tree;
}

function _checkImports(tree: string) {
  const result = Bun.spawnSync([process.execPath, join(tree, "scripts", "check-imports.ts")], { cwd: tree });
  return { output: result.stdout.toString() + result.stderr.toString(), exitCode: result.exitCode };
}
