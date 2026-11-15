import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const packageRoot = join(import.meta.dir, "..");
const projects: string[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true });
});

describe("typecheck", () => {
  test("an error in a file below the given paths fails the check", () => {
    const project = _makeProject({ "src/bad.ts": TYPE_ERROR, "other/ok.ts": NO_ERROR });

    const { output, exitCode } = _typecheck(project, "src");

    expect(exitCode).toBe(1);
    expect(output).toContain("src/bad.ts(1,14): error TS2322");
    expect(output).toContain("1 error(s) in src; 0 error(s) in other paths");
  });

  test("an error in a file outside the given paths does not fail the check, and the count is printed", () => {
    const project = _makeProject({ "src/bad.ts": TYPE_ERROR, "other/ok.ts": NO_ERROR });

    const { output, exitCode } = _typecheck(project, "other", "other/ok.ts");

    expect(exitCode).toBe(0);
    expect(output).toContain("0 error(s) in other, other/ok.ts; 1 error(s) in other paths");
  });

  test("with no path, each error fails the check", () => {
    const project = _makeProject({ "src/ok.ts": NO_ERROR, "other/bad.ts": TYPE_ERROR });

    const { output, exitCode } = _typecheck(project);

    expect(exitCode).toBe(1);
    expect(output).toContain("typecheck: 1 error(s)");
  });

  test("a path that does not exist fails the check and the message names it", () => {
    const project = _makeProject({ "src/ok.ts": NO_ERROR, "other/ok.ts": NO_ERROR });

    const { output, exitCode } = _typecheck(project, "src", "src/absent-path");

    expect(exitCode).toBe(1);
    expect(output).toContain("'src/absent-path'");
  });

  test("a path outside the repository fails the check and the message names it", () => {
    const project = _makeProject({ "src/ok.ts": NO_ERROR, "other/ok.ts": NO_ERROR });

    const { output, exitCode } = _typecheck(project, "..");

    expect(exitCode).toBe(1);
    expect(output).toContain("'..'");
  });

  test("an error in tsconfig.json fails the check for each set of paths", () => {
    const project = _makeProject({ "src/ok.ts": NO_ERROR, "other/ok.ts": NO_ERROR });
    writeFileSync(
      join(project, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { noEmit: true, types: [], notAnOption: true }, include: ["src", "other"] }),
    );

    const { output, exitCode } = _typecheck(project, "src");

    expect(exitCode).toBe(1);
    expect(output).toContain("tsconfig.json");
    expect(output).toContain("error TS5023");
  });
});

const TYPE_ERROR = 'export const value: number = "text";\n';
const NO_ERROR = "export const value: number = 1;\n";

function _makeProject(files: Record<string, string>): string {
  const project = mkdtempSync(join(tmpdir(), "factory-typecheck-"));
  projects.push(project);
  mkdirSync(join(project, "scripts"));
  cpSync(join(import.meta.dir, "typecheck.ts"), join(project, "scripts", "typecheck.ts"));
  symlinkSync(join(packageRoot, "node_modules"), join(project, "node_modules"));
  writeFileSync(
    join(project, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true, strict: true, types: [] }, include: ["src", "other"] }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(project, path, ".."), { recursive: true });
    writeFileSync(join(project, path), content);
  }
  return project;
}

function _typecheck(project: string, ...paths: string[]) {
  const result = Bun.spawnSync([process.execPath, join(project, "scripts", "typecheck.ts"), ...paths], { cwd: project });
  return { output: result.stdout.toString() + result.stderr.toString(), exitCode: result.exitCode };
}
