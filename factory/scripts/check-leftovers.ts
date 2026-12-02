import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const packageRoot = join(import.meta.dir, "..");
const repoRoot = join(packageRoot, "..");
const demoInPackage = join(packageRoot, "demo");

const leftovers = [
  ...["src", "tests", "scripts"].flatMap((name) => {
    const directory = join(repoRoot, name);
    if (!existsSync(directory)) return [];
    return directoryAndFilesBelow(directory).map((path) => `outside the package root: ${relative(repoRoot, path)}`);
  }),
  ...(existsSync(demoInPackage) ? [`inside the package root: ${relative(repoRoot, demoInPackage)}. The demo is demo/ at the repository root.`] : []),
  ...filesBelow(join(packageRoot, "src"))
    .filter((file) => readFileSync(file, "utf8").includes("SCAFFOLD:"))
    .map((file) => `holds SCAFFOLD: ${relative(repoRoot, file)}`),
  ...filesBelow(join(packageRoot, "src"))
    .filter((file) => !mayWriteToTheConsole(relative(join(packageRoot, "src"), file)) && readFileSync(file, "utf8").includes("console."))
    .map((file) => `calls the console: ${relative(repoRoot, file)}. Emit an event of factory/src/logger/events.ts with the logger.`),
];

for (const leftover of leftovers) console.log(`check-leftovers: ${leftover}`);
console.log(`check-leftovers: ${leftovers.length} leftover path(s)`);
process.exit(leftovers.length === 0 ? 0 : 1);

function mayWriteToTheConsole(fileOfSrc: string): boolean {
  const isTest = /\.test\.tsx?$/.test(fileOfSrc) || fileOfSrc.split("/").includes("test-programs");
  return isTest || fileOfSrc === "main.ts" || fileOfSrc.startsWith("ui/");
}

function directoryAndFilesBelow(directory: string): string[] {
  return [directory, ...filesBelow(directory)];
}

function filesBelow(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(path) : [path];
  });
}
