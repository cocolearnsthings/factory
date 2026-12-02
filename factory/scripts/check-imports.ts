import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";

const IMPORT_RULES: readonly ImportRule[] = [
  { module: { file: "tracker/types.ts" }, mayImport: [] },
  { module: { directory: "logger" }, mayImport: [] },
  { module: { directory: "tracker/obsidian" }, mayImport: [{ file: "tracker/types.ts" }, { file: "logger/types.ts" }] },
  { module: { directory: "config" }, mayImport: [{ file: "logger/types.ts" }] },
  { module: { directory: "storage" }, mayImport: [] },
  { module: { file: "agent-runner/types.ts" }, mayImport: [{ file: "config/types.ts" }, { file: "logger/types.ts" }] },
  {
    module: { directory: "agent-runner/workspace" },
    mayImport: [
      { file: "agent-runner/types.ts" },
      { file: "config/types.ts" },
      { file: "logger/types.ts" },
      { file: "agent-runner/workspace/key.ts" },
      { file: "agent-runner/workspace/local-process.ts" },
    ],
  },
  {
    module: { directory: "agent-runner/harness" },
    mayImport: [
      { file: "agent-runner/types.ts" },
      { file: "config/types.ts" },
      { file: "logger/types.ts" },
      { file: "agent-runner/harness/lines.ts" },
    ],
  },
  {
    module: { directory: "agent-runner" },
    mayImport: [{ file: "agent-runner/types.ts" }, { file: "config/types.ts" }, { file: "logger/types.ts" }],
  },
  {
    module: { directory: "agent-tools" },
    mayImport: [{ file: "tracker/types.ts" }, { file: "agent-runner/types.ts" }, { file: "config/types.ts" }, { file: "logger/types.ts" }],
  },
  {
    module: { directory: "orchestrator" },
    mayImport: [
      { file: "tracker/types.ts" },
      { file: "agent-runner/types.ts" },
      { file: "storage/dto.ts" },
      { file: "storage/store.ts" },
      { file: "config/types.ts" },
      { file: "logger/types.ts" },
    ],
  },
  {
    module: { directory: "server" },
    mayImport: [
      { file: "orchestrator/types.ts" },
      { file: "storage/dto.ts" },
      { file: "storage/store.ts" },
      { file: "tracker/types.ts" },
      { file: "config/types.ts" },
      { file: "logger/types.ts" },
    ],
  },
  { module: { directory: "ui/kit" }, mayImport: [] },
  { module: { directory: "ui/tracker" }, mayImport: [{ file: "tracker/types.ts" }, { directory: "ui/kit" }] },
  { module: { directory: "ui/factory" }, mayImport: [{ file: "server/types.ts" }, { directory: "ui/kit" }] },
  { module: { directory: "mcp" }, mayImport: [{ file: "server/types.ts" }, { file: "tracker/types.ts" }] },
  { module: { file: "stop-limit.ts" }, mayImport: [] },
  { module: { file: "main.ts" }, mayImport: "each module" },
];

const DEMO_MAY_IMPORT: readonly string[] = [
  "src/agent-runner/types.ts",
  "src/config/load.ts",
  "src/config/types.ts",
  "src/logger/events.ts",
  "src/logger/index.ts",
  "src/server/client.ts",
  "src/server/types.ts",
  "src/storage/dto.ts",
  "src/storage/file-store.ts",
  "src/storage/store.ts",
  "src/tracker/obsidian/index.ts",
  "src/tracker/types.ts",
  "tests/support/terminal.ts",
];

interface ImportRule {
  module: PathBelowSrc;
  mayImport: readonly PathBelowSrc[] | "each module";
}

type PathBelowSrc = { file: string } | { directory: string };

const root = join(import.meta.dir, "..");
const demoRoot = join(root, "..", "demo");
const files = ["src", "tests", "scripts"].flatMap((directory) => sourceFiles(join(root, directory)));
const demoFiles = sourceFiles(demoRoot).filter((file) => !/^(working|last-run)\//.test(relative(demoRoot, file)));
const errors = [...files.flatMap(errorsOf), ...demoFiles.flatMap(errorsOfDemoFile)];

for (const error of errors) console.error(`check-imports: ${error}`);
console.log(`check-imports: ${files.length + demoFiles.length} file(s), ${errors.length} error(s)`);
process.exit(errors.length === 0 ? 0 : 1);

function errorsOf(file: string): string[] {
  const from = relative(root, file);
  const found: string[] = [];
  const ruled = from.startsWith("src/") && !isTestFile(from);
  const rule = ruled ? firstRuleThatMatches(from) : undefined;
  if (ruled && rule === undefined) {
    const modules = IMPORT_RULES.map(({ module }) => nameOf(module)).join(", ");
    found.push(`${from} has no row in IMPORT_RULES of scripts/check-imports.ts. The rows: ${modules}.`);
  }

  for (const specifier of importsOf(file)) {
    if (!isPathSpecifier(specifier)) continue;
    const target = relative(root, resolve(dirname(file), specifier));
    if (target.startsWith("..")) {
      found.push(`${from} imports '${specifier}', which is outside the package root. A file of the package imports only files of the package.`);
    } else if (ruled && (target.startsWith("tests/") || target.startsWith("scripts/"))) {
      found.push(`${from} imports '${specifier}' (${target}). Only a test file of src/ may import from tests/ or scripts/.`);
    } else if (rule !== undefined && target.startsWith("src/") && !permits(rule, from, target)) {
      const permitted = rule.mayImport === "each module" ? [] : rule.mayImport.map(nameOf);
      found.push(
        `${from} imports '${specifier}' (${target}). The rule of '${nameOf(rule.module)}' permits: ${["a file of its own directory", ...permitted].join(", ")}.`,
      );
    }
  }
  return found;
}

function errorsOfDemoFile(file: string): string[] {
  const from = join("demo", relative(demoRoot, file));
  return importsOf(file)
    .filter(isPathSpecifier)
    .flatMap((specifier) => {
      const target = resolve(dirname(file), specifier);
      const isDemoFile = !relative(demoRoot, target).startsWith("..");
      if (isDemoFile || DEMO_MAY_IMPORT.includes(relative(root, target))) return [];
      return [
        `${from} imports '${specifier}'. A file of demo/ imports only a file of demo/ and these files of the package: ${DEMO_MAY_IMPORT.join(", ")}. ` +
          "The demo uses each other part of factory through the built executable.",
      ];
    });
}

function firstRuleThatMatches(file: string): ImportRule | undefined {
  return IMPORT_RULES.find(({ module }) => covers(module, file));
}

function permits(rule: ImportRule, from: string, target: string): boolean {
  if (rule.mayImport === "each module" || isSameDirectory(from, target)) return true;
  return rule.mayImport.some((permitted) => covers(permitted, target));
}

function isSameDirectory(from: string, target: string): boolean {
  return dirname(from) === dirname(target);
}

function covers(path: PathBelowSrc, file: string): boolean {
  return "directory" in path ? file.startsWith(`src/${path.directory}/`) : file === `src/${path.file}`;
}

function nameOf(path: PathBelowSrc): string {
  return "directory" in path ? `${path.directory}/` : path.file;
}

function isPathSpecifier(specifier: string): boolean {
  return specifier.startsWith(".") || isAbsolute(specifier);
}

function isTestFile(path: string): boolean {
  return /\.test\.tsx?$/.test(path) || path.split("/").includes("test-programs");
}

function importsOf(file: string): string[] {
  return ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles.map(({ fileName }) => fileName);
}

function sourceFiles(directory: string): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || holdsKeptTestProjects(entry) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function holdsKeptTestProjects(directory: Dirent): boolean {
  return directory.name.startsWith(".");
}
