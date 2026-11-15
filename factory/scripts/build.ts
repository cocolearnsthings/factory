import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

const build = Bun.spawnSync(
  [
    process.execPath,
    "build",
    "--compile",
    "--outfile",
    join(root, "dist", "factory"),
    join(root, "src", "main.ts"),
    ...opentuiNativePackagesOfOtherPlatforms().flatMap((name) => ["--external", name]),
  ],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
);
process.exit(build.exitCode);

function opentuiNativePackagesOfOtherPlatforms(): string[] {
  const modules = join(root, "node_modules");
  const manifest = join(modules, "@opentui", "core", "package.json");
  if (!existsSync(manifest)) {
    throw new Error(`${manifest} does not exist. Run './dev build' at the repository root. It installs the packages first.`);
  }
  const { optionalDependencies } = JSON.parse(readFileSync(manifest, "utf8")) as {
    optionalDependencies?: Record<string, string>;
  };
  return Object.keys(optionalDependencies ?? {}).filter((name) => !existsSync(join(modules, name)));
}
