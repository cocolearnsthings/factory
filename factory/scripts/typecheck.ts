import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

const root = join(import.meta.dir, "..");
const ownedPaths = process.argv.slice(2).map((argument) => {
  const path = relative(root, resolve(root, argument));
  if (path.startsWith("..") || isAbsolute(path) || !existsSync(join(root, path))) {
    console.error(`typecheck: '${argument}' is not a file or a directory below ${root}`);
    process.exit(1);
  }
  return path;
});

const tsc = Bun.spawnSync(
  [process.execPath, join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--pretty", "false"],
  { cwd: root, stdout: "pipe", stderr: "inherit" },
);
const errors = tsc.stdout
  .toString()
  .split("\n")
  .filter((line) => /(^|[ :])error TS\d+: /.test(line));

const owned = errors.filter((line) => {
  const file = pathOfTscErrorLine(line);
  if (isProjectError(file) || ownedPaths.length === 0) return true;
  return ownedPaths.some((path) => path === "" || file === path || file.startsWith(`${path}/`));
});

for (const line of owned) console.log(line);
if (ownedPaths.length === 0) {
  console.log(`typecheck: ${owned.length} error(s)`);
} else {
  console.log(
    `typecheck: ${owned.length} error(s) in ${ownedPaths.join(", ")}; ${errors.length - owned.length} error(s) in other paths`,
  );
}

if (errors.length === 0 && tsc.exitCode !== 0) {
  console.error(`typecheck: tsc ended with the status ${tsc.exitCode} and printed no error line:`);
  console.error(tsc.stdout.toString());
  process.exit(1);
}
process.exit(owned.length === 0 ? 0 : 1);

function pathOfTscErrorLine(line: string): string | undefined {
  return /^(.+?)\(\d+,\d+\): error /.exec(line)?.[1];
}

function isProjectError(file: string | undefined): file is undefined | "tsconfig.json" {
  return file === undefined || file === "tsconfig.json";
}
