import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const root = join(import.meta.dir, "..");
const paths = process.argv.slice(2);
if (paths.length === 0) fail("no path. Usage: ./dev check:package <path>...");

const selected = paths.flatMap(selectedBy);
const testFiles = selected.flatMap(testFilesOf);
if (testFiles.length === 0) fail(`the paths ${paths.join(", ")} select no *.test.ts or *.test.tsx file`);

run("typecheck", [join(root, "scripts", "typecheck.ts"), ...selected]);
run("check-imports", [join(root, "scripts", "check-imports.ts")]);
run("test", ["test", ...testFiles.map((file) => `./${file}`)]);

function selectedBy(path: string): string[] {
  const absolute = join(root, path);
  if (existsSync(absolute)) return [relative(root, absolute)];
  const directory = dirname(absolute);
  const files = existsSync(directory) ? readdirSync(directory).filter((name) => name.startsWith(`${basename(path)}.`)) : [];
  if (files.length === 0) {
    fail(`'${path}' is not a directory, not a file, and not the name of a file without its extensions, below ${root}`);
  }
  return files.map((name) => relative(root, join(directory, name)));
}

function testFilesOf(path: string): string[] {
  if (statSync(join(root, path)).isDirectory()) {
    return readdirSync(join(root, path))
      .sort()
      .flatMap((name) => testFilesOf(join(path, name)));
  }
  return /\.test\.tsx?$/.test(path) ? [path] : [];
}

function run(step: string, args: string[]): void {
  console.log(`check-package: ${step}`);
  const result = Bun.spawnSync([process.execPath, ...args], { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) fail(`the step '${step}' ended with the status ${result.exitCode}`);
}

function fail(message: string): never {
  console.error(`check-package: ${message}`);
  process.exit(1);
}
