import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const DEFAULT_TARGETS = ["AGENTS.md", "ARCHITECTURE.md", "README.md", "docs", "plugin"];
const PATH_ROOTS = ["factory/", "demo/", "docs/", "plugin/", "skills/"];
const DOCS_WITH_PATHS_OF_OTHER_REPOSITORIES = "docs/references/";

const FORBIDDEN: ReadonlyArray<{ pattern: RegExp; why: string }> = [
  { pattern: /\bsupersed/i, why: "a doc states the current decision only" },
  { pattern: /\b(previously|formerly|no longer)\b/i, why: "a doc states the current decision only" },
  { pattern: /\b(replaced by|replaces the|was replaced)\b/i, why: "a doc states the current decision only" },
  { pattern: /^#+\s*Decision log\b/i, why: "a doc has no decision log" },
  { pattern: /\b000[1-9]-[a-z]/, why: "a design doc has a name, not a number" },
  { pattern: /\bD[1-9]\d?\b/, why: "name the decision, not its number" },
  { pattern: /\b[ETCVQ][1-9]\d?\b/, why: "name the scenario or the question, not its number" },
  { pattern: /[—–]/, why: "no em dash or en dash" },
  { pattern: /[─-╿]/, why: "no ASCII drawing; use Mermaid or a table" },
  {
    pattern:
      /\b(additionally|crucial|delve|enhance[sd]?|foster|landscape|pivotal|showcase|testament|underscore[sd]?|vibrant|substrate|wedge|nexus|primitive|scaffolding|paradigm|ratchet|north star|flywheel|utili[sz]e[sd]?|leverage[sd]?)\b/i,
    why: "skills/technical-writing/SKILL.md forbids this word",
  },
];

const args = process.argv.slice(2);
const checkPaths = args.includes("--paths");
const targets = args.filter((arg) => arg !== "--paths");
const repoRoot = findRepoRoot(import.meta.dir);
const pathsThatOnlyARunMakes = readFileSync(join(repoRoot, ".gitignore"), "utf8").split("\n").filter((line) => line !== "");
const files = (targets.length > 0 ? targets.map((t) => resolve(t)) : DEFAULT_TARGETS.map((t) => join(repoRoot, t)))
  .flatMap((target) => {
    if (!existsSync(target)) {
      console.error(`check-docs: ${target} does not exist`);
      process.exit(2);
    }
    return markdownFilesBelow(target);
  });

const problems = files.flatMap((file) => checkFile(file));
for (const problem of problems) console.error(problem);
console.log(`check-docs: ${files.length} file(s), ${problems.length} problem(s)`);
process.exit(problems.length === 0 ? 0 : 1);

function checkFile(file: string): string[] {
  const problems: string[] = [];
  const name = relative(repoRoot, file);
  let inFence = false;
  for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
    const at = `${name}:${index + 1}`;
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const prose = line.replace(/`[^`]*`/g, "``");
    for (const { pattern, why } of FORBIDDEN) {
      const match = pattern.exec(prose);
      if (match !== null) problems.push(`${at}: '${match[0]}': ${why}`);
    }

    for (const link of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = link[1]!.split("#")[0]!;
      if (target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      if (!existsSync(resolve(dirname(file), target))) problems.push(`${at}: the link '${link[1]}' leads to no file`);
    }

    if (checkPaths && !name.startsWith(DOCS_WITH_PATHS_OF_OTHER_REPOSITORIES)) {
      for (const span of line.matchAll(/`([^`]+)`/g)) {
        const path = span[1]!.replace(/[:#]\d+.*$/, "").replace(/[.,;]$/, "");
        const isTaskBranch = /^factory\/[A-Z][A-Z0-9]*-\d+$/.test(path);
        const isRepoPath = PATH_ROOTS.some((root) => path.startsWith(root)) && !/[\s<>*{}$|]/.test(path) && !isTaskBranch;
        const isAbsentUntilARun = pathsThatOnlyARunMakes.some((ignored) => path.startsWith(ignored));
        if (isRepoPath && !isAbsentUntilARun && !existsSync(join(repoRoot, path))) problems.push(`${at}: the path '${path}' does not exist`);
      }
    }
  }
  return problems;
}

function markdownFilesBelow(path: string): string[] {
  if (!statSync(path).isDirectory()) return path.endsWith(".md") ? [path] : [];
  return readdirSync(path)
    .filter((name) => name !== "node_modules")
    .sort()
    .flatMap((name) => markdownFilesBelow(join(path, name)));
}

function findRepoRoot(start: string): string {
  for (let dir = start; dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "AGENTS.md")) && existsSync(join(dir, "docs"))) return dir;
  }
  throw new Error(`no repository root above ${start}: expected a directory with AGENTS.md and docs/`);
}
